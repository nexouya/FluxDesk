#[cfg(test)]
mod fd400_model {
    use super::*;
    use crate::fd400::{job, mix, run};

    #[test]
    fn host_limits() {
        run("host_limits", |i| {
            let global = 1 + mix(i) % 16;
            let limit = 1 + (global + mix(i + 1) % 15) % 16;
            let h = format!("edge-{i}.example");
            let mut settings = json!({"connections":global,"retryCount":i%9,
                "connectionRules":[{"host":format!(" {}. ",h.to_ascii_uppercase()),"connections":limit}]});
            let typ = (i / 9) % 12;
            match typ {
                0..=3 => (),
                4 => settings["connections"] = json!(0),
                5 => settings["retryCount"] = json!(9 + i % 51),
                6 => settings["connectionRules"][0]["connections"] = json!(17),
                7 => settings["connectionRules"][0]["host"] = json!(format!("*.{h}")),
                8 => settings["connectionRules"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"host":h,"connections":global})),
                9 => settings["connectionRules"][0]["host"] = json!(format!("host..{h}")),
                10 => {
                    settings["connectionRules"][0]["host"] =
                        json!(format!("{}.{h}", "d".repeat(64)))
                }
                _ => settings["connections"] = json!(format!("{global}")),
            }
            let input = settings.to_string();
            assert_eq!(validate_transfer_settings(&mut settings).is_ok(), typ < 4);
            if typ < 4 {
                let mut store = Store::fresh(PathBuf::new());
                store.settings = settings;
                assert_eq!(store.settings["connectionRules"][0]["host"], h);
                for url in [
                    format!("https://{h}/a"),
                    format!("http://{}.:8080/file", h.to_ascii_uppercase()),
                ] {
                    assert_eq!(store.connections_for(&url), limit as usize);
                }
                assert_eq!(
                    store.connections_for(&format!("https://sub.{h}/a")),
                    global as usize
                );
                assert_eq!(
                    store.connections_for(&format!("https://{h}.invalid/a")),
                    global as usize
                );
            }
            input
        })
    }

    #[test]
    fn mirror_identity() {
        run("mirror_identity", |i| {
            let mut item = job(i);
            item.priority = (i % 3) as i8 - 1;
            let n = 1 + mix(i) % 8;
            let expected = format!("{:064x}", mix(i));
            item.expected_sha256 = Some(format!("  {}  ", expected.to_ascii_uppercase()));
            item.mirrors = (0..n)
                .map(|n| format!("https://M{n}-{i}.example/item#fragment"))
                .collect();
            let mode = (i / 3) % 12;
            let auth = mode == 4 || mode == 2;
            match mode {
                0 | 1 => (),
                2 => item.mirrors.clear(),
                3 => item.expected_sha256 = None,
                4 => (),
                5 => item.mirrors[0] = format!("{}#alternate", item.url),
                6 => {
                    item.mirrors = (0..9)
                        .map(|m| format!("https://a{m}-{i}.example/item"))
                        .collect()
                }
                7 => item.mirrors[0] = format!("ftp://m{i}.example/file"),
                8 => item.expected_sha256 = Some(expected[..63].to_owned()),
                9 => item.expected_sha256 = Some(format!("{}g", &expected[1..])),
                10 => item
                    .mirrors
                    .push(format!("https://m0-{i}.example/item#other-fragment")),
                _ => item.priority = if i % 2 == 0 { -2 } else { 2 },
            }
            let input = serde_json::to_string(&(
                auth,
                &item.url,
                &item.mirrors,
                &item.expected_sha256,
                item.priority,
            ))
            .unwrap();
            assert_eq!(normalize_integrity(&mut item, auth).is_ok(), mode < 3);
            if mode < 3 {
                assert_eq!(item.expected_sha256.as_deref(), Some(expected.as_str()));
                if auth {
                    assert!(item.mirrors.is_empty())
                } else {
                    let urls: Vec<_> = (0..n)
                        .map(|m| format!("https://m{m}-{i}.example/item"))
                        .collect();
                    assert_eq!(item.mirrors, urls);
                }
            }
            input
        })
    }
}
