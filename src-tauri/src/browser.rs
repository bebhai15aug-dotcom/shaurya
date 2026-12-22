use tauri::{LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl};

const LABEL: &str = "browser";

fn normalize(raw: &str) -> Result<tauri::Url, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("Type a web address first.".to_string());
    }
    let with_scheme = if text.contains("://") {
        text.to_string()
    } else {
        format!("https://{text}")
    };
    with_scheme
        .parse()
        .map_err(|_| format!("That is not a web address: {text}"))
}

fn place(x: f64, y: f64, width: f64, height: f64) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    (
        LogicalPosition::new(x.max(0.0), y.max(0.0)),
        LogicalSize::new(width.max(1.0), height.max(1.0)),
    )
}

#[tauri::command]
pub async fn browser_open(
    window: tauri::Window,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let target = normalize(&url)?;
    let (position, size) = place(x, y, width, height);
    if let Some(webview) = window.get_webview(LABEL) {
        webview.set_position(position).map_err(|error| error.to_string())?;
        webview.set_size(size).map_err(|error| error.to_string())?;
        webview.navigate(target).map_err(|error| error.to_string())?;
        return webview.show().map_err(|error| error.to_string());
    }
    window
        .add_child(
            WebviewBuilder::new(LABEL, WebviewUrl::External(target)),
            position,
            size,
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn browser_bounds(
    window: tauri::Window,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    let Some(webview) = window.get_webview(LABEL) else {
        return Ok(());
    };
    let (position, size) = place(x, y, width, height);
    webview.set_position(position).map_err(|error| error.to_string())?;
    webview.set_size(size).map_err(|error| error.to_string())?;
    if visible {
        webview.show().map_err(|error| error.to_string())
    } else {
        webview.hide().map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub async fn browser_navigate(window: tauri::Window, url: String) -> Result<(), String> {
    let target = normalize(&url)?;
    let webview = window
        .get_webview(LABEL)
        .ok_or_else(|| "The browser panel is not open.".to_string())?;
    webview.navigate(target).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn browser_action(window: tauri::Window, action: String) -> Result<(), String> {
    let webview = window
        .get_webview(LABEL)
        .ok_or_else(|| "The browser panel is not open.".to_string())?;
    let script = match action.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => "location.reload()",
        "stop" => "window.stop()",
        other => return Err(format!("Unknown browser action: {other}")),
    };
    webview.eval(script).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn browser_url(window: tauri::Window) -> Result<String, String> {
    let Some(webview) = window.get_webview(LABEL) else {
        return Ok(String::new());
    };
    match webview.url() {
        Ok(url) => Ok(url.to_string()),
        Err(_) => Ok(String::new()),
    }
}

#[tauri::command]
pub async fn browser_close(window: tauri::Window) -> Result<(), String> {
    if let Some(webview) = window.get_webview(LABEL) {
        webview.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}
