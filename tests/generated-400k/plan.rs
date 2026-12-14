#[cfg(test)]
mod fd400_plan {
    use super::*;
    use crate::fd400::{mix, run};

    #[test]
    fn adaptive_coverage() {
        run("adaptive_coverage", |i| {
            let r = mix(i);
            let cap = (i % 16 + 1) as usize;
            let retry = [0, 0, 0, 0, 1, 2, 3, 4, 8, 64][(i / 16 % 10) as usize];
            let len = match (i / 160) % 10 {
                0 => 1 + r % (256 * KIB),
                1 => MIN_WINDOW - 2 + r % 5,
                2 => 2 * MIB - 2 + r % 5,
                3 => 4 * MIB - 2 + r % 5,
                4 => 8 * MIB - 2 + r % 5,
                5 => (1 << 32) + r % (8 * MIB),
                _ => 1 + r % (256 * MIB),
            };
            let tail = 1 + mix(r) % (4 * MIB);
            let saved = i + 1;
            let base = if i % 5 == 0 {
                u64::MAX - len - saved - tail
            } else {
                0
            };
            let split = base + len;
            let total = split + saved + tail;
            let holes = [
                Span {
                    start: base,
                    end: split,
                },
                Span {
                    start: split + saved,
                    end: total,
                },
            ];
            let mut p = Planner::new(holes.into(), total, cap, retry);
            let fresh = Planner::new(holes.into(), total, cap, 0);
            assert!((1..=cap).contains(&p.slots) && p.slots <= fresh.slots);
            let credit = [0, 1, PROBE.len() / 2, PROBE.len()][(r % 4) as usize];
            p.credit_probe(credit);
            let mut steps = 0_u64;
            for expected in holes {
                let mut cursor = expected.start;
                while cursor < expected.end {
                    let s = p.take().expect("lost a hole");
                    assert_eq!(s.start, cursor);
                    assert!(
                        s.end > s.start && s.end <= expected.end,
                        "{s:?} vs {expected:?}"
                    );
                    assert!(p.ready.len() < p.slots);
                    let elapsed_us =
                        [0, 1000, 30_000, 500_000, 10_000_000][((steps + r % 5) % 5) as usize];
                    p.measured(s.len(), Duration::from_micros(elapsed_us));
                    assert!((MIN_WINDOW..=MAX_WINDOW).contains(&p.width));
                    assert_eq!(p.width % ALIGNMENT, 0);
                    cursor = s.end;
                    steps += 1;
                    assert!(steps < 100_000, "no bounded progress");
                }
            }
            assert!(p.take().is_none());
            format!("{holes:?}|{cap}|{retry}|{credit}|{}", r % 5)
        })
    }
}
