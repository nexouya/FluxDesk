// Shared deterministic input generator. No network or downloads.
#[cfg(test)]
pub(crate) mod fd400 {
    use sha2::{Digest, Sha256};
    use std::collections::HashSet;

    pub fn mix(mut x: u64) -> u64 {
        x = x.wrapping_add(0x9e3779b97f4a7c15);
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
        x ^ (x >> 31)
    }

    pub fn run(name: &str, mut case: impl FnMut(u64) -> String) {
        let mut distinct = HashSet::<[u8; 32]>::with_capacity(40_000);
        let mut stream = Sha256::new();
        let now = std::time::Instant::now();
        for i in 0..40_000_u64 {
            let input = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| case(i)))
                .unwrap_or_else(|error| {
                    eprintln!("FD400_FAILURE family={name} input_index={i}");
                    std::panic::resume_unwind(error)
                });
            let key: [u8; 32] = Sha256::digest(input.as_bytes()).into();
            assert!(distinct.insert(key), "duplicate input in {name}, index {i}");
            stream.update(key);
        }
        let ms = now.elapsed().as_millis();
        let fingerprint: String = stream
            .finalize()
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect();
        println!("FD400_DONE {name} {} {ms} {fingerprint}", distinct.len());
    }

    pub fn job(index: u64) -> crate::Job {
        serde_json::from_value(serde_json::json!({
            "id": format!("job{index}"), "name": format!("file{index}.bin"),
            "url": format!("https://source{index}.example/item"),
            "category":"batch","queue":"q1","description":"","downloadDir":"test",
            "path":"test/path.bin","status":"queued","speed":0,"speedLimitKB":0,
            "downloaded":0,"resumable":true,"createdAt":index,"updatedAt":index
        }))
        .unwrap()
    }
}
