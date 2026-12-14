//! Tokio's blocking file calls cannot be aborted after dispatch. Each
//! in-flight batch therefore borrows an owned file fence. Closing the fence
//! waits out any running write and rejects queued ones *before* another
//! session may resume, truncate, unlink or publish this partial.
use super::{ensure_active, files, hex, io, Engine, Failure, Piece, Result, Span, KIB, MIB};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};

pub(super) const BATCH: usize = 256 * 1024;

pub(super) struct Batch {
    pub bytes: Vec<u8>,
    pub received: u64,
    pub hash: Sha256,
}

impl Batch {
    pub fn new() -> Self {
        Self {
            bytes: Vec::with_capacity(BATCH),
            received: 0,
            hash: Sha256::new(),
        }
    }
    pub fn buffered(&self) -> u64 {
        self.received.saturating_add(self.bytes.len() as u64)
    }
}

/// Native positional writes on Unix do not advance the shared cursor.
/// On Windows one file owner serializes the short seek/write pair; all
/// hashing stays parallel and no final read can race these cursor changes.
struct Destination {
    file: File,
    #[cfg(not(unix))]
    cursor: Mutex<()>,
}

impl Destination {
    fn put(&self, bytes: &[u8], offset: u64) -> std::io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileExt;
            self.file.write_all_at(bytes, offset)
        }
        #[cfg(not(unix))]
        {
            use std::io::{Seek, SeekFrom, Write};
            let _cursor = self.cursor.lock().unwrap_or_else(|e| e.into_inner());
            let mut file = &self.file;
            file.seek(SeekFrom::Start(offset))?;
            file.write_all(bytes)
        }
    }
}

struct Writer {
    owner: RwLock<Option<Destination>>,
    meter: Mutex<Meter>,
    engine: Engine,
    id: String,
    total: Option<u64>,
}

pub(super) struct Output(Arc<Writer>);

impl Output {
    pub fn new(file: File, count: u64, engine: &Engine, id: &str, total: Option<u64>) -> Self {
        Self(Arc::new(Writer {
            owner: RwLock::new(Some(Destination {
                file,
                #[cfg(not(unix))]
                cursor: Mutex::new(()),
            })),
            meter: Mutex::new(Meter::new(count)),
            engine: engine.clone(),
            id: id.to_owned(),
            total,
        }))
    }
    pub async fn flush(&self, span: Span, batch: Batch, reusable: bool) -> Result<Batch> {
        if batch.bytes.is_empty() {
            return Ok(batch);
        }
        let writer = self.0.clone();
        tokio::task::spawn_blocking(move || writer.commit(span, batch, reusable))
            .await
            .map_err(|_| Failure::Local("Disk worker stopped unexpectedly".into()))?
    }
    fn fence(&self) -> Option<File> {
        self.0
            .owner
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .take()
            .map(|d| d.file)
    }
    pub fn take(&self) -> Result<File> {
        self.fence()
            .ok_or_else(|| Failure::Local("File already closed".into()))
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        drop(self.fence());
    }
}

impl Writer {
    fn commit(&self, span: Span, mut batch: Batch, reusable: bool) -> Result<Batch> {
        let bytes = &batch.bytes;
        let count = batch
            .received
            .checked_add(bytes.len() as u64)
            .filter(|n| *n <= span.len())
            .ok_or_else(|| Failure::Source("Server sent more bytes than requested".into()))?;
        // Hashing is safe even for a queued batch abandoned by a cancel.
        // The fence remains held for *both* disk and ledger effects.
        batch.hash.update(bytes);
        let piece = Piece {
            len: count,
            hash: hex(&batch.hash.clone().finalize()),
            valid: reusable,
        };
        let fence = self.owner.read().unwrap_or_else(|e| e.into_inner());
        let dest = fence
            .as_ref()
            .ok_or_else(|| Failure::Local("Interrupted".into()))?;
        ensure_active(&self.engine.lock(), &self.id)?;
        dest.put(bytes, span.start + batch.received).map_err(io)?;
        let mut live = self.engine.lock();
        ensure_active(&live, &self.id)?;
        let rec = live.data.by_id_mut(&self.id)?;
        rec.ledger.pieces.insert(span.start, piece);
        let job = &mut rec.job;
        job.downloaded = job
            .downloaded
            .checked_add(bytes.len() as u64)
            .filter(|n| self.total.is_none_or(|size| *n <= size))
            .ok_or_else(|| Failure::Local("Inconsistent segment accounting".into()))?;
        if let Some(segment) = job.segments.iter_mut().find(|s| s.start == span.start) {
            segment.downloaded = count;
            if self.total.is_none() {
                segment.end = count.saturating_sub(1);
            }
        }
        let mut meter = self.meter.lock().unwrap_or_else(|e| e.into_inner());
        job.updated_at = crate::model::now();
        let elapsed = meter.last.elapsed();
        if elapsed >= Duration::from_millis(150) {
            let speed = ((job.downloaded.saturating_sub(meter.count)) as f64
                / elapsed.as_secs_f64()) as u64;
            job.speed = if job.speed == 0 {
                speed
            } else {
                (job.speed.saturating_mul(2) + speed) / 3
            };
            job.eta = self
                .total
                .and_then(|size| size.saturating_sub(job.downloaded).checked_div(job.speed));
            meter.last = Instant::now();
            meter.count = job.downloaded;
        }

        // Establish an early durable proof for short transfers/crash
        // recovery, then coalesce syncs by elapsed time and object size.
        let stride = if meter.saved < 512 * KIB {
            512 * KIB
        } else if job.downloaded < 128 * MIB {
            8 * MIB
        } else {
            16 * MIB
        };
        if job.downloaded.saturating_sub(meter.saved) >= stride
            || meter.checkpoint.elapsed() >= Duration::from_secs(1)
        {
            meter.saved = job.downloaded;
            meter.checkpoint = Instant::now();
            dest.file.sync_data().map_err(io)?;
            files::state_write(&self.engine.0.dir, &live.data)?;
        }
        batch.bytes.clear();
        batch.received = count;
        Ok(batch)
    }
}

struct Meter {
    last: Instant,
    count: u64,
    checkpoint: Instant,
    saved: u64,
}
impl Meter {
    fn new(count: u64) -> Self {
        let now = Instant::now();
        Self {
            last: now,
            count,
            checkpoint: now,
            saved: count,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Seek},
        thread,
    };
    #[test]
    fn positional_writes_remain_disjoint_under_contention() {
        let mut output = Destination {
            file: tempfile::tempfile().unwrap(),
            #[cfg(not(unix))]
            cursor: Mutex::new(()),
        };
        const STEP: usize = 8191;
        const COUNT: usize = 43;
        const N: usize = 12;
        thread::scope(|scope| {
            for lane in 0..N {
                let d = &output;
                scope.spawn(move || {
                    for i in (0..COUNT).rev() {
                        let at = (i * N + lane) * STEP;
                        d.put(&[(lane + 1) as u8; STEP], at as u64).unwrap();
                    }
                });
            }
        });
        let mut bytes = Vec::new();
        output.file.rewind().unwrap();
        output.file.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes.len(), STEP * COUNT * N);
        for (i, block) in bytes.as_chunks::<STEP>().0.iter().enumerate() {
            assert!(block.iter().all(|&value| value == (i % N + 1) as u8));
        }
    }
}
