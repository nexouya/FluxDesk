//! Piece selection uses balanced, bounded windows rather than a shrinking
//! fraction of the remaining tail for every single HTTP request. At most one
//! wave is queued; workers that finish promptly pick up further pieces first.
//! Starting a new wave uses current measurements instead of the initial size.
use super::{Span, KIB, MIB, PARALLEL_MIN, PROBE};
use std::{collections::VecDeque, time::Duration};

const MIN_WINDOW: u64 = 256 * KIB;
const MAX_WINDOW: u64 = 32 * MIB;
const ALIGNMENT: u64 = 64 * KIB;

pub(super) struct Planner {
    holes: VecDeque<Span>,
    ready: VecDeque<Span>,
    pub(super) width: u64,
    pub(super) slots: usize,
    ceiling: u64,
    credit: u64,
}

impl Planner {
    pub(super) fn new(holes: VecDeque<Span>, total: u64, cap: usize, retries: u32) -> Self {
        // Small transfers don't benefit from a socket per tiny fragment.
        // Honor explicit user/host caps and back down after network errors.
        let useful = if total < PARALLEL_MIN {
            1
        } else if total < 8 * MIB {
            4
        } else {
            (total / MIB).min(16) as usize
        };
        let slots = cap.clamp(1, useful).div_ceil(1usize << retries.min(4));
        let ceiling = (MAX_WINDOW >> retries.min(4)).max(MIN_WINDOW);
        let width = if total < 4 * MIB {
            PROBE.len()
        } else {
            (8 * MIB).min(ceiling)
        };
        Self {
            holes,
            width,
            slots,
            ceiling,
            ready: VecDeque::new(),
            credit: 0,
        }
    }

    pub(super) fn credit_probe(&mut self, bytes: u64) {
        self.credit = bytes.min(PROBE.len());
    }

    pub(super) fn take(&mut self) -> Option<Span> {
        if let Some(next) = self.ready.pop_front() {
            return Some(next);
        }
        let mut hole = self.holes.pop_front()?;
        if self.slots == 1 || hole.len() <= MIN_WINDOW {
            return Some(hole);
        }
        let available = hole.len();
        let capacity = (self.slots as u64) * self.width;
        // Avoid one trailing request for a nearly empty page. The first
        // request is handled by the probe and fills its own connection.
        let work = if available.saturating_sub(capacity) < MIN_WINDOW {
            available
        } else {
            capacity
        };
        let count = (work / MIN_WINDOW).clamp(1, self.slots as u64);
        // The probe lane only joins after serving its first bytes. On
        // a terminal wave compensate by reducing the final assignment.
        let credit = std::mem::take(&mut self.credit);
        let credit =
            if work == available && count == self.slots as u64 && work >= 2 * MIN_WINDOW * count {
                credit
            } else {
                0
            };
        let end = hole.start + work;
        let mut at = hole.start;
        for n in 0..count {
            let left = end - at;
            let workers = count - n;
            let len = if workers == 1 {
                left
            } else {
                // Balance *all* remaining slots, not the original slot count.
                // Align IO so the last worker isn't left with all large spans.
                let units = ((left + credit) / ALIGNMENT).div_ceil(workers);
                units * ALIGNMENT
            };
            self.ready.push_back(Span {
                start: at,
                end: at + len,
            });
            at += len;
        }
        if end < hole.end {
            hole.start = end;
            self.holes.push_front(hole);
        }
        self.ready.pop_front()
    }

    pub(super) fn measured(&mut self, bytes: u64, elapsed: Duration) {
        // A short initial probe is not representative of a sustained transfer.
        if bytes < MIN_WINDOW && elapsed < Duration::from_millis(250) {
            return;
        }
        let target = (bytes as f64 * 1.5 / elapsed.as_secs_f64().max(0.001)) as u64;
        let smooth = (self.width * 3 + target.clamp(MIN_WINDOW, self.ceiling)) / 4;
        self.width = (smooth / ALIGNMENT * ALIGNMENT).clamp(MIN_WINDOW, self.ceiling);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_waves_cover_every_hole_once_even_when_speeds_vary() {
        for cap in [1, 2, 3, 4, 7, 12, 16] {
            for bytes in [
                1,
                128 * KIB,
                MIN_WINDOW + 1,
                2 * MIB,
                8 * MIB - 1,
                16 * MIB + 9,
                512 * MIB + 999,
                2_000 * MIB + 713,
            ] {
                for retry in [0, 2, 8] {
                    let start = u64::MAX - bytes;
                    let mut p = Planner::new(
                        [Span {
                            start,
                            end: u64::MAX,
                        }]
                        .into(),
                        bytes,
                        cap,
                        retry,
                    );
                    assert!(p.slots >= 1 && p.slots <= cap);
                    let mut cursor = start;
                    let mut n = 0;
                    while let Some(s) = p.take() {
                        assert_eq!(s.start, cursor);
                        assert!(s.end > s.start);
                        assert!(p.ready.len() < p.slots);
                        cursor = s.end;
                        p.measured(
                            s.len(),
                            Duration::from_millis(if n % 3 == 1 { 5 } else { 9_000 }),
                        );
                        n += 1;
                    }
                    assert_eq!(cursor, u64::MAX);
                }
            }
        }
    }

    #[test]
    fn high_latency_tail_needs_one_balanced_wave_not_a_geometric_series() {
        for cap in [4, 12, 16] {
            let total = 32 * MIB + 21;
            let mut p = Planner::new(
                [Span {
                    start: PROBE.end,
                    end: total,
                }]
                .into(),
                total,
                cap,
                0,
            );
            let sizes = std::iter::from_fn(|| p.take())
                .map(Span::len)
                .collect::<Vec<_>>();
            assert_eq!(sizes.len(), cap);
            assert_eq!(sizes.iter().sum::<u64>(), total - PROBE.len());
            assert!(sizes.iter().max().unwrap() - sizes.iter().min().unwrap() <= ALIGNMENT * 2);
        }
    }

    #[test]
    fn low_caps_and_backoff_are_honored_even_on_big_files() {
        for (bytes, cap, retries, expected) in [
            (MIB, 16, 0, 1),
            (4 * MIB, 12, 0, 4),
            (128 * MIB, 12, 0, 12),
            (64 * MIB, 3, 0, 3),
            (128 * MIB, 12, 1, 6),
            (128 * MIB, 12, 4, 1),
            (128 * MIB, 1, 0, 1),
        ] {
            assert_eq!(
                Planner::new(VecDeque::new(), bytes, cap, retries).slots,
                expected
            );
        }
    }

    #[test]
    fn pre_served_probe_is_credited_to_the_last_lane() {
        for n in [2u64, 4, 8, 12, 16] {
            let mut p = Planner::new(
                [Span {
                    start: PROBE.end,
                    end: 8 * MIB * n,
                }]
                .into(),
                8 * MIB * n,
                n as usize,
                0,
            );
            p.credit_probe(PROBE.len());
            let mut sizes = std::iter::from_fn(|| p.take())
                .map(Span::len)
                .collect::<Vec<_>>();
            assert_eq!(sizes.len(), n as usize);
            *sizes.last_mut().unwrap() += PROBE.len();
            assert!(sizes.iter().all(|&size| size == 8 * MIB));
        }
    }
}
