#[cfg(test)]
mod fd400_schedule {
    use super::*;
    use crate::fd400::{job, mix, run};
    use serde_json::json;
    use std::time::{Duration, UNIX_EPOCH};

    // The dependency formats a Unix timestamp independently of the app's calendar.
    fn date(epoch_day: u64) -> (u16, u16, u16, String) {
        let d = httpdate::fmt_http_date(UNIX_EPOCH + Duration::from_secs(86400 * epoch_day));
        let months = [
            "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
        ];
        let month = months.iter().position(|&m| m == &d[8..11]).unwrap() as u16 + 1;
        let day = d[5..7].parse::<u16>().unwrap();
        let year = d[12..16].parse::<u16>().unwrap();
        (year, month, day, format!("{year:04}-{month:02}-{day:02}"))
    }

    #[test]
    fn overnight_calendar() {
        run("overnight_calendar", |i| {
            let days = 9500 + i; // includes 2000-02-29 and 2100-03-01
            let (y, m, d, now_date) = date(days);
            let prev = date(days - 1).3;
            let wd = ((days + 4) % 7) as u16;
            let minute = (mix(i) % 60) as u16;
            let now = LocalMinute::new(y, m, d, wd, 2, minute).unwrap();
            assert_eq!(now.date(), now_date);
            assert_eq!(now.yesterday().date(), prev);
            assert_eq!(now.yesterday().weekday, (wd + 6) % 7);
            let stop = format!("02:{minute:02}");
            let mut q = json!({"enabled":true,"stopEnabled":true,"mode":"once","date":prev,"startTime":"21:19","endTime":stop});
            assert!(due(&q, now, &stop, true));
            assert!(!due(&q, now, "06:00", true));
            q["date"] = json!(now_date);
            assert!(!due(&q, now, &stop, true));
            q["mode"] = json!("weekly");
            q["days"] = json!([(wd + 6) % 7]);
            assert!(due(&q, now, &stop, true));
            q["days"] = json!([wd]);
            assert!(!due(&q, now, &stop, true));
            q["mode"] = json!("daily");
            assert!(due(&q, now, &stop, true));
            q["stopEnabled"] = json!(false);
            assert!(!due(&q, now, &stop, true));
            q["enabled"] = json!(false);
            assert!(!due(&q, now, "21:19", false));
            format!("{now_date}|{wd}|{stop}")
        })
    }

    #[test]
    fn queue_choice() {
        run("queue_choice", |i| {
            let mut live = Live {
                data: Store::fresh(Default::default()),
                running: Default::default(),
                owned: Default::default(),
                credentials: Default::default(),
                closing: false,
            };
            let mut candidates = Vec::new();
            let mut queues = Vec::new();
            for group in 0..3_usize {
                let q = format!("q{group}");
                let cap = 1 + (mix(7 * i + group as u64) % 3) as usize;
                let mut order = vec![0, 1, 2, 3];
                order.rotate_left((mix(13 * i + group as u64) % 4) as usize);
                if (i + group as u64) % 3 == 0 {
                    order.reverse();
                }
                let mut ready = Vec::new();
                let mut busy = 0;
                let mut names = Vec::new();
                for local in 0..4_usize {
                    let ix = 4 * group + local;
                    let uid = 12 * i + ix as u64;
                    let bits = mix(uid);
                    let mut j = job(uid);
                    j.queue = q.clone();
                    j.priority = (bits % 3) as i8 - 1;
                    j.created_at = i * 100 + (bits >> 6) % 9;
                    let intent = (bits >> 3) % 6 != 0;
                    let running = (bits >> 10) % 5 == 0;
                    let paused = (bits >> 14) % 7 == 0;
                    if running {
                        busy += 1;
                        live.running
                            .insert(j.id.clone(), tokio::sync::watch::channel(false).0);
                    }
                    if paused {
                        j.status = "paused".into();
                    }
                    if !running && !paused && intent {
                        ready.push(local);
                    }
                    names.push(j.id.clone());
                    live.data.jobs.push(crate::Record {
                        job: j,
                        validator: None,
                        active_intent: intent,
                        queue_intent: false,
                        temp_created: false,
                        ledger: Default::default(),
                    });
                }
                let names_in_order: Vec<_> = order.iter().map(|&j| &names[j]).collect();
                queues.push(json!({"id":q,"maxConcurrent":cap,"order":names_in_order}));
                if busy >= cap {
                    continue;
                }
                // Reference policy: scan by priority, then user order. Do not reuse the implementation's rank map.
                'pick: for priority in [1, 0, -1] {
                    for &j in &order {
                        let ix = group * 4 + j;
                        let job = &live.data.jobs[ix].job;
                        if ready.contains(&j) && job.priority == priority {
                            candidates.push((priority, job.created_at, ix));
                            break 'pick;
                        }
                    }
                }
            }
            live.data.queues = Value::Array(queues);
            let mut expected = None;
            for wanted in [1, 0, -1] {
                let oldest = candidates
                    .iter()
                    .filter(|&&(p, _, _)| p == wanted)
                    .map(|&(_, t, _)| t)
                    .min();
                if let Some(stamp) = oldest {
                    expected = candidates
                        .iter()
                        .find(|&&(p, t, _)| p == wanted && t == stamp)
                        .map(|x| x.2);
                    break;
                }
            }
            assert_eq!(next_job(&live), expected);
            let inputs: Vec<_> = live
                .data
                .jobs
                .iter()
                .map(|r| {
                    (
                        &r.job.id,
                        r.job.priority,
                        r.job.created_at,
                        &r.job.status,
                        r.active_intent,
                        live.running.contains_key(&r.job.id),
                    )
                })
                .collect();
            serde_json::to_string(&(&live.data.queues, inputs)).unwrap()
        })
    }
}
