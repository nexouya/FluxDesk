#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(windows, target_os = "linux"))]
mod desktop;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(windows, target_os = "linux"))]
mod tray;
#[cfg(any(windows, target_os = "linux"))]
mod tray_lifecycle;
mod windows;

use flux_transfer::{AddRequest, Engine, Job, Msg};
use serde::Deserialize;
use serde_json::Value;
use tauri::{Manager, State};

/// Filesystem commits include a flush to stable storage. Keep those calls and
/// snapshots that may contend on their lock off the WebView's UI thread.
async fn worker<T: Send + 'static>(
    engine: State<'_, Engine>,
    f: impl FnOnce(Engine) -> Msg<T> + Send + 'static,
) -> Msg<T> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || f(engine))
        .await
        .map_err(|_| "The transfer operation was interrupted")?
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum JobAction {
    Start,
    Resume,
    Retry,
    Pause,
    Stop,
    Cancel,
    Remove,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum QueueAction {
    Start,
    Stop,
    Pause,
    StopAll,
    PauseAll,
}

#[tauri::command]
async fn list_jobs(window: tauri::WebviewWindow, engine: State<'_, Engine>) -> Msg<Vec<Job>> {
    // Derive scope from the native caller, never from client parameters.
    // A progress window does not need a copy of every other transfer.
    let id = window
        .label()
        .strip_prefix("task-progress-")
        .map(str::to_owned);
    worker(engine, move |e| {
        Ok(match id {
            Some(id) => e.job(&id).into_iter().collect(),
            None => e.jobs(),
        })
    })
    .await
}
#[tauri::command]
async fn add_job(engine: State<'_, Engine>, request: AddRequest) -> Msg<Job> {
    worker(engine, move |e| e.add(request)).await
}
#[tauri::command]
async fn job_action(engine: State<'_, Engine>, id: String, action: JobAction) -> Msg<()> {
    let op = match action {
        JobAction::Start => "start",
        JobAction::Resume => "resume",
        JobAction::Retry => "retry",
        JobAction::Pause => "pause",
        JobAction::Stop => "stop",
        JobAction::Cancel => "cancel",
        JobAction::Remove => "remove",
    };
    worker(engine, move |e| e.action(&id, op)).await
}
#[tauri::command]
async fn queue_action(engine: State<'_, Engine>, id: String, action: QueueAction) -> Msg<usize> {
    let op = match action {
        QueueAction::Start => "start",
        QueueAction::Stop => "stop",
        QueueAction::Pause => "pause",
        QueueAction::StopAll => "stop_all",
        QueueAction::PauseAll => "pause_all",
    };
    worker(engine, move |e| e.queue_action(&id, op)).await
}
#[tauri::command]
async fn update_job(engine: State<'_, Engine>, id: String, patch: Value) -> Msg<Job> {
    worker(engine, move |e| e.update(&id, patch)).await
}
#[tauri::command]
async fn get_settings(app: tauri::AppHandle, engine: State<'_, Engine>) -> Msg<Value> {
    worker(engine, move |e| {
        let mut settings = e.settings();
        settings["nativeScheduler"] = Value::Bool(cfg!(any(windows, target_os = "linux")));
        settings["nativeTaskWindows"] = Value::Bool(cfg!(any(windows, target_os = "linux")));
        #[cfg(any(windows, target_os = "linux"))]
        let tray_ready = tray::available(&app);
        #[cfg(not(any(windows, target_os = "linux")))]
        let tray_ready = {
            let _ = app;
            false
        };
        settings["nativeTray"] = Value::Bool(tray_ready);
        Ok(settings)
    })
    .await
}
#[tauri::command]
async fn save_settings(
    app: tauri::AppHandle,
    engine: State<'_, Engine>,
    settings: Value,
) -> Msg<()> {
    worker(engine, move |e| {
        let mut settings = settings;
        if let Some(values) = settings.as_object_mut() {
            values.remove("nativeTaskWindows");
            values.remove("nativeTray");
            values.remove("nativeScheduler");
        }
        e.save_settings(settings)?;
        #[cfg(any(windows, target_os = "linux"))]
        tray::language_changed(&app, e.settings()["language"] == "en");
        #[cfg(not(any(windows, target_os = "linux")))]
        let _ = app;
        Ok(())
    })
    .await
}
#[tauri::command]
async fn list_queues(engine: State<'_, Engine>) -> Msg<Value> {
    worker(engine, |e| Ok(e.queues())).await
}
#[tauri::command]
async fn save_queues(engine: State<'_, Engine>, queues: Value) -> Msg<()> {
    worker(engine, move |e| e.save_queues(queues)).await
}

#[tauri::command]
async fn choose_folder(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    engine: State<'_, Engine>,
) -> Msg<Option<String>> {
    #[cfg(windows)]
    {
        let _ = (app, window);
        let current = engine.settings()["downloadDir"]
            .as_str()
            .unwrap_or("")
            .to_owned();
        let folder = tauri::async_runtime::spawn_blocking(move || {
            rfd::FileDialog::new()
                .set_title("FluxDesk · Download folder")
                .set_directory(current)
                .pick_folder()
        })
        .await
        .map_err(|_| "Could not open the folder selector")?;
        folder
            .as_deref()
            .map(|p| engine.grant_folder(p))
            .transpose()
    }
    #[cfg(target_os = "linux")]
    {
        let current = engine.settings()["downloadDir"]
            .as_str()
            .unwrap_or("")
            .to_owned();
        let folder = linux::select_folder(&app, window, current).await?;
        worker(engine, move |e| {
            folder.as_deref().map(|p| e.grant_folder(p)).transpose()
        })
        .await
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (app, engine, window);
        Err("This platform has no native directory selector".into())
    }
}

/// The engine resolves only a known job's allowed path. No raw path comes from IPC.
#[cfg(windows)]
#[tauri::command]
fn open_job(engine: State<'_, Engine>, id: String, folder: bool) -> Msg<()> {
    open_in_windows(engine.open_path(&id, folder)?, false)
}
#[cfg(windows)]
#[tauri::command]
fn open_with(engine: State<'_, Engine>, id: String) -> Msg<()> {
    open_in_windows(engine.open_path(&id, false)?, true)
}

#[cfg(not(windows))]
#[tauri::command]
async fn open_job(
    app: tauri::AppHandle,
    engine: State<'_, Engine>,
    id: String,
    folder: bool,
) -> Msg<()> {
    let path = worker(engine, move |e| e.open_path(&id, folder)).await?;
    open_local(&app, path, false).await
}
#[cfg(not(windows))]
#[tauri::command]
async fn open_with(app: tauri::AppHandle, engine: State<'_, Engine>, id: String) -> Msg<()> {
    let path = worker(engine, move |e| e.open_path(&id, false)).await?;
    open_local(&app, path, true).await
}
#[cfg(not(windows))]
async fn open_local(app: &tauri::AppHandle, path: std::path::PathBuf, choose: bool) -> Msg<()> {
    #[cfg(target_os = "linux")]
    {
        linux::open_path(app, path, choose).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, path, choose);
        Err("Opening files is not supported on this platform".into())
    }
}

#[cfg(windows)]
fn open_in_windows(path: std::path::PathBuf, choose: bool) -> Msg<()> {
    use std::{
        os::windows::ffi::OsStrExt,
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::UI::{
        Shell::{SHOpenWithDialog, ShellExecuteW, OAIF_EXEC, OPENASINFO},
        WindowsAndMessaging::SW_SHOWNORMAL,
    };
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    if choose {
        let info = OPENASINFO {
            pcszFile: wide.as_ptr(),
            pcszClass: null(),
            oaifInFlags: OAIF_EXEC,
        };
        // SAFETY: a null-terminated local absolute filename remains valid for the call.
        let result = unsafe { SHOpenWithDialog(null_mut(), &info) };
        if result < 0 && result as u32 != 0x800704C7 {
            return Err("Windows could not open the application chooser".into());
        }
    } else {
        let open: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        // SAFETY: both buffers are NUL-terminated and owned through this call.
        // There are no command line parameters or user-provided verbs.
        let result = unsafe {
            ShellExecuteW(
                null_mut(),
                open.as_ptr(),
                wide.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize <= 32 {
            return Err("Windows could not open this file or directory".into());
        }
    }
    Ok(())
}
/// Explicit exit is distinct from closing the main window to the tray.
#[tauri::command]
async fn quit_app(window: tauri::Window, app: tauri::AppHandle) -> Msg<()> {
    if window.label() != "main" {
        return Err("Only the main window may quit FluxDesk".into());
    }
    #[cfg(any(windows, target_os = "linux"))]
    tray::request_exit(&app);
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        app.state::<Engine>().prepare_exit()?;
        app.exit(0);
    }
    Ok(())
}

fn main() {
    let result = tauri::Builder::default()
        .manage(windows::Windows::default())
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("local-navigation")
                .on_navigation(|_, url| {
                    matches!(
                        (url.scheme(), url.host_str()),
                        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
                    ) && url.port().is_none()
                })
                .build(),
        )
        .setup(|app| {
            let state = app.path().app_local_data_dir()?;
            let downloads = app
                .path()
                .download_dir()
                .or_else(|_| app.path().home_dir().map(|h| h.join("Downloads")))?;
            let engine = Engine::open(state, downloads).map_err(std::io::Error::other)?;
            app.manage(engine.clone());
            #[cfg(any(windows, target_os = "linux"))]
            {
                app.manage(tray_lifecycle::ExitGate::default());
                let window = app
                    .get_webview_window("main")
                    .ok_or_else(|| std::io::Error::other("Missing main window"))?;
                if let Err(error) =
                    tray::install(app.handle(), engine.settings()["language"] == "en")
                {
                    // Keep the app usable with checkpoint-on-close if no tray can be installed.
                    eprintln!("FluxDesk notification icon unavailable: {error}");
                }
                app.manage(desktop::start_clock(engine, window)?);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                #[cfg(any(windows, target_os = "linux"))]
                tray::on_close(window, api);
                #[cfg(not(any(windows, target_os = "linux")))]
                if window.label() == "main" {
                    if let Err(error) = window.state::<Engine>().prepare_exit() {
                        eprintln!("{error}");
                        api.prevent_close();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_jobs,
            add_job,
            job_action,
            update_job,
            get_settings,
            save_settings,
            list_queues,
            save_queues,
            queue_action,
            choose_folder,
            open_job,
            open_with,
            quit_app,
            windows::open_task_window,
            windows::task_context,
            windows::set_task_stage
        ])
        .run(tauri::generate_context!());
    if let Err(error) = result {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
            let title: Vec<u16> = "FluxDesk".encode_utf16().chain(Some(0)).collect();
            let msg: Vec<u16> = format!("FluxDesk could not start: {error}")
                .encode_utf16()
                .chain(Some(0))
                .collect();
            // SAFETY: both UTF-16 buffers are NUL-terminated and live for this call.
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    msg.as_ptr(),
                    title.as_ptr(),
                    MB_OK | MB_ICONERROR,
                );
            }
        }
        #[cfg(not(windows))]
        eprintln!("FluxDesk could not start: {error}");
        std::process::exit(1);
    }
}
