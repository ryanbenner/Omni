mod scan;
mod browse;
mod export;
mod probe;
mod clean_start;
mod thumbs;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // single-instance must be the first plugin so it can short-circuit
        // second launches before anything else initializes
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            use tauri::{Emitter, Manager};
            let _ = app.emit("single-instance", argv);
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_drag::init())
        .setup(|app| {
            use tauri::Manager;
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_cli::init())?;
            if let Ok(cache) = app.path().app_cache_dir() {
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = thumbs::evict(&cache.join("thumbs"), thumbs::CACHE_CAP_BYTES);
                });
            }
            Ok(())
        })
        .manage(export::ExportState::default())
        .invoke_handler(tauri::generate_handler![
            scan::scan_media,
            browse::list_drives,
            browse::read_dir_entries,
            browse::folder_summaries,
            browse::delete_file,
            browse::is_dir_empty,
            browse::delete_empty_folder,
            browse::rename_file,
            browse::copy_file_to_clipboard,
            export::export_clip,
            export::cancel_export,
            probe::probe_video,
            thumbs::thumbnail,
            clean_start::clean_start
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
