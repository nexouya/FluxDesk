//! The clock and taskbar are both native. WebView background timer throttling
//! does not stall the queue, and exiting the application stops the worker.
#[cfg(windows)]
use flux_transfer::TransferProgress;
use flux_transfer::{Engine, LocalMinute};
use std::{io, sync::mpsc, thread, time::Duration};
#[cfg(windows)]
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{Emitter, Manager, WebviewWindow};
#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::SYSTEMTIME,
    System::SystemInformation::GetLocalTime,
    UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO,
    },
};

pub struct Clock(mpsc::Sender<()>);

impl Clock {
    pub fn stop(&self) {
        let _ = self.0.send(());
    }
}

#[cfg(windows)]
fn local_minute() -> Option<LocalMinute> {
    let mut t = SYSTEMTIME::default();
    // SAFETY: GetLocalTime writes a complete SYSTEMTIME into this stack value.
    unsafe { GetLocalTime(&mut t) };
    LocalMinute::new(t.wYear, t.wMonth, t.wDay, t.wDayOfWeek, t.wHour, t.wMinute)
}

#[cfg(target_os = "linux")]
fn local_minute() -> Option<LocalMinute> {
    let t = gtk::glib::DateTime::now_local().ok()?;
    LocalMinute::new(
        t.year().try_into().ok()?,
        t.month().try_into().ok()?,
        t.day_of_month().try_into().ok()?,
        (t.day_of_week() % 7).try_into().ok()?, // GLib Monday=1, local engine Sunday=0.
        t.hour().try_into().ok()?,
        t.minute().try_into().ok()?,
    )
}

pub fn start_clock(engine: Engine, window: WebviewWindow) -> io::Result<Clock> {
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .name("flux-desktop-clock".into())
        .spawn(move || {
            let mut warning = None;
            #[cfg(windows)]
            let mut shown = None;
            let mut tray = crate::tray::Reporter::default();
            loop {
                if let Some(now) = local_minute() {
                    match engine.tick_schedules(now) {
                        Ok(_) => warning = None,
                        Err(error) if warning != Some(now) => {
                            warning = Some(now);
                            let _ = window
                                .emit("schedule-error", format!("FluxDesk · Schedule: {error}"));
                        }
                        _ => (),
                    }
                }
                let progress = engine.progress();
                tray.update(window.app_handle(), progress);
                #[cfg(windows)]
                if shown != Some(progress) {
                    let (status, progress_value) = match progress {
                        TransferProgress::Idle => (ProgressBarStatus::None, None),
                        TransferProgress::Unknown => (ProgressBarStatus::Indeterminate, None),
                        TransferProgress::Percent(p) => (ProgressBarStatus::Normal, Some(p)),
                    };
                    // This familiar native cue is supplementary, not transfer state.
                    if window
                        .set_progress_bar(ProgressBarState {
                            status: Some(status),
                            progress: progress_value,
                        })
                        .is_ok()
                    {
                        shown = Some(progress);
                    }
                }
                match rx.recv_timeout(Duration::from_secs(1)) {
                    Err(mpsc::RecvTimeoutError::Timeout) => (),
                    _ => break,
                }
            }
        })?;
    Ok(Clock(tx))
}

/// If the final checkpoint could not be saved, default to keeping the app open.
pub fn confirm_unsaved_exit(app: &tauri::AppHandle, engine: &Engine, error: &str) -> bool {
    let question = if engine.settings()["language"] == "en" {
        "Could not save transfer progress. Exit anyway?"
    } else {
        "ذخیرهٔ پیشرفت دانلود انجام نشد. با این حال خارج می‌شوید؟"
    };
    #[cfg(windows)]
    {
        let _ = app;
        let title: Vec<u16> = "FluxDesk".encode_utf16().chain(Some(0)).collect();
        let message: Vec<u16> = format!("{question}\n\n{error}")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        // SAFETY: both UTF-16 strings have NUL terminators and outlive MessageBoxW.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                message.as_ptr(),
                title.as_ptr(),
                MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING | MB_SETFOREGROUND,
            ) == IDYES
        }
    }
    #[cfg(target_os = "linux")]
    {
        crate::linux::confirm_exit(app, format!("{question}\n\n{error}"))
    }
}
