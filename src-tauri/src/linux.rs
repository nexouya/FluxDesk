//! Linux desktop services. Only user-approved, engine-validated paths are
//! handed to GIO. Nothing here invokes a command interpreter.
use flux_transfer::Msg;
use gtk::{gio, glib, prelude::*};
use std::{path::PathBuf, sync::mpsc};
use tauri::{AppHandle, Manager};

fn window(app: &AppHandle) -> Option<gtk::ApplicationWindow> {
    app.get_webview_window("main")?.gtk_window().ok()
}

/// A tray item registration alone does not prove the desktop has a host.
/// Keep the event-thread call bounded when a panel is misbehaving.
pub fn tray_host_present() -> bool {
    let Ok(address) = std::env::var("DBUS_SESSION_BUS_ADDRESS") else {
        return false;
    };
    if address.is_empty() {
        return false;
    }
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else {
        return false;
    };
    bus.call_sync(
        Some("org.kde.StatusNotifierWatcher"),
        "/StatusNotifierWatcher",
        "org.freedesktop.DBus.Properties",
        "Get",
        Some(
            &(
                "org.kde.StatusNotifierWatcher",
                "IsStatusNotifierHostRegistered",
            )
                .to_variant(),
        ),
        None,
        gio::DBusCallFlags::NO_AUTO_START,
        350,
        gio::Cancellable::NONE,
    )
    .ok()
    .and_then(|variant| variant.get::<(glib::Variant,)>())
    .and_then(|(registered,)| registered.get::<bool>())
    .unwrap_or(false)
}

pub async fn select_folder(
    app: &AppHandle,
    caller: tauri::WebviewWindow,
    current: String,
) -> Msg<Option<PathBuf>> {
    let (tx, rx) = mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let parent = caller.gtk_window().ok();
        let dialog = gtk::FileChooserNative::new(
            Some("FluxDesk · Download folder"),
            parent.as_ref(),
            gtk::FileChooserAction::SelectFolder,
            Some("_Select"),
            Some("_Cancel"),
        );
        dialog.set_modal(true);
        if !current.is_empty() {
            let _ = dialog.set_current_folder(current);
        }
        let result = (dialog.run() == gtk::ResponseType::Accept)
            .then(|| dialog.filename())
            .flatten();
        dialog.destroy();
        let _ = tx.try_send(result);
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

pub async fn open_path(app: &AppHandle, path: PathBuf, choose: bool) -> Msg<()> {
    if !path.is_absolute() {
        return Err("The file path must be absolute".into());
    }
    if !choose {
        return tauri::async_runtime::spawn_blocking(move || {
            let uri = gio::File::for_path(path).uri();
            gio::AppInfo::launch_default_for_uri(&uri, gio::AppLaunchContext::NONE)
                .map_err(|e| format!("No desktop application opened this file: {e}"))
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    let (tx, rx) = mpsc::sync_channel(1);
    let desktop = app.clone();
    app.run_on_main_thread(move || {
        let parent = window(&desktop);
        let file = gio::File::for_path(path);
        let dialog = gtk::AppChooserDialog::new(parent.as_ref(), gtk::DialogFlags::MODAL, &file);
        dialog.connect_response(move |dialog, response| {
            let result = if response == gtk::ResponseType::Ok {
                dialog
                    .app_info()
                    .ok_or_else(|| "No application selected".to_owned())
                    .and_then(|selected| {
                        selected
                            .launch(&[file.clone()], gio::AppLaunchContext::NONE)
                            .map_err(|e| e.to_string())
                    })
            } else {
                Ok(())
            };
            let _ = tx.try_send(result);
            // SAFETY: all values have been copied. This callback will not use the
            // dialog after it is destroyed.
            unsafe { dialog.destroy() };
        });
        dialog.show();
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(|e| e.to_string())?)
        .await
        .map_err(|e| e.to_string())?
}

pub fn confirm_exit(app: &AppHandle, question: String) -> bool {
    let (tx, rx) = mpsc::sync_channel(1);
    let desktop = app.clone();
    if app
        .run_on_main_thread(move || {
            let parent = window(&desktop);
            if let Some(ref parent) = parent {
                parent.present();
            }
            let dialog = gtk::MessageDialog::new(
                parent.as_ref(),
                gtk::DialogFlags::MODAL,
                gtk::MessageType::Warning,
                gtk::ButtonsType::YesNo,
                &question,
            );
            dialog.set_title("FluxDesk");
            dialog.set_default_response(gtk::ResponseType::No);
            dialog.connect_response(move |dialog, response| {
                let _ = tx.try_send(response == gtk::ResponseType::Yes);
                // SAFETY: all values have been copied. This callback will not use the
                // dialog after it is destroyed.
                unsafe { dialog.destroy() };
            });
            dialog.show();
        })
        .is_err()
    {
        return false;
    }
    rx.recv().unwrap_or(false)
}
