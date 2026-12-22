#[tauri::command]
pub fn print_window(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(desktop)]
    {
        window.print().map_err(|error| error.to_string())
    }
    #[cfg(mobile)]
    {
        let _ = window;
        Err("Printing is not available on this device.".into())
    }
}
