//! Durable ranges use half-open offsets. A high sparse-file length is never
//! mistaken for progress. Hash prefixes are based on received bytes, not on
//! whatever happens to be in the temporary file during recovery.
use super::{ensure_active, io, Engine, Failure, Msg, Record, Result, Span};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, VecDeque},
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Seek, SeekFrom},
};

pub(super) fn hex(bytes: &[u8]) -> String {
    const NUM: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(NUM[usize::from(byte >> 4)] as char);
        out.push(NUM[usize::from(byte & 15)] as char);
    }
    out
}

pub(super) fn fingerprint(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Piece {
    pub len: u64,
    pub hash: String,
    // Complete a Content-Digest response before trusting the entire span.
    // Plain Content-Length frames can keep their received prefix; chunked
    // messages with no fixed framing must wait for a confirmed end-of-body.
    pub valid: bool,
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Ledger {
    pub(super) source: String,
    pub(super) effective: String,
    pub(super) representation: Option<String>,
    pub(super) pieces: BTreeMap<u64, Piece>,
    pub(crate) publishing: Option<String>,
}

impl Ledger {
    pub(super) fn count(&self) -> u64 {
        self.pieces.values().map(|p| p.len).sum()
    }
    /// Only checked byte intervals are eligible. Duplicate and overlapping
    /// entries or entries beyond the advertised object are never accepted.
    pub(crate) fn recover(&mut self, length: u64, total: Option<u64>) -> u64 {
        let mut cursor = 0;
        let maximum = total.unwrap_or(length).min(length);
        self.pieces.retain(|&start, p| {
            let Some(end) = start.checked_add(p.len) else {
                return false;
            };
            if !p.valid
                || p.len == 0
                || start < cursor
                || end > maximum
                || p.hash.len() != 64
                || !p.hash.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return false;
            }
            cursor = end;
            true
        });
        self.count()
    }
    pub(super) fn gaps(&self, total: u64) -> VecDeque<Span> {
        let mut result = VecDeque::new();
        let mut cursor = 0;
        for (&start, piece) in &self.pieces {
            if start > cursor {
                result.push_back(Span {
                    start: cursor,
                    end: start,
                });
            }
            cursor = start + piece.len;
        }
        if cursor < total {
            result.push_back(Span {
                start: cursor,
                end: total,
            });
        }
        result
    }
    /// Only a final name chosen by the engine and committed *before* the
    /// atomic move may be recovered. A stale or replaced file must never be
    /// treated as our own completed download.
    pub(crate) fn published(&self, record: &Record) -> bool {
        let Some(expected) = self.publishing.as_deref() else {
            return false;
        };
        let Ok(m) = fs::symlink_metadata(&record.job.path) else {
            return false;
        };
        if !m.is_file() || Some(m.len()) != record.job.size {
            return false;
        }
        let Ok(mut file) = File::open(&record.job.path) else {
            return false;
        };
        let mut hash = Sha256::new();
        let mut buf = vec![0; 128 * 1024];
        loop {
            match file.read(&mut buf) {
                Ok(0) => return hex(&hash.finalize()) == expected,
                Ok(n) => hash.update(&buf[..n]),
                Err(_) => return false,
            }
        }
    }
}

pub(super) fn open_output(record: &Record, resume: bool) -> Msg<File> {
    let path = record.temp_path();
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // No other writer/deleter while this handle owns the partial file.
        options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
    }
    if resume {
        let md = fs::symlink_metadata(&path).map_err(io)?;
        if !md.is_file() {
            return Err("Partial download is not a regular file".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if md.nlink() != 1 {
                return Err("Partial file has additional links".into());
            }
        }
        let f = options.open(path).map_err(io)?;
        if md.len() != f.metadata().map_err(io)?.len() {
            return Err("Partial changed during recovery".into());
        }
        Ok(f)
    } else {
        if record.temp_created {
            if let Err(e) = fs::remove_file(&path) {
                if e.kind() != ErrorKind::NotFound {
                    return Err(io(e));
                }
            }
        }
        options.create_new(true).open(path).map_err(io)
    }
}

impl Engine {
    /// Re-read complete bytes from disk; never infer success from progress or
    /// sparse-file length. A matching trusted whole-file hash proves all
    /// intervals in a single pass. If it differs, walk the interval proofs
    /// to distinguish local damage (repair just the gap) from a bad source.
    pub(super) fn verify_disk(
        &self,
        id: &str,
        file: &mut File,
        ledger: &mut Ledger,
        total: u64,
        expected: Option<&str>,
    ) -> Result<Option<String>> {
        let len = file.metadata().map_err(io)?.len();
        if len > total {
            return Err(Failure::Fresh);
        }
        let complete = ledger.recover(len, Some(total)) == total && len == total;
        let mut buf = vec![0; 256 * 1024];
        let mut actual = None;
        if let (true, Some(target)) = (complete, expected.or(ledger.representation.as_deref())) {
            file.rewind().map_err(io)?;
            let mut all = Sha256::new();
            let mut left = total;
            while left > 0 {
                ensure_active(&self.lock(), id)?;
                let n = left.min(buf.len() as u64) as usize;
                file.read_exact(&mut buf[..n]).map_err(io)?;
                all.update(&buf[..n]);
                left -= n as u64;
            }
            let observed = hex(&all.finalize());
            if observed == target {
                return Ok(Some(observed));
            }
            actual = Some(observed);
        }
        let mut bad = Vec::new();
        let mut all = (complete && actual.is_none()).then(Sha256::new);
        for (&start, piece) in &ledger.pieces {
            file.seek(SeekFrom::Start(start)).map_err(io)?;
            let mut part = Sha256::new();
            let mut left = piece.len;
            while left > 0 {
                ensure_active(&self.lock(), id)?;
                let wanted = left.min(buf.len() as u64) as usize;
                file.read_exact(&mut buf[..wanted]).map_err(io)?;
                part.update(&buf[..wanted]);
                if let Some(hasher) = &mut all {
                    hasher.update(&buf[..wanted]);
                }
                left -= wanted as u64;
            }
            if hex(&part.finalize()) != piece.hash {
                bad.push(start);
            }
        }
        if !bad.is_empty() {
            for key in bad {
                ledger.pieces.remove(&key);
            }
            return Ok(None);
        }
        Ok(actual.or_else(|| all.map(|hash| hex(&hash.finalize()))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sparse_file_length_is_not_downloaded_progress() {
        let mut l = Ledger::default();
        for (start, len, valid) in [
            (5, 1, true),
            (8, 2, true),
            (99, 20, false),
            (29, 4, true),
            (30, 6, true),
            (u64::MAX, 2, true),
        ] {
            l.pieces.insert(
                start,
                Piece {
                    len,
                    hash: "a".repeat(64),
                    valid,
                },
            );
        }
        assert_eq!(l.recover(120, Some(120)), 7);
        let mut gaps = l.gaps(120);
        assert_eq!(gaps.len(), 4);
        assert_eq!(gaps.pop_front(), Some(Span { start: 0, end: 5 }));
        assert_eq!(
            gaps.pop_back(),
            Some(Span {
                start: 33,
                end: 120
            })
        );
    }
}
