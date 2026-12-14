//! Native ABI, queue, local storage and safety regression tests, without Internet access.
use flux_transfer::{AddRequest, Engine};
use serde_json::json;
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

fn open(s: &TempDir) -> Engine {
    Engine::open(s.path().join("state"), s.path().join("download")).unwrap()
}
fn request(name: &str) -> AddRequest {
    AddRequest {
        url: "https://example.invalid/file.bin".into(),
        name: Some(name.into()),
        start: Some(false),
        ..Default::default()
    }
}

#[test]
fn invalid_or_device_names_never_reach_disk() {
    let t = TempDir::new().unwrap();
    let e = open(&t);
    for name in [
        "../outside",
        "..\\outside",
        "CON",
        "com1.log",
        "nul.bin",
        ".",
        "..",
        "a:b.txt",
        "a\n.txt",
        "doc. ",
        ".fluxdesk-other.part",
        "image.\u{202E}exe",
        "LPT².png",
        "desktop.ini",
        "autorun.inf",
    ] {
        assert!(e.add(request(name)).is_err(), "accepted {name:?}");
    }
    assert!(e.jobs().is_empty());
    assert_eq!(fs::read_dir(t.path().join("download")).unwrap().count(), 0);
}

#[test]
fn protocol_and_credential_rules_apply_before_queueing() {
    let t = TempDir::new().unwrap();
    let e = open(&t);
    for url in [
        "ftp://example.invalid/test",
        "file:///tmp/test",
        "javascript:void(0)",
        "https://user:abc@example.invalid/file",
        "not an address",
    ] {
        assert!(e
            .add(AddRequest {
                url: url.into(),
                ..request("must-not-queue.bin")
            })
            .is_err());
    }
    assert!(e
        .add(AddRequest {
            url: "http://example.invalid/".into(),
            username: Some("person".into()),
            password: Some("private".into()),
            ..request("insecure.bin")
        })
        .is_err());
    assert!(e.jobs().is_empty());
    e.add(AddRequest {
        username: Some("private-name".into()),
        password: Some("private-value".into()),
        ..request("private.bin")
    })
    .unwrap();
    e.save_settings(json!({"proxy":{"username":"private-user","password":"private-pw"},"nested":[{"credential":"private-token"}]})).unwrap();
    let serialized = fs::read_to_string(t.path().join("state/downloads.json")).unwrap();
    for sensitive in [
        "private-name",
        "private-value",
        "private-token",
        "private-user",
        "private-pw",
    ] {
        assert!(!serialized.contains(sensitive));
    }
}

#[test]
fn preferences_and_queue_order_survive_reopening() {
    let t = TempDir::new().unwrap();
    let e = open(&t);
    let j = e.add(request("باران.zip")).unwrap();
    let q = json!([{"id":"main","name":"صف اصلی"},{"id":"later","name":"بعداً","order":[j.id]}]);
    e.save_queues(q.clone()).unwrap();
    e.save_settings(
        json!({"maxConcurrent":2,"speedLimitKB":32,"userAgent":"Flux QA","theme":"dark"}),
    )
    .unwrap();
    let updated=e.update(&j.id,json!({"speedLimitKB":15,"queue":"later","description":"مستندات","category":"documents","name":"راهنما.pdf"})).unwrap();
    let payload = serde_json::to_value(&updated).unwrap();
    assert_eq!(payload["speedLimitKB"], 15);
    assert_eq!(payload["status"], "queued");
    assert_eq!(payload["waitingToStart"], false);
    assert!(payload["createdAt"].as_u64().unwrap() > 1_000_000_000_000);
    assert!(payload["downloadDir"].is_string());
    drop(e);
    let restored = open(&t);
    assert_eq!(restored.settings()["theme"], "dark");
    assert_eq!(restored.settings()["maxConcurrent"], 2);
    assert_eq!(restored.queues(), q);
    assert_eq!(restored.jobs()[0].queue, "later");
    assert_eq!(restored.jobs()[0].name, "راهنما.pdf");
    assert_eq!(restored.jobs()[0].description, "مستندات");
    assert!(restored.open_path(&j.id, false).is_err());
    assert!(restored.open_path(&j.id, true).unwrap().is_dir());
    restored.action(&j.id, "cancel").unwrap();
    assert_eq!(restored.jobs()[0].status, "cancelled");
    restored.action(&j.id, "remove").unwrap();
    assert!(restored.jobs().is_empty());
}

#[test]
fn picker_grant_is_required_for_nondefault_directory() {
    let t = TempDir::new().unwrap();
    let e = open(&t);
    let new_dir = t.path().join("user-chosen");
    fs::create_dir(&new_dir).unwrap();
    let patch = json!({"downloadDir":new_dir});
    assert!(e.save_settings(patch.clone()).is_err());
    assert!(e
        .add(AddRequest {
            download_dir: Some(new_dir.to_string_lossy().into_owned()),
            ..request("file.dat")
        })
        .is_err());
    let permitted = e.grant_folder(&new_dir).unwrap();
    e.save_settings(patch).unwrap();
    assert_eq!(e.add(request("file.dat")).unwrap().download_dir, permitted);
    assert!(e.save_settings(json!({"maxConcurrent":0})).is_err());
    assert!(e.save_settings(json!({"maxConcurrent":13})).is_err());
    assert!(e
        .save_settings(json!({"userAgent":"bad\r\nheader"}))
        .is_err());
}

#[test]
fn concurrency_limit_pause_and_queue_pumping_work() {
    let t = TempDir::new().unwrap();
    let e = open(&t);
    e.save_settings(json!({"maxConcurrent":1,"speedLimitKB":8,"userAgent":"FluxDesk-Test"}))
        .unwrap();
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/fixture.dat", socket.local_addr().unwrap());
    let server = thread::spawn(move || {
        for _ in 0..2 {
            let (mut s, _) = socket.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut buf = [0; 8192];
            let n = s.read(&mut buf).unwrap();
            assert!(String::from_utf8_lossy(&buf[..n])
                .to_ascii_lowercase()
                .contains("user-agent: fluxdesk-test"));
            s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 65536\r\nConnection: close\r\n\r\n")
                .unwrap();
            let _ = s.write_all(&[0xAB; 65536]);
        }
    });
    let a = e
        .add(AddRequest {
            url: url.clone(),
            start: Some(true),
            ..request("first.dat")
        })
        .unwrap();
    let b = e
        .add(AddRequest {
            url,
            start: Some(true),
            ..request("second.dat")
        })
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(8);
    while e.jobs()[0].downloaded == 0 {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(e.jobs()[0].status, "downloading");
    assert_eq!(e.jobs()[1].status, "queued");
    assert!(e.jobs()[1].waiting_to_start);
    e.action(&a.id, "cancel").unwrap();
    e.save_settings(json!({"speedLimitKB":0})).unwrap();
    while e.jobs()[1].status != "completed" {
        assert!(Instant::now() < deadline, "settling jobs: {:?}", e.jobs());
        thread::sleep(Duration::from_millis(10));
    }
    server.join().unwrap();
    assert_eq!(e.jobs()[0].status, "cancelled");
    assert_eq!(fs::read(&b.path).unwrap(), vec![0xAB; 65536]);
    assert!(!std::path::Path::new(&a.path).exists());
    assert_eq!(fs::read_dir(t.path().join("download")).unwrap().count(), 1);
    e.action(&b.id, "remove").unwrap();
    assert_eq!(fs::read(&b.path).unwrap().len(), 65536);
}
