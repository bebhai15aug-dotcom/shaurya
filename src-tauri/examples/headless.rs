//! Run one Shaurya agent turn from the command line, without the window.
//!
//! It uses the same saved settings, providers, prompts, tools and orchestrator
//! as the app, and prints every agent event as it happens.
//!
//!   cargo run --release --example headless -- <project-dir> "<prompt>"
//!
//! The project folder is not added to the app's project list, and no chat
//! session is saved. The agent still reads and writes files in that folder.

use shaurya_lib::{cloud, config, license, orchestrator, projects, AppState};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tauri::{Listener, Manager};
use tokio::sync::Mutex;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 2 {
        eprintln!("usage: headless <project-dir> \"<prompt>\"");
        std::process::exit(2);
    }
    let root = PathBuf::from(&args[0]);
    if !root.is_dir() {
        eprintln!("not a folder: {}", root.display());
        std::process::exit(2);
    }
    let root = root.canonicalize().unwrap_or(root);
    let prompt = args[1].clone();
    let mode = args.get(2).cloned().unwrap_or_default();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .build(tauri::generate_context!())
        .expect("could not build the app handle");

    let config_dir = app
        .path()
        .app_config_dir()
        .expect("could not find the app data folder");
    std::fs::create_dir_all(&config_dir).ok();
    let worktrees_dir = config_dir.join("worktrees");
    std::fs::create_dir_all(&worktrees_dir).ok();
    let settings = config::load(&config_dir);
    let store = projects::load(&config_dir);
    let active_license = license::load(&config_dir)
        .license
        .or_else(|| cloud::cached_license(&config_dir));
    let state = Arc::new(AppState {
        settings: Mutex::new(settings),
        projects: Mutex::new(store),
        workspace: Mutex::new(Some(root.clone())),
        journals: Default::default(),
        tool_outputs: Default::default(),
        runs: Mutex::new(HashMap::new()),
        answers: Default::default(),
        config_dir,
        worktrees_dir,
        ptys: Default::default(),
        license: Mutex::new(active_license),
    });

    let run_id = uuid::Uuid::new_v4().to_string();
    state
        .runs
        .lock()
        .await
        .insert(run_id.clone(), Arc::new(AtomicBool::new(false)));

    let handle = app.handle().clone();
    let printing = handle.clone();
    handle.listen("agent:event", move |event| {
        let value: serde_json::Value =
            serde_json::from_str(event.payload()).unwrap_or(serde_json::Value::Null);
        let kind = value
            .get("type")
            .and_then(|value| value.as_str())
            .unwrap_or("?");
        let line = match kind {
            "text_delta" => {
                print!("{}", value.get("delta").and_then(|v| v.as_str()).unwrap_or(""));
                use std::io::Write;
                std::io::stdout().flush().ok();
                return;
            }
            "step" => format!(
                "[step] {} {} {}",
                value.get("specialist").and_then(|v| v.as_str()).unwrap_or(""),
                value.get("status").and_then(|v| v.as_str()).unwrap_or(""),
                value.get("detail").and_then(|v| v.as_str()).unwrap_or("")
            ),
            "plan" => format!(
                "\n[plan]\n{}\n",
                value.get("plan").and_then(|v| v.as_str()).unwrap_or("")
            ),
            "tool_call" => format!(
                "\n[tool] {}({})\n",
                value.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                value
                    .get("args")
                    .map(|v| v.to_string())
                    .unwrap_or_default()
            ),
            "tool_result" => {
                let output = value.get("output").and_then(|v| v.as_str()).unwrap_or("");
                let short: String = output.chars().take(400).collect();
                format!(
                    "[result {}] {} {}\n",
                    value.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
                    value.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                    short.replace('\n', "\n    ")
                )
            }
            "diff" => format!(
                "[diff] {} +{} -{}\n",
                value.get("path").and_then(|v| v.as_str()).unwrap_or(""),
                value.get("added").and_then(|v| v.as_u64()).unwrap_or(0),
                value.get("removed").and_then(|v| v.as_u64()).unwrap_or(0)
            ),
            "review" => format!(
                "[review] {}\n",
                value.get("verdict").and_then(|v| v.as_str()).unwrap_or("")
            ),
            "provider_notice" => format!(
                "[provider] {} -> {} ({})\n",
                value.get("from").and_then(|v| v.as_str()).unwrap_or(""),
                value.get("to").and_then(|v| v.as_str()).unwrap_or(""),
                value.get("reason").and_then(|v| v.as_str()).unwrap_or("")
            ),
            "run_finished" => format!(
                "\n[run finished] {} {} tokens={} failovers={}\n",
                value.get("provider").and_then(|v| v.as_str()).unwrap_or(""),
                value.get("model").and_then(|v| v.as_str()).unwrap_or(""),
                value
                    .get("total_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0),
                value
                    .get("failovers")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0)
            ),
            "error" => format!(
                "\n[error] {}\n",
                value.get("message").and_then(|v| v.as_str()).unwrap_or("")
            ),
            "cancelled" => "\n[cancelled]\n".to_string(),
            other => format!("\n[{other}] {value}\n"),
        };
        let _ = &printing;
        println!("{line}");
    });

    let thread_id = "headless".to_string();
    let label = prompt.clone();
    orchestrator::run(
        handle,
        state.clone(),
        run_id,
        thread_id,
        root,
        prompt,
        label,
        mode,
        Vec::new(),
        Vec::new(),
    )
    .await;
}
