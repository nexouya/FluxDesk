//! Top-level, unowned windows, sharing the application's single Engine.
//! Only private in-process state carries task context. Navigation is always the
//! bundled index; parameters (especially signed links) never enter the URL.
use flux_transfer::{Engine, Msg};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

#[derive(Clone, Default)]
pub struct Windows {
    next: Arc<AtomicU64>,
    contexts: Arc<Mutex<HashMap<String, Task>>>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Task {
    Add {
        url: Option<String>,
        category: Option<String>,
        queue: Option<String>,
        #[serde(default)]
        auth: bool,
    },
    Progress {
        #[serde(rename = "jobId")]
        job_id: String,
        tab: Option<String>,
    },
    Complete {
        #[serde(rename = "jobId")]
        job_id: String,
    },
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Add,
    Confirm,
    Progress,
    Complete,
}

impl Stage {
    fn title(self, english: bool) -> &'static str {
        match (self, english) {
            (Self::Add, true) => "FluxDesk · Add URL",
            (Self::Add, false) => "FluxDesk · افزودن نشانی دانلود",
            (Self::Confirm, true) => "FluxDesk · Download file info",
            (Self::Confirm, false) => "FluxDesk · اطلاعات دانلود فایل",
            (Self::Progress, true) => "FluxDesk · Download status",
            (Self::Progress, false) => "FluxDesk · وضعیت دانلود",
            (Self::Complete, true) => "FluxDesk · Download complete",
            (Self::Complete, false) => "FluxDesk · دانلود کامل شد",
        }
    }

    fn size(self, source: &WebviewWindow) -> LogicalSize<f64> {
        let (width, height): (f64, f64) = match self {
            Self::Add => (710., 366.),
            Self::Confirm => (710., 720.),
            Self::Progress => (774., 760.),
            Self::Complete => (670., 442.),
        };
        if let Some(monitor) = source.current_monitor().ok().flatten() {
            let available = monitor
                .work_area()
                .size
                .to_logical::<f64>(monitor.scale_factor());
            // Leave room for native borders, caption and the Windows taskbar.
            return LogicalSize::new(
                width.min((available.width - 40.).max(360.)),
                height.min((available.height - 72.).max(240.)),
            );
        }
        LogicalSize::new(width, height)
    }
}

impl Windows {
    fn forget(&self, label: &str) {
        if let Ok(mut map) = self.contexts.lock() {
            map.remove(label);
        }
    }

    fn get(&self, label: &str) -> Msg<Task> {
        self.contexts
            .lock()
            .map_err(|_| "Task registry unavailable")?
            .get(label)
            .cloned()
            .ok_or_else(|| "This is not an active download window".into())
    }

    fn open(
        &self,
        app: &AppHandle,
        caller: &WebviewWindow,
        engine: &Engine,
        request: Task,
    ) -> Msg<()> {
        let (label, stage) = match &request {
            Task::Add {
                url,
                category,
                queue,
                ..
            } => {
                // Only the shell can start a new URL entry. Authentication input
                // is collected in that window, not passed by a launch command.
                if caller.label() != "main"
                    || url.as_ref().is_some_and(|s| s.len() > 8192)
                    || [category, queue]
                        .iter()
                        .any(|s| s.as_ref().is_some_and(|id| id.len() > 256))
                {
                    return Err("Invalid add-window request".into());
                }
                if let Some(value) = url.as_deref().filter(|s| !s.is_empty()) {
                    let parsed =
                        tauri::Url::parse(value).map_err(|_| "Invalid download address")?;
                    if !matches!(parsed.scheme(), "https" | "http")
                        || parsed.host_str().is_none()
                        || !parsed.username().is_empty()
                        || parsed.password().is_some()
                    {
                        return Err("Use an HTTP or HTTPS link without embedded credentials".into());
                    }
                }
                let serial = self.next.fetch_add(1, Ordering::Relaxed);
                (format!("task-add-{serial}"), Stage::Add)
            }
            Task::Progress { job_id, .. } | Task::Complete { job_id } => {
                if (caller.label() != "main" && !caller.label().starts_with("task-add-"))
                    || job_id.is_empty()
                    || job_id.len() > 96
                    || !job_id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                    || engine.job(job_id).is_none()
                {
                    return Err("The download is no longer available".into());
                }
                let stage = if matches!(request, Task::Complete { .. }) {
                    Stage::Complete
                } else {
                    Stage::Progress
                };
                (format!("task-progress-{job_id}"), stage)
            }
        };
        if let Some(existing) = app.get_webview_window(&label) {
            // Completion is also observed by the open progress window. Avoid
            // duplicate popups and don't steal focus for a background event.
            if stage != Stage::Complete {
                existing
                    .unminimize()
                    .and_then(|_| existing.show())
                    .and_then(|_| existing.set_focus())
                    .map_err(|e| e.to_string())?;
            }
            return Ok(());
        }
        let cascade = {
            // Reserve the label before constructing WebView2. Never hold the
            // registry lock across UI-thread calls or window initialization.
            let mut map = self
                .contexts
                .lock()
                .map_err(|_| "Task registry unavailable")?;
            if map.contains_key(&label) {
                return Ok(());
            }
            if map.len() >= 32 {
                return Err("Close an unused download window first".into());
            }
            let index = map
                .keys()
                .filter(|id| id.starts_with("task-progress-"))
                .count()
                % 5;
            map.insert(label.clone(), request);
            index
        };

        let size = stage.size(caller);
        let english = engine.settings()["language"] == "en";
        // No .parent()/.owner(): the manager may be minimized or hidden in
        // the tray while this independent taskbar window remains usable.
        let result = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
            .title(stage.title(english))
            .inner_size(size.width, size.height)
            .min_inner_size(360., 240.)
            .center()
            .decorations(true)
            .resizable(true)
            .skip_taskbar(false)
            .disable_drag_drop_handler()
            .build();
        let target = result.map_err(|e| {
            self.forget(&label);
            format!("Could not create the download window: {e}")
        })?;
        // Keep the new task on the caller's display, including displays with
        // negative coordinates and mixed DPI. Stagger concurrent task windows.
        if let (Some(m), Ok(outer)) = (caller.current_monitor().ok().flatten(), target.outer_size())
        {
            let area = m.work_area();
            let dx = area.size.width.saturating_sub(outer.width) as i32;
            let dy = area.size.height.saturating_sub(outer.height) as i32;
            let shift = (cascade as f64 * 25. * m.scale_factor()).round() as i32;
            let _ = target.set_position(PhysicalPosition::new(
                area.position.x + (dx / 2 + shift).min(dx),
                area.position.y + (dy / 2 + shift).min(dy),
            ));
        }
        let registry = self.clone();
        target.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                registry.forget(&label);
            }
        });
        Ok(())
    }
}

// WebView2 creation from a synchronous IPC handler can deadlock on Windows.
// This also keeps engine snapshots and dispatch waits off the UI thread.
#[tauri::command]
pub async fn open_task_window(
    app: AppHandle,
    window: WebviewWindow,
    request: Task,
    engine: State<'_, Engine>,
    windows: State<'_, Windows>,
) -> Msg<()> {
    let registry = windows.inner().clone();
    crate::worker(engine, move |e| registry.open(&app, &window, &e, request)).await
}

#[tauri::command]
pub fn task_context(window: WebviewWindow, windows: State<'_, Windows>) -> Msg<Task> {
    windows.get(window.label())
}

/// Resize only the invoking task, not the shell or another download. Retain
/// its monitor and user-selected position unless it would be partly offscreen.
#[tauri::command]
pub async fn set_task_stage(
    window: WebviewWindow,
    windows: State<'_, Windows>,
    engine: State<'_, Engine>,
    stage: Stage,
) -> Msg<()> {
    let task = windows.get(window.label())?;
    let valid = match task {
        Task::Add { .. } => matches!(stage, Stage::Add | Stage::Confirm),
        Task::Progress { .. } => matches!(stage, Stage::Progress | Stage::Complete),
        Task::Complete { .. } => stage == Stage::Complete,
    };
    if !valid {
        return Err("Invalid download window transition".into());
    }
    crate::worker(engine, move |e| {
        let mut caption = stage.title(e.settings()["language"] == "en").to_owned();
        // Distinguish multiple downloads in the Windows task switcher. Never
        // place the source address, query string or login in the caption.
        if let Some(job) = window
            .label()
            .strip_prefix("task-progress-")
            .and_then(|id| e.job(id))
        {
            caption.push_str(" · ");
            caption.extend(job.name.chars().filter(|c| !c.is_control()).take(110));
        }
        window.set_title(&caption).map_err(|e| e.to_string())?;
        if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
            return Ok(());
        }
        let monitor = window.current_monitor().ok().flatten();
        let old = window.outer_position().ok();
        let previous_size = window.outer_size().ok();
        window
            .set_size(stage.size(&window))
            .map_err(|e| e.to_string())?;
        if let (Some(m), Some(pos), Some(before), Ok(after)) =
            (monitor, old, previous_size, window.outer_size())
        {
            let area = m.work_area();
            let left = area.position.x;
            let top = area.position.y;
            let x = pos.x + (before.width as i32 - after.width as i32) / 2;
            let y = pos.y + (before.height as i32 - after.height as i32) / 2;
            let visible = PhysicalPosition::new(
                x.clamp(
                    left,
                    left + area.size.width.saturating_sub(after.width) as i32,
                ),
                y.clamp(
                    top,
                    top + area.size.height.saturating_sub(after.height) as i32,
                ),
            );
            if visible != pos {
                window.set_position(visible).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    })
    .await
}
