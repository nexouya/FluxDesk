//! Integrity and recovery at the public Engine boundary. Local HTTP only.
//! The fixture damages both wire data and a paused .part on purpose.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use flux_transfer::{AddRequest, Engine, Job};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

const PROBE: usize = 256 * 1024;
const SIZE: usize = PROBE * 8 + 17;
const GOOD: &[u8] = b"known publisher content";
fn data() -> &'static [u8] {
    static PAYLOAD: OnceLock<Vec<u8>> = OnceLock::new();
    PAYLOAD.get_or_init(|| {
        (0..SIZE)
            .map(|i| (i.wrapping_mul(3) ^ (i >> 12)) as u8)
            .collect()
    })
}
fn sha(data: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut s = String::new();
    for byte in Sha256::digest(data) {
        write!(s, "{byte:02x}").unwrap();
    }
    s
}
fn digest(data: &[u8]) -> String {
    STANDARD.encode(Sha256::digest(data))
}

#[derive(Default)]
struct History {
    seen: Mutex<Vec<(String, usize, usize)>>,
    if_ranges: Mutex<Vec<Option<String>>>,
    fault: AtomicBool,
    resume: AtomicBool,
    done: AtomicBool,
}

struct Server {
    base: String,
    h: Arc<History>,
    task: Option<thread::JoinHandle<()>>,
}
impl Server {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        listener.set_nonblocking(true).unwrap();
        let h = Arc::new(History::default());
        let state = h.clone();
        let task = thread::spawn(move || {
            while !state.done.load(SeqCst) {
                match listener.accept() {
                    Ok((s, _)) => {
                        let h = state.clone();
                        thread::spawn(move || {
                            let _ = serve(s, h);
                        });
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(1))
                    }
                    Err(e) => panic!("local fixture: {e}"),
                }
            }
        });
        Self {
            base,
            h,
            task: Some(task),
        }
    }
    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.h.done.store(true, SeqCst);
        self.task.take().unwrap().join().unwrap();
    }
}

fn serve(socket: TcpStream, h: Arc<History>) -> std::io::Result<()> {
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    socket.set_write_timeout(Some(Duration::from_secs(5)))?;
    let mut input = BufReader::new(socket);
    let mut first = String::new();
    input.read_line(&mut first)?;
    let Some(path) = first.split_ascii_whitespace().nth(1) else {
        return Ok(());
    };
    let mut range = None;
    let mut if_range = None;
    loop {
        let mut line = String::new();
        if input.read_line(&mut line)? == 0 || line == "\r\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("if-range") {
                if_range = Some(value.trim().to_owned());
            }
        }
        if let Some((a, b)) = line
            .to_ascii_lowercase()
            .trim()
            .strip_prefix("range: bytes=")
            .and_then(|v| v.split_once('-'))
        {
            range = Some((a.parse::<usize>().unwrap(), b.parse::<usize>().unwrap() + 1));
        }
    }
    h.if_ranges.lock().unwrap().push(if_range);
    let s = input.get_mut();
    let (start, end) = range.unwrap_or((0, SIZE));
    let end = end.min(SIZE);
    h.seen.lock().unwrap().push((path.to_owned(), start, end));
    let mut full = |body: &[u8], extra: &str| -> std::io::Result<()> {
        write!(s,"HTTP/1.1 200 OK\r\nConnection: close\r\nETag: \"same\"\r\nContent-Length: {}\r\n{extra}\r\n",body.len())?;
        s.write_all(body)
    };
    match path {
        "/bad" =>return full(b"not publisher content!!",""),
        "/good" =>return full(GOOD,""),
        "/bad-repr"=>return full(GOOD,&format!("Repr-Digest: sha-256=:{}:\r\n",digest(b"other"))),
        "/busy" if !h.fault.swap(true,SeqCst)=>return s.write_all(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 0\r\nContent-Length: 0\r\n\r\n"),
        "/busy"=>return full(GOOD,""),
        "/empty"=>return full(b"",""),
        "/chunked"=>return s.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n3\r\none\r\n3\r\ntwo\r\n0\r\n\r\n"),
        "/changed" if start!=0=>return full(GOOD,""),
        "/changed" if range.is_none()=>return s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
        "/jump"=>{
            let target=if range.is_some() && start==0 {"/old"}else{"/new"};
            return write!(s,"HTTP/1.1 302 Found\r\nLocation: {target}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
        "/new" if range.is_none()=>return full(GOOD,""),
        "/hold" if start>=4*PROBE=>{
            while !h.resume.load(SeqCst) && !h.done.load(SeqCst) {
                thread::sleep(Duration::from_millis(1));
            }
            if h.done.load(SeqCst){return Ok(());}
        }
        _=>(),
    }
    if range.is_none() {
        return full(data(), "");
    }
    let body = &data()[start..end];
    let sha = if path == "/corrupt" {
        format!("Content-Digest: sha-256=:{}:\r\n", digest(body))
    } else {
        String::new()
    };
    let tag = if path == "/mirror" { "other" } else { "same" };
    write!(s,"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{}/{SIZE}\r\nETag: \"{tag}\"\r\nAccept-Ranges: bytes\r\nConnection: close\r\nContent-Length: {}\r\n{sha}\r\n",end-1,end-start)?;
    if path == "/corrupt" && start == PROBE && !h.fault.swap(true, SeqCst) {
        let mut bad = body.to_vec();
        bad[321] ^= 0x7f;
        s.write_all(&bad)
    } else if path == "/new" {
        s.write_all(&vec![255; body.len()])
    } else {
        s.write_all(body)
    }
}

fn engine(t: &TempDir) -> Engine {
    Engine::open(t.path().join("state"), t.path().join("files")).unwrap()
}
fn add(e: &Engine, s: &Server, path: &str, expected: Option<String>, mirrors: Vec<String>) -> Job {
    e.add(AddRequest {
        url: s.url(path),
        name: Some("asset.bin".into()),
        expected_sha256: expected,
        mirrors,
        ..Default::default()
    })
    .unwrap()
}
fn wait(e: &Engine, f: impl Fn(&Job) -> bool) -> Job {
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        let j = e.jobs().pop().unwrap();
        if f(&j) {
            return j;
        }
        assert!(
            j.status != "error" && j.status != "completed" && Instant::now() < until,
            "unexpected state {j:?}"
        );
        thread::sleep(Duration::from_millis(3));
    }
}
fn complete(e: &Engine, body: &[u8]) -> Job {
    let j = wait(e, |j| j.status == "completed");
    assert!(fs::read(&j.path).unwrap() == body);
    assert_eq!(j.sha256, Some(sha(body)));
    assert_eq!(j.downloaded, body.len() as u64);
    assert_eq!(j.active_connections, 0);
    j
}

#[test]
fn response_digest_repairs_only_the_corrupt_interval() {
    let (s, t) = (Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    add(&e, &s, "/corrupt", None, vec![]);
    let j = complete(&e, data());
    assert!(s.h.fault.load(SeqCst));
    assert_eq!(j.retries, 1);
    let req = s.h.seen.lock().unwrap();
    assert_eq!(
        req.iter().map(|(_, a, b)| b - a).sum::<usize>(),
        SIZE + PROBE,
        "only the broken span needs another download: {req:?}"
    );
}

#[test]
fn rejects_mismatched_repr_digest_without_publication() {
    let (s, t) = (Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    e.save_settings(json!({"retryCount":0})).unwrap();
    let j = add(&e, &s, "/bad-repr", None, vec![]);
    let failed = wait(&e, |j| j.status == "error");
    assert!(failed.error.unwrap().contains("SHA-256"));
    assert!(!Path::new(&j.path).exists());
    assert!(failed.sha256.is_none());
}

#[test]
fn no_mirror_without_identity_then_checksum_bound_failover() {
    let (s, t) = (Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    assert!(e
        .add(AddRequest {
            url: s.url("/bad"),
            mirrors: vec![s.url("/good")],
            ..Default::default()
        })
        .is_err());
    add(
        &e,
        &s,
        "/bad",
        Some(sha(GOOD).to_ascii_uppercase()),
        vec![s.url("/good")],
    );
    let j = complete(&e, GOOD);
    assert_eq!(j.retries, 1);
    let seen = s.h.seen.lock().unwrap();
    assert_eq!(
        seen.iter().map(|r| r.0.as_str()).collect::<Vec<_>>(),
        ["/bad", "/good"]
    );
}

#[test]
fn effective_url_change_with_same_etag_does_not_mix_sources() {
    let (s, t) = (Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    add(&e, &s, "/jump", None, vec![]);
    let j = complete(&e, GOOD);
    assert_eq!(j.retries, 1);
    let seen = s.h.seen.lock().unwrap();
    assert!(seen.iter().any(|r| r.0 == "/old"));
    assert!(seen.iter().any(|r| r.0 == "/new" && r.1 > 0));
}

#[test]
fn consumes_if_range_200_without_an_extra_get() {
    let (s, t) = (Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    add(&e, &s, "/changed", None, vec![]);
    let j = complete(&e, GOOD);
    assert_eq!(j.retries, 1);
}

#[test]
fn retries_temporary_http_error() {
    let (s, t) = (Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    add(&e, &s, "/busy", None, vec![]);
    let j = complete(&e, GOOD);
    assert_eq!(j.retries, 1);
    assert_eq!(s.h.seen.lock().unwrap().len(), 2);
}

#[test]
fn supports_unbounded_chunked_and_empty_content() {
    for (path, body) in [("/empty", &b""[..]), ("/chunked", &b"onetwo"[..])] {
        let (s, t) = (Server::new(), TempDir::new().unwrap());
        let e = engine(&t);
        add(&e, &s, path, Some(sha(body)), vec![]);
        complete(&e, body);
    }
}

#[test]
fn detects_same_length_disk_damage_and_keeps_other_verified_ranges() {
    let (s, t) = (Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    let j = add(&e, &s, "/hold", None, vec![]);
    wait(&e, |j| j.downloaded >= 4 * PROBE as u64);
    e.action(&j.id, "pause").unwrap();
    drop(e);
    let e = engine(&t);
    let part = t
        .path()
        .join("files")
        .join(format!(".fluxdesk-{}.part", j.id));
    let mut f = fs::OpenOptions::new().write(true).open(part).unwrap();
    f.write_all(b"changed").unwrap();
    f.sync_all().unwrap();
    drop(f);
    let before = s.h.seen.lock().unwrap().len();
    s.h.resume.store(true, SeqCst);
    e.action(&j.id, "resume").unwrap();
    complete(&e, data());
    let seen = s.h.seen.lock().unwrap();
    let after = &seen[before..];
    assert!(after.iter().any(|r| r.1 == 0));
    assert!(
        !after.iter().any(|r| r.1 >= PROBE && r.1 < 4 * PROBE),
        "unaffected spans fetched again: {seen:?}"
    );
}

#[test]
fn recovers_publication_intent_only_if_final_bytes_match() {
    let (s, t) = (Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    add(&e, &s, "/good", None, vec![]);
    let job = complete(&e, GOOD);
    drop(e);
    // Let the finished job release its process lock before editing the fixture.
    drop(engine(&t));
    let state = t.path().join("state").join("downloads.json");
    let mut history: Value = serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();
    let r = &mut history["jobs"][0];
    r["status"] = json!("downloading");
    r["temp_created"] = json!(true);
    r["active_intent"] = json!(true);
    r["sha256"] = Value::Null;
    r["ledger"]["publishing"] = json!(sha(GOOD));
    let bytes = serde_json::to_vec(&history).unwrap();
    fs::write(&state, &bytes).unwrap();
    let e = engine(&t);
    complete(&e, GOOD);
    drop(e);
    fs::write(&job.path, vec![0; GOOD.len()]).unwrap();
    fs::write(&state, &bytes).unwrap();
    let e = engine(&t);
    assert_eq!(e.jobs()[0].status, "paused");
    assert!(e.jobs()[0].sha256.is_none());
}

#[test]
fn checksum_bound_mirrors_supply_disjoint_ranges_without_shared_validators() {
    let (primary, secondary, t) = (Server::new(), Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    add(
        &e,
        &primary,
        "/origin",
        Some(sha(data())),
        vec![secondary.url("/mirror")],
    );
    let j = complete(&e, data());
    assert_eq!(j.retries, 0);
    let mut ranges = primary.h.seen.lock().unwrap().clone();
    let from_mirror = secondary.h.seen.lock().unwrap().clone();
    assert!(!ranges.is_empty() && !from_mirror.is_empty());
    assert!(from_mirror
        .iter()
        .all(|(path, start, _)| path == "/mirror" && *start > 0));
    let tags = secondary.h.if_ranges.lock().unwrap();
    assert_eq!(tags[0], None);
    assert!(tags
        .iter()
        .skip(1)
        .all(|v| v.as_deref() == Some("\"other\"")));
    ranges.extend(from_mirror);
    ranges.sort_by_key(|s| s.1);
    let mut cursor = 0;
    for (_, start, end) in ranges {
        assert_eq!(start, cursor);
        cursor = end;
    }
    assert_eq!(cursor, SIZE);
}

#[test]
fn silently_wrong_mirror_is_discarded_and_primary_retried_in_isolation() {
    let (primary, secondary, t) = (Server::new(), Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    add(
        &e,
        &primary,
        "/origin",
        Some(sha(data())),
        vec![secondary.url("/new")],
    );
    let j = complete(&e, data());
    assert_eq!(j.retries, 1);
    assert!(!secondary.h.seen.lock().unwrap().is_empty());
    assert_eq!(
        primary.h.seen.lock().unwrap().last().unwrap(),
        &("/origin".to_owned(), 0, SIZE)
    );
}

#[test]
fn full_body_from_non_range_mirror_is_rejected_and_primary_fills_hole() {
    let (primary, secondary, t) = (Server::new(), Server::new(), TempDir::new().unwrap());
    let e = engine(&t);
    add(
        &e,
        &primary,
        "/origin",
        Some(sha(data())),
        vec![secondary.url("/good")],
    );
    let j = complete(&e, data());
    assert_eq!(j.retries, 0);
    assert_eq!(secondary.h.seen.lock().unwrap().len(), 1);
    assert_eq!(
        primary
            .h
            .seen
            .lock()
            .unwrap()
            .iter()
            .map(|(_, a, b)| b - a)
            .sum::<usize>(),
        SIZE
    );
}
