//! Measures the complete engine path against an authorized local fixture.
//! Accepts a loopback HTTP URL only; no user download files or state are touched.
use flux_transfer::{AddRequest, Engine};
use serde_json::{json, Value};
use std::{
    error::Error,
    fs,
    io::{self, Read},
    net::IpAddr,
    thread,
    time::{Duration, Instant},
};

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args().skip(1);
    let url = args
        .next()
        .ok_or("expected <loopback URL> <job options JSON> <fixture file>")?;
    let parsed = url::Url::parse(&url)?;
    let is_loopback = match parsed.host() {
        Some(url::Host::Ipv4(ip)) => IpAddr::V4(ip).is_loopback(),
        Some(url::Host::Ipv6(ip)) => IpAddr::V6(ip).is_loopback(),
        _ => false,
    };
    if parsed.scheme() != "http" || !is_loopback {
        return Err("benchmark requires an HTTP loopback address literal".into());
    }
    let mut options: Value = serde_json::from_str(&args.next().unwrap_or_else(|| "{}".into()))?;
    let expected = args
        .next()
        .ok_or("a local fixture file is required for verification")?;
    let options = options
        .as_object_mut()
        .ok_or("job options must be a JSON object")?;
    for key in ["downloadDir", "username", "password", "mirrors"] {
        options.remove(key);
    }
    options.insert("url".into(), json!(url));
    options.insert("name".into(), json!("benchmark.bin"));
    options.insert("start".into(), json!(true));
    let temp = tempfile::tempdir()?;
    let dir = temp.path().join("downloads");
    fs::create_dir(&dir)?;
    let engine = Engine::open(temp.path().join("state"), dir)?;
    let t = Instant::now();
    let id = engine
        .add(serde_json::from_value::<AddRequest>(Value::Object(
            options.clone(),
        ))?)?
        .id;
    loop {
        if t.elapsed() > Duration::from_secs(90) {
            let _ = engine.action(&id, "pause");
            return Err("engine didn't finish within 90 seconds".into());
        }
        let job = engine
            .jobs()
            .into_iter()
            .find(|job| job.id == id)
            .ok_or("missing job")?;
        if job.status == "completed" {
            let bytes = fs::metadata(&job.path)?.len();
            if job.downloaded != bytes {
                return Err(io::Error::other("download count and final size differ").into());
            }
            let seconds = t.elapsed().as_secs_f64();
            let mut file = fs::File::open(&job.path)?;
            let mut fixture = fs::File::open(&expected)?;
            if fixture.metadata()?.len() != bytes {
                return Err("download and fixture size differ".into());
            }
            let (mut actual, mut reference) = ([0u8; 65536], [0u8; 65536]);
            let mut left = bytes;
            while left > 0 {
                let n = left.min(actual.len() as u64) as usize;
                file.read_exact(&mut actual[..n])?;
                fixture.read_exact(&mut reference[..n])?;
                if actual[..n] != reference[..n] {
                    return Err("download and fixture bytes differ".into());
                }
                left -= n as u64;
            }
            println!(
                "{}",
                json!({"bytes":bytes,"seconds":seconds,"mebibytesPerSecond":(bytes as f64 / 1_048_576.0) / seconds})
            );
            return Ok(());
        }
        if matches!(job.status.as_str(), "error" | "failed") {
            return Err(job.error.unwrap_or_else(|| "engine error".into()).into());
        }
        thread::sleep(Duration::from_millis(10));
    }
}
