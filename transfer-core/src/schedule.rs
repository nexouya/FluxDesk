//! Queue transactions, deterministic worker selection and the local clock
//! scheduler. The desktop host supplies the local minute; this module never
//! needs the WebView, an OS service, or a network connection to process it.
use crate::{Engine, Live, Msg, Store};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalMinute {
    year: u16,
    month: u16,
    day: u16,
    weekday: u16, // Sunday = 0, like SYSTEMTIME and the schedule editor
    hour: u16,
    minute: u16,
}

fn days_in_month(year: u16, month: u16) -> u16 {
    match month {
        4 | 6 | 9 | 11 => 30,
        2 if year.is_multiple_of(400) || (year.is_multiple_of(4) && !year.is_multiple_of(100)) => {
            29
        }
        2 => 28,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    }
}

impl LocalMinute {
    pub fn new(
        year: u16,
        month: u16,
        day: u16,
        weekday: u16,
        hour: u16,
        minute: u16,
    ) -> Option<Self> {
        (year > 0
            && day > 0
            && day <= days_in_month(year, month)
            && weekday <= 6
            && hour < 24
            && minute < 60)
            .then_some(Self {
                year,
                month,
                day,
                weekday,
                hour,
                minute,
            })
    }

    fn yesterday(mut self) -> Self {
        self.weekday = (self.weekday + 6) % 7;
        if self.day > 1 {
            self.day -= 1;
        } else {
            if self.month > 1 {
                self.month -= 1;
            } else {
                self.month = 12;
                self.year = self.year.saturating_sub(1);
            }
            self.day = days_in_month(self.year, self.month);
        }
        self
    }

    fn date(self) -> String {
        format!("{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }

    fn time(self) -> String {
        format!("{:02}:{:02}", self.hour, self.minute)
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Mark {
    minute: LocalMinute,
    queue: String,
    stop: bool,
}

fn valid_time(value: &Value) -> bool {
    let Some(s) = value.as_str() else {
        return false;
    };
    let Some((h, m)) = s.split_once(':') else {
        return false;
    };
    h.len() == 2
        && m.len() == 2
        && h.bytes().chain(m.bytes()).all(|b| b.is_ascii_digit())
        && h.parse::<u8>().is_ok_and(|h| h < 24)
        && m.parse::<u8>().is_ok_and(|m| m < 60)
}

fn valid_date(value: &Value) -> bool {
    let Some(s) = value.as_str() else {
        return false;
    };
    let mut parts = s.split('-').map(|n| n.parse::<u16>());
    let (Some(Ok(y)), Some(Ok(m)), Some(Ok(d)), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    LocalMinute::new(y, m, d, 0, 0, 0).is_some_and(|t| t.date() == s)
}

pub(super) fn validate_queues(v: &Value) -> Msg<()> {
    let mut seen = HashSet::new();
    let rows = v.as_array().ok_or("Invalid queue list")?;
    if rows.is_empty() {
        return Err("Keep at least one queue".into());
    }
    for q in rows {
        let id = q["id"].as_str().unwrap_or_default();
        if id.trim().is_empty()
            || id.len() > 256
            || id.chars().any(char::is_control)
            || !seen.insert(id)
        {
            return Err("Invalid or duplicate queue identifier".into());
        }
        if let Some(max) = q.get("maxConcurrent") {
            if !max.as_u64().is_some_and(|n| (1..=12).contains(&n)) {
                return Err("Choose 1–12 simultaneous transfers per queue".into());
            }
        }
        if let Some(order) = q.get("order") {
            let mut unique = HashSet::new();
            let entries = order
                .as_array()
                .ok_or("Expected an ordered list of file IDs")?;
            for entry in entries {
                let item = entry.as_str().ok_or("Expected a file identifier")?;
                if item.is_empty() || item.len() > 256 || !unique.insert(item) {
                    return Err("Invalid or duplicate job in queue order".into());
                }
            }
        }
        if q.get("enabled").is_some_and(|v| !v.is_boolean())
            || q.get("stopEnabled").is_some_and(|v| !v.is_boolean())
        {
            return Err("Invalid schedule switch".into());
        }
        if q["enabled"] != true {
            continue;
        }
        if !valid_time(&q["startTime"]) || (q["stopEnabled"] == true && !valid_time(&q["endTime"]))
        {
            return Err("Schedule times must use HH:MM".into());
        }
        let schedule_ok = match q["mode"].as_str() {
            Some("daily") => true,
            Some("weekly") => q["days"].as_array().is_some_and(|days| {
                let mut seen_days = HashSet::new();
                (1..=7).contains(&days.len())
                    && days
                        .iter()
                        .all(|d| d.as_u64().is_some_and(|n| n <= 6 && seen_days.insert(n)))
            }),
            Some("once") => valid_date(&q["date"]),
            _ => false,
        };
        if !schedule_ok {
            return Err("Choose a valid schedule mode, date and weekdays".into());
        }
    }
    Ok(())
}

/// A lower key wins. Explicit priority precedes a queue's custom order; among
/// the winners from different queues the oldest addition wins at the same
/// priority. The worker map, not UI status text, is the source of slot counts.
pub(super) fn next_job(live: &Live) -> Option<usize> {
    let data = &live.data;
    if !data
        .jobs
        .iter()
        .any(|r| r.active_intent && r.job.status == "queued")
    {
        return None;
    }
    let mut limits = HashMap::new();
    let mut ranks = HashMap::new();
    for q in data.queues.as_array().into_iter().flatten() {
        let Some(id) = q["id"].as_str() else {
            continue;
        };
        let limit = q["maxConcurrent"].as_u64().unwrap_or(12).clamp(1, 12) as usize;
        limits.insert(id, limit);
        for (rank, job) in q["order"].as_array().into_iter().flatten().enumerate() {
            if let Some(job) = job.as_str() {
                ranks.entry((id, job)).or_insert(rank);
            }
        }
    }
    for rec in &data.jobs {
        if live.running.contains_key(&rec.job.id) {
            if let Some(left) = limits.get_mut(rec.job.queue.as_str()) {
                *left = left.saturating_sub(1);
            }
        }
    }
    let mut winners = HashMap::new();
    for (i, rec) in data.jobs.iter().enumerate() {
        let job = &rec.job;
        let queue = job.queue.as_str();
        if !rec.active_intent
            || job.status != "queued"
            || live.running.contains_key(&job.id)
            || limits.get(queue) == Some(&0)
        {
            continue;
        }
        let rank = ranks
            .get(&(queue, job.id.as_str()))
            .copied()
            .unwrap_or(usize::MAX);
        let key = (Reverse(job.priority), rank, i);
        let best = winners.entry(queue).or_insert(key);
        *best = key.min(*best);
    }
    winners.into_values().map(|(_, _, i)| i).min_by_key(|&i| {
        let j = &data.jobs[i].job;
        (Reverse(j.priority), j.created_at, i)
    })
}

fn due(q: &Value, now: LocalMinute, time: &str, stop: bool) -> bool {
    if q["enabled"] != true || (stop && q["stopEnabled"] != true) {
        return false;
    }
    let start = q["startTime"].as_str().unwrap_or_default();
    let target = if stop {
        q["endTime"].as_str().unwrap_or_default()
    } else {
        start
    };
    if target != time {
        return false;
    }
    // 23:00–02:00 on Monday stops Tuesday at 02:00, not Monday at 02:00.
    let run_date = if stop && target < start {
        now.yesterday()
    } else {
        now
    };
    match q["mode"].as_str() {
        Some("once") => q["date"] == run_date.date(),
        Some("daily") => true,
        Some("weekly") => q["days"].as_array().is_some_and(|days| {
            days.iter()
                .any(|n| n.as_u64() == Some(run_date.weekday as u64))
        }),
        _ => false,
    }
}

fn change_jobs(data: &mut Store, id: Option<&str>, stop: bool, cancel: &mut Vec<String>) -> usize {
    let mut count = 0;
    for r in &mut data.jobs {
        if id.is_some_and(|id| r.job.queue != id) {
            continue;
        }
        if stop {
            if !r.active_intent {
                continue;
            }
            r.active_intent = false;
            r.queue_intent = false;
            r.job.status("paused");
            cancel.push(r.job.id.clone());
        } else {
            if r.active_intent || !matches!(r.job.status.as_str(), "queued" | "paused" | "error") {
                continue;
            }
            r.active_intent = true;
            r.queue_intent = true;
            r.job.status("queued");
            r.job.retries = 0;
            r.job.sha256 = None;
        }
        count += 1;
    }
    count
}

fn signal_paused(live: &Live, ids: Vec<String>) {
    for id in ids {
        if let Some(sender) = live.running.get(&id) {
            sender.send_replace(true);
        }
    }
}

impl Engine {
    /// A single transactional start/stop for all selected members (including
    /// those still waiting for a slot). Start never revives cancelled jobs.
    pub fn queue_action(&self, id: &str, action: &str) -> Msg<usize> {
        let mut live = self.lock();
        if live.closing {
            return Err("FluxDesk is closing".into());
        }
        let (id, stop) = match (id, action) {
            ("", "stop_all" | "pause_all") => (None, true),
            (id, "start" | "stop" | "pause") if !id.is_empty() => {
                if !live
                    .data
                    .queues
                    .as_array()
                    .is_some_and(|qs| qs.iter().any(|q| q["id"] == id))
                {
                    return Err("Unknown queue".into());
                }
                (Some(id), action != "start")
            }
            _ => return Err("Unknown queue action".into()),
        };
        let mut next = live.data.clone();
        let mut cancel = Vec::new();
        let count = change_jobs(&mut next, id, stop, &mut cancel);
        if count > 0 {
            self.commit(&mut live, next)?;
            signal_paused(&live, cancel);
            drop(live);
            self.pump();
        }
        Ok(count)
    }

    /// Called by the desktop host while it is running, including minimized.
    /// Save the fired mark and updated job intent together. Reopening in the
    /// same wall-clock minute cannot submit a second batch.
    pub fn tick_schedules(&self, now: LocalMinute) -> Msg<usize> {
        let mut live = self.lock();
        if live.closing {
            return Ok(0);
        }
        let mut due_marks = Vec::new();
        let time = now.time();
        for q in live.data.queues.as_array().into_iter().flatten() {
            let Some(id) = q["id"].as_str() else {
                continue;
            };
            for stop in [false, true] {
                if due(q, now, &time, stop) {
                    let mark = Mark {
                        minute: now,
                        queue: id.to_string(),
                        stop,
                    };
                    if !live.data.schedule_marks.contains(&mark) {
                        due_marks.push(mark);
                    }
                }
            }
        }
        if due_marks.is_empty() {
            return Ok(0);
        }
        let mut next = live.data.clone();
        let mut cancel = Vec::new();
        let mut changed = 0;
        for mark in due_marks {
            changed += change_jobs(&mut next, Some(&mark.queue), mark.stop, &mut cancel);
            next.schedule_marks.push(mark);
        }
        // At most two markers per queue for a given calendar date. Keep enough
        // history for a repeated hour at a DST transition, without a growing log.
        if next.schedule_marks.len() > 2048 {
            next.schedule_marks
                .drain(..next.schedule_marks.len() - 2048);
        }
        self.commit(&mut live, next)?;
        signal_paused(&live, cancel);
        drop(live);
        self.pump();
        Ok(changed)
    }

    /// Checkpoint and signal all workers under one lock before the desktop
    /// exits. No pending worker is dispatched in between individual pauses.
    pub fn prepare_exit(&self) -> Msg<()> {
        let mut live = self.lock();
        if live.closing {
            return Ok(());
        }
        let mut next = live.data.clone();
        let mut cancel = Vec::new();
        if change_jobs(&mut next, None, true, &mut cancel) > 0 {
            self.commit(&mut live, next)?;
            signal_paused(&live, cancel);
        }
        live.closing = true;
        Ok(())
    }

    /// Give cancelled workers time to release their handles and finish the
    /// last history write after prepare_exit has committed the pause. This
    /// runs on the desktop blocking pool, never on the event loop. A stalled
    /// write must not make the grace period unbounded: even acquiring the
    /// state mutex is nonblocking. Timeout does not undo a saved checkpoint.
    pub fn drain_after_exit(&self, timeout: std::time::Duration) -> bool {
        let start = std::time::Instant::now();
        loop {
            // finish() removes the worker and writes its final history while
            // holding this same lock. Drop the guard before waiting.
            if let Ok(live) = self.0.state.try_lock() {
                if !live.closing {
                    return false;
                }
                if live.running.is_empty() {
                    return true;
                }
            }
            let remaining = timeout.saturating_sub(start.elapsed());
            if remaining.is_zero() {
                return false;
            }
            std::thread::sleep(remaining.min(std::time::Duration::from_millis(10)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{AddRequest, Job, TransferProgress};
    use serde_json::json;
    use std::{
        net::TcpListener,
        thread,
        time::{Duration, Instant},
    };
    use tempfile::TempDir;

    struct Fixture {
        dir: TempDir,
        // Never send a response: tests can observe precisely which worker owns a
        // slot, without races with a fast transfer or an external connection.
        listener: TcpListener,
    }
    impl Fixture {
        fn new() -> Self {
            Self {
                dir: TempDir::new().unwrap(),
                listener: TcpListener::bind("127.0.0.1:0").unwrap(),
            }
        }

        fn open(&self) -> Engine {
            Engine::open(self.dir.path().join("state"), self.dir.path().join("files")).unwrap()
        }

        fn add(&self, e: &Engine, queue: &str, priority: i8, name: &str) -> Job {
            e.add(AddRequest {
                url: format!("http://{}/{}", self.listener.local_addr().unwrap(), name),
                queue: Some(queue.into()),
                priority: Some(priority),
                start: Some(false),
                ..Default::default()
            })
            .unwrap()
        }

        fn settle(&self, e: &Engine) {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !e.lock().running.is_empty() {
                assert!(Instant::now() < deadline, "interrupted worker did not stop");
                thread::sleep(Duration::from_millis(2));
            }
        }
    }

    #[test]
    fn weekly_overnight_stop_follows_start_day_including_leap_day() {
        let weekly = json!({"id":"main","enabled":true,"mode":"weekly","days":[4],
            "startTime":"22:00","stopEnabled":true,"endTime":"01:00"});
        let once = json!({"id":"main","enabled":true,"mode":"once","date":"2024-02-29",
            "startTime":"22:00","stopEnabled":true,"endTime":"01:00"});
        let start = LocalMinute::new(2024, 2, 29, 4, 22, 0).unwrap();
        let end = LocalMinute::new(2024, 3, 1, 5, 1, 0).unwrap();
        for q in [weekly, once] {
            assert!(due(&q, start, &start.time(), false));
            assert!(due(&q, end, &end.time(), true));
            assert!(!due(&q, end.yesterday(), &end.time(), true));
            assert!(!due(&q, start, &start.time(), true));
        }
        assert_eq!(
            LocalMinute::new(2027, 1, 1, 5, 0, 0)
                .unwrap()
                .yesterday()
                .date(),
            "2026-12-31"
        );
        assert_eq!(
            LocalMinute::new(2100, 3, 1, 1, 0, 0)
                .unwrap()
                .yesterday()
                .date(),
            "2100-02-28"
        );
        assert!(LocalMinute::new(2025, 2, 29, 0, 8, 0).is_none());
        assert!(LocalMinute::new(2026, 7, 1, 4, 24, 0).is_none());
        assert!(LocalMinute::new(2026, 7, 1, 4, 23, 60).is_none());
    }

    #[test]
    fn scheduler_rejects_invalid_configuration_without_overwriting_saved_queues() {
        let f = Fixture::new();
        let e = f.open();
        let original = e.queues();
        for q in [
            json!([]),
            json!([{"id":""}]),
            json!([{"id":"x"},{"id":"x"}]),
            json!([{"id":"x","maxConcurrent":0}]),
            json!([{"id":"x","maxConcurrent":13}]),
            json!([{"id":"x","order":["id","id"]}]),
            json!([{"id":"x","enabled":true,"mode":"weekly","days":[],"startTime":"10:30"}]),
            json!([{"id":"x","enabled":true,"mode":"weekly","days":[7],"startTime":"10:30"}]),
            json!([{"id":"x","enabled":true,"mode":"daily","startTime":"25:30"}]),
            json!([{"id":"x","enabled":true,"mode":"once","date":"2026-02-30","startTime":"08:59"}]),
        ] {
            assert!(e.save_queues(q).is_err());
            assert_eq!(e.queues(), original);
        }
        assert!(e.queue_action("unknown", "start").is_err());
        assert!(e.queue_action("main", "stop_all").is_err());
        assert!(e.queue_action("", "start").is_err());
    }

    #[test]
    fn priority_then_custom_order_limits_refills_and_atomic_stop() {
        let f = Fixture::new();
        let e = f.open();
        e.save_settings(json!({"maxConcurrent":2})).unwrap();
        let low = f.add(&e, "main", -1, "low.bin");
        let ordinary = f.add(&e, "main", 0, "one.bin");
        let second = f.add(&e, "main", 0, "two.bin");
        let high = f.add(&e, "main", 1, "high.bin");
        let other = f.add(&e, "other", 0, "other.bin");
        let aborted = f.add(&e, "main", 1, "cancelled.bin");
        e.action(&aborted.id, "cancel").unwrap();
        e.save_queues(json!([{"id":"main","maxConcurrent":1,
            "order":[low.id,second.id,ordinary.id,high.id]},{"id":"other"}]))
            .unwrap();
        assert_eq!(e.queue_action("main", "start").unwrap(), 4);
        assert_eq!(e.queue_action("main", "start").unwrap(), 0);
        assert_eq!(e.queue_action("other", "start").unwrap(), 1);
        let status = |id: &str| e.jobs().into_iter().find(|j| j.id == id).unwrap();
        assert_eq!(status(&high.id).status, "connecting");
        assert_eq!(status(&other.id).status, "connecting");
        assert!(status(&low.id).waiting_to_start);
        assert_eq!(e.progress(), TransferProgress::Unknown);
        e.action(&high.id, "pause").unwrap();
        let stop = Instant::now() + Duration::from_secs(5);
        while status(&second.id).status != "connecting" {
            assert!(Instant::now() < stop);
            thread::sleep(Duration::from_millis(2));
        }
        assert!(status(&ordinary.id).waiting_to_start);
        assert_eq!(e.queue_action("main", "pause").unwrap(), 3);
        assert_eq!(status(&other.id).status, "connecting");
        assert_eq!(e.queue_action("", "stop_all").unwrap(), 1);
        f.settle(&e);
        assert_eq!(e.progress(), TransferProgress::Idle);
        assert_eq!(status(&aborted.id).status, "cancelled");
        assert!(e
            .jobs()
            .iter()
            .all(|j| !j.waiting_to_start && matches!(j.status.as_str(), "paused" | "cancelled")));
        assert_eq!(e.queue_action("", "pause_all").unwrap(), 0);
    }

    #[test]
    fn moving_a_queue_pending_member_cannot_start_it_in_the_new_queue() {
        let f = Fixture::new();
        let e = f.open();
        e.save_queues(json!([{"id":"main","maxConcurrent":1},{"id":"alternate"}]))
            .unwrap();
        f.add(&e, "main", 0, "first");
        let pending = f.add(&e, "main", 0, "second");
        assert_eq!(e.queue_action("main", "start").unwrap(), 2);
        assert!(e.jobs()[1].waiting_to_start);
        assert!(e.save_queues(json!([{"id":"alternate"}])).is_err());
        let moved = e.update(&pending.id, json!({"queue":"alternate"})).unwrap();
        assert!(!moved.waiting_to_start);
        e.queue_action("main", "stop").unwrap();
        f.settle(&e);
        assert_eq!(e.jobs()[1].status, "queued");
        assert!(!e.jobs()[1].waiting_to_start);
        assert_eq!(e.queue_action("alternate", "start").unwrap(), 1);
        assert_eq!(e.jobs()[1].status, "connecting");
        e.prepare_exit().unwrap();
        f.settle(&e);
    }

    #[test]
    fn schedule_tick_is_durable_idempotent_and_does_not_reactivate_manual_pause() {
        let f = Fixture::new();
        let e = f.open();
        f.add(&e, "main", 0, "item.bin");
        f.add(&e, "", 0, "no-queue.bin");
        let start = LocalMinute::new(2026, 12, 14, 1, 14, 30).unwrap();
        let stop = LocalMinute::new(2026, 12, 14, 1, 14, 35).unwrap();
        e.save_queues(json!([{"id":"main","mode":"once","enabled":true,
            "date":"2026-12-14","startTime":"14:30","stopEnabled":true,"endTime":"14:35"}]))
            .unwrap();
        assert_eq!(e.tick_schedules(start.yesterday()).unwrap(), 0);
        assert_eq!(e.tick_schedules(start).unwrap(), 1);
        assert_eq!(e.tick_schedules(start).unwrap(), 0);
        assert_eq!(e.jobs()[1].status, "queued");
        assert_eq!(e.queue_action("main", "stop").unwrap(), 1);
        f.settle(&e);
        assert_eq!(e.tick_schedules(start).unwrap(), 0);
        drop(e);
        let e = f.open();
        assert_eq!(e.tick_schedules(start).unwrap(), 0);
        assert_eq!(e.jobs()[0].status, "paused");
        assert_eq!(e.queue_action("main", "start").unwrap(), 1);
        assert_eq!(e.tick_schedules(stop).unwrap(), 1);
        f.settle(&e);
        assert_eq!(e.jobs()[0].status, "paused");
        assert_eq!(e.jobs()[1].status, "queued");
    }

    #[test]
    fn cancelling_before_the_first_response_does_not_delete_an_unowned_file() {
        let f = Fixture::new();
        let e = f.open();
        let record = f.add(&e, "main", 0, "pending.bin");
        let part = e.lock().data.by_id(&record.id).unwrap().temp_path();
        std::fs::write(&part, b"not created by this worker").unwrap();
        e.action(&record.id, "start").unwrap();
        assert_eq!(e.jobs()[0].status, "connecting");
        e.action(&record.id, "remove").unwrap();
        f.settle(&e);
        assert_eq!(std::fs::read(part).unwrap(), b"not created by this worker");
    }

    #[test]
    fn shutdown_checkpoints_running_and_waiting_jobs_without_refill() {
        let f = Fixture::new();
        let e = f.open();
        e.save_settings(json!({"maxConcurrent":1})).unwrap();
        let a = f.add(&e, "main", 0, "a");
        f.add(&e, "main", 0, "b");
        e.queue_action("main", "start").unwrap();
        assert!(e.jobs()[1].waiting_to_start);
        e.prepare_exit().unwrap();
        assert!(e.action(&a.id, "resume").is_err());
        assert!(e.queue_action("main", "start").is_err());
        assert!(e.drain_after_exit(Duration::from_secs(2)));
        assert!(e.lock().running.is_empty());
        drop(e);
        let reopened = f.open();
        assert!(reopened
            .jobs()
            .iter()
            .all(|j| j.status == "paused" && !j.waiting_to_start));
        assert_eq!(reopened.progress(), TransferProgress::Idle);
    }

    #[test]
    fn failed_exit_checkpoint_does_not_pause_a_worker_or_poison_retry() {
        let f = Fixture::new();
        let e = f.open();
        let job = f.add(&e, "main", 0, "in-flight.bin");
        e.queue_action("main", "start").unwrap();

        // Only obstruct the disposable fixture's history destination. Renaming
        // over a directory reliably fails even as an administrator on Windows.
        let history = f.dir.path().join("state").join("downloads.json");
        let backup = history.with_extension("bak");
        std::fs::rename(&history, &backup).unwrap();
        std::fs::create_dir(&history).unwrap();
        assert!(e.prepare_exit().is_err());
        {
            let live = e.lock();
            assert!(!live.closing);
            assert!(live.data.by_id(&job.id).unwrap().active_intent);
            assert!(!*live.running.get(&job.id).unwrap().borrow());
        }

        // Equivalent to declining the unsafe-exit dialog and retrying later.
        std::fs::remove_dir(&history).unwrap();
        std::fs::rename(&backup, &history).unwrap();
        e.prepare_exit().unwrap();
        assert!(e.drain_after_exit(Duration::from_secs(2)));
        drop(e);
        let reopened = f.open();
        assert_eq!(reopened.jobs()[0].status, "paused");
    }

    #[test]
    fn exit_drain_is_bounded_even_when_state_is_busy() {
        let f = Fixture::new();
        let e = f.open();
        assert!(!e.drain_after_exit(Duration::ZERO));
        e.prepare_exit().unwrap();
        let guard = e.lock();
        let (send, recv) = std::sync::mpsc::channel();
        let worker = e.clone();
        let waiter = thread::spawn(move || {
            send.send(worker.drain_after_exit(Duration::from_millis(20)))
                .unwrap();
        });
        let result = recv.recv_timeout(Duration::from_secs(2));
        drop(guard);
        waiter.join().unwrap();
        assert_eq!(result, Ok(false));
        assert!(e.drain_after_exit(Duration::ZERO));
        e.prepare_exit().unwrap();
        assert!(e.drain_after_exit(Duration::ZERO));
    }

    #[test]
    fn taskbar_summary_is_weighted_by_bytes_not_file_count() {
        let f = Fixture::new();
        let e = f.open();
        f.add(&e, "main", 0, "small");
        f.add(&e, "main", 0, "large");
        // A pair of genuinely running, intentionally stalled requests. Supply
        // the counters to isolate arithmetic from HTTP timing.
        e.queue_action("main", "start").unwrap();
        {
            let mut l = e.lock();
            let jobs = &mut l.data.jobs;
            jobs[0].job.size = Some(100);
            jobs[0].job.downloaded = 100;
            jobs[1].job.size = Some(900);
            jobs[1].job.downloaded = 100;
        }
        assert_eq!(e.progress(), TransferProgress::Percent(20));
        e.prepare_exit().unwrap();
        f.settle(&e);
    }
}
