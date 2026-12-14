//! One notification icon per running app, never per task WebView.
//! Tauri owns its lifetime and dispatches native menu events to this module.
use crate::{
    desktop,
    tray_lifecycle::{self as policy, Action, ExitGate, Status},
};
use flux_transfer::{Engine, TransferProgress};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, Wry,
};

#[cfg(windows)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};

const TRAY_ID: &str = "fluxdesk-tray";

struct Items {
    english: AtomicBool,
    status: MenuItem<Wry>,
    show: MenuItem<Wry>,
    hide: MenuItem<Wry>,
    exit: MenuItem<Wry>,
}

fn hide_label(english: bool) -> &'static str {
    #[cfg(windows)]
    {
        policy::labels(english).hide
    }
    #[cfg(target_os = "linux")]
    {
        if english {
            "Minimize FluxDesk"
        } else {
            "کوچک کردن FluxDesk"
        }
    }
}

pub fn install(app: &AppHandle, english: bool) -> Result<(), Box<dyn std::error::Error>> {
    let icon = app
        .default_window_icon()
        .ok_or_else(|| std::io::Error::other("Missing FluxDesk icon"))?
        .clone();
    let tooltip = Status::Ready.tooltip(english);
    let labels = policy::labels(english);
    let item =
        |id: &str, label: &str, enabled| MenuItem::with_id(app, id, label, enabled, None::<&str>);
    let items = Items {
        english: AtomicBool::new(english),
        status: item("fluxdesk-tray-status", &tooltip, false)?,
        show: item(policy::SHOW, labels.show, true)?,
        hide: item(policy::HIDE, hide_label(english), true)?,
        exit: item(policy::EXIT, labels.exit, true)?,
    };
    let group = PredefinedMenuItem::separator(app)?;
    let end = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &items.status,
            &group,
            &items.show,
            &items.hide,
            &end,
            &items.exit,
        ],
    )?;
    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .on_menu_event(
            |app, event| match policy::menu_action(event.id().as_ref()) {
                Action::Show => show_main(app),
                Action::Hide => hide_main(app),
                Action::Exit => request_exit(app),
                Action::Ignore => {}
            },
        );
    #[cfg(windows)]
    let builder = builder
        .tooltip(&tooltip)
        .show_menu_on_left_click(false)
        .show_menu_on_right_click(true)
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                }
            ) {
                // Restore is idempotent: double-clicking must never re-hide.
                show_main(tray.app_handle());
            }
        });
    builder.build(app)?;
    app.manage(items);
    Ok(())
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        if window.is_minimized().unwrap_or(true) {
            let _ = window.unminimize();
        }
        let _ = window.set_focus();
    }
}

/// A Rust handle alone does not prove Explorer has an entry. NIM_MODIFY
/// fails while the icon is absent (for example during an Explorer restart).
/// Checking the tooltip works even for an icon in the taskbar overflow.
#[cfg(windows)]
pub fn available(app: &AppHandle) -> bool {
    app.try_state::<Items>()
        .and_then(|items| items.status.text().ok())
        .zip(app.tray_by_id(TRAY_ID))
        .is_some_and(|(tooltip, icon)| icon.set_tooltip(Some(tooltip)).is_ok())
}

#[cfg(target_os = "linux")]
pub fn available(app: &AppHandle) -> bool {
    app.try_state::<Items>().is_some()
        && app.tray_by_id(TRAY_ID).is_some()
        && crate::linux::tray_host_present()
}

fn hide_main(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // Minimize to the taskbar instead of stranding an invisible window.
    #[cfg(windows)]
    let can_hide = available(app);
    #[cfg(target_os = "linux")]
    let can_hide = false; // Visible in the task switcher even if the panel disappears.
    if !can_hide || window.hide().is_err() {
        let _ = window.minimize();
    }
}

pub fn on_close(window: &tauri::Window, api: &tauri::CloseRequestApi) {
    let app = window.app_handle();
    #[cfg(windows)]
    let installed = app.try_state::<Items>().is_some();
    #[cfg(target_os = "linux")]
    let installed = available(app);
    match policy::close_action(window.label(), installed) {
        Action::Hide => {
            api.prevent_close();
            hide_main(app);
        }
        Action::Exit => {
            // Startup without Explorer/tray support retains the normal exit path.
            api.prevent_close();
            request_exit(app);
        }
        _ => {} // Detached windows close independently, without stopping a job.
    }
}

/// Called from both File > Exit and the native tray. Do all filesystem work
/// off the UI thread. Only a successful save or explicit override can quit.
pub fn request_exit(app: &AppHandle) {
    if !app.state::<ExitGate>().try_begin() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let engine = app.state::<Engine>().inner().clone();
        let dialog_app = app.clone();
        let may_exit = tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = engine.prepare_exit() {
                // The native confirmation is modal: it also belongs off the
                // async runtime and GUI threads, with no engine lock held.
                return desktop::confirm_unsaved_exit(&dialog_app, &engine, &error);
            }
            if !engine.drain_after_exit(std::time::Duration::from_secs(2)) {
                eprintln!("Transfer checkpoint saved; worker grace period elapsed");
            }
            true
        })
        .await
        .unwrap_or(false);
        if !may_exit {
            app.state::<ExitGate>().cancel();
            show_main(&app);
            return;
        }
        if let Some(clock) = app.try_state::<desktop::Clock>() {
            clock.stop();
        }
        // Request a normal Tauri shutdown, including all detached windows
        // and the notification icon. Do not kill the process from the menu.
        app.exit(0);
    });
}

pub fn language_changed(app: &AppHandle, english: bool) {
    if let Some(items) = app.try_state::<Items>() {
        items.english.store(english, Ordering::Release);
    }
}

/// Run only from the native clock. No timer in a hidden WebView, engine lock
/// held over a GUI call, or notification shell requests for unchanged values.
#[derive(Default)]
pub struct Reporter(Option<(bool, Status)>);

impl Reporter {
    pub fn update(&mut self, app: &AppHandle, progress: TransferProgress) {
        let Some(items) = app.try_state::<Items>() else {
            return;
        };
        let english = items.english.load(Ordering::Acquire);
        let status = match progress {
            TransferProgress::Idle => Status::Ready,
            TransferProgress::Unknown => Status::Transferring,
            TransferProgress::Percent(n) => Status::Percent(n),
        };
        if self.0 == Some((english, status)) {
            return;
        }
        if self.0.map(|(en, _)| en) != Some(english) {
            let labels = policy::labels(english);
            if items.show.set_text(labels.show).is_err()
                || items.hide.set_text(hide_label(english)).is_err()
                || items.exit.set_text(labels.exit).is_err()
            {
                return; // Retry on the next native tick.
            }
        }
        let tooltip = status.tooltip(english);
        if items.status.set_text(&tooltip).is_err() {
            return;
        }
        #[cfg(windows)]
        if !app
            .tray_by_id(TRAY_ID)
            .is_some_and(|icon| icon.set_tooltip(Some(&tooltip)).is_ok())
        {
            return;
        }
        self.0 = Some((english, status));
    }
}
