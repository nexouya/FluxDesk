#[cfg(test)]
mod fd400_files {
    use super::*;
    use crate::fd400::run;

    #[test]
    fn filename_policy() {
        run("filename_policy", |i| {
            let t = i % 16;
            let n = format!("{i:05}");
            let bad = [
                '<', '>', ':', '"', '/', '\\', '|', '?', '*', '\0', '\u{202e}', '\u{2067}', '\n',
                '\u{200f}',
            ];
            let candidate = match t {
                0 => format!("دانلود-{n}.bin"),
                1 => format!("archive {n}.tar.gz"),
                2 => format!("{}{}", "a".repeat(165), n), // 170 UTF-16 units
                3 => format!("{}b{n}", "س".repeat(112)),  // 230 UTF-8 bytes
                4 => format!("{}ب{n}", "س".repeat(112)),  // 231 UTF-8 bytes
                5 => format!("{}{}", "a".repeat(166), n),
                6 => format!("lPt{}.x{n}", (i / 16) % 10),
                7 => format!("com².{n}"),
                8 => format!("Aux .{n}.txt"),
                9 => format!(".fLuxDesk-{n}.part"),
                10 => format!("{n}.txt "),
                11 => format!("{n}."),
                _ => format!("a{}{n}.bin", bad[(i / 16 % bad.len() as u64) as usize]),
            };
            assert_eq!(valid_name(&candidate).is_ok(), t < 4, "{candidate:?}");
            let encoded: String = candidate
                .as_bytes()
                .iter()
                .map(|b| format!("%{b:02X}"))
                .collect();
            let url = Url::parse(&format!("https://files.example/pack/{encoded}?v=2")).unwrap();
            let suggested = name_suggestion(&url);
            assert!(valid_name(&suggested).is_ok());
            if t < 4 {
                assert_eq!(suggested, candidate);
            }
            if (4..=9).contains(&t) {
                assert_eq!(suggested, "download.bin");
            }
            candidate
        })
    }
}
