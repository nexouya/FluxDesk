// Explicitly scope our own commands to the bundled main and task windows, not
// every WebView. Tauri generates the individual permissions at build time.
fn main() {
    const COMMANDS: &[&str] = &[
        "list_jobs",
        "add_job",
        "job_action",
        "update_job",
        "get_settings",
        "save_settings",
        "list_queues",
        "save_queues",
        "queue_action",
        "choose_folder",
        "open_job",
        "open_with",
        "open_task_window",
        "task_context",
        "set_task_stage",
        "quit_app",
    ];
    let attrs = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    tauri_build::try_build(attrs).expect("build FluxDesk application manifest");
}
