mod bridge;
use bridge::Bridge;
use tauri::{Manager, State};

#[tauri::command]
fn configure_server(state: State<'_, Bridge>, server: String, token: String, proxy_mode: Option<String>, proxy_url: Option<String>) -> Result<(), String> {
    state.configure(server, token, proxy_mode, proxy_url)
}

#[tauri::command]
fn get_server_config(state: State<'_, Bridge>) -> Option<String> {
    state.server()
}

#[tauri::command]
fn clear_server_config(state: State<'_, Bridge>) {
    state.clear()
}

#[tauri::command]
fn issue_media_ticket(state: State<'_, Bridge>, relative_path: String) -> Result<String, String> {
    state.issue(relative_path)
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(tauri::async_runtime::block_on(Bridge::start())?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            configure_server,
            get_server_config,
            clear_server_config,
            issue_media_ticket
        ])
        .run(tauri::generate_context!())
        .expect("Murmur desktop failed");
}
