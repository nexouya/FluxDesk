//! Development-only: exercise a safe checkpoint migration against loopback.
use flux_transfer::{AddRequest, Engine, Job};
use serde_json::{json, Value};
use std::{
    env,
    error::Error,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

fn wait(e: &Engine, id: &str, ready: impl Fn(&Job) -> bool) -> Result<Job, String> {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(45) {
        let job = e
            .jobs()
            .into_iter()
            .find(|job| job.id == id)
            .ok_or("missing job")?;
        if ready(&job) {
            return Ok(job);
        }
        if job.status == "error" {
            return Err(job.error.unwrap_or_else(|| "download failed".to_owned()));
        }
        thread::sleep(Duration::from_millis(10));
    }
    Err("timed out waiting for job".into())
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut a = env::args().skip(1);
    let mode = a.next().ok_or("missing mode")?;
    let root = PathBuf::from(a.next().ok_or("missing isolated fixture root")?);
    let port = a.next().ok_or("missing loopback port")?.parse::<u16>()?;
    let sha = a.next().ok_or("missing fixture digest")?;
    let url = |suffix: &str| format!("http://127.0.0.1:{port}/{suffix}");
    let e = Engine::open(root.join("state"), root.join("downloads"))?;
    let out: Value;
    if mode == "seed" {
        if !e.jobs().is_empty() {
            return Err("seed requires empty isolated profile".into());
        }
        e.save_settings(json!({"connections":4, "retryCount":1}))?;
        let retained = e.add(AddRequest {
            url: url("keep.bin"),
            ..Default::default()
        })?;
        wait(&e, &retained.id, |j| j.status == "completed")?;
        let partial: AddRequest = serde_json::from_value(
            json!({"url":url("partial.bin"),"expectedSha256":sha,"start":true,"speedLimitKB":2048}),
        )?;
        let job = e.add(partial)?;
        let live = wait(&e, &job.id, |j| j.downloaded >= 1024 * 1024)?;
        if live.status == "completed" {
            return Err("fixture finished before upgrade could pause it".into());
        }
        e.action(&job.id, "pause")?;
        let paused = wait(&e, &job.id, |j| j.status == "paused")?;
        out = json!({"seedBytes":paused.downloaded, "partialId":job.id, "completedId":retained.id});
    } else if mode == "resume" {
        let jobs = e.jobs();
        let retained = jobs
            .iter()
            .find(|j| j.name == "keep.bin" && j.status == "completed")
            .ok_or("completed item did not survive upgrade")?;
        let job = jobs
            .iter()
            .find(|j| j.name == "partial.bin" && j.status == "paused")
            .ok_or("incomplete item did not reopen paused")?;
        let retained_bytes = job.downloaded;
        if retained_bytes == 0 || e.settings()["connections"] != 4 || job.url != url("partial.bin")
        {
            return Err("checkpoint, chosen connection cap or original URL did not survive".into());
        }
        e.update(&job.id, json!({"speedLimitKB":0}))?;
        e.action(&job.id, "resume")?;
        let finished = wait(&e, &job.id, |j| j.status == "completed")?;
        out = json!({"resumedBytes":retained_bytes, "bytes":finished.downloaded,
                     "partialId":finished.id, "completedId":retained.id});
    } else {
        return Err("expected seed or resume".into());
    }
    e.prepare_exit()?;
    println!("{out}");
    Ok(())
}
