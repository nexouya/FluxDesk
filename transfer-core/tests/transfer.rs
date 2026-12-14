//! Black-box tests for FluxDesk's HTTP transfer engine. Tests stay on loopback.
use flux_transfer::{AddRequest, Engine};
use std::{
    fs,
    io::{Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const BODY_SIZE: usize = 1024 * 1024;
const BLOCK: usize = 16 * 1024;
const ETAG: &str = "\"fluxdesk-test-v1\"";
static NEXT: AtomicUsize = AtomicUsize::new(0);

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let tick = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!(
            "flux-test-{}-{tick}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&p).unwrap();
        Self(p)
    }
    fn state(&self) -> PathBuf {
        self.0.join("state")
    }
    fn downloads(&self) -> PathBuf {
        self.0.join("downloads")
    }
    fn engine(&self) -> Engine {
        Engine::open(self.state(), self.downloads()).expect("open engine")
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone, Copy)]
enum Mode {
    Range,
    IgnoreRange,
    Missing,
}
struct Server {
    url: String,
    range_requests: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Server {
    fn new(mode: Mode) -> Self {
        let socket = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        socket.set_nonblocking(true).unwrap();
        let url = format!("http://{}/file.bin", socket.local_addr().unwrap());
        let range_requests = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let (range_count, should_stop) = (range_requests.clone(), stop.clone());
        let worker = thread::spawn(move || {
            while !should_stop.load(Ordering::Acquire) {
                match socket.accept() {
                    Ok((stream, _)) => {
                        let count = range_count.clone();
                        thread::spawn(move || serve(stream, mode, &count));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5))
                    }
                    Err(e) => panic!("loopback fixture accept: {e}"),
                }
            }
        });
        Self {
            url,
            range_requests,
            stop,
            worker: Some(worker),
        }
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn serve(mut stream: TcpStream, mode: Mode, count: &AtomicUsize) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let mut req = Vec::new();
    let mut buf = [0; 2048];
    while req.len() < 16 * 1024 && !req.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => return,
            Ok(n) => req.extend_from_slice(&buf[..n]),
        }
    }
    let text = String::from_utf8_lossy(&req);
    let head = text.starts_with("HEAD ");
    let header = |key: &str| {
        text.lines().skip(1).find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case(key).then_some(value.trim())
        })
    };
    let range = header("Range")
        .and_then(|v| v.strip_prefix("bytes="))
        .and_then(|v| v.split_once('-'))
        .and_then(|(a, b)| {
            Some((
                a.parse::<usize>().ok()?,
                b.parse::<usize>().unwrap_or(BODY_SIZE - 1),
            ))
        });
    if matches!(mode, Mode::Missing) {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
    }
    if range.is_some_and(|(start, _)| start > 0) && !head {
        count.fetch_add(1, Ordering::Release);
    }
    let accepted = matches!(mode, Mode::Range) && header("If-Range").unwrap_or(ETAG) == ETAG;
    let requested = if accepted { range } else { None };
    let (start, end) = requested.unwrap_or((0, BODY_SIZE - 1));
    if start >= BODY_SIZE || end < start {
        let _ = write!(stream,"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{BODY_SIZE}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
    }
    let end = end.min(BODY_SIZE - 1);
    let status = if requested.is_some() {
        "206 Partial Content"
    } else {
        "200 OK"
    };
    let len = end - start + 1;
    let mut response = format!("HTTP/1.1 {status}\r\nContent-Length: {len}\r\nConnection: close\r\nContent-Type: application/octet-stream\r\nAccept-Ranges: bytes\r\nETag: {ETAG}\r\n");
    if requested.is_some() {
        response += &format!("Content-Range: bytes {start}-{end}/{BODY_SIZE}\r\n");
    }
    response += "\r\n";
    if stream.write_all(response.as_bytes()).is_err() || head {
        return;
    }
    let mut chunk = [0u8; BLOCK];
    let mut at = start;
    while at <= end {
        let n = BLOCK.min(end - at + 1);
        for (i, b) in chunk[..n].iter_mut().enumerate() {
            *b = byte_at(at + i);
        }
        if stream.write_all(&chunk[..n]).is_err() {
            return;
        }
        at += n;
        thread::sleep(Duration::from_millis(22));
    }
    let _ = stream.shutdown(Shutdown::Write);
}
fn byte_at(i: usize) -> u8 {
    ((i ^ (i >> 11)) % 251) as u8
}

fn add(engine: &Engine, server: &Server, file: &str) -> String {
    let r: AddRequest = serde_json::from_value(serde_json::json!({
        "url": server.url, "name": file, "start": true, "category": "other",
    }))
    .unwrap();
    engine.add(r).expect("add test transfer").id
}

fn wait<F>(mut condition: F, purpose: &str)
where
    F: FnMut() -> bool,
{
    let until = Instant::now() + Duration::from_secs(18);
    while Instant::now() < until {
        if condition() {
            return;
        }
        thread::sleep(Duration::from_millis(13));
    }
    panic!("deadline while waiting for {purpose}");
}

fn snapshot(engine: &Engine, id: &str) -> (String, u64, PathBuf) {
    engine
        .jobs()
        .into_iter()
        .find(|j| j.id == id)
        .map(|j| (j.status.to_lowercase(), j.downloaded, PathBuf::from(j.path)))
        .expect("test job not found")
}
fn is_complete(s: &str) -> bool {
    matches!(s, "completed" | "complete" | "finished")
}
fn is_paused(s: &str) -> bool {
    matches!(s, "paused" | "stopped")
}
fn verify_body(p: &Path) {
    let bytes = fs::read(p).unwrap_or_else(|e| panic!("read {}: {e}", p.display()));
    assert_eq!(bytes.len(), BODY_SIZE, "exact file length");
    assert!(
        bytes.iter().enumerate().all(|(at, &b)| b == byte_at(at)),
        "file content mismatch"
    );
}
fn pause(engine: &Engine, id: &str) {
    wait(
        || {
            let (_, size, _) = snapshot(engine, id);
            size > 2 * BLOCK as u64 && size < (BODY_SIZE / 2) as u64
        },
        "nonempty partial file",
    );
    engine.action(id, "pause").expect("request pause");
    wait(|| is_paused(&snapshot(engine, id).0), "paused state");
    assert!(snapshot(engine, id).1 < BODY_SIZE as u64);
}
fn complete(engine: &Engine, id: &str) -> PathBuf {
    wait(|| is_complete(&snapshot(engine, id).0), "completed state");
    let (_, n, p) = snapshot(engine, id);
    assert_eq!(n, BODY_SIZE as u64);
    verify_body(&p);
    p
}

#[test]
fn range_resume_persists_and_never_corrupts() {
    let state = Scratch::new();
    let server = Server::new(Mode::Range);
    let engine = state.engine();
    let id = add(&engine, &server, "example.bin");
    pause(&engine, &id);
    drop(engine);
    let mut reopened = None;
    wait(
        || {
            reopened = Engine::open(state.state(), state.downloads()).ok();
            reopened.is_some()
        },
        "the paused worker to release the instance lock",
    );
    let reopened = reopened.unwrap();
    assert!(
        is_paused(&snapshot(&reopened, &id).0),
        "partial transfer restored from disk"
    );
    reopened.action(&id, "resume").expect("resume restored job");
    complete(&reopened, &id);
    assert!(
        server.range_requests.load(Ordering::Acquire) > 0,
        "resumed via HTTP Range"
    );
}

#[test]
fn ignored_range_restarts_without_appending() {
    let state = Scratch::new();
    let server = Server::new(Mode::IgnoreRange);
    let engine = state.engine();
    let id = add(&engine, &server, "ignored-range.bin");
    pause(&engine, &id);
    engine
        .action(&id, "resume")
        .expect("resume with HTTP server that ignores range");
    complete(&engine, &id);
    assert!(
        server.range_requests.load(Ordering::Acquire) > 0,
        "fixture must ignore a real resume request"
    );
}

#[test]
fn a_name_collision_does_not_overwrite_an_existing_file() {
    let state = Scratch::new();
    fs::create_dir_all(state.downloads()).unwrap();
    let occupied = state.downloads().join("collision.bin");
    fs::write(&occupied, b"keep existing data").unwrap();
    let server = Server::new(Mode::Range);
    let engine = state.engine();
    let id = add(&engine, &server, "collision.bin");
    let p = complete(&engine, &id);
    assert_ne!(p, occupied);
    assert_eq!(fs::read(&occupied).unwrap(), b"keep existing data");
}

#[test]
fn missing_resource_never_looks_completed() {
    let state = Scratch::new();
    let server = Server::new(Mode::Missing);
    let engine = state.engine();
    let id = add(&engine, &server, "missing.bin");
    wait(
        || matches!(snapshot(&engine, &id).0.as_str(), "failed" | "error"),
        "HTTP failure in public status",
    );
    assert!(!state.downloads().join("missing.bin").exists());
}
