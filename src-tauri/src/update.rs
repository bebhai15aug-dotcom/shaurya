use crate::AppState;
use serde::Serialize;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::UpdaterExt;

#[derive(Serialize)]
pub struct UpdateInfo {
    pub current: String,
    pub version: String,
    pub available: bool,
    pub notes: String,
}

#[derive(Clone, Serialize)]
struct UpdateProgress {
    downloaded: usize,
    total: Option<u64>,
}

/// Build an updater from the update link saved in Settings. The link must point
/// to a latest.json file that lists the new version, its file and signature.
async fn build_updater(
    app: &AppHandle,
    state: &AppState,
) -> Result<tauri_plugin_updater::Updater, String> {
    let url_text = {
        let settings = state.settings.lock().await;
        settings.update_url.trim().to_string()
    };
    if !url_text.starts_with("https://") && !url_text.starts_with("http://") {
        return Err(
            "No update link is set. Add a link to the latest.json file in Settings, then try again."
                .to_string(),
        );
    }
    let url = tauri::Url::parse(&url_text)
        .map_err(|_| "The update link is not a valid link.".to_string())?;
    app.updater_builder()
        .endpoints(vec![url])
        .map_err(|error| format!("Could not use the update link: {error}"))?
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| format!("Could not start the updater: {error}"))
}

/// Ask the update link if a newer version exists. This never changes the app.
#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    let updater = build_updater(&app, state.inner()).await?;
    let found = updater
        .check()
        .await
        .map_err(|error| format!("Could not check for updates: {error}"))?;
    Ok(match found {
        Some(update) => UpdateInfo {
            current,
            version: update.version.clone(),
            available: true,
            notes: update.body.clone().unwrap_or_default(),
        },
        None => UpdateInfo {
            current: current.clone(),
            version: current,
            available: false,
            notes: String::new(),
        },
    })
}

/// Download the new version, check its signature against the key built into
/// the app, install it in place, and restart Shaurya.
#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let updater = build_updater(&app, state.inner()).await?;
    let update = updater
        .check()
        .await
        .map_err(|error| format!("Could not check for updates: {error}"))?
        .ok_or_else(|| "You already have the newest version of Shaurya.".to_string())?;
    let handle = app.clone();
    let mut downloaded: usize = 0;
    update
        .download_and_install(
            |chunk, total| {
                downloaded += chunk;
                let _ = handle.emit(
                    "update-progress",
                    UpdateProgress {
                        downloaded,
                        total,
                    },
                );
            },
            || {},
        )
        .await
        .map_err(|error| format!("Could not install the update: {error}"))?;
    app.restart();
}
