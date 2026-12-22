pub mod artifacts;
pub mod attachments;
pub mod browser;
pub mod cloud;
pub mod config;
pub mod git;
pub mod hooks;
pub mod license;
pub mod llm_client;
pub mod mcp;
pub mod model_catalog;
pub mod orchestrator;
pub mod projects;
pub mod pty;
pub mod sessions;
pub mod skills;
pub mod tools;
pub mod update;

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{Manager, State};
use tokio::sync::Mutex;

use git::{GitInfo, MergeResult, WorktreeInfo};
use pty::PtyRegistry;
use sessions::SessionSummary;
use tools::{Journals, TreeNode, UndoResult};
use update::{check_for_update, install_update};

pub struct AppState {
    pub settings: Mutex<config::Settings>,
    pub projects: Mutex<projects::ProjectStore>,
    pub workspace: Mutex<Option<PathBuf>>,
    pub journals: Journals,
    pub tool_outputs: tools::ToolOutputs,
    pub runs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Questions the Editor is waiting on, keyed by question id. The answer
    /// command sends the user's reply through the matching sender.
    pub answers: Mutex<HashMap<String, tokio::sync::oneshot::Sender<Value>>>,
    pub config_dir: PathBuf,
    pub worktrees_dir: PathBuf,
    pub ptys: PtyRegistry,
    pub license: Mutex<Option<license::LicenseInfo>>,
}

/// Every action that reads or writes user files needs an active license.
async fn require_license(state: &AppState) -> Result<(), String> {
    if state.license.lock().await.is_some() {
        Ok(())
    } else {
        Err("Activate Shaurya with a valid license first.".to_string())
    }
}

/// License state from a saved offline key, or from the cloud activation the
/// owner gave this Mac.
fn license_view(state: &AppState) -> license::LicenseState {
    let mut local = license::load(&state.config_dir);
    if local.active {
        return local;
    }
    if let Some(info) = cloud::cached_license(&state.config_dir) {
        return license::LicenseState {
            active: true,
            reason: None,
            license: Some(info),
            key_hint: Some("Cloud license".to_string()),
            path: state.config_dir.join("cloud.json").display().to_string(),
            attempts: local.attempts,
        };
    }
    if let Some(device) = cloud::local_state(&state.config_dir).device {
        let reason = match device.status.as_str() {
            "pending" => Some("Your request is waiting for approval from Shaurya Sharma.".to_string()),
            "blocked" => Some("This Mac is on hold. Contact Shaurya Sharma to turn it back on.".to_string()),
            "expired" => Some(match device.expires {
                Some(date) => format!("Your license ended on {date}. Contact Shaurya Sharma to renew it."),
                None => "Your license ended. Contact Shaurya Sharma to renew it.".to_string(),
            }),
            _ => None,
        };
        if reason.is_some() {
            local.reason = reason;
        }
    }
    local
}

/// Keep the in-memory license in step with the cloud answer. An offline key on
/// this Mac always wins.
async fn apply_cloud_license(state: &AppState, cloud_state: &cloud::CloudState) {
    let local = license::load(&state.config_dir);
    if local.active {
        *state.license.lock().await = local.license;
        return;
    }
    let active = cloud_state
        .device
        .as_ref()
        .and_then(cloud::license_from_device);
    *state.license.lock().await = active;
}

#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn get_license(state: State<'_, Arc<AppState>>) -> Result<license::LicenseState, String> {
    Ok(license_view(state.inner()))
}

#[tauri::command]
async fn cloud_status(state: State<'_, Arc<AppState>>) -> Result<cloud::CloudState, String> {
    Ok(cloud::local_state(&state.config_dir))
}

/// Send this Mac to the owner as a new user (or update its details).
#[tauri::command]
async fn cloud_register(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    name: String,
    email: String,
) -> Result<cloud::CloudState, String> {
    let version = app.package_info().version.to_string();
    let result = cloud::register(&state.config_dir, &version, &name, &email).await?;
    apply_cloud_license(state.inner(), &result).await;
    Ok(result)
}

/// Ask the server for this Mac's license status and apply it.
#[tauri::command]
async fn cloud_sync(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<cloud::CloudState, String> {
    let version = app.package_info().version.to_string();
    let result = cloud::sync(&state.config_dir, &version).await?;
    apply_cloud_license(state.inner(), &result).await;
    Ok(result)
}

#[tauri::command]
async fn admin_state(state: State<'_, Arc<AppState>>) -> Result<cloud::AdminState, String> {
    Ok(cloud::admin_state(&state.config_dir))
}

#[tauri::command]
async fn admin_login(
    state: State<'_, Arc<AppState>>,
    email: String,
    password: String,
) -> Result<cloud::AdminState, String> {
    cloud::admin_login(&state.config_dir, &email, &password).await
}

#[tauri::command]
async fn admin_logout(state: State<'_, Arc<AppState>>) -> Result<cloud::AdminState, String> {
    Ok(cloud::admin_logout(&state.config_dir))
}

#[tauri::command]
async fn admin_list(state: State<'_, Arc<AppState>>) -> Result<cloud::AdminList, String> {
    cloud::admin_list(&state.config_dir).await
}

#[tauri::command]
async fn admin_activate(
    state: State<'_, Arc<AppState>>,
    device_id: String,
    plan: String,
    days: Option<i64>,
) -> Result<cloud::CloudDevice, String> {
    cloud::admin_activate(&state.config_dir, &device_id, &plan, days).await
}

#[tauri::command]
async fn admin_set_status(
    state: State<'_, Arc<AppState>>,
    device_id: String,
    status: String,
) -> Result<cloud::CloudDevice, String> {
    cloud::admin_set_status(&state.config_dir, &device_id, &status).await
}

#[tauri::command]
async fn admin_events(
    state: State<'_, Arc<AppState>>,
    device_id: String,
    limit: Option<usize>,
) -> Result<Vec<cloud::CloudEvent>, String> {
    cloud::admin_events(&state.config_dir, &device_id, limit.unwrap_or(60)).await
}

#[tauri::command]
async fn admin_export_csv(users: Vec<cloud::CloudDevice>, path: String) -> Result<(), String> {
    let csv = cloud::users_csv(&users);
    std::fs::write(&path, csv).map_err(|error| format!("Could not save the file: {error}"))
}

#[tauri::command]
async fn activate_license(
    state: State<'_, Arc<AppState>>,
    key: String,
) -> Result<license::LicenseState, String> {
    let state = state.inner();
    let result = license::activate(&state.config_dir, &key)?;
    *state.license.lock().await = result.license.clone();
    Ok(result)
}

#[tauri::command]
async fn activate_license_file(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<license::LicenseState, String> {
    let state = state.inner();
    let key = std::fs::read_to_string(&path)
        .map_err(|error| format!("Could not read that license file: {error}"))?;
    let result = license::import_key(&state.config_dir, &key)?;
    *state.license.lock().await = result.license.clone();
    Ok(result)
}

#[tauri::command]
async fn revoke_license(state: State<'_, Arc<AppState>>) -> Result<license::LicenseState, String> {
    let state = state.inner();
    let result = license::revoke(&state.config_dir)?;
    *state.license.lock().await = None;
    Ok(result)
}

#[derive(Serialize)]
struct SettingsView {
    #[serde(flatten)]
    settings: config::Settings,
    config_path: String,
}

#[derive(Serialize)]
struct WorkspaceInfo {
    path: String,
    name: String,
    tree: Vec<TreeNode>,
}

#[derive(Serialize)]
struct FilePreview {
    path: String,
    content: String,
    truncated: bool,
}

fn workspace_info(root: &Path) -> WorkspaceInfo {
    let name = root
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| root.display().to_string());
    WorkspaceInfo {
        path: root.display().to_string(),
        name,
        tree: tools::build_tree(root),
    }
}

fn settings_view(state: &AppState, settings: config::Settings) -> SettingsView {
    SettingsView {
        settings,
        config_path: config::config_path(&state.config_dir).display().to_string(),
    }
}

async fn resolve_root(
    state: &AppState,
    root: Option<String>,
) -> Result<PathBuf, String> {
    let main = state
        .workspace
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Open a project folder first.".to_string())?;
    let Some(raw) = root else {
        return Ok(main);
    };
    if raw.trim().is_empty() {
        return Ok(main);
    }
    let candidate = PathBuf::from(&raw)
        .canonicalize()
        .map_err(|error| format!("Could not open that folder: {error}"))?;
    if !candidate.is_dir() {
        return Err("That path is not a folder.".to_string());
    }
    let worktrees = state
        .worktrees_dir
        .canonicalize()
        .unwrap_or_else(|_| state.worktrees_dir.clone());
    if candidate == main || candidate.starts_with(&worktrees) {
        Ok(candidate)
    } else {
        Err("That folder is not part of this project.".to_string())
    }
}

fn valid_thread_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_')
}

#[tauri::command]
async fn get_settings(state: State<'_, Arc<AppState>>) -> Result<SettingsView, String> {
    let state = state.inner();
    let settings = state.settings.lock().await.clone();
    Ok(settings_view(state, settings))
}

#[tauri::command]
async fn save_settings(
    state: State<'_, Arc<AppState>>,
    settings: config::Settings,
) -> Result<SettingsView, String> {
    let state = state.inner();
    let settings = settings.normalized();
    config::save(&state.config_dir, &settings)
        .map_err(|error| format!("Could not save settings: {error}"))?;
    *state.settings.lock().await = settings.clone();
    Ok(settings_view(state, settings))
}

#[tauri::command]
async fn set_workspace(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<WorkspaceInfo, String> {
    let canonical = PathBuf::from(&path)
        .canonicalize()
        .map_err(|error| format!("Could not open that folder: {error}"))?;
    if !canonical.is_dir() {
        return Err("Pick a folder, not a file.".to_string());
    }
    *state.workspace.lock().await = Some(canonical.clone());
    Ok(workspace_info(&canonical))
}

#[tauri::command]
async fn get_workspace(
    state: State<'_, Arc<AppState>>,
) -> Result<Option<WorkspaceInfo>, String> {
    let workspace = state.workspace.lock().await.clone();
    Ok(workspace.map(|root| workspace_info(&root)))
}

#[tauri::command]
async fn list_projects(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<projects::Project>, String> {
    Ok(state.projects.lock().await.projects.clone())
}

async fn remember_opened(state: &AppState, path: &Path) {
    let mut store = state.projects.lock().await;
    if store.touch(path) {
        let _ = projects::save(&state.config_dir, &store);
    }
}

#[tauri::command]
async fn open_project(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<WorkspaceInfo, String> {
    let state = state.inner();
    let canonical = PathBuf::from(&path)
        .canonicalize()
        .map_err(|error| format!("Could not open that folder: {error}"))?;
    if !canonical.is_dir() {
        return Err("Pick a folder, not a file.".to_string());
    }
    *state.workspace.lock().await = Some(canonical.clone());
    remember_opened(state, &canonical).await;
    Ok(workspace_info(&canonical))
}

#[tauri::command]
async fn add_project(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<WorkspaceInfo, String> {
    let state = state.inner();
    let canonical = PathBuf::from(&path)
        .canonicalize()
        .map_err(|error| format!("Could not open that folder: {error}"))?;
    if !canonical.is_dir() {
        return Err("Pick a folder, not a file.".to_string());
    }
    {
        let mut store = state.projects.lock().await;
        if store.add(&canonical).is_none() {
            return Err("That folder is not available.".to_string());
        }
        projects::save(&state.config_dir, &store)
            .map_err(|error| format!("Could not save the project list: {error}"))?;
    }
    *state.workspace.lock().await = Some(canonical.clone());
    Ok(workspace_info(&canonical))
}

#[tauri::command]
async fn archive_project(
    state: State<'_, Arc<AppState>>,
    path: String,
    archived: bool,
) -> Result<Vec<projects::Project>, String> {
    let state = state.inner();
    let mut store = state.projects.lock().await;
    if !store.set_archived(&path, archived) {
        return Err("That project is not in the list.".to_string());
    }
    projects::save(&state.config_dir, &store)
        .map_err(|error| format!("Could not save the project list: {error}"))?;
    Ok(store.projects.clone())
}

#[tauri::command]
async fn remove_project(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<Vec<projects::Project>, String> {
    let state = state.inner();
    let mut store = state.projects.lock().await;
    store.remove(&path);
    projects::save(&state.config_dir, &store)
        .map_err(|error| format!("Could not save the project list: {error}"))?;
    Ok(store.projects.clone())
}

#[tauri::command]
async fn close_project(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    *state.workspace.lock().await = None;
    Ok(())
}

#[tauri::command]
async fn refresh_tree(
    state: State<'_, Arc<AppState>>,
) -> Result<Option<WorkspaceInfo>, String> {
    let workspace = state.workspace.lock().await.clone();
    Ok(workspace.map(|root| workspace_info(&root)))
}

#[tauri::command]
async fn get_tree(
    state: State<'_, Arc<AppState>>,
    root: Option<String>,
) -> Result<WorkspaceInfo, String> {
    let root = resolve_root(state.inner(), root).await?;
    Ok(workspace_info(&root))
}

/// Skills, MCP and hooks read the project when one is open, and the home
/// folder otherwise.
async fn config_root(state: &AppState, root: Option<String>) -> PathBuf {
    resolve_root(state, root)
        .await
        .unwrap_or_else(|_| PathBuf::from("/"))
}

#[tauri::command]
async fn list_skills(
    state: State<'_, Arc<AppState>>,
    root: Option<String>,
) -> Result<Vec<skills::Skill>, String> {
    let root = config_root(state.inner(), root).await;
    Ok(skills::list(Some(&root)))
}

#[tauri::command]
async fn list_mcp_servers(
    state: State<'_, Arc<AppState>>,
    root: Option<String>,
) -> Result<Vec<mcp::McpServerInfo>, String> {
    let root = config_root(state.inner(), root).await;
    Ok(mcp::inspect(&root).await)
}

#[tauri::command]
async fn list_hooks(
    state: State<'_, Arc<AppState>>,
    root: Option<String>,
) -> Result<hooks::HookView, String> {
    let root = config_root(state.inner(), root).await;
    Ok(hooks::load(&root))
}

#[tauri::command]
async fn owner_status(state: State<'_, Arc<AppState>>) -> Result<license::OwnerStatus, String> {
    Ok(license::owner_status(&state.config_dir))
}

/// Read the owner key file the owner picked and keep a private copy in the app
/// data folder. The key never leaves this Mac and is not in the app download.
#[tauri::command]
async fn owner_load_key_file(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<license::OwnerStatus, String> {
    let pem = std::fs::read_to_string(&path)
        .map_err(|error| format!("Could not read that key file: {error}"))?;
    license::owner_load_key(&state.config_dir, &pem)
}

#[tauri::command]
async fn owner_remove_key(state: State<'_, Arc<AppState>>) -> Result<license::OwnerStatus, String> {
    Ok(license::owner_remove_key(&state.config_dir))
}

#[tauri::command]
async fn owner_issue_license(
    state: State<'_, Arc<AppState>>,
    name: String,
    email: String,
    plan: String,
    days: Option<i64>,
    id: Option<String>,
) -> Result<license::IssuedLicense, String> {
    license::owner_issue(&state.config_dir, &name, &email, &plan, days, id)
}

#[tauri::command]
async fn read_attachment(path: String) -> Result<attachments::Attachment, String> {
    attachments::read(std::path::Path::new(&path)).map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn read_file_content(
    state: State<'_, Arc<AppState>>,
    root: Option<String>,
    path: String,
) -> Result<FilePreview, String> {
    require_license(state.inner()).await?;
    let root = resolve_root(state.inner(), root).await?;
    let (content, truncated) =
        tools::read_preview(&root, &path).map_err(|error| format!("{error:#}"))?;
    Ok(FilePreview {
        path,
        content,
        truncated,
    })
}

#[tauri::command]
async fn save_file_content(
    state: State<'_, Arc<AppState>>,
    root: Option<String>,
    path: String,
    content: String,
) -> Result<(), String> {
    require_license(state.inner()).await?;
    let root = resolve_root(state.inner(), root).await?;
    let full = tools::safe_path(&root, &path).map_err(|error| format!("{error:#}"))?;
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create the folder: {error}"))?;
    }
    std::fs::write(&full, content).map_err(|error| format!("Could not save {path}: {error}"))
}

#[tauri::command]
async fn gather_context(
    state: State<'_, Arc<AppState>>,
    root: Option<String>,
    paths: Vec<String>,
) -> Result<String, String> {
    let root = resolve_root(state.inner(), root).await?;
    tools::gather_context(&root, &paths).map_err(|error| format!("{error:#}"))
}

/// One image from the composer. The frontend sends base64 with no prefix.
#[derive(serde::Deserialize)]
struct ImageAttachment {
    media_type: String,
    data: String,
}

#[tauri::command]
async fn run_agent(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    thread_id: String,
    prompt: String,
    label: Option<String>,
    mode: Option<String>,
    root: Option<String>,
    images: Option<Vec<ImageAttachment>>,
    history: Option<Vec<orchestrator::HistoryTurn>>,
) -> Result<String, String> {
    require_license(state.inner()).await?;
    {
        // Count this agent request for the owner. No prompt text is sent.
        let dir = state.config_dir.clone();
        tauri::async_runtime::spawn(async move {
            cloud::event(&dir, "chat", "").await;
        });
    }
    let prompt = prompt.trim().to_string();
    if prompt.is_empty() {
        return Err("Write a request first.".to_string());
    }
    if !valid_thread_id(&thread_id) {
        return Err("This chat tab has an invalid id.".to_string());
    }
    let root = resolve_root(state.inner(), root).await?;
    let settings_snapshot = state.settings.lock().await.clone();
    let providers = llm_client::providers(&settings_snapshot);
    if providers.is_empty() {
        return Err("No provider is ready. Open Settings and add a key, or use a local model.".to_string());
    }
    let mode = match mode.as_deref() {
        Some(value @ ("init" | "review" | "fix" | "test" | "plan")) => value.to_string(),
        _ => String::new(),
    };
    let label = label
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| prompt.clone());

    let images = images.unwrap_or_default();
    if images.len() > 9 {
        return Err("Attach up to 9 files.".to_string());
    }
    let mut image_parts = Vec::with_capacity(images.len());
    for image in images {
        let media_type = image.media_type.trim().to_lowercase();
        if !matches!(
            media_type.as_str(),
            "image/png" | "image/jpeg" | "image/gif" | "image/webp"
        ) {
            return Err("Attach PNG, JPEG, GIF or WebP images.".to_string());
        }
        if image.data.trim().is_empty() {
            continue;
        }
        // 5 MB of bytes is about 6.7 MB of base64. Reject anything larger.
        if image.data.len() > 7_500_000 {
            return Err("Each image must be 5 MB or smaller.".to_string());
        }
        image_parts.push(llm_client::ImagePart {
            media_type,
            data: image.data.trim().to_string(),
            name: String::new(),
        });
    }

    let run_id = uuid::Uuid::new_v4().to_string();
    state
        .runs
        .lock()
        .await
        .insert(run_id.clone(), Arc::new(AtomicBool::new(false)));

    let app_handle = app.clone();
    let state_clone = state.inner().clone();
    let task_run_id = run_id.clone();
    tauri::async_runtime::spawn(async move {
        orchestrator::run(
            app_handle,
            state_clone,
            task_run_id,
            thread_id,
            root,
            prompt,
            label,
            mode,
            image_parts,
            history.unwrap_or_default(),
        )
        .await;
    });

    Ok(run_id)
}

#[tauri::command]
async fn cancel_run(state: State<'_, Arc<AppState>>, run_id: String) -> Result<(), String> {
    let runs = state.runs.lock().await;
    if let Some(flag) = runs.get(&run_id) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
async fn answer_question(
    state: State<'_, Arc<AppState>>,
    id: String,
    answers: Value,
) -> Result<(), String> {
    let sender = state.answers.lock().await.remove(&id);
    match sender {
        Some(sender) => {
            let _ = sender.send(answers);
            Ok(())
        }
        None => Err("This question is no longer waiting for an answer.".to_string()),
    }
}

#[tauri::command]
async fn undo_turn(
    state: State<'_, Arc<AppState>>,
    turn_id: String,
    root: Option<String>,
) -> Result<UndoResult, String> {
    let root = resolve_root(state.inner(), root).await?;
    Ok(state.journals.undo(&turn_id, &root).await)
}

#[tauri::command]
async fn redo_turn(
    state: State<'_, Arc<AppState>>,
    turn_id: String,
    root: Option<String>,
) -> Result<UndoResult, String> {
    let root = resolve_root(state.inner(), root).await?;
    Ok(state.journals.redo(&turn_id, &root).await)
}

#[tauri::command]
async fn reject_file_change(
    state: State<'_, Arc<AppState>>,
    turn_id: String,
    path: String,
    root: Option<String>,
) -> Result<UndoResult, String> {
    let root = resolve_root(state.inner(), root).await?;
    Ok(state.journals.revert_file(&turn_id, &path, &root).await)
}

#[tauri::command]
async fn git_info(
    state: State<'_, Arc<AppState>>,
    root: Option<String>,
) -> Result<GitInfo, String> {
    let root = resolve_root(state.inner(), root).await?;
    Ok(git::info(&root))
}

#[tauri::command]
async fn worktree_create(
    state: State<'_, Arc<AppState>>,
    root: String,
    label: String,
) -> Result<WorktreeInfo, String> {
    let main = state
        .workspace
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Open a project folder first.".to_string())?;
    let canonical = PathBuf::from(&root)
        .canonicalize()
        .map_err(|error| format!("Could not open that folder: {error}"))?;
    if canonical != main {
        return Err("Make a worktree from the main project folder.".to_string());
    }
    git::create_worktree(&main, &state.worktrees_dir, &label)
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn worktree_merge(
    state: State<'_, Arc<AppState>>,
    root: String,
    worktree: String,
    branch: String,
    title: String,
) -> Result<MergeResult, String> {
    let main = state
        .workspace
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Open a project folder first.".to_string())?;
    let canonical_root = PathBuf::from(&root)
        .canonicalize()
        .map_err(|error| format!("Could not open that folder: {error}"))?;
    if canonical_root != main {
        return Err("Merge into the main project folder.".to_string());
    }
    let worktree_path = PathBuf::from(&worktree)
        .canonicalize()
        .map_err(|error| format!("Could not find the worktree: {error}"))?;
    let worktrees = state
        .worktrees_dir
        .canonicalize()
        .unwrap_or_else(|_| state.worktrees_dir.clone());
    if !worktree_path.starts_with(&worktrees) {
        return Err("That worktree is not managed by Shaurya.".to_string());
    }
    git::merge_worktree(&main, &worktree_path, &branch, &title)
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn worktree_remove(
    state: State<'_, Arc<AppState>>,
    root: String,
    worktree: String,
    force: bool,
) -> Result<(), String> {
    let main = state
        .workspace
        .lock()
        .await
        .clone()
        .ok_or_else(|| "Open a project folder first.".to_string())?;
    let canonical_root = PathBuf::from(&root)
        .canonicalize()
        .map_err(|error| format!("Could not open that folder: {error}"))?;
    if canonical_root != main {
        return Err("Remove the worktree from the main project folder.".to_string());
    }
    let worktree_path = PathBuf::from(&worktree)
        .canonicalize()
        .map_err(|error| format!("Could not find the worktree: {error}"))?;
    let worktrees = state
        .worktrees_dir
        .canonicalize()
        .unwrap_or_else(|_| state.worktrees_dir.clone());
    if !worktree_path.starts_with(&worktrees) {
        return Err("That worktree is not managed by Shaurya.".to_string());
    }
    git::remove_worktree(&main, &worktree_path, force)
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn pty_create(
    app: tauri::AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    require_license(state.inner()).await?;
    if !valid_thread_id(&id) {
        return Err("This terminal has an invalid id.".to_string());
    }
    let cwd = resolve_root(state.inner(), cwd).await?;
    state.ptys.create(app, &id, &cwd, cols, rows).await
}

#[tauri::command]
async fn pty_write(
    state: State<'_, Arc<AppState>>,
    id: String,
    data: String,
) -> Result<(), String> {
    state.ptys.write(&id, &data).await
}

#[tauri::command]
async fn pty_resize(
    state: State<'_, Arc<AppState>>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.ptys.resize(&id, cols, rows).await
}

#[tauri::command]
async fn pty_kill(state: State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    state.ptys.kill(&id).await;
    Ok(())
}

#[tauri::command]
async fn save_session(
    state: State<'_, Arc<AppState>>,
    session: Value,
) -> Result<(), String> {
    sessions::save(&state.config_dir, &session).map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn list_sessions(state: State<'_, Arc<AppState>>) -> Result<Vec<SessionSummary>, String> {
    Ok(sessions::list(&state.config_dir))
}

#[tauri::command]
async fn load_session(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<Value, String> {
    sessions::load(&state.config_dir, &id).map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn delete_session(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<(), String> {
    sessions::delete(&state.config_dir, &id).map_err(|error| format!("{error:#}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            std::fs::create_dir_all(&config_dir)?;
            let worktrees_dir = git::worktrees_dir(&config_dir);
            std::fs::create_dir_all(&worktrees_dir)?;
            let settings = config::load(&config_dir);
            let projects = projects::load(&config_dir);
            let active_license = license::load(&config_dir)
                .license
                .or_else(|| cloud::cached_license(&config_dir));
            app.manage(Arc::new(AppState {
                settings: Mutex::new(settings),
                projects: Mutex::new(projects),
                workspace: Mutex::new(None),
                journals: Journals::default(),
                tool_outputs: tools::ToolOutputs::default(),
                runs: Mutex::new(HashMap::new()),
                answers: Mutex::new(HashMap::new()),
                config_dir,
                worktrees_dir,
                ptys: PtyRegistry::default(),
                license: Mutex::new(active_license),
            }));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            get_license,
            activate_license,
            activate_license_file,
            revoke_license,
            owner_status,
            owner_load_key_file,
            owner_remove_key,
            owner_issue_license,
            cloud_status,
            cloud_register,
            cloud_sync,
            admin_state,
            admin_login,
            admin_logout,
            admin_list,
            admin_activate,
            admin_set_status,
            admin_events,
            admin_export_csv,
            get_settings,
            save_settings,
            set_workspace,
            get_workspace,
            list_projects,
            open_project,
            add_project,
            archive_project,
            remove_project,
            close_project,
            browser::browser_open,
            browser::browser_bounds,
            browser::browser_navigate,
            browser::browser_action,
            browser::browser_url,
            browser::browser_close,
            refresh_tree,
            get_tree,
            read_file_content,
            read_attachment,
            list_skills,
            list_mcp_servers,
            list_hooks,
            check_for_update,
            install_update,
            save_file_content,
            gather_context,
            run_agent,
            cancel_run,
            answer_question,
            undo_turn,
            redo_turn,
            reject_file_change,
            git_info,
            worktree_create,
            worktree_merge,
            worktree_remove,
            pty_create,
            pty_write,
            pty_resize,
            pty_kill,
            save_session,
            list_sessions,
            load_session,
            delete_session
        ])
        .build(tauri::generate_context!())
        .expect("error while building Shaurya");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<Arc<AppState>>() {
                let state = state.inner().clone();
                tauri::async_runtime::block_on(state.ptys.kill_all());
            }
        }
    });
}
