//! Identical transfer driver used for FluxDesk 0.2 and 0.3.
//! Runs only against an IPv4 loopback fixture with an expected SHA-256.
use flux_transfer::{AddRequest, Engine};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    env,
    error::Error,
    fs::{self, File},
    io::Read,
    thread,
    time::{Duration, Instant},
};

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = env::args().skip(1);
    let url = args.next().ok_or("missing fixture URL")?;
    let parsed = url::Url::parse(&url)?;
    if parsed.scheme() != "http"
        || parsed.host_str() != Some("127.0.0.1")
        || parsed.path() != "/fixture.bin"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("only the local HTTP fixture is supported".into());
    }
    let expected = args.next().ok_or("missing SHA-256")?;
    if expected.len() != 64 || !expected.bytes().all(|ch| ch.is_ascii_hexdigit()) {
        return Err("invalid expected digest".into());
    }
    let bytes: u64 = args.next().ok_or("missing size")?.parse()?;
    let cap: u64 = args.next().ok_or("missing cap")?.parse()?;
    if cap > 16 || bytes == 0 || bytes > 512 * 1024 * 1024 || args.next().is_some() {
        return Err("invalid fixture parameters".into());
    }
    let root = tempfile::tempdir()?;
    let target = root.path().join("save");
    fs::create_dir(&target)?;
    let engine = Engine::open(root.path().join("state"), target)?;
    if cap != 0 {
        let mut settings = engine.settings();
        settings["connections"] = json!(cap);
        engine.save_settings(settings)?;
    }
    let setting = engine.settings()["connections"]
        .as_u64()
        .ok_or("missing connection setting")?;
    if cap != 0 && setting != cap {
        return Err("failed to apply connection cap".into());
    }
    let req = AddRequest {
        url,
        name: Some("fixture.bin".to_string()),
        start: Some(true),
        expected_sha256: Some(expected.clone()),
        ..Default::default()
    };
    // Includes Engine::add, HTTP, checkpointing, engine verification and commit.
    // Excludes the fresh engine startup and this driver's independent digest pass.
    let start = Instant::now();
    let id = engine.add(req)?.id;
    let mut peak = 0;
    loop {
        if start.elapsed() > Duration::from_secs(130) {
            let _ = engine.action(&id, "pause");
            return Err("trial timed out".into());
        }
        let j = engine
            .jobs()
            .into_iter()
            .find(|job| job.id == id)
            .ok_or("lost job")?;
        peak = peak.max(j.active_connections);
        if j.status == "completed" {
            let seconds = start.elapsed().as_secs_f64();
            let mut file = File::open(j.path)?;
            if file.metadata()?.len() != bytes
                || j.downloaded != bytes
                || j.size != Some(bytes)
                || j.sha256.as_ref() != Some(&expected)
            {
                return Err("size or engine digest mismatch".into());
            }
            let mut hash = Sha256::new();
            let mut buf = vec![0; 256 * 1024];
            loop {
                let n = file.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                hash.update(&buf[..n]);
            }
            let independent: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
            if independent != expected {
                return Err("on-disk bytes do not match the trusted fixture SHA-256".into());
            }
            println!(
                "{}",
                json!({
                    "engine":env!("CARGO_PKG_VERSION"),
                    "seconds":seconds,
                    "mibSecond":bytes as f64 / 1_048_576.0 / seconds,
                    "bytes":bytes,"sha256":independent,
                    "configuredCap":setting,"peakPolledWorkers":peak,
                    "retries":j.retries,
                })
            );
            return Ok(());
        }
        if matches!(j.status.as_str(), "error" | "cancelled" | "failed") {
            return Err(j.error.unwrap_or_else(|| "transfer failed".into()).into());
        }
        thread::sleep(Duration::from_millis(2));
    }
}
