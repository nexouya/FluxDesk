#[cfg(test)]
mod fd400_http {
    use super::*;
    use crate::fd400::{mix, run};
    use std::time::UNIX_EPOCH;

    #[test]
    fn content_range() {
        run("content_range", |i| {
            let n = 1 + mix(i) % 2_000_000;
            let start = if i % 2 == 0 {
                i * 4_000_000
            } else {
                u64::MAX - (i + 1) * 4_000_000
            };
            let end = start + n;
            let mut req = Span { start, end };
            let mut total = end + 17;
            let mut known = Some(total);
            let mut len = Some(n);
            let mut value = format!("bytes {start}-{}/{total}", end - 1);
            let tag = i % 16;
            match tag {
                0 => (),
                1 => {
                    known = None;
                    len = None;
                }
                2 => {
                    value = value.replace("bytes", "BYTES");
                }
                3 => {
                    total = end;
                    known = Some(total);
                    req.end = end + 17;
                    value = format!("bytes {start}-{}/{total}", end - 1);
                }
                4 => req.start += 1,
                5 => req.end += 1,
                6 => known = Some(total - 1),
                7 => len = Some(n + 1),
                8 => value = value.replace("bytes", "items"),
                9 => value = format!("bytes {start}-18446744073709551615/{total}"),
                10 => value = format!("bytes {start}-{end}/*"),
                11 => value = format!("bytes +{start}-{}/{total}", end - 1),
                12 => value = format!("bytes {start}-{}/{total}x", end - 1),
                13 => value = format!("bytes {start}-{}/{}", end - 1, start),
                14 => value = format!("bytes {start}-{start}/"),
                _ => value = format!("bytes {start}-{end}/{total}, {start}-{end}/{total}"),
            }
            assert_eq!(
                checked_range(&value, req, known, len),
                (tag < 4).then_some(total)
            );
            format!("{value}|{req:?}|{known:?}|{len:?}")
        })
    }

    #[test]
    fn resume_validator() {
        run("resume_validator", |i| {
            let mut h = HeaderMap::new();
            let tag = format!("\"part-{i:x}-{}\"", mix(i));
            let time = UNIX_EPOCH + Duration::from_secs(1_400_000_000 + i * 3600);
            let modified = httpdate::fmt_http_date(time);
            let diff = [60, 59, 1, 0, 61, 3600][(i % 6) as usize];
            let date = httpdate::fmt_http_date(time + Duration::from_secs(diff));
            let typ = (i / 6) % 11;
            h.insert(LAST_MODIFIED, modified.parse().unwrap());
            h.insert(DATE, date.parse().unwrap());
            let expected = match typ {
                0 | 1 => {
                    h.insert(ETAG, tag.parse().unwrap());
                    Some(tag)
                }
                2 => {
                    h.insert(ETAG, format!("W/{tag}").parse().unwrap());
                    None
                }
                3 => {
                    h.insert(ETAG, format!("bad-{i}").parse().unwrap());
                    None
                }
                4 => {
                    h.append(ETAG, tag.parse().unwrap());
                    h.append(ETAG, tag.parse().unwrap());
                    None
                }
                5 => {
                    h.insert(ETAG, format!("\"space {i}\"").parse().unwrap());
                    None
                }
                6 => {
                    h.remove(DATE);
                    None
                }
                7 => {
                    h.append(DATE, date.parse().unwrap());
                    None
                }
                8 => {
                    h.insert(
                        DATE,
                        httpdate::fmt_http_date(time - Duration::from_secs(61))
                            .parse()
                            .unwrap(),
                    );
                    None
                }
                _ => (diff >= 60).then_some(modified),
            };
            assert_eq!(validator(&h), expected);
            format!("{h:?}")
        })
    }

    #[test]
    fn representation_digest() {
        run("representation_digest", |i| {
            let mut h = HeaderMap::new();
            let field = if i % 2 == 0 {
                "repr-digest"
            } else {
                "content-digest"
            };
            let mut bytes = [0_u8; 32];
            for j in 0..4 {
                bytes[j * 8..j * 8 + 8].copy_from_slice(&mix(i * 4 + j as u64).to_be_bytes());
            }
            let encoded = STANDARD.encode(bytes);
            let member = format!("sha-256=:{encoded}:");
            let typ = (i / 2) % 10;
            let v = match typ {
                0 => member.clone(),
                1 => format!("{member};tag=1"),
                2 => format!("sha-512=:AA==:, {member}"),
                3 => format!("sha-512=:{encoded}:"),
                4 => format!("sha-256={encoded}"),
                5 => format!("sha-256=:{}:", STANDARD.encode(&bytes[..31])),
                6 => format!("sha-256=:{encoded}!:"),
                7 => format!("{member}, {member}"),
                8 => {
                    h.append(field, member.parse().unwrap());
                    member
                }
                _ => format!("sha-256=:{encoded}"),
            };
            h.append(field, v.parse().unwrap());
            let result = digest(&h, field);
            match typ {
                0..=2 => {
                    let expected: String = bytes.iter().map(|b| format!("{:02x}", b)).collect();
                    assert_eq!(result.unwrap(), Some(expected));
                }
                3 => assert_eq!(result.unwrap(), None),
                _ => assert!(result.is_err(), "malformed digest accepted"),
            }
            format!("{h:?}")
        })
    }
}
