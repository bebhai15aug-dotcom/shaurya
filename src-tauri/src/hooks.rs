use anyhow::{Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

/// A hook may not hold a turn forever.
const HOOK_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_HOOK_OUTPUT: usize = 4_000;

#[derive(Clone, Serialize, Default)]
pub struct HookView {
    pub before_tool: Vec<String>,
    pub after_tool: Vec<String>,
    pub turn_end: Vec<String>,
    /// The file that was read, or empty when there are no hooks.
    pub path: String,
}

pub struct HookOutcome {
    pub blocked: bool,
    pub output: String,
}

fn candidate_paths(root: &Path) -> Vec<PathBuf> {
    let mut out = vec![root.join(".shaurya/hooks.json"), root.join("hooks.json")];
    if let Some(home) = std::env::var_os("HOME") {
        out.push(PathBuf::from(home).join(".agents/hooks.json"));
    }
    out
}

fn read_commands(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(|item| item.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// Load the first hooks file that exists. A project file replaces the global
/// file completely, which keeps the order easy to reason about.
pub fn load(root: &Path) -> HookView {
    for path in candidate_paths(root) {
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let hooks = value.get("hooks").cloned().unwrap_or(value);
        return HookView {
            before_tool: read_commands(&hooks, "before_tool"),
            after_tool: read_commands(&hooks, "after_tool"),
            turn_end: read_commands(&hooks, "turn_end"),
            path: path.display().to_string(),
        };
    }
    HookView::default()
}

fn clip(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let clipped: String = text.chars().take(max_chars).collect();
    format!("{clipped}\n… [hook output truncated]")
}

async fn run_one(
    root: &Path,
    command: &str,
    event: &str,
    tool: &str,
    args: &Value,
) -> Result<(i32, String)> {
    let child = Command::new("/bin/zsh")
        .arg("-lc")
        .arg(command)
        .current_dir(root)
        .env("SHAURYA_EVENT", event)
        .env("SHAURYA_TOOL", tool)
        .env("SHAURYA_TOOL_ARGS", clip(&args.to_string(), 4_000))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("Could not start the hook.")?;

    let output = tokio::time::timeout(HOOK_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| anyhow::anyhow!("Hook `{command}` timed out."))?
        .context("The hook failed to run.")?;

    let mut text = String::from_utf8_lossy(&output.stdout).to_string();
    let error = String::from_utf8_lossy(&output.stderr);
    if !error.trim().is_empty() {
        text.push_str(&error);
    }
    Ok((output.status.code().unwrap_or(-1), clip(text.trim(), MAX_HOOK_OUTPUT)))
}

/// Run every hook for one event. A failing hook before a tool blocks the tool,
/// which makes a hook usable as a guard.
pub async fn run(
    root: &Path,
    event: &str,
    commands: &[String],
    tool: &str,
    args: &Value,
) -> HookOutcome {
    let mut output = String::new();

    for command in commands {
        match run_one(root, command, event, tool, args).await {
            Ok((code, text)) => {
                if !text.is_empty() {
                    output.push_str(&format!("{command}\n{text}\n"));
                }
                if code != 0 && event == "before_tool" {
                    return HookOutcome {
                        blocked: true,
                        output: format!(
                            "A hook stopped this tool (exit {code}).\n{}",
                            output.trim()
                        ),
                    };
                }
            }
            Err(error) => {
                return HookOutcome {
                    blocked: event == "before_tool",
                    output: format!("{error:#}"),
                }
            }
        }
    }

    HookOutcome {
        blocked: false,
        output: output.trim().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_failing_hook_blocks_a_tool() {
        let dir = std::env::temp_dir().join(format!("shaurya-hook-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let outcome = run(
            &dir,
            "before_tool",
            &["echo stop >&2; exit 3".to_string()],
            "edit_file",
            &Value::Null,
        )
        .await;
        assert!(outcome.blocked);
        assert!(outcome.output.contains("stop"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn loads_a_project_file() {
        let dir = std::env::temp_dir().join(format!("shaurya-hooks-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join(".shaurya")).unwrap();
        std::fs::write(
            dir.join(".shaurya/hooks.json"),
            r#"{"hooks":{"before_tool":["echo hi"],"turn_end":["say done"]}}"#,
        )
        .unwrap();
        let view = load(&dir);
        assert_eq!(view.before_tool, vec!["echo hi".to_string()]);
        assert_eq!(view.turn_end, vec!["say done".to_string()]);
        assert!(view.after_tool.is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }
}
