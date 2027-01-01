mod commands;
mod engine;
#[cfg(any(test, feature = "sim"))]
mod sim;
mod window_fit;

use commands::power::KeepAwakeState;
use commands::serial::SerialState;
use commands::window_close::{self, CloseGuard};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(SerialState::default())
        .manage(KeepAwakeState::default())
        .manage(CloseGuard::default())
        .on_window_event(window_close::on_window_event)
        .on_menu_event(window_close::on_menu_event)
        // Tauri keeps only the last `.setup`, so there must be exactly one.
        .setup(|app| {
            window_fit::fit_window(app);
            // The connection flight recorder. A failure here leaves recording
            // off and never stops the app.
            match app.path().app_data_dir() {
                Ok(data) => commands::serial_recorder::start(data.join("connection-records")),
                Err(e) => eprintln!("[recorder] off: {e}"),
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::gcode::generate_gcode,
            commands::gcode::generate_image_gcode,
            commands::gcode::preview_image_dither,
            commands::serial::list_serial_ports,
            commands::serial::serial_connect,
            commands::serial::serial_disconnect,
            commands::serial::serial_send,
            commands::serial::serial_send_byte,
            commands::serial::serial_get_status,
            commands::serial::serial_is_connected,
            commands::serial::serial_stream_job,
            commands::serial::serial_abort_job,
            commands::serial::serial_stop,
            commands::serial::serial_job_begin,
            commands::serial::serial_job_end,
            commands::image_trace::trace_image_command,
            commands::power::keep_awake_acquire,
            commands::power::keep_awake_release,
            commands::window_close::close_guard_set,
            commands::window_close::close_question_shown,
            commands::window_close::close_window_now,
        ]);
    // The stock macOS Quit cannot be refused, so the menu carries Kerf's own.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(window_close::app_menu);
    let app = builder
        .build(tauri::generate_context!())
        .expect("error while running tauri application");
    app.run(|app, event| window_close::on_run_event(app, &event));
}
