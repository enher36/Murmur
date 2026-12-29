fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "configure_server",
        "get_server_config",
        "clear_server_config",
        "issue_media_ticket",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).unwrap();
}
