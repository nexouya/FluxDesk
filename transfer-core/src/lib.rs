//! FluxDesk transfer engine. Files are never written to the final name until
//! complete. Runtime credentials, cancellation tokens and queue slots are not serialized.
mod files;
mod model;
mod schedule;
mod transfer;
pub use model::{AddRequest, Job, Segment};
pub use schedule::LocalMinute;

use files::{io, normalize_folder, state_read, state_write, unique_name};
use model::{
    bound_text, limit, normalize_integrity, now, scrub, validate_transfer_settings, validate_url,
    Record, Store,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    time::Duration,
};
use tokio::{runtime::Runtime, sync::watch};

pub type Msg<T> = Result<T, String>;
type Credentials = (String, String);

#[derive(Clone)]
pub struct Engine(Arc<Inner>);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferProgress {
    Idle,
    Unknown,
    Percent(u64),
}
struct Inner {
    dir: PathBuf,
    state: Mutex<Live>,
    client: reqwest::Client,
    runtime: &'static Runtime,
    bandwidth: Mutex<transfer::Bandwidth>,
    _instance: File,
}
struct Live {
    data: Store,
    running: HashMap<String, watch::Sender<bool>>,
    /// File ownership for a running worker must outlive a removed queue row.
    /// A cancelled request that never opened a file must not unlink a stranger.
    owned: HashSet<String>,
    credentials: HashMap<String, Credentials>,
    closing: bool,
}

fn runtime() -> Msg<&'static Runtime> {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    if let Some(rt) = RUNTIME.get() {
        return Ok(rt);
    }
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .thread_name("flux-transfer")
        .build()
        .map_err(io)?;
    let _ = RUNTIME.set(rt);
    Ok(RUNTIME.get().expect("runtime initialized"))
}

impl Engine {
    pub fn open(dir: PathBuf, downloads: PathBuf) -> Msg<Self> {
        fs::create_dir_all(&dir).map_err(io)?;
        fs::create_dir_all(&downloads).map_err(io)?;
        let instance = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("instance.lock"))
            .map_err(io)?;
        for retry in 0..=50 {
            match instance.try_lock() {
                Ok(()) => break,
                Err(std::fs::TryLockError::WouldBlock) if retry < 50 => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Err(_) => {
                    return Err("FluxDesk is already open or the configuration is locked".into())
                }
            }
        }
        let mut data = state_read(&dir, &normalize_folder(&downloads)?)?;
        for rec in &mut data.jobs {
            normalize_integrity(&mut rec.job, false)?;
        }
        let settings = data.settings.as_object_mut().ok_or("Invalid settings")?;
        settings.remove("nativeScheduler");
        settings
            .entry("connections")
            .or_insert(json!(model::DEFAULT_CONNECTIONS));
        settings.entry("retryCount").or_insert(json!(3));
        settings.entry("connectionRules").or_insert(json!([]));
        validate_transfer_settings(&mut data.settings)?;
        let runtime = runtime()?;
        let _guard = runtime.enter();
        let client = reqwest::Client::builder()
            .user_agent(concat!("FluxDesk/", env!("CARGO_PKG_VERSION")))
            .referer(false)
            // Share a bounded pool across segments and queued jobs. Reusing the
            // same client avoids a handshake for every new piece.
            .pool_max_idle_per_host(16)
            .pool_idle_timeout(Duration::from_secs(90))
            .tcp_keepalive(Duration::from_secs(45))
            .tcp_nodelay(true)
            .connect_timeout(Duration::from_secs(20))
            .read_timeout(Duration::from_secs(45))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 10 {
                    return attempt.error("Too many redirects");
                }
                let url = attempt.url();
                if validate_url(url.as_str()).is_err()
                    || (url.scheme() == "http"
                        && attempt.previous().iter().any(|p| p.scheme() == "https"))
                {
                    return attempt.error("Unsafe redirect refused");
                }
                attempt.follow()
            }))
            .build()
            .map_err(|e| e.to_string())?;
        let state = Mutex::new(Live {
            data,
            running: HashMap::new(),
            owned: HashSet::new(),
            credentials: HashMap::new(),
            closing: false,
        });
        Ok(Self(Arc::new(Inner {
            dir,
            state,
            client,
            runtime,
            bandwidth: Mutex::default(),
            _instance: instance,
        })))
    }
    fn lock(&self) -> MutexGuard<'_, Live> {
        self.0.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn commit(&self, live: &mut Live, next: Store) -> Msg<()> {
        state_write(&self.0.dir, &next)?;
        live.data = next;
        Ok(())
    }
    fn snapshot_record(record: &Record) -> Job {
        let mut job = record.job.clone();
        job.waiting_to_start = record.active_intent && job.status == "queued";
        job
    }
    /// Polling an independent progress window never clones the entire history.
    pub fn job(&self, id: &str) -> Option<Job> {
        self.lock().data.by_id(id).ok().map(Self::snapshot_record)
    }
    pub fn jobs(&self) -> Vec<Job> {
        self.lock()
            .data
            .jobs
            .iter()
            .map(Self::snapshot_record)
            .collect()
    }
    /// Byte-weighted taskbar feedback for the currently running set. Do not
    /// silently guess percentages while any representation is still unknown.
    pub fn progress(&self) -> TransferProgress {
        let live = self.lock();
        if live.running.is_empty() {
            return TransferProgress::Idle;
        }
        let mut total = 0u128;
        let mut done = 0u128;
        for r in &live.data.jobs {
            if !r.active_intent || !live.running.contains_key(&r.job.id) {
                continue;
            }
            let Some(size) = r.job.size else {
                return TransferProgress::Unknown;
            };
            total += u128::from(size);
            done += u128::from(r.job.downloaded.min(size));
        }
        match (100 * done).checked_div(total) {
            Some(pct) => TransferProgress::Percent(pct as u64),
            None => TransferProgress::Idle,
        }
    }
    pub fn settings(&self) -> Value {
        self.lock().data.settings.clone()
    }
    pub fn queues(&self) -> Value {
        self.lock().data.queues.clone()
    }
    pub fn save_queues(&self, mut queues: Value) -> Msg<()> {
        let array = queues.as_array().ok_or("Queues must be an array")?;
        if array.len() > 512
            || queues.to_string().len() > 512 * 1024
            || !array.iter().all(Value::is_object)
        {
            return Err("Invalid queue list".into());
        }
        scrub(&mut queues);
        schedule::validate_queues(&queues)?;
        let mut l = self.lock();
        let new_ids = queues
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|q| q["id"].as_str())
            .collect::<std::collections::HashSet<_>>();
        for old_id in l
            .data
            .queues
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|q| q["id"].as_str())
        {
            if !new_ids.contains(old_id) && l.data.jobs.iter().any(|r| r.job.queue == old_id) {
                return Err("Move the files out of the queue before removing it".into());
            }
        }
        let mut next = l.data.clone();
        next.queues = queues;
        self.commit(&mut l, next)?;
        drop(l);
        self.pump();
        Ok(())
    }
    pub fn save_settings(&self, mut settings: Value) -> Msg<()> {
        if !settings.is_object() || settings.to_string().len() > 1024 * 1024 {
            return Err("Invalid settings".into());
        }
        scrub(&mut settings);
        // Runtime capabilities are not user preferences.
        settings.as_object_mut().unwrap().remove("nativeScheduler");
        validate_transfer_settings(&mut settings)?;
        let mut l = self.lock();
        let mut next = l.data.clone();
        if let Some(v) = settings.get("downloadDir") {
            let p = l.data.folder(v.as_str())?;
            settings["downloadDir"] = json!(p);
        }
        if let Some(v) = settings.get("maxConcurrent") {
            if !v.as_u64().is_some_and(|n| (1..=12).contains(&n)) {
                return Err("Choose between 1 and 12 simultaneous transfers".into());
            }
        }
        if let Some(v) = settings.get("userAgent") {
            let s = v.as_str().ok_or("Invalid user agent")?;
            if s.len() > 512 || !s.is_ascii() || s.chars().any(char::is_control) {
                return Err("Invalid user agent".into());
            }
        }
        if let Some(v) = settings.get("speedLimitKB") {
            limit(v.as_u64().ok_or("Invalid speed limit")?)?;
        }
        let dest = next.settings.as_object_mut().ok_or("Invalid settings")?;
        for (key, value) in settings.as_object().unwrap() {
            dest.insert(key.to_owned(), value.clone());
        }
        self.commit(&mut l, next)?;
        drop(l);
        self.pump();
        Ok(())
    }
    /// Only called by the native folder picker, never directly from web content.
    pub fn grant_folder(&self, path: &Path) -> Msg<String> {
        let p = normalize_folder(path)?;
        let mut l = self.lock();
        if !l.data.folders.contains(&p) {
            let mut next = l.data.clone();
            next.folders.push(p.clone());
            self.commit(&mut l, next)?;
        }
        Ok(p.to_string_lossy().into_owned())
    }
    pub fn add(&self, request: AddRequest) -> Msg<Job> {
        let url = validate_url(&request.url)?;
        let username = request.username.unwrap_or_default();
        let password = request.password.unwrap_or_default();
        if (!username.is_empty() || !password.is_empty())
            && (url.scheme() != "https"
                || username.is_empty()
                || username.contains(':')
                || username.len() > 1024
                || password.len() > 4096)
        {
            return Err("Use a valid HTTPS username and password".into());
        }
        let mut l = self.lock();
        if l.closing {
            return Err("FluxDesk is closing".into());
        }
        let dir = l.data.folder(request.download_dir.as_deref())?;
        let wanted = request
            .name
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| files::name_suggestion(&url));
        let name = unique_name(&dir, &wanted, &l.data, None)?;
        let stamp = now();
        let mut job = Job {
            id: uuid::Uuid::new_v4().to_string(),
            url: url.to_string(),
            path: dir.join(&name).to_string_lossy().into_owned(),
            download_dir: dir.to_string_lossy().into_owned(),
            name,
            description: bound_text(request.description.unwrap_or_default(), 8192)?,
            category: bound_text(request.category.unwrap_or_else(|| "other".into()), 256)?,
            queue: bound_text(request.queue.unwrap_or_else(|| "main".into()), 256)?,
            status: "queued".into(),
            waiting_to_start: false,
            speed_limit_kb: limit(request.speed_limit_kb.unwrap_or(0))?,
            priority: request.priority.unwrap_or(0),
            expected_sha256: request.expected_sha256,
            mirrors: request.mirrors,
            sha256: None,
            retries: 0,
            active_connections: 0,
            segments: Vec::new(),
            speed: 0,
            downloaded: 0,
            eta: None,
            resumable: false,
            error: None,
            size: None,
            updated_at: stamp,
            created_at: stamp,
        };
        normalize_integrity(&mut job, !username.is_empty())?;
        let mut next = l.data.clone();
        next.jobs.push(Record {
            job: job.clone(),
            validator: None,
            temp_created: false,
            active_intent: request.start.unwrap_or(true),
            queue_intent: false,
            ledger: Default::default(),
        });
        self.commit(&mut l, next)?;
        if !username.is_empty() {
            l.credentials.insert(job.id.clone(), (username, password));
        }
        drop(l);
        self.pump();
        Ok(job)
    }
    pub fn update(&self, id: &str, patch: Value) -> Msg<Job> {
        let mut l = self.lock();
        let old = l.data.by_id(id)?.clone();
        let job = &old.job;
        let fields = patch.as_object().ok_or("Invalid job patch")?;
        let mut next = l.data.clone();
        let mut updated = old.clone();
        let mut reset = false;
        for (key, value) in fields {
            let text = || -> Msg<String> {
                value
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| "Expected text".into())
            };
            match key.as_str() {
                "description" => updated.job.description = bound_text(text()?, 8192)?,
                "queue" => {
                    updated.job.queue = if value.is_null() {
                        String::new()
                    } else {
                        bound_text(text()?, 256)?
                    }
                }
                "category" => updated.job.category = bound_text(text()?, 256)?,
                "speedLimitKB" => {
                    updated.job.speed_limit_kb =
                        limit(value.as_u64().ok_or("Invalid speed limit")?)?
                }
                "priority" => {
                    updated.job.priority = value
                        .as_i64()
                        .and_then(|n| i8::try_from(n).ok())
                        .ok_or("Invalid priority")?;
                }
                "expectedSha256" => {
                    updated.job.expected_sha256 =
                        if value.is_null() { None } else { Some(text()?) };
                }
                "mirrors" => {
                    updated.job.mirrors = serde_json::from_value(value.clone())
                        .map_err(|_| "Mirrors must be an array of HTTP(S) URLs")?;
                }
                "name" => updated.job.name = text()?,
                "url" => updated.job.url = validate_url(&text()?)?.to_string(),
                "downloadDir" => {
                    updated.job.download_dir = l
                        .data
                        .folder(Some(&text()?))?
                        .to_string_lossy()
                        .into_owned()
                }
                _ => return Err(format!("Cannot edit field: {key}")),
            }
        }
        let changed_url = job.url != updated.job.url;
        let changed_dir = updated.job.download_dir != job.download_dir;
        // Moving a pending member out of a started queue must not cause that
        // job to start merely because the new queue has spare capacity.
        if old.queue_intent && job.queue != updated.job.queue {
            updated.active_intent = false;
            updated.queue_intent = false;
        }
        normalize_integrity(
            &mut updated.job,
            !changed_url && l.credentials.contains_key(id),
        )?;
        let hash_changed = job.expected_sha256 != updated.job.expected_sha256;
        if hash_changed || job.mirrors != updated.job.mirrors {
            if job.status == "completed" || l.running.contains_key(id) || old.active_intent {
                return Err("Pause the transfer before editing verification or mirrors".into());
            }
            if old.temp_created
                && hash_changed
                && updated.job.expected_sha256.is_none()
                && !changed_url
            {
                return Err(
                    "Keep the checksum for a partial download or cancel the partial transfer first"
                        .into(),
                );
            }
            updated.job.sha256 = None;
        }
        if changed_url || changed_dir || job.name != updated.job.name {
            if job.status == "completed" || l.running.contains_key(id) || old.active_intent {
                return Err("Pause the job before editing its source or destination; completed files cannot be renamed automatically".into());
            }
            if changed_dir && job.downloaded > 0 {
                return Err(
                    "A partial transfer cannot change folders. Cancel the partial transfer first."
                        .into(),
                );
            }
            let dest = Path::new(&updated.job.download_dir);
            updated.job.name = unique_name(dest, &updated.job.name, &next, Some(id))?;
            updated.job.path = dest.join(&updated.job.name).to_string_lossy().into_owned();
            if changed_url || changed_dir {
                reset = old.temp_created;
                updated.validator = None;
                updated.ledger = Default::default();
                updated.job.sha256 = None;
                updated.job.retries = 0;
                updated.job.resumable = false;
                updated.job.size = None;
                updated.job.downloaded = 0;
                updated.temp_created = false;
                updated.job.status("paused");
            }
        }
        updated.job.updated_at = now();
        *next.by_id_mut(id)? = updated.clone();
        self.commit(&mut l, next)?;
        if changed_url {
            l.credentials.remove(id);
        }
        if reset {
            let _ = fs::remove_file(old.temp_path());
        }
        let mut result = updated.job;
        result.waiting_to_start = updated.active_intent && result.status == "queued";
        drop(l);
        self.pump();
        Ok(result)
    }
    pub fn action(&self, id: &str, action: &str) -> Msg<()> {
        let mut l = self.lock();
        let mut next = l.data.clone();
        let record = next.by_id_mut(id)?;
        let completed = record.job.status == "completed";
        let old = record.clone();
        let mut cancel = false;
        let mut cleanup = false;
        match action {
            "start" | "resume" | "retry" => {
                if l.closing {
                    return Err("FluxDesk is closing".into());
                }
                if completed {
                    return Err("Add a new job to download this file again".into());
                }
                if record.active_intent {
                    return Ok(());
                }
                record.active_intent = true;
                record.queue_intent = false;
                record.job.retries = 0;
                record.job.sha256 = None;
                record.job.status("queued");
            }
            "pause" | "stop" => {
                if completed || record.job.status == "cancelled" {
                    return Ok(());
                }
                record.active_intent = false;
                record.queue_intent = false;
                record.job.status("paused");
                cancel = true;
            }
            "cancel" => {
                if completed {
                    return Ok(());
                }
                record.active_intent = false;
                record.queue_intent = false;
                record.job.status("cancelled");
                record.job.downloaded = 0;
                record.job.resumable = false;
                record.validator = None;
                record.ledger = Default::default();
                record.job.sha256 = None;
                record.job.retries = 0;
                record.temp_created = false;
                cancel = true;
                cleanup = true;
            }
            "remove" => {
                next.jobs.retain(|r| r.job.id != id);
                cancel = true;
                cleanup = true;
            }
            _ => return Err("Unknown job action".into()),
        }
        self.commit(&mut l, next)?;
        if cleanup {
            l.credentials.remove(id);
        }
        if cancel {
            if let Some(sender) = l.running.get(id) {
                sender.send_replace(true);
            } else if cleanup && old.temp_created {
                let _ = fs::remove_file(old.temp_path());
            }
        }
        drop(l);
        self.pump();
        Ok(())
    }
    pub fn open_path(&self, id: &str, folder: bool) -> Msg<PathBuf> {
        let l = self.lock();
        let rec = l.data.by_id(id)?;
        let dir = l.data.folder(Some(&rec.job.download_dir))?;
        if folder {
            return Ok(dir);
        }
        if rec.job.status != "completed" {
            return Err("Download has not completed".into());
        }
        files::valid_name(&rec.job.name)?;
        let path = dir.join(&rec.job.name);
        let meta = fs::symlink_metadata(&path).map_err(io)?;
        if !meta.file_type().is_file() {
            return Err("The completed file is no longer available".into());
        }
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(
            ext.as_str(),
            "txt"
                | "log"
                | "png"
                | "jpg"
                | "jpeg"
                | "gif"
                | "webp"
                | "bmp"
                | "ico"
                | "avif"
                | "mp3"
                | "flac"
                | "ogg"
                | "opus"
                | "m4a"
                | "wav"
                | "mp4"
                | "avi"
                | "mkv"
                | "webm"
                | "mov"
                | "pdf"
                | "zip"
        ) {
            return Err("For safety, use Open Folder and inspect this file manually".into());
        }
        Ok(path)
    }
    fn pump(&self) {
        let mut l = self.lock();
        while !l.closing && l.running.len() < l.data.concurrent() {
            let Some(i) = schedule::next_job(&l) else {
                break;
            };
            l.data.jobs[i].job.status("connecting");
            l.data.jobs[i].queue_intent = false;
            let rec = l.data.jobs[i].clone();
            let id = rec.job.id.clone();
            let login = l.credentials.get(&id).cloned();
            if rec.temp_created {
                l.owned.insert(id.clone());
            }
            let (cancel, mut signal) = watch::channel(false);
            l.running.insert(id.clone(), cancel);
            let e = self.clone();
            self.0.runtime.spawn(async move {
                let outcome = tokio::select! {
                    biased;
                    _=signal.changed()=>None,
                    result=e.transfer(&rec,login)=>Some(result),
                };
                e.finish(rec, outcome);
            });
        }
    }
    fn finish(&self, rec: Record, outcome: Option<Msg<()>>) {
        let mut l = self.lock();
        let id = &rec.job.id;
        let interrupted = l.running.remove(id).map(|t| *t.borrow()).unwrap_or(false);
        let owned = l.owned.remove(id);
        self.0
            .bandwidth
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .forget(id);
        let mut cleanup = false;
        if let Ok(r) = l.data.by_id_mut(id) {
            r.job.active_connections = 0;
            r.job.segments.clear();
            if interrupted {
                // A pause can be followed immediately by resume. The old worker
                // may only clean a cancelled transfer, never overwrite a new intent.
                if !r.temp_created {
                    cleanup = true;
                }
            } else if let Some(Err(error)) = outcome {
                r.active_intent = false;
                // Publication already succeeded if only the subsequent history
                // write failed: never misreport that as a failed file transfer.
                if r.job.status != "completed" {
                    r.job.status("error");
                }
                r.job.error = Some(error);
            }
        } else {
            cleanup = true;
        }
        if cleanup && owned {
            let _ = fs::remove_file(rec.temp_path());
        }
        if l.data
            .by_id(id)
            .map(|r| r.job.status == "completed")
            .unwrap_or(false)
        {
            l.credentials.remove(id);
        }
        if let Err(e) = state_write(&self.0.dir, &l.data) {
            if let Ok(r) = l.data.by_id_mut(id) {
                r.job.error = Some(e);
            }
        }
        drop(l);
        self.pump();
    }
}
