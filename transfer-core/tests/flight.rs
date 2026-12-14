//! Real HTTP on ephemeral loopback ports; no external networks, downloads or test accounts.
//! Unlike the UI fixture, this compares every byte of a non-repeating, odd-sized body.
use flux_transfer::{AddRequest, Engine, Job};
use serde_json::json;
use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{self, Command},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
        Arc, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

const LENGTH: usize = 4 * 1024 * 1024 + 137;
const STEP: usize = 64 * 1024;
const TAG: &str = "\"flight-1\"";
// Calculated independently using Python hashlib for the exact fixture bytes below.
const SHA: &str = "9eea9801c97571704b4ca41ff830088a13655f0a8468a773d1d237bff440bc3e";

fn reference() -> &'static [u8] {
    static BODY: OnceLock<Vec<u8>> = OnceLock::new();
    BODY.get_or_init(|| {
        (0..LENGTH)
            .map(|i| ((i ^ (i >> 11) ^ ((i >> 17) * 11)) % 251) as u8)
            .collect()
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Healthy,
    RateLimitedFixture,
    CutOnce,
    WrongRange,
}

#[derive(Default)]
struct Stats {
    live_ranges: AtomicUsize,
    peak_ranges: AtomicUsize,
    fault: AtomicBool,
    delivered: AtomicUsize,
    ranged_gets: AtomicUsize,
    nonzero_gets: AtomicUsize,
    connections: AtomicUsize,
}

struct Active(Arc<Stats>);
impl Drop for Active {
    fn drop(&mut self) {
        self.0.live_ranges.fetch_sub(1, SeqCst);
    }
}

struct Fixture {
    url: String,
    stats: Arc<Stats>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Fixture {
    fn new(mode: Mode, delay_ms: u64) -> Self {
        reference();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/asset.bin", listener.local_addr().unwrap());
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stats = Arc::new(Stats::default());
        let (halt, shared) = (stop.clone(), stats.clone());
        let worker = thread::spawn(move || {
            while !halt.load(SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        shared.connections.fetch_add(1, SeqCst);
                        let st = shared.clone();
                        thread::spawn(move || {
                            // A pause, an invalid reply, or a simulated crash can close the socket.
                            let _ = serve(stream, st, mode, Duration::from_millis(delay_ms));
                        });
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(1));
                    }
                    Err(e) => panic!("fixture accept: {e}"),
                }
            }
        });
        Self {
            url,
            stats,
            stop,
            worker: Some(worker),
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.stop.store(true, SeqCst);
        self.worker.take().unwrap().join().unwrap();
    }
}

fn serve(stream: TcpStream, stats: Arc<Stats>, mode: Mode, delay: Duration) -> std::io::Result<()> {
    // A throttled client can leave a response or a pooled connection idle for
    // several scheduler ticks, especially on a busy Windows CI runner.
    stream.set_read_timeout(Some(Duration::from_secs(15)))?;
    stream.set_write_timeout(Some(Duration::from_secs(15)))?;
    stream.set_nodelay(true)?;
    let mut reader = BufReader::new(stream);
    loop {
        let mut first = String::new();
        if reader.read_line(&mut first)? == 0 {
            return Ok(());
        }
        let head = first.starts_with("HEAD ");
        let mut range = None;
        let mut validator = None;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line)? == 0 {
                return Ok(());
            }
            if line == "\r\n" {
                break;
            }
            if let Some((key, value)) = line.trim().split_once(':') {
                if key.eq_ignore_ascii_case("range") {
                    range = value
                        .trim()
                        .strip_prefix("bytes=")
                        .and_then(|s| s.split_once('-'))
                        .and_then(|(a, b)| {
                            Some((
                                a.parse::<usize>().ok()?,
                                b.parse::<usize>().unwrap_or(LENGTH - 1),
                            ))
                        });
                }
                if key.eq_ignore_ascii_case("if-range") {
                    validator = Some(value.trim().to_string());
                }
            }
        }
        let stream = reader.get_mut();
        if validator.as_ref().is_some_and(|v| v != TAG) {
            range = None;
        }
        let (start, end) = range.unwrap_or((0, LENGTH - 1));
        let end = end.min(LENGTH - 1);
        if start > end {
            write!(stream, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{LENGTH}\r\nContent-Length: 0\r\n\r\n")?;
            continue;
        }
        let n = end + 1 - start;
        let is_data_range = range.is_some() && !head && n > 1;
        let _active = if is_data_range {
            stats.ranged_gets.fetch_add(1, SeqCst);
            if start > 0 {
                stats.nonzero_gets.fetch_add(1, SeqCst);
            }
            let now = stats.live_ranges.fetch_add(1, SeqCst) + 1;
            stats.peak_ranges.fetch_max(now, SeqCst);
            Some(Active(stats.clone()))
        } else {
            None
        };
        let wrong = mode == Mode::WrongRange && start != 0 && is_data_range;
        if wrong {
            stats.fault.store(true, SeqCst);
        }
        let content_range = if range.is_some() {
            let a = if wrong { start - 1 } else { start };
            let b = if wrong { end - 1 } else { end };
            format!("206 Partial Content\r\nContent-Range: bytes {a}-{b}/{LENGTH}\r\n")
        } else {
            "200 OK\r\n".into()
        };
        // Use a separate, non-pooled fixture mode for the aggregate rate
        // check. HTTP connection reuse is covered by the other fixture modes.
        let close = mode == Mode::RateLimitedFixture;
        let connection = if close { "close" } else { "keep-alive" };
        write!(stream,"HTTP/1.1 {content_range}ETag: {TAG}\r\nContent-Type: application/octet-stream\r\nAccept-Ranges: bytes\r\nContent-Length: {n}\r\nConnection: {connection}\r\n\r\n")?;
        if head {
            if close {
                return Ok(());
            }
            continue;
        }
        let cut = mode == Mode::CutOnce && start > 0 && n > STEP && !stats.fault.swap(true, SeqCst);
        let from = if wrong { start - 1 } else { start };
        for chunk in reference()[from..from + n].chunks(STEP) {
            if !delay.is_zero() {
                thread::sleep(delay);
            }
            stream.write_all(chunk)?;
            stats.delivered.fetch_add(chunk.len(), SeqCst);
            if cut {
                return Ok(());
            }
        }
        if close {
            return Ok(());
        }
    }
}

fn open(path: &Path) -> Engine {
    Engine::open(path.join("state"), path.join("files")).expect("open transfer engine")
}
fn start(e: &Engine, url: &str, name: &str, limit: u64) -> Job {
    let r: AddRequest = serde_json::from_value(json!({
        "url":url, "name":name, "start":true, "expectedSha256":SHA, "speedLimitKB":limit
    }))
    .unwrap();
    e.add(r).unwrap()
}
fn current(e: &Engine, id: &str) -> Job {
    e.jobs().into_iter().find(|j| j.id == id).unwrap()
}
fn wait(e: &Engine, id: &str, until: impl Fn(&Job) -> bool) -> Job {
    let stop = Instant::now() + Duration::from_secs(30);
    loop {
        let j = current(e, id);
        if until(&j) {
            return j;
        }
        assert!(
            j.status != "error" && j.status != "completed" && Instant::now() < stop,
            "unexpected state or timeout: {j:?}"
        );
        thread::sleep(Duration::from_millis(3));
    }
}
fn complete(e: &Engine, id: &str) -> Job {
    let j = wait(e, id, |j| j.status == "completed");
    assert_eq!(j.size, Some(LENGTH as u64));
    assert_eq!(j.downloaded, LENGTH as u64);
    assert_eq!(serde_json::to_value(&j).unwrap()["sha256"], SHA);
    let actual = fs::read(&j.path).unwrap();
    assert!(actual == reference(), "published bytes differ from fixture");
    j
}

#[test]
fn observed_parallel_requests_and_odd_tail_still_publish_exactly_once() {
    let f = Fixture::new(Mode::Healthy, 12);
    let scratch = TempDir::new().unwrap();
    let e = open(scratch.path());
    e.save_settings(json!({"connections":4, "retryCount":2}))
        .unwrap();
    let t = Instant::now();
    let j = start(&e, &f.url, "جدید.bin", 0);
    wait(&e, &j.id, |v| v.downloaded > 0);
    let first = Path::new(&j.path);
    assert!(
        !first.exists(),
        "partial bytes already visible at final name"
    );
    // Another program has claimed the target after the transfer started.
    fs::write(first, b"keep this").unwrap();
    let done = complete(&e, &j.id);
    let ms = t.elapsed().as_millis();
    assert_ne!(j.path, done.path);
    assert_eq!(fs::read(first).unwrap(), b"keep this");
    assert_eq!(fs::read_dir(first.parent().unwrap()).unwrap().count(), 2);
    let peak = f.stats.peak_ranges.load(SeqCst);
    let ranges = f.stats.ranged_gets.load(SeqCst);
    let sockets = f.stats.connections.load(SeqCst);
    assert!(peak >= 2, "never observed simultaneous byte ranges");
    assert!(ranges >= 3, "insufficient ranges observed");
    assert_eq!(
        f.stats.delivered.load(SeqCst),
        LENGTH,
        "unnecessary duplicate bytes"
    );
    println!(
        "FLIGHT_METRICS {}",
        json!({"size":LENGTH,"ranges":ranges,"sockets":sockets,"peak":peak,"millis":ms})
    );
}

#[test]
fn aborted_subprocess_recovers_from_checkpoint() {
    // Re-enter only this test in the child. process::exit deliberately skips Rust destructors.
    if let Some(root) = env::var_os("FLUXDESK_TEST_CRASH_ROOT") {
        let root = PathBuf::from(root);
        assert!(root.is_dir() && root.join("launch-token").is_file());
        let url = env::var("FLUXDESK_TEST_CRASH_URL").unwrap();
        assert!(url.starts_with("http://127.0.0.1:"));
        let e = open(&root);
        e.save_settings(json!({"connections":4})).unwrap();
        let j = start(&e, &url, "recover.bin", 0);
        let j = wait(&e, &j.id, |j| j.downloaded >= (LENGTH as u64 / 2));
        assert!(j.downloaded < LENGTH as u64 && !Path::new(&j.path).exists());
        process::exit(77);
    }
    let f = Fixture::new(Mode::Healthy, 22);
    let scratch = TempDir::new().unwrap();
    fs::write(scratch.path().join("launch-token"), b"ephemeral").unwrap();
    let status = Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            "aborted_subprocess_recovers_from_checkpoint",
            "--nocapture",
        ])
        .env("FLUXDESK_TEST_CRASH_ROOT", scratch.path())
        .env("FLUXDESK_TEST_CRASH_URL", &f.url)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(77), "child did not exit mid-transfer");
    let e = open(scratch.path());
    let paused = e.jobs().pop().unwrap();
    assert_eq!(paused.status, "paused");
    assert!(
        paused.downloaded > 0 && paused.downloaded < LENGTH as u64,
        "no nonzero, durable checkpoint: {paused:?}"
    );
    assert!(!Path::new(&paused.path).exists());
    let requests_before = f.stats.nonzero_gets.load(SeqCst);
    e.action(&paused.id, "resume").unwrap();
    complete(&e, &paused.id);
    assert!(
        f.stats.nonzero_gets.load(SeqCst) > requests_before,
        "expected a nonzero range on recovery"
    );
}

#[test]
fn interrupted_range_retries_to_a_matching_hash() {
    let f = Fixture::new(Mode::CutOnce, 2);
    let scratch = TempDir::new().unwrap();
    let e = open(scratch.path());
    e.save_settings(json!({"connections":4,"retryCount":3}))
        .unwrap();
    let j = start(&e, &f.url, "retry.bin", 0);
    let done = complete(&e, &j.id);
    assert!(f.stats.fault.load(SeqCst), "fixture must cut a real range");
    assert!(
        serde_json::to_value(done).unwrap()["retries"]
            .as_u64()
            .unwrap()
            >= 1
    );
}

#[test]
fn shifted_range_never_publishes_wrong_data() {
    let f = Fixture::new(Mode::WrongRange, 2);
    let scratch = TempDir::new().unwrap();
    let e = open(scratch.path());
    e.save_settings(json!({"connections":4,"retryCount":0}))
        .unwrap();
    let j = start(&e, &f.url, "invalid.bin", 0);
    let stop = wait(&e, &j.id, |j| {
        matches!(j.status.as_str(), "error" | "completed")
    });
    assert!(f.stats.fault.load(SeqCst), "must attempt a nonzero range");
    if stop.status == "completed" {
        complete(&e, &j.id); // A full, verified fallback is safe, too.
    } else {
        assert!(!Path::new(&j.path).exists());
        assert!(stop.error.is_some());
    }
}

#[test]
fn global_limit_still_applies_with_per_file_overrides() {
    // Use independent endpoints so this test proves the cap is shared by
    // the engine, not by one server or its connection pool.
    let first = Fixture::new(Mode::RateLimitedFixture, 8);
    let second = Fixture::new(Mode::RateLimitedFixture, 8);
    let scratch = TempDir::new().unwrap();
    let e = open(scratch.path());
    e.save_settings(json!({"connections":4,"maxConcurrent":2,"speedLimitKB":4096}))
        .unwrap();
    let start_time = Instant::now();
    let a = start(&e, &first.url, "first.bin", 8192);
    let b = start(&e, &second.url, "second.bin", 0);
    complete(&e, &a.id);
    complete(&e, &b.id);
    let elapsed = start_time.elapsed();
    // 8 MiB / 4 MiB/s is 2 s; allow for an initial burst and the scheduling tick.
    assert!(
        elapsed >= Duration::from_millis(1700),
        "aggregate exceeded 4 MiB/s: {elapsed:?}"
    );
}
