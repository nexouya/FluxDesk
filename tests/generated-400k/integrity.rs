#[cfg(test)]
mod fd400_integrity {
    use super::*;
    use crate::fd400::{mix, run};

    #[test]
    fn saved_intervals() {
        run("saved_intervals", |i| {
            // A dense, independent 256-byte validity map checks a sparse ledger.
            let base = if i % 2 == 0 {
                1024 * i
            } else {
                u64::MAX - 1024 * (i + 1)
            };
            let end = base + 256;
            let disk = base + 128 + mix(i) % 129;
            let total = (i % 4 != 0).then_some(end - mix(i + 1) % 33);
            let horizon = disk.min(total.unwrap_or(disk)) - base;
            let mut bitmap = [false; 256];
            let mut l = Ledger::default();
            for j in 0..14_u64 {
                let bits = mix(i * 23 + j);
                let s = (j * 17 + bits % 6) as usize;
                let n = ((bits >> 7) % 37) as usize;
                let valid = bits % 11 != 0;
                let good = (bits >> 11) % 9 != 0;
                let hash = if good {
                    "A5".repeat(32)
                } else if bits % 2 == 0 {
                    "x".repeat(64)
                } else {
                    "0".repeat(63)
                };
                if valid
                    && good
                    && n != 0
                    && s + n <= horizon as usize
                    && bitmap[s..s + n].iter().all(|&b| !b)
                {
                    bitmap[s..s + n].fill(true);
                }
                l.pieces.insert(
                    base + s as u64,
                    Piece {
                        len: n as u64,
                        hash,
                        valid,
                    },
                );
            }
            l.pieces.insert(
                u64::MAX - 2,
                Piece {
                    len: 9,
                    hash: "b".repeat(64),
                    valid: true,
                },
            );
            let input = serde_json::to_string(&(disk, total, &l)).unwrap();
            let expected = bitmap.iter().filter(|&&b| b).count() as u64;
            assert_eq!(l.recover(disk, total), expected);
            let mut holes = VecDeque::new();
            let mut open = (base > 0).then_some(0_u64);
            for (n, covered) in bitmap.into_iter().enumerate() {
                let position = base + n as u64;
                if covered {
                    if let Some(start) = open.take() {
                        holes.push_back(Span {
                            start,
                            end: position,
                        });
                    }
                } else {
                    open.get_or_insert(position);
                }
            }
            if let Some(start) = open {
                holes.push_back(Span { start, end });
            }
            assert_eq!(l.gaps(end), holes);
            assert_eq!(l.recover(disk, total), expected, "not idempotent");
            assert_eq!(l.gaps(end), holes);
            input
        })
    }
}
