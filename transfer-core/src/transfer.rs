//! A coordinator owns all in-flight range futures. Cancellation drops the
//! whole set before the next worker can acquire the same job; there are no
//! detached writers racing a pause, resume, removal or publication.
mod http;
mod integrity;
mod mirrors;
mod output;
mod plan;
mod rate;

use crate::{
    files::{self, io},
    model::{Record, Segment},
    Credentials, Engine, Live, Msg,
};
use futures_util::stream::{FuturesUnordered, StreamExt};
use http::{digest, network, partial_total, validator, Source};
pub(crate) use integrity::Ledger;
use integrity::{fingerprint, hex, open_output, Piece};
use mirrors::Mirrors;
use output::{Batch, Output, BATCH};
use plan::Planner;
pub(crate) use rate::Bandwidth;
use reqwest::{Response, StatusCode};
use sha2::Digest;
use std::{
    collections::VecDeque,
    fs::{self, File},
    path::Path,
    time::{Duration, Instant},
};

const KIB: u64 = 1024;
const MIB: u64 = 1024 * KIB;
const PROBE: Span = Span {
    start: 0,
    end: 256 * KIB,
};
const PARALLEL_MIN: u64 = 2 * MIB;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Span {
    start: u64,
    end: u64, // exclusive; u64::MAX for an unbounded complete stream
}
impl Span {
    fn len(self) -> u64 {
        self.end - self.start
    }
}

#[derive(Debug)]
enum Failure {
    /// Protocol changed, unsupported range, or ambiguous identity. Restart
    /// with an ordinary full GET, never combine the suspect response.
    Fresh,
    /// A server answering If-Range with a 200 has already supplied the
    /// fallback body. Consume that response rather than requesting it again.
    Whole(Box<Response>),
    /// Transport failure or incomplete/damaged range; keep verified pieces.
    Retry(String, Option<Duration>),
    /// End-to-end digest failed. Retry from zero or use a trusted fallback.
    Mismatch(String),
    /// No point retrying this source, e.g. 404.
    Source(String),
    /// Disk, permissions, or user cancellation: don't contact other sources.
    Local(String),
}
impl From<String> for Failure {
    fn from(reason: String) -> Self {
        Self::Local(reason)
    }
}
type Result<T> = std::result::Result<T, Failure>;

fn ensure_active(live: &Live, id: &str) -> Msg<()> {
    if live.running.get(id).is_some_and(|t| !*t.borrow()) && live.data.by_id(id)?.active_intent {
        Ok(())
    } else {
        Err("Interrupted".into())
    }
}

struct Session<'a> {
    source: &'a Source<'a>,
    id: &'a str,
    output: Output,
    mirrors: Option<Mirrors<'a>>,
    total: Option<u64>,
    effective: String,
    tag: Option<String>,
}

impl Session<'_> {
    fn engine(&self) -> &Engine {
        self.source.engine
    }

    fn start_range(&self, span: Span) -> Result<()> {
        let mut live = self.engine().lock();
        ensure_active(&live, self.id)?;
        let job = &mut live.data.by_id_mut(self.id)?.job;
        job.segments.push(Segment {
            start: span.start,
            end: if self.total.is_some() {
                span.end.saturating_sub(1)
            } else {
                0
            },
            downloaded: 0,
            status: "connecting".into(),
        });
        job.active_connections = job.segments.len() as u8;
        Ok(())
    }

    fn register_headers(&self, span: Span, response: &Response) -> Result<Option<String>> {
        let content = digest(response.headers(), "content-digest")?;
        let mut repr = digest(response.headers(), "repr-digest")?;
        if response.status() == StatusCode::OK {
            if let Some(hash) = &content {
                if repr.as_ref().is_some_and(|value| value != hash) {
                    return Err(Failure::Source(
                        "Contradictory whole-file digest fields".into(),
                    ));
                }
                repr = Some(hash.clone());
            }
        }
        let mut live = self.engine().lock();
        ensure_active(&live, self.id)?;
        let record = live.data.by_id_mut(self.id)?;
        if let Some(value) = repr {
            if record
                .ledger
                .representation
                .as_ref()
                .is_some_and(|previous| previous != &value)
            {
                return Err(Failure::Fresh);
            }
            if record
                .job
                .expected_sha256
                .as_ref()
                .is_some_and(|expected| expected != &value)
            {
                return Err(Failure::Source(
                    "The source does not match the expected SHA-256".into(),
                ));
            }
            record.ledger.representation = Some(value);
        }
        if let Some(s) = record
            .job
            .segments
            .iter_mut()
            .find(|s| s.start == span.start)
        {
            s.status = "downloading".into();
        }
        Ok(content)
    }

    async fn receive(&self, span: Span, initial: Option<Response>) -> Result<(u64, Duration)> {
        let started = Instant::now();
        self.start_range(span)?;
        let alternate = match (initial.is_none(), &self.mirrors) {
            (true, Some(pool)) => pool.ranged(span).await,
            _ => None,
        };
        let mut lease = None;
        let mut response = if let Some(initial) = initial {
            initial
        } else if let Some((response, active)) = alternate {
            lease = Some(active);
            response
        } else {
            let tag = self.tag.as_deref().ok_or(Failure::Fresh)?;
            let response = self.source.fetch(Some(span), Some(tag)).await?;
            if response.status() == StatusCode::OK {
                return Err(Failure::Whole(Box::new(response)));
            }
            partial_total(&response, span, self.total)?;
            if validator(response.headers()).as_deref() != Some(tag)
                || fingerprint(response.url().as_str().as_bytes()) != self.effective
            {
                return Err(Failure::Fresh);
            }
            response
        };
        let digest = self.register_headers(span, &response)?;
        let can_reuse_prefix = lease.is_none()
            && (digest.is_none() || response.status() == StatusCode::OK)
            && self.total.is_some()
            && response.content_length().is_some();
        // Coalesce tiny HTTP frames, never more than one buffer per
        // active request. A bounded wait keeps slow downloads responsive.
        let mut batch = Batch::new();
        let mut last_commit = Instant::now();
        loop {
            let chunk = match response.chunk().await {
                Ok(Some(chunk)) => chunk,
                terminal => {
                    let proven =
                        can_reuse_prefix && (digest.is_none() || batch.buffered() < span.len());
                    batch = self.output.flush(span, batch, proven).await?;
                    terminal.map_err(network)?;
                    break;
                }
            };
            let mut bytes = chunk.as_ref();
            while !bytes.is_empty() {
                let n = self
                    .engine()
                    .allowance(self.id, bytes.len().min(BATCH - batch.bytes.len()))
                    .await?;
                batch.bytes.extend_from_slice(&bytes[..n]);
                bytes = &bytes[n..];
                if batch.bytes.len() == BATCH || last_commit.elapsed() >= Duration::from_millis(60)
                {
                    let proven =
                        can_reuse_prefix && (digest.is_none() || batch.buffered() < span.len());
                    batch = self.output.flush(span, batch, proven).await?;
                    last_commit = Instant::now();
                }
            }
        }
        let Batch { received, hash, .. } = batch;
        if self.total.is_some() && received != span.len() {
            return Err(Failure::Retry("Incomplete response".into(), None));
        }
        if digest.is_some_and(|expected| hex(&hash.finalize()) != expected) {
            return Err(Failure::Retry("Response SHA-256 mismatch".into(), None));
        }
        let mut live = self.engine().lock();
        ensure_active(&live, self.id)?;
        let rec = live.data.by_id_mut(self.id)?;
        if let Some(p) = rec.ledger.pieces.get_mut(&span.start) {
            p.valid = true;
        }
        rec.job.segments.retain(|s| s.start != span.start);
        rec.job.active_connections = rec.job.segments.len() as u8;
        Ok((received, started.elapsed()))
    }

    async fn stream(&self, mut planner: Planner, initial: Option<(Span, Response)>) -> Result<()> {
        let mut running = FuturesUnordered::new();
        let mut deferred: Option<(String, Option<Duration>)> = None;
        if let Some((span, response)) = initial {
            planner.credit_probe(span.len());
            running.push(self.receive(span, Some(response)));
        }
        loop {
            while deferred.is_none() && running.len() < planner.slots {
                let Some(span) = planner.take() else {
                    break;
                };
                running.push(self.receive(span, None));
            }
            match running.next().await {
                None => {
                    return match deferred {
                        Some((err, delay)) => Err(Failure::Retry(err, delay)),
                        None => Ok(()),
                    }
                }
                // Let other requests already in flight commit their proofs.
                // Corrupt or truncated spans alone will be rescheduled.
                Some(Err(Failure::Retry(reason, delay))) => {
                    let inherited = deferred.take().and_then(|(_, d)| d);
                    deferred = Some((reason, delay.max(inherited)));
                }
                Some(result) => {
                    let (bytes, elapsed) = result?;
                    planner.measured(bytes, elapsed);
                }
            }
        }
    }
}
impl Engine {
    /// All retries for a source are contained in this job. Alternate sources
    /// are only eligible with an explicit trusted SHA-256 and never receive
    /// credentials or validators belonging to another URL.
    pub(crate) async fn transfer(&self, original: &Record, login: Option<Credentials>) -> Msg<()> {
        let id = &original.job.id;
        let attempts = {
            let live = self.lock();
            ensure_active(&live, id)?;
            live.data.folder(Some(&original.job.download_dir))?;
            live.data.settings["retryCount"]
                .as_u64()
                .unwrap_or(3)
                .min(8) as u32
        };
        let mut urls = vec![original.job.url.as_str()];
        if !original.job.mirrors.is_empty() {
            if original.job.expected_sha256.is_none() {
                return Err("Mirrors require a trusted SHA-256".into());
            }
            urls.extend(original.job.mirrors.iter().map(String::as_str));
        }
        if let Some(current) = urls
            .iter()
            .position(|url| fingerprint(url.as_bytes()) == original.ledger.source)
        {
            urls.swap(0, current);
        }
        let mut last = "No download source".to_owned();
        for (index, url) in urls.into_iter().enumerate() {
            let source = Source {
                engine: self,
                url,
                login: if url == original.job.url {
                    login.as_ref()
                } else {
                    None
                },
            };
            let slots = self.lock().data.connections_for(url).clamp(1, 16);
            let mut single = false;
            let mut fallback = None;
            let mut retry = 0;
            if index > 0 {
                self.retrying(id)?;
            }
            loop {
                let rec = {
                    let live = self.lock();
                    ensure_active(&live, id)?;
                    live.data.by_id(id)?.clone()
                };
                let error = match self
                    .attempt(&source, &rec, slots, single, retry, fallback.take())
                    .await
                {
                    Ok(()) => return Ok(()),
                    Err(e) => e,
                };
                let mut delay = None;
                match error {
                    Failure::Local(e) => return Err(e),
                    Failure::Source(e) => {
                        last = e;
                        break;
                    }
                    Failure::Fresh if !single => {
                        single = true;
                        self.retrying(id)?;
                        continue;
                    }
                    Failure::Whole(response) => {
                        single = true;
                        fallback = Some(*response);
                        self.retrying(id)?;
                        continue;
                    }
                    Failure::Fresh => {
                        last = "Server did not supply a consistent complete response".into();
                        break;
                    }
                    Failure::Retry(e, wait) => {
                        last = e;
                        delay = wait;
                    }
                    Failure::Mismatch(e) => {
                        last = e;
                        // Partial content from a failed end-to-end comparison
                        // can never be offered as a complete object on resume.
                        self.invalidate(id)?;
                        if !original.job.mirrors.is_empty() {
                            break;
                        }
                        single = true;
                    }
                }
                if retry >= attempts {
                    break;
                }
                self.retrying(id)?;
                let exponential = Duration::from_millis(180_u64 << retry.min(5));
                let jitter = Duration::from_millis(
                    (original.job.created_at.wrapping_add(u64::from(retry) * 37)) % 83,
                );
                tokio::time::sleep(delay.unwrap_or_default().max(exponential + jitter)).await;
                retry += 1;
            }
        }
        Err(last)
    }

    fn retrying(&self, id: &str) -> Msg<()> {
        let mut live = self.lock();
        ensure_active(&live, id)?;
        let rec = live.data.by_id_mut(id)?;
        rec.job.status("connecting");
        rec.job.retries = rec.job.retries.saturating_add(1);
        Ok(())
    }
    fn invalidate(&self, id: &str) -> Msg<()> {
        let mut live = self.lock();
        ensure_active(&live, id)?;
        let rec = live.data.by_id_mut(id)?;
        rec.ledger = Ledger::default();
        rec.validator = None;
        rec.job.resumable = false;
        rec.job.downloaded = 0;
        files::state_write(&self.0.dir, &live.data)
    }

    async fn attempt(
        &self,
        source: &Source<'_>,
        record: &Record,
        slots: usize,
        single: bool,
        retry: u32,
        fallback: Option<Response>,
    ) -> Result<()> {
        let id = &record.job.id;
        let identity = fingerprint(source.url.as_bytes());
        let same_source = record.ledger.source == identity && !record.ledger.effective.is_empty();
        let has_temp = record.temp_created
            && fs::symlink_metadata(record.temp_path()).is_ok_and(|m| m.is_file());
        // Do not use a sparse file's physical length as a resume offset.
        if !single
            && same_source
            && has_temp
            && record.job.resumable
            && record.validator.is_some()
            && record.job.size.is_some()
        {
            let total = record.job.size.unwrap_or_default();
            let mut ledger = record.ledger.clone();
            ledger.publishing = None;
            let mut file = open_output(record, true)?;
            let result = tokio::task::block_in_place(|| {
                self.verify_disk(
                    id,
                    &mut file,
                    &mut ledger,
                    total,
                    record.job.expected_sha256.as_deref(),
                )
            })?;
            if result.is_some() || !ledger.pieces.is_empty() {
                let plan = Planner::new(ledger.gaps(total), total, slots, retry);
                let session = Session {
                    source,
                    id,
                    output: Output::new(file, ledger.count(), self, id, Some(total)),
                    mirrors: None,
                    total: Some(total),
                    effective: ledger.effective.clone(),
                    tag: record.validator.clone(),
                };
                self.begin(&session, ledger, true)?;
                session.stream(plan, None).await?;
                let result = self.finalize(record, session.output.take()?).await;
                // Old confirmed ranges can include completed mirror spans.
                if matches!(result, Err(Failure::Mismatch(_)))
                    && source.url == record.job.url
                    && !record.job.mirrors.is_empty()
                {
                    self.invalidate(id)?;
                    return Err(Failure::Fresh);
                }
                return result;
            }
        }

        // Probe with a small initial GET rather than launching several blind
        // downloads. A 200 response is the complete stream, not a range.
        let probe = !single && slots > 1;
        let response = match fallback {
            Some(response) => response,
            None => source.fetch(probe.then_some(PROBE), None).await?,
        };
        let tag = validator(response.headers());
        let partial = response.status() == StatusCode::PARTIAL_CONTENT;
        let total = if partial {
            if !probe {
                return Err(Failure::Fresh);
            }
            Some(partial_total(&response, PROBE, None)?)
        } else {
            response.content_length()
        };
        let extent = total.unwrap_or(u64::MAX);
        let end = if partial {
            PROBE.end.min(extent)
        } else {
            extent
        };
        let safely_ranged = tag.is_some()
            && total.is_some()
            && (partial || http::advertises_ranges(response.headers()));
        if end < extent && !safely_ranged {
            return Err(Failure::Fresh);
        }
        let first = Span { start: 0, end };
        let mut holes = VecDeque::new();
        if end < extent {
            holes.push_back(Span {
                start: end,
                end: extent,
            });
        }
        let effective = fingerprint(response.url().as_str().as_bytes());
        let ledger = Ledger {
            source: identity,
            effective: effective.clone(),
            ..Default::default()
        };
        // Validate provided digests before discarding any old partial.
        let _ = digest(response.headers(), "content-digest")?;
        if let Some(value) = digest(response.headers(), "repr-digest")? {
            if record
                .job
                .expected_sha256
                .as_ref()
                .is_some_and(|expected| expected != &value)
            {
                return Err(Failure::Source(
                    "The source does not match the expected SHA-256".into(),
                ));
            }
        }
        let file = {
            let mut live = self.lock();
            ensure_active(&live, id)?;
            let file = open_output(record, false)?;
            live.owned.insert(id.clone());
            live.data.by_id_mut(id)?.temp_created = true;
            file
        };
        let session = Session {
            source,
            id,
            output: Output::new(file, 0, self, id, total),
            mirrors: Mirrors::new(source, record, extent, slots, retry),
            total,
            effective,
            tag,
        };
        self.begin(&session, ledger, safely_ranged)?;
        let plan = Planner::new(holes, extent, slots, retry);
        session.stream(plan, Some((first, response))).await?;
        let result = self.finalize(record, session.output.take()?).await;
        if matches!(result, Err(Failure::Mismatch(_)))
            && session.mirrors.as_ref().is_some_and(Mirrors::used)
        {
            // A dishonest mirror cannot poison a good primary. Publish
            // nothing from this set, then isolate the primary in a full GET.
            self.invalidate(id)?;
            return Err(Failure::Fresh);
        }
        result
    }

    fn begin(&self, session: &Session<'_>, ledger: Ledger, resumable: bool) -> Msg<()> {
        let mut live = self.lock();
        ensure_active(&live, session.id)?;
        let rec = live.data.by_id_mut(session.id)?;
        rec.temp_created = true;
        rec.validator = session.tag.clone();
        rec.job.status("downloading");
        rec.job.resumable = resumable;
        rec.job.size = session.total;
        rec.job.downloaded = ledger.count();
        rec.job.sha256 = None;
        rec.ledger = ledger;
        files::state_write(&self.0.dir, &live.data)
    }

    async fn finalize(&self, record: &Record, mut file: File) -> Result<()> {
        let id = &record.job.id;
        tokio::task::block_in_place(|| file.sync_all()).map_err(io)?;
        let (total, mut ledger) = {
            let live = self.lock();
            ensure_active(&live, id)?;
            let rec = live.data.by_id(id)?;
            (
                rec.job.size.unwrap_or(rec.job.downloaded),
                rec.ledger.clone(),
            )
        };
        let actual = tokio::task::block_in_place(|| {
            self.verify_disk(
                id,
                &mut file,
                &mut ledger,
                total,
                record.job.expected_sha256.as_deref(),
            )
        })?;
        let Some(actual) = actual else {
            let mut live = self.lock();
            ensure_active(&live, id)?;
            let rec = live.data.by_id_mut(id)?;
            rec.job.downloaded = ledger.count();
            rec.ledger = ledger;
            return Err(Failure::Retry(
                "Stored segment failed verification; retrying the missing range".into(),
                None,
            ));
        };
        if [
            record.job.expected_sha256.as_ref(),
            ledger.representation.as_ref(),
        ]
        .into_iter()
        .flatten()
        .any(|expected| expected != &actual)
        {
            return Err(Failure::Mismatch(
                "SHA-256 mismatch: file not published".into(),
            ));
        }
        drop(file);
        let path = record.temp_path();
        files::mark_web(&path)?;
        let mut live = self.lock();
        ensure_active(&live, id)?;
        let dir = Path::new(&record.job.download_dir);
        let name = files::unique_name(dir, &record.job.name, &live.data, Some(id))?;
        let dest = dir.join(&name);
        // A write-ahead intent allows a restart after the move but before
        // the history commit. Recovery also rehashes the destination.
        let rec = live.data.by_id_mut(id)?;
        rec.job.name = name;
        rec.job.path = dest.to_string_lossy().into_owned();
        rec.job.size = Some(total);
        rec.ledger.publishing = Some(actual.clone());
        files::state_write(&self.0.dir, &live.data)?;
        files::publish(&path, &dest).map_err(io)?;
        let rec = live.data.by_id_mut(id)?;
        rec.job.status("completed");
        rec.job.downloaded = total;
        rec.job.sha256 = Some(actual);
        rec.active_intent = false;
        rec.temp_created = false;
        rec.validator = None;
        rec.ledger = Ledger::default();
        files::state_write(&self.0.dir, &live.data)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn adaptive_windows_and_tail_are_disjoint() {
        let mut p = Planner::new(
            [Span {
                start: 0,
                end: 32 * MIB,
            }]
            .into(),
            32 * MIB,
            4,
            0,
        );
        let initial = p.width;
        p.measured(2 * MIB, Duration::from_millis(10));
        assert!(p.width > initial);
        let fast = p.width;
        p.measured(1024, Duration::from_secs(4));
        assert!(p.width < fast);
        let mut at = 0;
        while let Some(span) = p.take() {
            assert_eq!(span.start, at);
            assert!(span.end > at);
            at = span.end;
        }
        assert_eq!(at, 32 * MIB);
    }
}
