//! Test-only, line-delimited adapter used by tests/live-bridge.cjs.
//! The shipping Tauri application neither builds nor exposes this adapter.
//! No general file, external HTTP, browser, configuration or shell commands.
use flux_transfer::{AddRequest, Engine, Msg};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Write},
    path::PathBuf,
};
use tempfile::TempDir;

fn invoke(e: &Engine, base: &str, input: &Value) -> Msg<Value> {
    let args = &input["args"];
    let string = |key: &str| args[key].as_str().ok_or_else(|| format!("Missing {key}"));
    match input["cmd"].as_str().unwrap_or("") {
        "get_settings" => {
            let mut settings = e.settings();
            settings["nativeScheduler"] = true.into();
            Ok(settings)
        }
        "list_jobs" => Ok(json!(e.jobs())),
        "list_queues" => Ok(e.queues()),
        "add_job" => {
            let req: AddRequest =
                serde_json::from_value(args["request"].clone()).map_err(|_| "Invalid request")?;
            if !["slow.bin", "queue.bin"]
                .iter()
                .any(|name| req.url == format!("{base}/{name}"))
                || !req.mirrors.is_empty()
                || req.username.is_some()
                || req.password.is_some()
            {
                return Err("Local fixture URLs only".into());
            }
            Ok(json!(e.add(req)?))
        }
        "job_action" => {
            e.action(string("id")?, string("action")?)?;
            Ok(Value::Null)
        }
        "queue_action" => Ok(json!(e.queue_action(string("id")?, string("action")?)?)),
        "update_job" => {
            let patch = &args["patch"];
            if !patch
                .as_object()
                .is_some_and(|m| m.keys().all(|k| k == "speedLimitKB" || k == "priority"))
            {
                return Err("Fixture permits only priority and rate edits".into());
            }
            Ok(json!(e.update(string("id")?, patch.clone())?))
        }
        _ => Err("Unsupported test-only command".into()),
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let port = std::env::args()
        .nth(1)
        .ok_or("Missing ephemeral loopback port")?
        .parse::<u16>()?;
    let base = format!("http://127.0.0.1:{port}");
    let temp = TempDir::new()?;
    let start = || -> Msg<Engine> {
        let state: PathBuf = temp.path().join("state");
        Engine::open(state, temp.path().join("files"))
    };
    let engine = start()?;
    engine.save_settings(
        json!({"connections":4,"showComplete":false,"showProgress":true,"showConfirmation":true}),
    )?;
    let stdout = io::stdout();
    let mut output = stdout.lock();
    for line in io::stdin().lock().lines() {
        let input: Value = serde_json::from_str(&line?)?;
        let serial = input["serial"].as_u64().ok_or("Missing serial")?;
        let reply = match invoke(&engine, &base, &input) {
            Ok(v) => json!({"serial":serial,"ok":true,"value":v}),
            Err(e) => json!({"serial":serial,"ok":false,"error":e}),
        };
        writeln!(output, "{reply}")?;
        output.flush()?;
    }
    engine.prepare_exit()?;
    drop(engine);
    Ok(())
}
