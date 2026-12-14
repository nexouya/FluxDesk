//! One aggregate gate per engine, one gate per file (not per range).
//! Do not reserve future time for a cancelled request; slice allocations
//! to keep a slow transfer from monopolizing the shared gate.
use super::{ensure_active, Engine, Msg};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::{
    sync::Mutex,
    time::{sleep_until, Instant},
};

type Gate = Arc<Mutex<Option<Instant>>>;

#[derive(Default)]
pub(crate) struct Bandwidth {
    shared: Gate,
    jobs: HashMap<String, Gate>,
}

impl Bandwidth {
    pub(crate) fn forget(&mut self, id: &str) {
        self.jobs.remove(id);
    }
}

async fn wait(gate: &Gate, start: Instant, n: usize, limit: u64) {
    if limit == 0 {
        return;
    }
    let mut last = gate.lock().await;
    let now = Instant::now();
    let cost = Duration::from_secs_f64(n as f64 / limit as f64);
    // Preserve timer slack for small buffers at high throughput,
    // but never accrue an unbounded burst budget while idle.
    let earliest = start.checked_sub(Duration::from_millis(3)).unwrap_or(start);
    let deadline = last.unwrap_or(start).max(earliest) + cost;
    if deadline > now {
        sleep_until(deadline).await;
    }
    *last = Some(deadline);
}

impl Engine {
    pub(super) async fn allowance(&self, id: &str, requested: usize) -> Msg<usize> {
        let (global, local) = {
            let live = self.lock();
            ensure_active(&live, id)?;
            let kb = live.data.settings["speedLimitKB"].as_u64().unwrap_or(0);
            (
                kb.saturating_mul(1024),
                live.data.by_id(id)?.job.speed_limit_kb.saturating_mul(1024),
            )
        };
        if global == 0 && local == 0 {
            return Ok(requested.min(256 * 1024));
        }
        let (shared, file) = {
            let mut gates = self.0.bandwidth.lock().unwrap_or_else(|e| e.into_inner());
            let file = gates.jobs.entry(id.to_owned()).or_default().clone();
            (gates.shared.clone(), file)
        };
        let smallest = match (global, local) {
            (0, n) | (n, 0) => n,
            (a, b) => a.min(b),
        };
        let n = requested.min((smallest / 25).clamp(1, 65536) as usize);
        let start = Instant::now();
        wait(&file, start, n, local).await;
        wait(&shared, start, n, global).await;
        Ok(n)
    }
}
