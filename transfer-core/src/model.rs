use crate::{files::normalize_folder, schedule, transfer, Msg};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
use url::Url;

pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AddRequest {
    pub url: String,
    pub name: Option<String>,
    pub category: Option<String>,
    pub queue: Option<String>,
    pub description: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub download_dir: Option<String>,
    #[serde(rename = "speedLimitKB", alias = "speedLimitKb")]
    pub speed_limit_kb: Option<u64>,
    pub priority: Option<i8>,
    pub expected_sha256: Option<String>,
    pub mirrors: Vec<String>,
    pub start: Option<bool>,
}

/// A currently assigned range, with inclusive bounds. This is telemetry, not
/// the resumable segment ledger. History cannot supply synthetic live workers.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub start: u64,
    pub end: u64,
    pub downloaded: u64,
    pub status: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub name: String,
    pub url: String,
    pub category: String,
    pub queue: String,
    pub description: String,
    pub download_dir: String,
    pub path: String,
    pub status: String,
    /// True only for a start request waiting for an available slot. A job
    /// deliberately saved for later is also queued, but is not auto-dispatched.
    #[serde(default, skip_deserializing)]
    pub waiting_to_start: bool,
    pub error: Option<String>,
    pub speed: u64,
    #[serde(rename = "speedLimitKB", alias = "speedLimitKb")]
    pub speed_limit_kb: u64,
    #[serde(default)]
    pub priority: i8,
    #[serde(default)]
    pub expected_sha256: Option<String>,
    #[serde(default)]
    pub mirrors: Vec<String>,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub retries: u32,
    #[serde(default, skip_deserializing)]
    pub active_connections: u8,
    #[serde(default, skip_deserializing)]
    pub segments: Vec<Segment>,
    pub size: Option<u64>,
    pub downloaded: u64,
    pub eta: Option<u64>,
    pub resumable: bool,
    pub created_at: u64,
    pub updated_at: u64,
}

impl Job {
    pub(crate) fn status(&mut self, status: &str) {
        self.status = status.to_owned();
        self.updated_at = now();
        self.speed = 0;
        self.eta = None;
        self.error = None;
        if status != "downloading" {
            self.active_connections = 0;
            self.segments.clear();
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Record {
    #[serde(flatten)]
    pub job: Job,
    pub validator: Option<String>,
    #[serde(default)]
    pub active_intent: bool,
    /// Only for a queue-started request that is still waiting for a slot.
    /// A manual start is independent, even if that job belongs to a queue.
    #[serde(skip)]
    pub queue_intent: bool,
    #[serde(default)]
    pub temp_created: bool,
    #[serde(default)]
    pub(crate) ledger: transfer::Ledger,
}

impl Record {
    pub fn temp_path(&self) -> PathBuf {
        PathBuf::from(&self.job.download_dir).join(format!(".fluxdesk-{}.part", self.job.id))
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Store {
    pub jobs: Vec<Record>,
    pub queues: Value,
    pub settings: Value,
    pub folders: Vec<PathBuf>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) schedule_marks: Vec<schedule::Mark>,
}

pub(crate) const DEFAULT_CONNECTIONS: u64 = 8;

impl Store {
    pub fn fresh(default: PathBuf) -> Self {
        Self {
            jobs: Vec::new(),
            queues: json!([{"id":"main", "name":"صف اصلی"}]),
            settings: json!({"maxConcurrent":3, "downloadDir":default,"speedLimitKB":0,
                "connections":DEFAULT_CONNECTIONS, "retryCount":3, "connectionRules":[]}),
            folders: vec![default],
            schedule_marks: Vec::new(),
        }
    }
    pub fn folder(&self, chosen: Option<&str>) -> Msg<PathBuf> {
        let dir = chosen
            .filter(|s| !s.is_empty())
            .or_else(|| self.settings["downloadDir"].as_str())
            .ok_or("Choose a download folder")?;
        let p = normalize_folder(std::path::Path::new(dir))?;
        if !self.folders.contains(&p) {
            return Err("Use the folder picker to grant access to this directory".into());
        }
        Ok(p)
    }
    pub fn by_id(&self, id: &str) -> Msg<&Record> {
        self.jobs
            .iter()
            .find(|r| r.job.id == id)
            .ok_or_else(|| "Unknown job".into())
    }
    pub fn by_id_mut(&mut self, id: &str) -> Msg<&mut Record> {
        self.jobs
            .iter_mut()
            .find(|r| r.job.id == id)
            .ok_or_else(|| "Unknown job".into())
    }
    pub fn concurrent(&self) -> usize {
        self.settings["maxConcurrent"]
            .as_u64()
            .unwrap_or(3)
            .clamp(1, 12) as usize
    }

    pub(crate) fn connections_for(&self, url: &str) -> usize {
        let global = self.settings["connections"]
            .as_u64()
            .unwrap_or(DEFAULT_CONNECTIONS)
            .clamp(1, 16);
        let limit = || {
            let u = Url::parse(url).ok()?;
            let host = u.host_str()?.trim_end_matches('.');
            let rules = self.settings["connectionRules"].as_array()?;
            rules.iter().find(|rule| {
                rule["host"]
                    .as_str()
                    .is_some_and(|h| h.eq_ignore_ascii_case(host))
            })?["connections"]
                .as_u64()
        };
        limit().unwrap_or(global).clamp(1, 16) as usize
    }
}

/// 0.1 histories do not have these settings. Validate new values as complete
/// units before a save and canonicalise host names using the URL parser used by
/// the HTTP client. Wildcards and partial host matches are not supported.
pub(crate) fn validate_transfer_settings(settings: &mut Value) -> Msg<()> {
    for (name, lo, hi) in [("connections", 1, 16), ("retryCount", 0, 8)] {
        if let Some(value) = settings.get(name) {
            if !value.as_u64().is_some_and(|n| (lo..=hi).contains(&n)) {
                return Err(format!("{name} must be between {lo} and {hi}"));
            }
        }
    }
    if let Some(value) = settings.get_mut("connectionRules") {
        let rules = value.as_array_mut().ok_or("Invalid host rules")?;
        if rules.len() > 128 {
            return Err("Up to 128 host rules are supported".into());
        }
        let mut seen = std::collections::HashSet::new();
        for rule in rules {
            let raw = rule["host"]
                .as_str()
                .ok_or("Enter a valid host name")?
                .trim();
            let host = raw.strip_suffix('.').unwrap_or(raw);
            if host.is_empty()
                || host.len() > 253
                || !host.split('.').all(|part| {
                    !part.is_empty()
                        && part.len() <= 63
                        && !part.starts_with('-')
                        && !part.ends_with('-')
                        && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
            {
                return Err(
                    "Use an exact DNS host or IPv4 address without a port or wildcard".into(),
                );
            }
            let normalized = url::Host::parse(host)
                .map_err(|_| "Invalid host name")?
                .to_string();
            if !normalized.eq_ignore_ascii_case(host) || !seen.insert(normalized.clone()) {
                return Err("Invalid or duplicate host rule".into());
            }
            let limit = rule["connections"]
                .as_u64()
                .filter(|n| (1..=16).contains(n))
                .ok_or("Choose 1–16 connections for this host")?;
            *rule = json!({"host": normalized, "connections": limit});
        }
    }
    Ok(())
}

pub(crate) fn normalize_integrity(job: &mut Job, authenticated: bool) -> Msg<()> {
    if !(-1..=1).contains(&job.priority) {
        return Err("Priority must be -1, 0 or 1".into());
    }
    job.expected_sha256 = job
        .expected_sha256
        .as_deref()
        .map(str::trim)
        .filter(|hash| !hash.is_empty())
        .map(str::to_ascii_lowercase);
    if job
        .expected_sha256
        .as_deref()
        .is_some_and(|hash| hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("SHA-256 must contain exactly 64 hexadecimal characters".into());
    }
    if !job.mirrors.is_empty() {
        if job.mirrors.len() > 8 || job.expected_sha256.is_none() {
            return Err("Provide a trusted SHA-256 and up to eight mirrors".into());
        }
        if authenticated {
            return Err("Mirrors are unavailable for authenticated transfers".into());
        }
        let mut seen = std::collections::HashSet::from([job.url.clone()]);
        for mirror in &mut job.mirrors {
            *mirror = validate_url(mirror)?.to_string();
            if !seen.insert(mirror.clone()) {
                return Err("Each mirror must be a different URL".into());
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_url(input: &str) -> Msg<Url> {
    if input.len() > 16384 {
        return Err("URL too long".into());
    }
    let mut u = Url::parse(input.trim()).map_err(|_| "Invalid URL")?;
    if !matches!(u.scheme(), "http" | "https")
        || u.host().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err("Use an HTTP(S) address without embedded credentials".into());
    }
    u.set_fragment(None);
    Ok(u)
}

pub(crate) fn bound_text(s: String, n: usize) -> Msg<String> {
    if s.len() > n || s.contains('\0') {
        return Err("Invalid or oversized text".into());
    }
    Ok(s)
}
pub(crate) fn limit(v: u64) -> Msg<u64> {
    if v > 16_777_216 {
        return Err("Invalid speed limit".into());
    }
    Ok(v)
}
/// Settings cannot be used as an unencrypted username/password vault.
pub(crate) fn scrub(v: &mut Value) {
    match v {
        Value::Object(m) => {
            m.retain(|k, _| {
                ![
                    "password",
                    "passwd",
                    "secret",
                    "token",
                    "credential",
                    "authorization",
                    "username",
                    "cookie",
                    "sitelogins",
                ]
                .iter()
                .any(|s| k.to_ascii_lowercase().contains(s))
            });
            m.values_mut().for_each(scrub);
        }
        Value::Array(array) => array.iter_mut().for_each(scrub),
        _ => (),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Engine;
    use std::fs;
    use tempfile::TempDir;

    fn open(dir: &TempDir) -> Engine {
        Engine::open(dir.path().join("state"), dir.path().join("downloads")).unwrap()
    }

    fn request() -> AddRequest {
        AddRequest {
            url: "https://example.invalid/archive.bin".into(),
            start: Some(false),
            ..Default::default()
        }
    }

    #[test]
    fn explicit_legacy_cap_survives_upgrade_and_single_job_matches_list() {
        let dir = TempDir::new().unwrap();
        let e = open(&dir);
        assert_eq!(e.settings()["connections"], 8);
        e.save_settings(json!({"connections":4})).unwrap();
        let id = e.add(request()).unwrap().id;
        drop(e);
        let e = open(&dir);
        assert_eq!(e.settings()["connections"], 4);
        let by_id = e.job(&id).unwrap();
        assert_eq!(json!(by_id), json!(e.jobs()[0]));
        assert!(e.job("missing").is_none());
        e.save_settings(json!({"connections":12})).unwrap();
        drop(e);
        assert_eq!(open(&dir).settings()["connections"], 12);
    }

    #[test]
    fn v1_history_upgrades_without_replacing_paths_or_preferences() {
        let dir = TempDir::new().unwrap();
        let e = open(&dir);
        let old = e.add(request()).unwrap();
        e.save_settings(json!({"theme":"light","language":"fa","maxConcurrent":5}))
            .unwrap();
        drop(e);
        let path = dir.path().join("state/downloads.json");
        let mut state: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        for k in [
            "priority",
            "expectedSha256",
            "sha256",
            "mirrors",
            "activeConnections",
            "retries",
            "segments",
            "ledger",
        ] {
            state["jobs"][0].as_object_mut().unwrap().remove(k);
        }
        for k in ["connections", "retryCount", "connectionRules"] {
            state["settings"].as_object_mut().unwrap().remove(k);
        }
        state["jobs"][0]["status"] = "connecting".into();
        state["jobs"][0]["active_intent"] = true.into();
        fs::write(path, serde_json::to_vec(&state).unwrap()).unwrap();
        let migrated = open(&dir);
        let job = &migrated.jobs()[0];
        assert_eq!(job.id, old.id);
        assert_eq!(job.path, old.path);
        assert_eq!(job.status, "paused");
        assert_eq!(job.priority, 0);
        assert_eq!(job.active_connections, 0);
        assert!(!job.waiting_to_start);
        assert!(job.mirrors.is_empty() && job.expected_sha256.is_none() && job.sha256.is_none());
        let prefs = migrated.settings();
        assert_eq!(prefs["connections"], 8);
        assert_eq!(prefs["retryCount"], 3);
        assert_eq!(prefs["connectionRules"], json!([]));
        assert_eq!(prefs["theme"], "light");
        assert_eq!(prefs["maxConcurrent"], 5);
    }

    #[test]
    fn authenticated_downloads_disallow_mirrors_and_credentials_do_not_persist() {
        let d = TempDir::new().unwrap();
        let e = open(&d);
        let auth = AddRequest {
            username: Some("temporary-user".into()),
            password: Some("temporary-pass".into()),
            expected_sha256: Some("A".repeat(64)),
            ..request()
        };
        let mirrors = vec!["https://mirror.invalid/file".to_string()];
        assert!(e
            .add(AddRequest {
                mirrors: mirrors.clone(),
                ..auth.clone()
            })
            .is_err());
        let original = e.add(auth).unwrap();
        assert!(e.update(&original.id, json!({"mirrors":mirrors})).is_err());
        let bytes = fs::read_to_string(d.path().join("state/downloads.json")).unwrap();
        assert!(!bytes.contains("temporary-user") && !bytes.contains("temporary-pass"));
    }

    #[test]
    fn integrity_patch_requires_independent_http_sources_and_a_trusted_hash() {
        let dir = TempDir::new().unwrap();
        let e = open(&dir);
        let job = e.add(request()).unwrap();
        let digest = "aB".repeat(32);
        for p in [
            json!({"priority":-2}),
            json!({"priority":2}),
            json!({"priority":1.5}),
            json!({"expectedSha256":"x".repeat(64)}),
            json!({"expectedSha256":"00"}),
            json!({"mirrors":["https://mirror.invalid/"]}),
            json!({"mirrors":["ftp://mirror.invalid/"], "expectedSha256":digest}),
            json!({"mirrors":[job.url], "expectedSha256":digest}),
            json!({"mirrors":["https://mirror.invalid","https://MIRROR.invalid/#duplicate"],"expectedSha256":digest}),
            json!({"mirrors":["https://user:test@mirror.invalid/x"],"expectedSha256":digest}),
            json!({"mirrors":(0..9).map(|n|format!("https://m{n}.invalid/file")).collect::<Vec<_>>(),"expectedSha256":digest}),
            json!({"sha256":digest}),
            json!({"activeConnections":16}),
        ] {
            assert!(
                e.update(&job.id, p.clone()).is_err(),
                "unexpected patch: {p}"
            );
            assert!(e.jobs()[0].expected_sha256.is_none());
        }
        let update = e
            .update(
                &job.id,
                json!({"priority":1,"expectedSha256":digest,
            "mirrors":["https://Mirror.invalid/#ignored"]}),
            )
            .unwrap();
        assert_eq!(update.expected_sha256, Some(digest.to_ascii_lowercase()));
        assert_eq!(update.mirrors, ["https://mirror.invalid/"]);
        assert_eq!(update.priority, 1);
        drop(e);
        let e = open(&dir);
        let restored = serde_json::to_value(&e.jobs()[0]).unwrap();
        assert_eq!(restored["priority"], 1);
        assert_eq!(restored["expectedSha256"], digest.to_ascii_lowercase());
        assert_eq!(restored["retries"], 0);
        assert_eq!(restored["activeConnections"], 0);
        assert_eq!(restored["segments"], json!([]));
        assert_eq!(restored["sha256"], Value::Null);
        assert!(restored.get("ledger").is_none());
        assert!(e.update(&job.id, json!({"expectedSha256":null})).is_err());
        assert!(e
            .update(&job.id, json!({"expectedSha256":"","mirrors":[]}))
            .unwrap()
            .expected_sha256
            .is_none());
    }

    #[test]
    fn exact_host_overrides_validated_and_applied_without_suffix_matching() {
        let dir = TempDir::new().unwrap();
        let e = open(&dir);
        e.save_settings(json!({"connections":16,"retryCount":0,"accent":"iris",
            "nativeScheduler":true,
            "connectionRules":[{"host":"CDN.Example.invalid.","connections":3},{"host":"127.0.0.1","connections":1}]})).unwrap();
        let old = e.settings();
        assert!(old.get("nativeScheduler").is_none());
        for invalid in [
            json!({"connections":17}),
            json!({"connections":0}),
            json!({"retryCount":9}),
            json!({"retryCount":-1}),
            json!({"connectionRules":[{"host":"*.invalid","connections":2}]}),
            json!({"connectionRules":[{"host":"a.invalid:443","connections":2}]}),
            json!({"connectionRules":[{"host":"https://a.invalid/","connections":2}]}),
            json!({"connectionRules":[{"host":"a.invalid","connections":0}]}),
            json!({"connectionRules":[{"host":"a.invalid","connections":17}]}),
            json!({"connectionRules":[{"host":"a.invalid","connections":3},{"host":"A.invalid.","connections":2}]}),
        ] {
            assert!(e.save_settings(invalid).is_err());
            assert_eq!(e.settings(), old);
        }
        drop(e);
        let e = open(&dir);
        assert_eq!(e.settings()["accent"], "iris");
        let l = e.lock();
        let store = &l.data;
        assert_eq!(
            store.connections_for("https://CDN.example.invalid:8443/path"),
            3
        );
        assert_eq!(
            store.connections_for("https://cdn.example.invalid./file"),
            3
        );
        assert_eq!(
            store.connections_for("https://img.cdn.example.invalid/"),
            16
        );
        assert_eq!(
            store.connections_for("https://cdn.example.invalid.unknown/"),
            16
        );
        assert_eq!(store.connections_for("http://127.0.0.1:8080"), 1);
    }
}
