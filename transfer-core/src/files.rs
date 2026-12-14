use crate::{model::Store, Msg};
use percent_encoding::percent_decode_str;
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};
use url::Url;

pub(crate) fn normalize_folder(path: &Path) -> Msg<PathBuf> {
    // Reject network/device syntax before metadata lookup, including an ungranted
    // UNC path received through IPC. A picker grant must be a local drive path.
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        {
            return Err("Only local drive directories are supported".into());
        }
    }
    if !path.is_absolute() || !path.is_dir() {
        return Err("Select an existing local directory".into());
    }
    let canonical = fs::canonicalize(path).map_err(io)?;
    #[cfg(windows)]
    {
        // The user-facing field should contain an ordinary drive path, not a UNC/device path.
        let s = canonical.to_str().ok_or("Invalid folder encoding")?;
        let plain = s.strip_prefix(r"\\?\").unwrap_or(s);
        let bytes = plain.as_bytes();
        if bytes.len() < 3
            || !bytes[0].is_ascii_alphabetic()
            || bytes[1] != b':'
            || bytes[2] != b'\\'
        {
            return Err("Only local drive directories are supported".into());
        }
        return Ok(PathBuf::from(plain));
    }
    #[cfg(not(windows))]
    Ok(canonical)
}

pub(crate) fn io(e: std::io::Error) -> String {
    format!("File operation failed: {}", e)
}
fn invalid_char(c: char) -> bool {
    c.is_control()
        || "<>:\"/\\|?*".contains(c)
        || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}')
}
fn reserved(s: &str) -> bool {
    let stem = s
        .split('.')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || (stem.starts_with("COM") || stem.starts_with("LPT"))
        && stem.chars().count() == 4
        && stem.ends_with([
            '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '¹', '²', '³',
        ])
        || matches!(
            s.to_ascii_lowercase().as_str(),
            "desktop.ini" | "autorun.inf"
        )
        || s.to_ascii_lowercase().starts_with(".fluxdesk-")
}
pub(crate) fn name_suggestion(url: &Url) -> String {
    let raw = url
        .path_segments()
        .and_then(|mut p| p.next_back())
        .unwrap_or("");
    let decoded = percent_decode_str(raw).decode_utf8_lossy();
    let clean = decoded
        .trim()
        .trim_end_matches('.')
        .chars()
        .map(|c| if invalid_char(c) { '_' } else { c })
        .collect::<String>();
    if valid_name(&clean).is_ok() {
        clean
    } else {
        "download.bin".to_owned()
    }
}
pub(crate) fn valid_name(s: &str) -> Msg<()> {
    if s.trim().is_empty()
        || s.ends_with([' ', '.'])
        || s.len() > 230
        || s.encode_utf16().count() > 170
        || s.chars().any(invalid_char)
        || reserved(s)
    {
        return Err("Invalid or reserved Windows file name".into());
    }
    Ok(())
}
pub(crate) fn unique_name(
    dir: &Path,
    wanted: &str,
    jobs: &Store,
    excluding: Option<&str>,
) -> Msg<String> {
    valid_name(wanted)?;
    let p = Path::new(wanted);
    let stem = p.file_stem().and_then(OsStr::to_str).unwrap_or("download");
    let ext = p
        .extension()
        .and_then(OsStr::to_str)
        .map(|s| format!(".{s}"))
        .unwrap_or_default();
    for i in 0..10000 {
        let name = if i == 0 {
            wanted.into()
        } else {
            format!("{stem} ({i}){ext}")
        };
        valid_name(&name)?;
        let path = dir.join(&name);
        if !path.try_exists().map_err(io)?
            && !jobs.jobs.iter().any(|r| {
                Some(r.job.id.as_str()) != excluding
                    && r.job.path.eq_ignore_ascii_case(&path.to_string_lossy())
            })
        {
            return Ok(name);
        }
    }
    Err("Too many existing names".into())
}
/// Preserve local files. On Windows MoveFileW fails rather than replacing; hard-link
/// publication gives equivalent no-clobber behavior for the Linux core tests.
pub(crate) fn publish(src: &Path, dest: &Path) -> Result<(), std::io::Error> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::MoveFileW;
        let from: Vec<u16> = src.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<u16> = dest.as_os_str().encode_wide().chain(Some(0)).collect();
        // SAFETY: two null-terminated vectors live through the call. MoveFileW never replaces.
        if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    #[cfg(not(windows))]
    {
        fs::hard_link(src, dest)?;
        let _ = fs::remove_file(src);
    }
    Ok(())
}
pub(crate) fn mark_web(src: &Path) -> Msg<()> {
    #[cfg(windows)]
    {
        let mut stream = src.as_os_str().to_os_string();
        stream.push(":Zone.Identifier");
        match fs::write(PathBuf::from(stream), b"[ZoneTransfer]\r\nZoneId=3\r\n") {
            Ok(()) => (),
            // FAT/exFAT do not support alternate data streams.
            Err(e) if matches!(e.raw_os_error(), Some(1 | 50 | 123)) => (),
            Err(e) => return Err(io(e)),
        }
    }
    #[cfg(not(windows))]
    let _ = src;
    Ok(())
}
pub(crate) fn state_write(dir: &Path, data: &Store) -> Msg<()> {
    let path = dir.join("downloads.json");
    let tmp = dir.join(format!(".state-{}.tmp", uuid::Uuid::new_v4()));
    let write = || -> Msg<()> {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(io)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            f.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(io)?;
        }
        let bytes = serde_json::to_vec(data).map_err(|e| e.to_string())?;
        f.write_all(&bytes).map_err(io)?;
        f.sync_all().map_err(io)?;
        drop(f);
        fs::rename(&tmp, path).map_err(io)
    };
    let r = write();
    if r.is_err() {
        let _ = fs::remove_file(tmp);
    }
    r
}
pub(crate) fn state_read(dir: &Path, default: &Path) -> Msg<Store> {
    let path = dir.join("downloads.json");
    let mut data = match File::open(&path) {
        Ok(f) => serde_json::from_reader::<_, Store>(f)
            .map_err(|e| format!("Cannot read history: {e}"))?,
        Err(e) if e.kind() == ErrorKind::NotFound => Store::fresh(default.to_owned()),
        Err(e) => return Err(io(e)),
    };
    if !data.folders.iter().any(|p| p == default) {
        data.folders.push(default.to_owned());
    }
    if !data.settings.is_object() {
        return Err("Invalid history settings".into());
    }
    if data.folder(None).is_err() {
        data.settings["downloadDir"] = serde_json::json!(default);
    }
    for rec in &mut data.jobs {
        let j = &rec.job;
        if !data.folders.contains(&PathBuf::from(&j.download_dir))
            || uuid::Uuid::parse_str(&j.id).is_err()
            || Path::new(&j.path) != Path::new(&j.download_dir).join(&j.name)
        {
            return Err("Invalid job path in history".into());
        }
        valid_name(&j.name)?;
        crate::model::validate_url(&j.url)?;
        if matches!(j.status.as_str(), "connecting" | "downloading") || rec.active_intent {
            rec.active_intent = false;
            rec.job.status("paused");
        }
        if rec.temp_created && rec.job.status != "completed" {
            if rec.ledger.publishing.is_some()
                && matches!(rec.temp_path().try_exists(), Ok(false))
                && rec.ledger.published(rec)
            {
                rec.job.status("completed");
                rec.job.sha256 = rec.ledger.publishing.take();
                rec.job.downloaded = rec.job.size.unwrap_or_default();
                rec.temp_created = false;
                rec.validator = None;
                rec.ledger = Default::default();
                continue;
            }
            let physical_length = fs::symlink_metadata(rec.temp_path())
                .ok()
                .filter(|m| m.file_type().is_file())
                .map(|m| m.len())
                .unwrap_or(0);
            rec.job.downloaded = rec.ledger.recover(physical_length, rec.job.size);
        }
    }
    Ok(data)
}
