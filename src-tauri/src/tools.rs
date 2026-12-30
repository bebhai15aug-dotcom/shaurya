use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use regex::RegexBuilder;
use serde::Serialize;
use serde_json::{json, Value};
use similar::{ChangeTag, TextDiff};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::Mutex;
use walkdir::WalkDir;

use crate::llm_client::ImagePart;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    ".cache",
    ".parcel-cache",
    "vendor",
    "Pods",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".vscode",
    "coverage",
];

const MAX_TOOL_OUTPUT: usize = 60_000;
/// read_url keeps at most this much page text, and reads at most this many
/// bytes of the page.
const MAX_READ_URL_CHARS: usize = 8000;
const MAX_READ_URL_BYTES: usize = 2_000_000;
/// web_search returns at most this many results.
const MAX_SEARCH_RESULTS: usize = 6;
const MAX_STORED_OUTPUTS: usize = 200;

/// Full tool outputs that were too long for the chat message. The agent reads
/// them back with `read_tool_output` instead of running the tool again.
#[derive(Default)]
pub struct ToolOutputs {
    items: Mutex<HashMap<String, String>>,
}

impl ToolOutputs {
    pub async fn store(&self, text: String) -> String {
        let mut items = self.items.lock().await;
        if items.len() >= MAX_STORED_OUTPUTS {
            items.clear();
        }
        let id = format!("out_{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
        items.insert(id.clone(), text);
        id
    }

    pub async fn read(&self, id: &str, offset: usize, limit: usize) -> Option<String> {
        let items = self.items.lock().await;
        let text = items.get(id)?;
        let lines: Vec<&str> = text.lines().collect();
        let total = lines.len();
        if total == 0 {
            return Some(String::new());
        }
        let offset = offset.max(1).min(total);
        let limit = limit.clamp(1, 1000);
        let end = (offset + limit - 1).min(total);
        let mut out = format!("<output id=\"{id}\" lines=\"{offset}-{end} of {total}\">\n");
        for (index, line) in lines[(offset - 1)..end].iter().enumerate() {
            out.push_str(&format!("{:>5}| {}\n", offset + index, line));
        }
        out.push_str("</output>");
        Some(out)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct DiffInfo {
    pub path: String,
    pub diff: String,
    pub added: usize,
    pub removed: usize,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct UndoResult {
    pub restored: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommandOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

struct FileChange {
    path: String,
    before: Option<String>,
    after: String,
}

pub struct ToolOutcome {
    pub ok: bool,
    pub output: String,
    pub diff: Option<DiffInfo>,
    /// Images read from the project for a model that can look at images.
    pub images: Vec<ImagePart>,
    change: Option<FileChange>,
}

impl ToolOutcome {
    fn ok(output: impl Into<String>) -> Self {
        Self {
            ok: true,
            output: output.into(),
            diff: None,
            images: Vec::new(),
            change: None,
        }
    }

    fn ok_with_images(output: impl Into<String>, images: Vec<ImagePart>) -> Self {
        Self {
            ok: true,
            output: output.into(),
            diff: None,
            images,
            change: None,
        }
    }

    fn error(output: impl Into<String>) -> Self {
        Self {
            ok: false,
            output: output.into(),
            diff: None,
            images: Vec::new(),
            change: None,
        }
    }
}

#[derive(Clone)]
struct Snapshot {
    path: String,
    before: Option<String>,
    after: Option<String>,
}

/// One journal per turn. Every file write stores the first "before" content so
/// the whole turn can be rolled back with one Undo click.
#[derive(Default)]
pub struct Journals {
    turns: Mutex<HashMap<String, Vec<Snapshot>>>,
    /// Turns that were undone, kept so /redo can put them back.
    undone: Mutex<HashMap<String, Vec<Snapshot>>>,
}

impl Journals {
    pub async fn record(&self, turn_id: &str, path: String, before: Option<String>, after: String) {
        if turn_id.is_empty() {
            return;
        }
        let mut turns = self.turns.lock().await;
        let entries = turns.entry(turn_id.to_string()).or_default();
        if let Some(existing) = entries.iter_mut().find(|entry| entry.path == path) {
            existing.after = Some(after);
        } else {
            entries.push(Snapshot {
                path,
                before,
                after: Some(after),
            });
        }
    }

    pub async fn revert_file(&self, turn_id: &str, path: &str, root: &Path) -> UndoResult {
        let mut result = UndoResult::default();
        let snapshot = {
            let turns = self.turns.lock().await;
            turns
                .get(turn_id)
                .and_then(|entries| entries.iter().find(|entry| entry.path == path))
                .cloned()
        };
        let Some(snapshot) = snapshot else {
            result
                .errors
                .push("This file change is no longer in the undo journal.".to_string());
            return result;
        };
        let full = match safe_path(root, &snapshot.path) {
            Ok(path) => path,
            Err(error) => {
                result.errors.push(format!("{error}"));
                return result;
            }
        };
        let written = match &snapshot.before {
            Some(content) => fs::write(&full, content)
                .map_err(|error| format!("{}: {error}", snapshot.path)),
            None => match fs::remove_file(&full) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(format!("{}: {error}", snapshot.path)),
            },
        };
        match written {
            Ok(()) => result.restored.push(snapshot.path),
            Err(error) => result.errors.push(error),
        }
        result
    }

    pub async fn undo(&self, turn_id: &str, root: &Path) -> UndoResult {
        let mut result = UndoResult::default();
        let entries = {
            let mut turns = self.turns.lock().await;
            turns.remove(turn_id)
        };
        let Some(entries) = entries else {
            result.errors.push("Nothing to undo for this turn.".to_string());
            return result;
        };

        for snapshot in entries.iter().rev() {
            let full = match safe_path(root, &snapshot.path) {
                Ok(path) => path,
                Err(error) => {
                    result.errors.push(format!("{}: {error}", snapshot.path));
                    continue;
                }
            };
            let written = match &snapshot.before {
                Some(content) => {
                    if let Some(parent) = full.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    fs::write(&full, content)
                        .map_err(|error| format!("{}: {error}", snapshot.path))
                }
                None => match fs::remove_file(&full) {
                    Ok(()) => Ok(()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(error) => Err(format!("{}: {error}", snapshot.path)),
                },
            };
            match written {
                Ok(()) => result.restored.push(snapshot.path.clone()),
                Err(error) => result.errors.push(error),
            }
        }
        if result.errors.is_empty() {
            self.undone.lock().await.insert(turn_id.to_string(), entries);
        }
        result
    }

    /// Put an undone turn back. The journal moves back to `turns`, so Undo
    /// still works after a Redo.
    pub async fn redo(&self, turn_id: &str, root: &Path) -> UndoResult {
        let mut result = UndoResult::default();
        let entries = self.undone.lock().await.remove(turn_id);
        let Some(entries) = entries else {
            result.errors.push("Nothing to redo for this turn.".to_string());
            return result;
        };

        for snapshot in entries.iter() {
            let full = match safe_path(root, &snapshot.path) {
                Ok(path) => path,
                Err(error) => {
                    result.errors.push(format!("{}: {error}", snapshot.path));
                    continue;
                }
            };
            let written = match &snapshot.after {
                Some(content) => {
                    if let Some(parent) = full.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    fs::write(&full, content).map_err(|error| format!("{}: {error}", snapshot.path))
                }
                None => match fs::remove_file(&full) {
                    Ok(()) => Ok(()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(error) => Err(format!("{}: {error}", snapshot.path)),
                },
            };
            match written {
                Ok(()) => result.restored.push(snapshot.path.clone()),
                Err(error) => result.errors.push(error),
            }
        }
        if result.errors.is_empty() {
            self.turns.lock().await.insert(turn_id.to_string(), entries);
        }
        result
    }
}

#[derive(Clone, Serialize)]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<TreeNode>>,
}

pub fn build_tree(root: &Path) -> Vec<TreeNode> {
    build_dir(root, root, 0)
}

/// Count project files, up to `limit`. Used to skip the Context Finder step
/// on a small project.
pub fn count_files(root: &Path, limit: usize) -> usize {
    WalkDir::new(root)
        .max_depth(7)
        .into_iter()
        .filter_entry(not_ignored)
        .flatten()
        .filter(|entry| entry.file_type().is_file())
        .take(limit)
        .count()
}

/// A compact list of the project files for the prompt. Returns the list text
/// and the number of files the folder holds.
pub fn tree_text(root: &Path, max_chars: usize, max_files: usize) -> (String, usize) {
    let mut paths: Vec<String> = Vec::new();
    let mut total = 0usize;
    for entry in WalkDir::new(root)
        .max_depth(7)
        .into_iter()
        .filter_entry(not_ignored)
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        total += 1;
        if paths.len() < max_files {
            paths.push(display_relative(root, entry.path()));
        }
    }
    paths.sort();
    let mut out = String::new();
    let mut used = 0usize;
    for path in &paths {
        let cost = path.chars().count() + 1;
        if used + cost > max_chars {
            break;
        }
        out.push_str(path);
        out.push('\n');
        used += cost;
    }
    if total > paths.len() {
        out.push_str(&format!("… {} more files not listed\n", total - paths.len()));
    }
    (out.trim_end().to_string(), total)
}

fn build_dir(root: &Path, dir: &Path, depth: usize) -> Vec<TreeNode> {
    if depth > 7 {
        return Vec::new();
    }
    let Ok(read) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut entries: Vec<_> = read.flatten().collect();
    entries.sort_by_key(|entry| {
        let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
        let name = entry.file_name().to_string_lossy().to_lowercase();
        (!is_dir, name)
    });

    let mut nodes = Vec::new();
    for entry in entries.into_iter().take(250) {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
        if is_dir {
            if name.starts_with('.') || IGNORED_DIRS.contains(&name.as_ref()) {
                continue;
            }
            let children = build_dir(root, &path, depth + 1);
            nodes.push(TreeNode {
                name,
                path: display_relative(root, &path),
                is_dir: true,
                children: Some(children),
            });
        } else if name != ".git" {
            nodes.push(TreeNode {
                name,
                path: display_relative(root, &path),
                is_dir: false,
                children: None,
            });
        }
    }
    nodes
}

fn display_relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// Resolve a project-relative path and refuse anything outside the project.
pub fn safe_path(root: &Path, raw: &str) -> Result<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        bail!("Path is empty.");
    }
    let candidate = Path::new(raw);
    if candidate.is_absolute() {
        bail!("Use a path relative to the project folder.");
    }
    let mut relative = PathBuf::new();
    for component in candidate.components() {
        match component {
            Component::Normal(part) => relative.push(part),
            Component::CurDir => {}
            Component::ParentDir => {
                relative.pop();
            }
            _ => bail!("Invalid path."),
        }
    }
    if relative.as_os_str().is_empty() {
        bail!("Path is empty.");
    }

    let root_canonical = root
        .canonicalize()
        .context("The project folder is not available.")?;
    let full = root_canonical.join(&relative);

    let mut probe = full.clone();
    loop {
        if probe.exists() {
            let canonical = probe
                .canonicalize()
                .context("Could not resolve the path.")?;
            if !canonical.starts_with(&root_canonical) {
                bail!("Path is outside the project folder.");
            }
            break;
        }
        match probe.parent() {
            Some(parent) if parent != probe => probe = parent.to_path_buf(),
            _ => break,
        }
    }
    Ok(full)
}

pub fn read_preview(root: &Path, raw: &str) -> Result<(String, bool)> {
    let full = safe_path(root, raw)?;
    let bytes = fs::read(&full).context("Could not read the file.")?;
    let text = String::from_utf8_lossy(&bytes).to_string();
    let truncated = text.chars().count() > 250_000;
    let text: String = text.chars().take(250_000).collect();
    Ok((text, truncated))
}

pub fn definitions() -> Vec<Value> {
    vec![
        json!({
            "type": "function",
            "function": {
                "name": "list_files",
                "description": "List files in the project folder. Newest edits are not included here, so call it again after big changes.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "max_files": { "type": "number", "description": "Maximum number of paths to return. Default 300." }
                    }
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "read_file",
                "description": "Read a text file from the project, with line numbers. Read a file before you edit it.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Path relative to the project folder." },
                        "offset": { "type": "number", "description": "First line to read, starting at 1." },
                        "limit": { "type": "number", "description": "Number of lines to read. Default 400, maximum 2000." }
                    },
                    "required": ["path"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "edit_file",
                "description": "Replace an exact string in a file. old_string must match the file byte for byte and must be unique unless replace_all is true. Use this for all normal edits.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Path relative to the project folder." },
                        "old_string": { "type": "string", "description": "Exact text to replace, copied from the current file." },
                        "new_string": { "type": "string", "description": "Replacement text." },
                        "replace_all": { "type": "boolean", "description": "Replace every match. Default false." }
                    },
                    "required": ["path", "old_string", "new_string"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "write_file",
                "description": "Create a new file, or replace the whole content of a small file. Prefer edit_file for changes to an existing file.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Path relative to the project folder." },
                        "content": { "type": "string", "description": "Full file content." }
                    },
                    "required": ["path", "content"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "search_code",
                "description": "Search the project for a string or a regular expression. Returns path, line number and text.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Text or regular expression to find." },
                        "regex": { "type": "boolean", "description": "Treat the query as a regular expression. Default false." },
                        "path_filter": { "type": "string", "description": "Only search paths that contain this text." },
                        "max_results": { "type": "number", "description": "Default 60, maximum 200." }
                    },
                    "required": ["query"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "spawn_subagent",
                "description": "Give a small, self-contained read-only task to a fresh subagent. It reads files and returns a short report. It cannot change files. Use it to keep the main chat small.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "task": { "type": "string", "description": "The task, with every detail the subagent needs." }
                    },
                    "required": ["task"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "create_artifact",
                "description": "Write a file for the user to read or open: a report, a chart, a small page. It is saved in shaurya-artifacts/ and shown as a card in the chat. Use markdown or html.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string", "description": "Short name, with .md or .html when you want that format." },
                        "content": { "type": "string", "description": "Full content of the artifact." }
                    },
                    "required": ["name", "content"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "read_files",
                "description": "Read several files in one call, with line numbers. Each item is a path, or an object with path, offset and limit. Image files (png, jpg, jpeg, gif, webp) are attached for a model that can see images. Use this instead of calling read_file many times.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "files": {
                            "type": "array",
                            "description": "Files to read: a path, or an object with path, offset (first line, default 1) and limit (lines, default 400, maximum 2000).",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "path": { "type": "string" },
                                    "offset": { "type": "number" },
                                    "limit": { "type": "number" }
                                },
                                "required": ["path"]
                            }
                        }
                    },
                    "required": ["files"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "glob",
                "description": "Find project paths that match a glob pattern, such as **/*.ts, src/**/*.css or *.json. Use it to find files by name before you read them.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "pattern": { "type": "string", "description": "Glob pattern: * matches within one name, ** matches folders, ? matches one character." },
                        "max_results": { "type": "number", "description": "Default 100, maximum 500." }
                    },
                    "required": ["pattern"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "list_directory",
                "description": "List the files and folders of one folder in the project.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Folder relative to the project root. Leave it empty for the root." }
                    }
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "read_tool_output",
                "description": "Read lines of a long tool output that was shortened in the chat. The shortened output shows its id, for example out_1a2b3c4d.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string", "description": "The id shown with the shortened output." },
                        "offset": { "type": "number", "description": "First line to read, starting at 1." },
                        "limit": { "type": "number", "description": "Number of lines. Default 200, maximum 1000." }
                    },
                    "required": ["id"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "write_todos",
                "description": "Record the plan for a multi-step task as a short to-do list. Send the full list each time. Status is pending, in_progress or done.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "todos": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "task": { "type": "string" },
                                    "status": { "type": "string" }
                                },
                                "required": ["task"]
                            }
                        }
                    },
                    "required": ["todos"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "browser_read",
                "description": "Open a web page in headless Chrome (start the dev server first) and return the text a person sees after the scripts run. Use this to check a local page instead of writing Chrome scripts.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": { "type": "string", "description": "http://localhost:8000/contact or any http(s) address." },
                        "width": { "type": "number", "description": "Window width in pixels. Default 1280." },
                        "height": { "type": "number", "description": "Window height in pixels. Default 900." }
                    },
                    "required": ["url"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "browser_screenshot",
                "description": "Take a screenshot of a web page in headless Chrome and show it to the user in the chat. The PNG is saved under .shaurya/screenshots/ in the project.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": { "type": "string", "description": "The page address." },
                        "width": { "type": "number", "description": "Window width in pixels. Default 1280. Use 390 for a phone." },
                        "height": { "type": "number", "description": "Window height in pixels. Default 900." }
                    },
                    "required": ["url"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "web_search",
                "description": "Search the web and get the top results with title, address and a short snippet. Use it for documentation, error messages or facts you do not know; then open a promising result with read_url.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "The search words." }
                    },
                    "required": ["query"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "read_url",
                "description": "Open an http(s) web page and read its text (scripts and styles removed, about 8000 characters kept). Scripts do not run: use browser_read for a page that needs JavaScript, such as a dev server.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": { "type": "string", "description": "The full http or https address." }
                    },
                    "required": ["url"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "ask_user",
                "description": "Ask the user a short question and wait for the answer in this same turn. Use it only when you are truly blocked by something only the user knows or must decide; otherwise pick a sensible option yourself and carry on. Give each question two to four short options when you can, and put the recommended one first with \"(Recommended)\" at the end of its label. The user may also type an answer or skip.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "questions": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "question": { "type": "string", "description": "The question, one line." },
                                    "header": { "type": "string", "description": "Short label, two or three words." },
                                    "options": { "type": "array", "items": { "type": "string" }, "description": "Short choices. Leave empty for a free-text answer." },
                                    "multi_select": { "type": "boolean", "description": "True when more than one option can be picked." }
                                },
                                "required": ["question"]
                            }
                        }
                    },
                    "required": ["questions"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "exit_plan",
                "description": "Plan mode only: finish planning and show the plan to the user for approval. When they approve, the app switches to build mode and starts the work with the same request. Pass the full plan in markdown.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "plan": { "type": "string", "description": "The complete plan in markdown: what you will change, file by file, and the check at the end." }
                    },
                    "required": ["plan"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "end_turn",
                "description": "Finish this turn with the final message for the user. Call it only when the work is done, checked, and nothing else is needed from you.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "message": { "type": "string", "description": "The final message. It must stand alone: start with what changed, say what you checked and what you could not check." }
                    },
                    "required": ["message"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "run_terminal_command",
                "description": "Run one shell command in the project folder and return its output. Use it for builds, typechecks, tests and project scripts. Use BACKGROUND for servers and long jobs.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "description": "Shell command to run." },
                        "process_type": { "type": "string", "enum": ["SYNC", "BACKGROUND"], "description": "SYNC waits for the output (default). BACKGROUND starts the command and returns at once with a log path." },
                        "timeout_seconds": { "type": "number", "description": "Default 60, maximum 600. Not used for BACKGROUND." }
                    },
                    "required": ["command"]
                }
            }
        }),
    ]
}

pub fn read_only_definitions() -> Vec<Value> {
    definitions()
        .into_iter()
        .filter(|definition| {
            matches!(
                definition["function"]["name"].as_str(),
                Some("list_files")
                    | Some("read_file")
                    | Some("read_files")
                    | Some("search_code")
                    | Some("glob")
                    | Some("list_directory")
                    | Some("read_tool_output")
                    | Some("write_todos")
                    | Some("end_turn")
                    | Some("exit_plan")
                    | Some("browser_read")
                    | Some("browser_screenshot")
                    | Some("web_search")
                    | Some("read_url")
            )
        })
        .collect()
}

/// Run a tool inside the project. `allow_mutation` is false for the Context
/// Finder step, so read-only steps cannot write files or run commands.
#[allow(clippy::too_many_arguments)]
pub async fn execute(
    app: &AppHandle,
    root: &Path,
    run_id: &str,
    turn_id: &str,
    journals: &Journals,
    outputs: &ToolOutputs,
    allow_mutation: bool,
    name: &str,
    args: &Value,
) -> ToolOutcome {
    let outcome = match name {
        "list_files" => tool_list_files(root, args),
        "read_file" => tool_read_file(root, args),
        "read_files" => tool_read_files(root, args),
        "search_code" => tool_search_code(root, args),
        "glob" => tool_glob(root, args),
        "list_directory" => tool_list_directory(root, args),
        "write_todos" => tool_todos(args),
        "browser_read" => tool_browser_read(args).await,
        "browser_screenshot" => tool_browser_screenshot(root, args).await,
        "web_search" => tool_web_search(args).await,
        "read_url" => tool_read_url(args).await,
        "read_tool_output" => tool_read_tool_output(outputs, args).await,
        "edit_file" | "write_file" | "run_terminal_command" if !allow_mutation => {
            ToolOutcome::error(format!(
                "The tool `{name}` is not available in this read-only step."
            ))
        }
        "edit_file" => tool_edit_file(root, args).await,
        "write_file" => tool_write_file(root, args).await,
        "run_terminal_command" => tool_terminal(app, root, run_id, args).await,
        other => ToolOutcome::error(format!("Unknown tool `{other}`.")),
    };

    // Record the first "before" state of every file in this turn so the whole
    // turn can be rolled back with one Undo click.
    if outcome.ok {
        if let Some(change) = outcome.change {
            journals
                .record(turn_id, change.path, change.before, change.after)
                .await;
        }
    }

    let output = truncate(outcome.output, MAX_TOOL_OUTPUT);
    ToolOutcome {
        ok: outcome.ok,
        output,
        diff: outcome.diff,
        images: outcome.images,
        change: None,
    }
}

fn tool_list_files(root: &Path, args: &Value) -> ToolOutcome {
    let max = args
        .get("max_files")
        .and_then(|value| value.as_u64())
        .unwrap_or(300)
        .min(2000) as usize;
    let mut files = Vec::new();
    for entry in WalkDir::new(root)
        .max_depth(8)
        .into_iter()
        .filter_entry(not_ignored)
        .flatten()
    {
        if entry.file_type().is_file() {
            files.push(display_relative(root, entry.path()));
            if files.len() >= max {
                break;
            }
        }
    }
    files.sort();
    if files.is_empty() {
        return ToolOutcome::ok("The project folder has no files.");
    }
    ToolOutcome::ok(format!(
        "{} files (limit {}):\n{}",
        files.len(),
        max,
        files.join("\n")
    ))
}

fn read_file_text(
    root: &Path,
    raw_path: &str,
    offset: usize,
    limit: usize,
) -> Result<String, String> {
    let full = safe_path(root, raw_path).map_err(|error| format!("{error}"))?;
    if !full.exists() {
        return Err(format!("File not found: {raw_path}"));
    }
    if full.is_dir() {
        return Err(format!(
            "`{raw_path}` is a folder. Use list_directory or list_files."
        ));
    }
    let bytes = fs::read(&full).map_err(|error| format!("Could not read {raw_path}: {error}"))?;
    if bytes.len() > 2_500_000 {
        return Err(format!(
            "`{raw_path}` is larger than 2.5 MB. Search it with search_code instead."
        ));
    }
    if bytes.iter().take(8000).any(|byte| *byte == 0) {
        return Err(format!("`{raw_path}` looks like a binary file."));
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let total = lines.len();
    if total == 0 {
        return Ok(format!(
            "<file path=\"{raw_path}\" lines=\"0\" />\n(empty file)"
        ));
    }
    if offset > total {
        return Err(format!(
            "Offset {offset} is past the end of the file ({total} lines)."
        ));
    }
    let end = (offset + limit - 1).min(total);
    let mut out = String::new();
    out.push_str(&format!(
        "<file path=\"{raw_path}\" lines=\"{offset}-{end} of {total}\">\n"
    ));
    for (index, line) in lines[(offset - 1)..end].iter().enumerate() {
        let line = truncate(line.to_string(), 2_000);
        out.push_str(&format!("{:>5}| {}\n", offset + index, line));
    }
    out.push_str("</file>");
    if end < total {
        out.push_str(&format!(
            "\n(Use read_file with offset={} to read more.)",
            end + 1
        ));
    }
    Ok(out)
}

fn is_image_path(path: &str) -> bool {
    let lower = path.to_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp"]
        .iter()
        .any(|extension| lower.ends_with(extension))
}

/// Read an image file as an image part, with a short note for the chat text.
fn read_image_file(root: &Path, raw_path: &str) -> Result<(String, ImagePart), String> {
    let full = safe_path(root, raw_path).map_err(|error| format!("{error}"))?;
    if !full.exists() {
        return Err(format!("File not found: {raw_path}"));
    }
    let media_type = match full
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => return Err(format!("`{raw_path}` is not an image file.")),
    };
    let bytes = fs::read(&full).map_err(|error| format!("Could not read {raw_path}: {error}"))?;
    if bytes.len() > 4_000_000 {
        return Err(format!(
            "`{raw_path}` is larger than 4 MB. Use a smaller image."
        ));
    }
    let note = format!(
        "<file path=\"{raw_path}\" kind=\"image\" media_type=\"{media_type}\" bytes=\"{}\">\n(image attached)\n</file>",
        bytes.len()
    );
    Ok((
        note,
        ImagePart {
            media_type: media_type.to_string(),
            data: STANDARD.encode(&bytes),
            name: raw_path.to_string(),
        },
    ))
}

fn tool_read_file(root: &Path, args: &Value) -> ToolOutcome {
    let Some(raw_path) = args.get("path").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("read_file needs a `path`.");
    };
    let offset = args
        .get("offset")
        .and_then(|value| value.as_u64())
        .unwrap_or(1)
        .max(1) as usize;
    let limit = args
        .get("limit")
        .and_then(|value| value.as_u64())
        .unwrap_or(400)
        .min(2000) as usize;
    if is_image_path(raw_path) {
        return match read_image_file(root, raw_path) {
            Ok((note, image)) => ToolOutcome::ok_with_images(note, vec![image]),
            Err(error) => ToolOutcome::error(error),
        };
    }
    match read_file_text(root, raw_path, offset, limit) {
        Ok(text) => ToolOutcome::ok(text),
        Err(error) => ToolOutcome::error(error),
    }
}

fn tool_read_files(root: &Path, args: &Value) -> ToolOutcome {
    let Some(items) = args.get("files").and_then(|value| value.as_array()) else {
        return ToolOutcome::error("read_files needs a `files` array.");
    };
    if items.is_empty() {
        return ToolOutcome::error("read_files needs at least one file.");
    }
    let mut out = String::new();
    let mut images: Vec<ImagePart> = Vec::new();
    for item in items.iter().take(24) {
        let (raw_path, offset, limit) = match item {
            Value::String(path) => (path.clone(), 1usize, 400usize),
            Value::Object(map) => {
                let path = map
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let offset = map
                    .get("offset")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(1)
                    .max(1) as usize;
                let limit = map
                    .get("limit")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(400)
                    .min(2000) as usize;
                (path, offset, limit)
            }
            _ => continue,
        };
        if raw_path.trim().is_empty() {
            continue;
        }
        if is_image_path(&raw_path) {
            match read_image_file(root, &raw_path) {
                Ok((note, image)) => {
                    out.push_str(&note);
                    out.push('\n');
                    images.push(image);
                }
                Err(error) => {
                    out.push_str(&format!(
                        "<file path=\"{raw_path}\">\n{error}\n</file>\n"
                    ));
                }
            }
            continue;
        }
        match read_file_text(root, &raw_path, offset, limit) {
            Ok(text) => {
                out.push_str(&text);
                out.push('\n');
            }
            Err(error) => {
                out.push_str(&format!(
                    "<file path=\"{raw_path}\">\n{error}\n</file>\n"
                ));
            }
        }
        if out.chars().count() > 90_000 {
            break;
        }
    }
    if out.trim().is_empty() && images.is_empty() {
        return ToolOutcome::error("read_files found no paths to read.");
    }
    if images.is_empty() {
        ToolOutcome::ok(out.trim_end().to_string())
    } else {
        ToolOutcome::ok_with_images(out.trim_end().to_string(), images)
    }
}

fn glob_regex(pattern: &str) -> Option<regex::Regex> {
    let mut out = String::from("^");
    let chars: Vec<char> = pattern
        .trim()
        .trim_start_matches("./")
        .trim_start_matches('/')
        .chars()
        .collect();
    let mut index = 0usize;
    while index < chars.len() {
        match chars[index] {
            '*' => {
                if index + 1 < chars.len() && chars[index + 1] == '*' {
                    index += 2;
                    if index < chars.len() && chars[index] == '/' {
                        out.push_str("(?:.*/)?");
                        index += 1;
                    } else {
                        out.push_str(".*");
                    }
                    continue;
                }
                out.push_str("[^/]*");
            }
            '?' => out.push_str("[^/]"),
            '[' => {
                let mut end = index + 1;
                while end < chars.len() && chars[end] != ']' {
                    end += 1;
                }
                if end < chars.len() {
                    out.push('[');
                    for character in &chars[index + 1..end] {
                        out.push(*character);
                    }
                    out.push(']');
                    index = end + 1;
                    continue;
                }
                out.push_str("\\[");
            }
            character => {
                if "\\.^$+{}()|".contains(character) {
                    out.push('\\');
                }
                out.push(character);
            }
        }
        index += 1;
    }
    out.push('$');
    regex::RegexBuilder::new(&out).case_insensitive(true).build().ok()
}

fn tool_glob(root: &Path, args: &Value) -> ToolOutcome {
    let Some(pattern) = args.get("pattern").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("glob needs a `pattern`.");
    };
    if pattern.trim().is_empty() {
        return ToolOutcome::error("glob needs a non-empty `pattern`.");
    }
    let max = args
        .get("max_results")
        .and_then(|value| value.as_u64())
        .unwrap_or(100)
        .min(500) as usize;
    let Some(regex) = glob_regex(pattern) else {
        return ToolOutcome::error(format!("Invalid glob pattern: {pattern}"));
    };
    let mut matches: Vec<String> = Vec::new();
    let mut checked = 0usize;
    for entry in WalkDir::new(root)
        .max_depth(10)
        .into_iter()
        .filter_entry(not_ignored)
        .flatten()
    {
        let relative = display_relative(root, entry.path());
        if relative.is_empty() {
            continue;
        }
        checked += 1;
        let is_dir = entry.file_type().is_dir();
        let relative = if is_dir {
            format!("{relative}/")
        } else {
            relative
        };
        if regex.is_match(relative.trim_end_matches('/')) {
            matches.push(relative);
            if matches.len() >= max {
                break;
            }
        }
    }
    matches.sort();
    if matches.is_empty() {
        return ToolOutcome::ok(format!(
            "No paths match `{pattern}` ({checked} entries checked)."
        ));
    }
    ToolOutcome::ok(format!(
        "{} paths match `{pattern}`:\n{}",
        matches.len(),
        matches.join("\n")
    ))
}

fn tool_list_directory(root: &Path, args: &Value) -> ToolOutcome {
    let raw = args
        .get("path")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim();
    let dir = if raw.is_empty() {
        match root.canonicalize() {
            Ok(path) => path,
            Err(error) => {
                return ToolOutcome::error(format!("The project folder is not available: {error}"))
            }
        }
    } else {
        match safe_path(root, raw) {
            Ok(path) => path,
            Err(error) => return ToolOutcome::error(format!("{error}")),
        }
    };
    if !dir.exists() {
        return ToolOutcome::error(format!("Folder not found: {raw}"));
    }
    if !dir.is_dir() {
        return ToolOutcome::error(format!("`{raw}` is a file. Use read_file."));
    }
    let Ok(read) = fs::read_dir(&dir) else {
        return ToolOutcome::error(format!("Could not list {raw}."));
    };
    let mut entries: Vec<(String, bool, u64)> = Vec::new();
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
        if is_dir && (name.starts_with('.') || IGNORED_DIRS.contains(&name.as_ref())) {
            continue;
        }
        if !is_dir && name == ".git" {
            continue;
        }
        let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
        entries.push((name, is_dir, size));
    }
    entries.sort_by_key(|(name, is_dir, _)| (!*is_dir, name.to_lowercase()));
    if entries.is_empty() {
        return ToolOutcome::ok(format!(
            "{} is empty.",
            if raw.is_empty() { "The project root" } else { raw }
        ));
    }
    let mut out = format!("{} entries:\n", entries.len());
    for (name, is_dir, size) in entries.iter().take(400) {
        if *is_dir {
            out.push_str(&format!("{name}/\n"));
        } else {
            out.push_str(&format!("{name} ({size} bytes)\n"));
        }
    }
    ToolOutcome::ok(out.trim_end().to_string())
}

async fn tool_read_tool_output(outputs: &ToolOutputs, args: &Value) -> ToolOutcome {
    let Some(id) = args.get("id").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("read_tool_output needs an `id`.");
    };
    let offset = args
        .get("offset")
        .and_then(|value| value.as_u64())
        .unwrap_or(1)
        .max(1) as usize;
    let limit = args
        .get("limit")
        .and_then(|value| value.as_u64())
        .unwrap_or(200)
        .min(1000) as usize;
    match outputs.read(id.trim(), offset, limit).await {
        Some(text) => ToolOutcome::ok(text),
        None => ToolOutcome::error(format!(
            "No stored output `{id}`. The shortened output shows its id, for example out_1a2b3c4d."
        )),
    }
}

fn chrome_binary() -> Option<PathBuf> {
    [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ]
    .iter()
    .map(PathBuf::from)
    .find(|path| path.exists())
}

fn web_url(raw: &str) -> Result<String, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("This tool needs a `url`.".to_string());
    }
    let with_scheme = if text.contains("://") {
        text.to_string()
    } else {
        format!("http://{text}")
    };
    if !(with_scheme.starts_with("http://") || with_scheme.starts_with("https://")) {
        return Err("Only http and https pages can be opened.".to_string());
    }
    Ok(with_scheme)
}

fn chrome_args(width: u64, height: u64, profile: &Path) -> Vec<String> {
    vec![
        "--headless=new".to_string(),
        "--disable-gpu".to_string(),
        "--no-first-run".to_string(),
        "--hide-scrollbars".to_string(),
        format!("--user-data-dir={}", profile.display()),
        format!("--window-size={width},{height}"),
    ]
}

fn html_to_text(html: &str) -> String {
    let title = regex::Regex::new(r"(?is)<title[^>]*>(.*?)</title>")
        .ok()
        .and_then(|regex| regex.captures(html))
        .map(|captures| captures[1].trim().to_string())
        .unwrap_or_default();
    let mut body = html.to_string();
    if let Ok(regex) = regex::Regex::new(
        r"(?is)<script[^>]*>.*?</script>|<style[^>]*>.*?</style>|<noscript[^>]*>.*?</noscript>|<template[^>]*>.*?</template>",
    ) {
        body = regex.replace_all(&body, " ").into_owned();
    }
    if let Ok(regex) = regex::Regex::new(r"(?s)<[^>]*>") {
        body = regex.replace_all(&body, " ").into_owned();
    }
    let text = body
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if title.is_empty() {
        text
    } else {
        format!("Title: {title}\n{text}")
    }
}

async fn tool_browser_read(args: &Value) -> ToolOutcome {
    let Some(raw) = args.get("url").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("browser_read needs a `url`.");
    };
    let url = match web_url(raw) {
        Ok(url) => url,
        Err(error) => return ToolOutcome::error(error),
    };
    let Some(chrome) = chrome_binary() else {
        return ToolOutcome::error("Chrome is not installed, so pages cannot be read.");
    };
    let width = args
        .get("width")
        .and_then(|value| value.as_u64())
        .unwrap_or(1280)
        .clamp(320, 2400);
    let height = args
        .get("height")
        .and_then(|value| value.as_u64())
        .unwrap_or(900)
        .clamp(320, 4000);
    let profile = std::env::temp_dir().join("shaurya-browser-profile");
    let _ = fs::create_dir_all(&profile);
    let output = tokio::time::timeout(
        Duration::from_secs(45),
        Command::new(&chrome)
            .args(chrome_args(width, height, &profile))
            .arg("--virtual-time-budget=6000")
            .arg("--dump-dom")
            .arg(&url)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output(),
    )
    .await;
    let output = match output {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return ToolOutcome::error(format!("Could not start Chrome: {error}")),
        Err(_) => return ToolOutcome::error("Chrome took too long to load the page."),
    };
    let html = String::from_utf8_lossy(&output.stdout).to_string();
    let text = html_to_text(&html);
    if text.trim().is_empty() {
        return ToolOutcome::error(format!("No readable text at {url}."));
    }
    let text: String = text.chars().take(6000).collect();
    ToolOutcome::ok(format!("<page url=\"{url}\" width=\"{width}\" height=\"{height}\">\n{text}\n</page>"))
}

async fn tool_browser_screenshot(root: &Path, args: &Value) -> ToolOutcome {
    let Some(raw) = args.get("url").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("browser_screenshot needs a `url`.");
    };
    let url = match web_url(raw) {
        Ok(url) => url,
        Err(error) => return ToolOutcome::error(error),
    };
    let Some(chrome) = chrome_binary() else {
        return ToolOutcome::error("Chrome is not installed, so no screenshot can be taken.");
    };
    let width = args
        .get("width")
        .and_then(|value| value.as_u64())
        .unwrap_or(1280)
        .clamp(320, 2400);
    let height = args
        .get("height")
        .and_then(|value| value.as_u64())
        .unwrap_or(900)
        .clamp(320, 4000);
    let shot_dir = root.join(".shaurya").join("screenshots");
    if let Err(error) = fs::create_dir_all(&shot_dir) {
        return ToolOutcome::error(format!("Could not make the screenshot folder: {error}"));
    }
    let name = format!("shot-{}.png", chrono::Local::now().format("%H%M%S"));
    let path = shot_dir.join(&name);
    let _ = fs::remove_file(&path);
    let profile = std::env::temp_dir().join("shaurya-browser-profile");
    let _ = fs::create_dir_all(&profile);
    let output = tokio::time::timeout(
        Duration::from_secs(45),
        Command::new(&chrome)
            .args(chrome_args(width, height, &profile))
            .arg(format!("--screenshot={}", path.display()))
            .arg(&url)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .output(),
    )
    .await;
    match output {
        Ok(Ok(_)) => {}
        Ok(Err(error)) => return ToolOutcome::error(format!("Could not start Chrome: {error}")),
        Err(_) => return ToolOutcome::error("Chrome took too long to take the screenshot."),
    }
    let Ok(bytes) = fs::read(&path) else {
        return ToolOutcome::error(format!("Chrome made no screenshot of {url}."));
    };
    if bytes.is_empty() {
        return ToolOutcome::error(format!("Chrome wrote an empty screenshot of {url}."));
    }
    let relative = format!(".shaurya/screenshots/{name}");
    let note = format!(
        "Screenshot saved to {relative} ({width}x{height}, {} bytes) and shown to the user in the chat.",
        bytes.len()
    );
    ToolOutcome::ok_with_images(
        note,
        vec![ImagePart {
            media_type: "image/png".to_string(),
            data: STANDARD.encode(&bytes),
            name: relative,
        }],
    )
}

/// A plain HTTP client for web_search and read_url: a browser-like
/// user-agent (search pages refuse a bare client), a short timeout.
fn web_client() -> std::result::Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        )
        .timeout(Duration::from_secs(25))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|error| format!("Could not start the web client: {error}"))
}

fn url_encode_query(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            b' ' => out.push('+'),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
            if let Some(value) = hex.and_then(|pair| u8::from_str_radix(pair, 16).ok()) {
                out.push(value);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn strip_html(text: &str) -> String {
    let without_tags = regex::Regex::new(r"(?s)<[^>]*>")
        .map(|re| re.replace_all(text, " ").into_owned())
        .unwrap_or_else(|_| text.to_string());
    without_tags
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#x27;", "'")
        .replace("&#39;", "'")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// The real address behind a DuckDuckGo result link
/// (`//duckduckgo.com/l/?uddg=<encoded url>&rut=…`).
fn duckduckgo_url(href: &str) -> String {
    if let Some(start) = href.find("uddg=") {
        let rest = &href[start + 5..];
        let encoded = rest.split('&').next().unwrap_or(rest);
        let decoded = percent_decode(encoded);
        if decoded.starts_with("http://") || decoded.starts_with("https://") {
            return decoded;
        }
    }
    if let Some(stripped) = href.strip_prefix("//") {
        return format!("https://{stripped}");
    }
    href.to_string()
}

/// Title, address and snippet of each DuckDuckGo HTML result.
fn duckduckgo_results(html: &str) -> Vec<(String, String, String)> {
    let Ok(open_tag) = regex::Regex::new(r#"(?is)<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*>"#) else {
        return Vec::new();
    };
    let Ok(href_re) = regex::Regex::new(r#"(?i)href="([^"]+)""#) else {
        return Vec::new();
    };
    let snippets: Vec<String> =
        regex::Regex::new(r#"(?is)<a\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>(.*?)</a>"#)
            .map(|re| {
                re.captures_iter(html)
                    .filter_map(|caps| caps.get(1).map(|found| strip_html(found.as_str())))
                    .collect()
            })
            .unwrap_or_default();
    let mut results: Vec<(String, String, String)> = Vec::new();
    for (index, found) in open_tag.find_iter(html).enumerate() {
        if results.len() >= MAX_SEARCH_RESULTS {
            break;
        }
        let tag = found.as_str();
        let Some(href) = href_re.captures(tag).and_then(|caps| caps.get(1)) else {
            continue;
        };
        let rest = &html[found.end()..];
        let title = strip_html(&rest[..rest.find("</a>").unwrap_or(0)]);
        let url = duckduckgo_url(href.as_str());
        if title.is_empty() || !(url.starts_with("http://") || url.starts_with("https://")) {
            continue;
        }
        let snippet = snippets.get(index).cloned().unwrap_or_default();
        results.push((title, url, snippet));
    }
    results
}

async fn tool_web_search(args: &Value) -> ToolOutcome {
    let Some(query) = args
        .get("query")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|query| !query.is_empty())
    else {
        return ToolOutcome::error("web_search needs a `query`.");
    };
    let client = match web_client() {
        Ok(client) => client,
        Err(error) => return ToolOutcome::error(error),
    };
    let url = format!(
        "https://html.duckduckgo.com/html/?q={}",
        url_encode_query(query)
    );
    let response = tokio::time::timeout(Duration::from_secs(20), client.get(&url).send()).await;
    let response = match response {
        Ok(Ok(response)) => response,
        Ok(Err(error)) => return ToolOutcome::error(format!("The search failed: {error}")),
        Err(_) => return ToolOutcome::error("The search took too long."),
    };
    if !response.status().is_success() {
        return ToolOutcome::error(format!("The search answered {}.", response.status()));
    }
    let html = match response.text().await {
        Ok(html) => html,
        Err(error) => {
            return ToolOutcome::error(format!("Could not read the search page: {error}"))
        }
    };
    let html: String = html.chars().take(600_000).collect();
    let results = duckduckgo_results(&html);
    if results.is_empty() {
        return ToolOutcome::error(format!(
            "No results for \"{query}\". The search page may be busy; try other words, or open \
a page you know with read_url."
        ));
    }
    let mut out = format!("Results for \"{query}\":\n");
    for (index, (title, url, snippet)) in results.iter().enumerate() {
        out.push_str(&format!("{}. {title}\n   {url}\n", index + 1));
        if !snippet.is_empty() {
            out.push_str(&format!("   {snippet}\n"));
        }
    }
    ToolOutcome::ok(out)
}

async fn tool_read_url(args: &Value) -> ToolOutcome {
    let Some(raw) = args.get("url").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("read_url needs a `url`.");
    };
    let url = match web_url(raw) {
        Ok(url) => url,
        Err(error) => return ToolOutcome::error(error),
    };
    let client = match web_client() {
        Ok(client) => client,
        Err(error) => return ToolOutcome::error(error),
    };
    let response = tokio::time::timeout(Duration::from_secs(25), client.get(&url).send()).await;
    let response = match response {
        Ok(Ok(response)) => response,
        Ok(Err(error)) => return ToolOutcome::error(format!("Could not open {url}: {error}")),
        Err(_) => return ToolOutcome::error(format!("{url} took too long to answer.")),
    };
    let status = response.status();
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    if !status.is_success() {
        return ToolOutcome::error(format!(
            "{url} answered {} {}.",
            status.as_u16(),
            status.canonical_reason().unwrap_or("")
        ));
    }
    if content_type.starts_with("image/")
        || content_type.starts_with("video/")
        || content_type.starts_with("audio/")
        || content_type.contains("pdf")
        || content_type.contains("octet-stream")
    {
        return ToolOutcome::error(format!(
            "{url} is not a text page ({content_type}). Use browser_screenshot to look at it, \
or download it with the terminal."
        ));
    }
    let bytes = match response.bytes().await {
        Ok(bytes) => bytes,
        Err(error) => return ToolOutcome::error(format!("Could not read {url}: {error}")),
    };
    let slice = &bytes[..bytes.len().min(MAX_READ_URL_BYTES)];
    let body = String::from_utf8_lossy(slice).into_owned();
    let looks_like_html = content_type.contains("html") || body.trim_start().starts_with('<');
    let text = if looks_like_html {
        html_to_text(&body)
    } else {
        body
    };
    if text.trim().is_empty() {
        return ToolOutcome::error(format!("No readable text at {url}."));
    }
    let count = text.chars().count();
    let clipped: String = text.chars().take(MAX_READ_URL_CHARS).collect();
    let note = if count > MAX_READ_URL_CHARS {
        format!("\n… (cut at {MAX_READ_URL_CHARS} of {count} characters)")
    } else {
        String::new()
    };
    ToolOutcome::ok(format!("<page url=\"{url}\">\n{clipped}{note}\n</page>"))
}

fn tool_todos(args: &Value) -> ToolOutcome {
    let Some(items) = args.get("todos").and_then(|value| value.as_array()) else {
        return ToolOutcome::error("write_todos needs a `todos` array.");
    };
    if items.is_empty() {
        return ToolOutcome::ok("Todos cleared.");
    }
    let mut out = String::from("Todos:\n");
    for item in items.iter().take(50) {
        let (task, status) = match item {
            Value::String(text) => (text.clone(), "pending".to_string()),
            Value::Object(map) => (
                map.get("task")
                    .or_else(|| map.get("title"))
                    .or_else(|| map.get("content"))
                    .and_then(|value| value.as_str())
                    .unwrap_or("")
                    .to_string(),
                map.get("status")
                    .and_then(|value| value.as_str())
                    .unwrap_or("pending")
                    .to_string(),
            ),
            _ => continue,
        };
        if task.trim().is_empty() {
            continue;
        }
        let mark = match status.to_lowercase().as_str() {
            "done" | "completed" => "x",
            "in_progress" | "doing" | "active" => ">",
            _ => " ",
        };
        out.push_str(&format!("[{mark}] {}\n", task.trim()));
    }
    ToolOutcome::ok(out.trim_end().to_string())
}

fn tool_search_code(root: &Path, args: &Value) -> ToolOutcome {
    let Some(query) = args.get("query").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("search_code needs a `query`.");
    };
    if query.trim().is_empty() {
        return ToolOutcome::error("search_code needs a non-empty `query`.");
    }
    let use_regex = args
        .get("regex")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let filter = args
        .get("path_filter")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_lowercase();
    let max_results = args
        .get("max_results")
        .and_then(|value| value.as_u64())
        .unwrap_or(60)
        .min(200) as usize;

    let regex = if use_regex {
        match RegexBuilder::new(query).case_insensitive(true).build() {
            Ok(regex) => Some(regex),
            Err(error) => return ToolOutcome::error(format!("Invalid regular expression: {error}")),
        }
    } else {
        None
    };
    let needle = query.to_lowercase();

    let mut results: Vec<String> = Vec::new();
    let mut scanned = 0usize;
    'outer: for entry in WalkDir::new(root)
        .max_depth(10)
        .into_iter()
        .filter_entry(not_ignored)
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let relative = display_relative(root, path);
        if !filter.is_empty() && !relative.to_lowercase().contains(&filter) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.len() > 600_000 {
            continue;
        }
        let Ok(bytes) = fs::read(path) else {
            continue;
        };
        if bytes.iter().take(4000).any(|byte| *byte == 0) {
            continue;
        }
        scanned += 1;
        let text = String::from_utf8_lossy(&bytes);
        for (line_index, line) in text.lines().enumerate() {
            let matched = match &regex {
                Some(regex) => regex.is_match(line),
                None => line.to_lowercase().contains(&needle),
            };
            if matched {
                let trimmed = truncate(line.trim().to_string(), 400);
                results.push(format!("{}:{}\n    {}", relative, line_index + 1, trimmed));
                if results.len() >= max_results {
                    break 'outer;
                }
            }
        }
        if scanned >= 15_000 {
            break;
        }
    }

    if results.is_empty() {
        return ToolOutcome::ok(format!(
            "No matches for `{query}` in {scanned} files."
        ));
    }
    ToolOutcome::ok(format!(
        "{} matches in {scanned} files:\n\n{}",
        results.len(),
        truncate(results.join("\n"), 30_000)
    ))
}

async fn tool_edit_file(root: &Path, args: &Value) -> ToolOutcome {
    let Some(raw_path) = args.get("path").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("edit_file needs a `path`.");
    };
    let Some(old_string) = args.get("old_string").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("edit_file needs an `old_string`.");
    };
    let Some(new_string) = args.get("new_string").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("edit_file needs a `new_string`.");
    };
    if old_string.is_empty() {
        return ToolOutcome::error("`old_string` is empty. Copy the exact text to replace.");
    }
    if old_string == new_string {
        return ToolOutcome::error("`old_string` and `new_string` are the same.");
    }
    let replace_all = args
        .get("replace_all")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);

    let full = match safe_path(root, raw_path) {
        Ok(path) => path,
        Err(error) => return ToolOutcome::error(format!("{error}")),
    };
    if !full.exists() {
        return ToolOutcome::error(format!(
            "File not found: {raw_path}. Use write_file to create it."
        ));
    }
    let bytes = match fs::read(&full) {
        Ok(bytes) => bytes,
        Err(error) => return ToolOutcome::error(format!("Could not read {raw_path}: {error}")),
    };
    let before = String::from_utf8_lossy(&bytes).to_string();
    let count = before.matches(old_string).count();
    let (after, note) = if count == 0 {
        // A near match: the same lines, ignoring trailing spaces. Small
        // differences in whitespace should not stop a correct edit.
        match fuzzy_replace(&before, old_string, new_string) {
            Some(after) => (after, " (matched ignoring trailing spaces)"),
            None => {
                return ToolOutcome::error(format!(
                    "`old_string` was not found in {raw_path}. Read the file again and copy the exact text."
                ))
            }
        }
    } else if count > 1 && !replace_all {
        return ToolOutcome::error(format!(
            "`old_string` matches {count} times in {raw_path}. Add more surrounding lines, or set replace_all."
        ));
    } else if replace_all {
        (before.replace(old_string, new_string), "")
    } else {
        (before.replacen(old_string, new_string, 1), "")
    };
    if let Err(error) = fs::write(&full, &after) {
        return ToolOutcome::error(format!("Could not write {raw_path}: {error}"));
    }
    let relative = display_relative(root, &full);
    let replaced = if count == 0 { 1 } else { count };

    ToolOutcome {
        ok: true,
        output: format!(
            "Edited {relative}: replaced {replaced} match{}{note}.",
            if replaced == 1 { "" } else { "es" }
        ),
        diff: Some(build_diff(&relative, &before, &after)),
        images: Vec::new(),
        change: Some(FileChange {
            path: relative,
            before: Some(before),
            after,
        }),
    }
}

/// Replace `old` with `new` when the lines match apart from trailing spaces.
/// Only one place may match; otherwise there is nothing safe to change.
fn fuzzy_replace(before: &str, old: &str, new: &str) -> Option<String> {
    let old_lines: Vec<&str> = old.split('\n').map(|line| line.trim_end()).collect();
    if old_lines.is_empty() || old_lines.iter().all(|line| line.is_empty()) {
        return None;
    }
    let lines: Vec<&str> = before.split_inclusive('\n').collect();
    if lines.len() < old_lines.len() {
        return None;
    }
    let mut starts: Vec<usize> = Vec::new();
    for start in 0..=(lines.len() - old_lines.len()) {
        let matched = old_lines.iter().enumerate().all(|(offset, expect)| {
            let line = lines[start + offset].trim_end_matches('\n').trim_end_matches('\r');
            line.trim_end() == *expect
        });
        if matched {
            starts.push(start);
        }
    }
    if starts.len() != 1 {
        return None;
    }
    let start = starts[0];
    let end = start + old_lines.len();
    let mut out = String::new();
    for line in &lines[..start] {
        out.push_str(line);
    }
    out.push_str(new);
    if !new.ends_with('\n') && lines[end - 1].ends_with('\n') {
        out.push('\n');
    }
    for line in &lines[end..] {
        out.push_str(line);
    }
    Some(out)
}

async fn tool_write_file(root: &Path, args: &Value) -> ToolOutcome {
    let Some(raw_path) = args.get("path").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("write_file needs a `path`.");
    };
    let Some(content) = args.get("content").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("write_file needs `content`.");
    };
    let full = match safe_path(root, raw_path) {
        Ok(path) => path,
        Err(error) => return ToolOutcome::error(format!("{error}")),
    };
    let before = if full.exists() {
        match fs::read(&full) {
            Ok(bytes) => Some(String::from_utf8_lossy(&bytes).to_string()),
            Err(error) => {
                return ToolOutcome::error(format!("Could not read {raw_path}: {error}"))
            }
        }
    } else {
        None
    };
    if let Some(before) = &before {
        if before == content {
            return ToolOutcome::ok(format!("No change to {raw_path}."));
        }
    }
    if let Some(parent) = full.parent() {
        if let Err(error) = fs::create_dir_all(parent) {
            return ToolOutcome::error(format!("Could not create the folder: {error}"));
        }
    }
    if let Err(error) = fs::write(&full, content) {
        return ToolOutcome::error(format!("Could not write {raw_path}: {error}"));
    }
    let relative = display_relative(root, &full);
    let action = if before.is_some() { "Overwrote" } else { "Created" };
    let diff = build_diff(&relative, before.as_deref().unwrap_or(""), content);

    ToolOutcome {
        ok: true,
        output: format!(
            "{action} {relative} ({} lines).",
            content.lines().count()
        ),
        diff: Some(diff),
        images: Vec::new(),
        change: Some(FileChange {
            path: relative,
            before,
            after: content.to_string(),
        }),
    }
}

async fn tool_terminal(app: &AppHandle, root: &Path, run_id: &str, args: &Value) -> ToolOutcome {
    let Some(command) = args.get("command").and_then(|value| value.as_str()) else {
        return ToolOutcome::error("run_terminal_command needs a `command`.");
    };
    let background = args
        .get("process_type")
        .and_then(|value| value.as_str())
        .map(|value| value.eq_ignore_ascii_case("BACKGROUND"))
        .unwrap_or(false);
    if background {
        return match start_background(root, command) {
            Ok((id, log)) => ToolOutcome::ok(format!(
                "Started in the background: job {id}.\nLog file: {log}\nCheck the log with: tail -n 80 '{log}'"
            )),
            Err(error) => ToolOutcome::error(format!("{error:#}")),
        };
    }
    let timeout = args
        .get("timeout_seconds")
        .and_then(|value| value.as_u64())
        .unwrap_or(60)
        .clamp(1, 600);
    match run_command(app, root, run_id, command, timeout).await {
        Ok(output) => {
            let mut text = format!("Exit code: {}", output.code);
            if output.timed_out {
                text.push_str(" (timed out)");
            }
            text.push_str(&format!("\n\nstdout:\n{}", output.stdout));
            if !output.stderr.trim().is_empty() {
                text.push_str(&format!("\n\nstderr:\n{}", output.stderr));
            }
            if output.stdout.contains("Operation not permitted")
                || output.stderr.contains("Operation not permitted")
            {
                text.push_str(
                    "\n\nNote: macOS blocked this shell from the project folder. Give Shaurya Full Disk Access in System Settings > Privacy & Security, or move the project out of Desktop.",
                );
            }
            ToolOutcome::ok(truncate(text, MAX_TOOL_OUTPUT))
        }
        Err(error) => ToolOutcome::error(format!("{error:#}")),
    }
}

/// A PATH that finds Homebrew and user tools without sourcing the login
/// profile, so commands work when Shaurya starts from Finder or when the
/// profile fails on a protected folder.
fn shell_path() -> String {
    let mut parts: Vec<String> = vec![
        "/opt/homebrew/bin".into(),
        "/opt/homebrew/sbin".into(),
        "/usr/local/bin".into(),
        "/usr/local/sbin".into(),
    ];
    if let Ok(read) = fs::read_dir("/opt/homebrew/opt") {
        let mut extra: Vec<String> = read
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("node") || name.starts_with("openjdk") || name == "ruby" {
                    let bin = entry.path().join("bin");
                    if bin.is_dir() {
                        return Some(bin.display().to_string());
                    }
                }
                None
            })
            .collect();
        extra.sort();
        parts.extend(extra);
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.is_empty() {
            parts.push(format!("{home}/.local/bin"));
            parts.push(format!("{home}/.cargo/bin"));
            parts.push(format!("{home}/.bun/bin"));
        }
    }
    if let Ok(existing) = std::env::var("PATH") {
        parts.push(existing);
    }
    parts.push("/usr/bin:/bin:/usr/sbin:/sbin".into());
    parts.join(":")
}

/// Start a shell command in the background and write its output to a log
/// file. Returns the job id and the log path.
fn start_background(root: &Path, command: &str) -> Result<(String, String)> {
    if command.trim().is_empty() {
        bail!("The command is empty.");
    }
    use std::fs::OpenOptions;
    let dir = std::env::temp_dir().join("shaurya-jobs");
    fs::create_dir_all(&dir).context("Could not create the jobs folder.")?;
    let id = format!("job_{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let log = dir.join(format!("{id}.log"));
    let stdout = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log)
        .context("Could not open the job log.")?;
    let stderr = stdout.try_clone().context("Could not open the job log.")?;
    let mut child = std::process::Command::new("/bin/zsh")
        .arg("-c")
        .arg(command)
        .current_dir(root)
        .env("PATH", shell_path())
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr))
        .spawn()
        .context("Could not start the background command.")?;
    // Reap the child on its own thread so it does not stay a zombie.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok((id, log.display().to_string()))
}

/// Run one command in the project folder and stream each line to the terminal
/// drawer as a Tauri event.
pub async fn run_command(
    app: &AppHandle,
    root: &Path,
    run_id: &str,
    command: &str,
    timeout_seconds: u64,
) -> Result<CommandOutput> {
    if command.trim().is_empty() {
        bail!("The command is empty.");
    }
    let started = Instant::now();
    // `-c`, not `-lc`: a login shell runs ~/.zprofile on every command, and
    // the Homebrew shellenv check fails when $PWD is not readable.
    let mut child = Command::new("/bin/zsh")
        .arg("-c")
        .arg(command)
        .current_dir(root)
        .env("PATH", shell_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("Could not start the shell command.")?;

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(String, String)>();
    let mut readers = Vec::new();

    if let Some(stdout) = child.stdout.take() {
        let app = app.clone();
        let run = run_id.to_string();
        let tx = tx.clone();
        readers.push(tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app.emit(
                    "terminal:line",
                    json!({ "run_id": run, "stream": "stdout", "line": line }),
                );
                let _ = tx.send(("stdout".to_string(), line));
            }
        }));
    }
    if let Some(stderr) = child.stderr.take() {
        let app = app.clone();
        let run = run_id.to_string();
        let tx = tx.clone();
        readers.push(tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app.emit(
                    "terminal:line",
                    json!({ "run_id": run, "stream": "stderr", "line": line }),
                );
                let _ = tx.send(("stderr".to_string(), line));
            }
        }));
    }
    drop(tx);

    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut code: i32 = -1;
    let mut timed_out = false;
    let sleep = tokio::time::sleep(Duration::from_secs(timeout_seconds));
    tokio::pin!(sleep);

    loop {
        tokio::select! {
            _ = &mut sleep => {
                timed_out = true;
                break;
            }
            message = rx.recv() => {
                match message {
                    Some((stream, line)) => push_line(&mut stdout, &mut stderr, &stream, line),
                    None => {}
                }
            }
            status = child.wait() => {
                code = status
                    .map(|status| status.code().unwrap_or(-1))
                    .unwrap_or(-1);
                break;
            }
        }
    }

    if timed_out {
        let _ = child.kill().await;
        let _ = child.wait().await;
        code = -1;
    }

    for reader in readers {
        let _ = reader.await;
    }
    while let Ok((stream, line)) = rx.try_recv() {
        push_line(&mut stdout, &mut stderr, &stream, line);
    }

    let stdout = truncate(stdout, MAX_TOOL_OUTPUT);
    let stderr = truncate(stderr, MAX_TOOL_OUTPUT);
    let _ = app.emit(
        "terminal:exit",
        json!({
            "run_id": run_id,
            "code": code,
            "timed_out": timed_out,
            "duration_ms": started.elapsed().as_millis() as u64
        }),
    );

    Ok(CommandOutput {
        code,
        stdout,
        stderr,
        timed_out,
    })
}

fn push_line(stdout: &mut String, stderr: &mut String, stream: &str, line: String) {
    let target = if stream == "stderr" { stderr } else { stdout };
    target.push_str(&line);
    target.push('\n');
    if target.len() > MAX_TOOL_OUTPUT * 2 {
        // Keep the latest output bounded even for very noisy commands.
        let overflow = target.len() - MAX_TOOL_OUTPUT * 2;
        let cut = target
            .char_indices()
            .nth(overflow)
            .map(|(index, _)| index)
            .unwrap_or(0);
        target.drain(..cut);
    }
}

fn not_ignored(entry: &walkdir::DirEntry) -> bool {
    let name = entry.file_name().to_string_lossy();
    if name == ".git" {
        return false;
    }
    if entry.depth() == 0 {
        return true;
    }
    if entry.file_type().is_dir() {
        return !name.starts_with('.') && !IGNORED_DIRS.contains(&name.as_ref());
    }
    true
}

fn build_diff(path: &str, before: &str, after: &str) -> DiffInfo {
    let diff = TextDiff::from_lines(before, after);
    let mut added = 0usize;
    let mut removed = 0usize;
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => added += 1,
            ChangeTag::Delete => removed += 1,
            ChangeTag::Equal => {}
        }
    }
    let text = diff
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{path}"), &format!("b/{path}"))
        .to_string();
    DiffInfo {
        path: path.to_string(),
        diff: text,
        added,
        removed,
        before: truncate(before.to_string(), 200_000),
        after: truncate(after.to_string(), 200_000),
    }
}

/// Build an attachment block for chat @ mentions. Files are included whole,
/// folders include their text files, and the total stays bounded.
pub fn gather_context(root: &Path, paths: &[String]) -> Result<String> {
    let mut out = String::new();

    for raw in paths.iter().take(24) {
        let full = safe_path(root, raw)?;
        if full.is_dir() {
            out.push_str(&format!("## Folder: {raw}\n"));
            let mut count = 0usize;
            for entry in WalkDir::new(&full)
                .max_depth(4)
                .into_iter()
                .filter_entry(not_ignored)
                .flatten()
            {
                if !entry.file_type().is_file() {
                    continue;
                }
                let relative = display_relative(root, entry.path());
                let Some(content) = read_text_limited(entry.path(), 80_000) else {
                    continue;
                };
                out.push_str(&format!(
                    "### File: {relative}\n```\n{content}\n```\n"
                ));
                count += 1;
                if count >= 30 || out.chars().count() > 60_000 {
                    break;
                }
            }
            if count == 0 {
                out.push_str("(no text files)\n");
            }
        } else if full.is_file() {
            let Some(content) = read_text_limited(&full, 120_000) else {
                out.push_str(&format!("## File: {raw}\n(binary or too large)\n"));
                continue;
            };
            out.push_str(&format!("## File: {raw}\n```\n{content}\n```\n"));
        }
        if out.chars().count() > 80_000 {
            break;
        }
    }

    if out.trim().is_empty() {
        bail!("No readable files were found for these paths.");
    }
    Ok(truncate(out, 80_000))
}

fn read_text_limited(path: &Path, max_bytes: u64) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if metadata.len() > max_bytes {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if bytes.iter().take(4000).any(|byte| *byte == 0) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).to_string())
}

fn truncate(value: String, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value;
    }
    let truncated: String = value.chars().take(max_chars).collect();
    format!("{truncated}\n… [output truncated]")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn undo_then_redo_restores_both_states() {
        let dir = std::env::temp_dir().join(format!("shaurya-redo-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        std::fs::write(&file, "after").unwrap();

        let journals = Journals::default();
        journals
            .record("turn", "a.txt".to_string(), Some("before".to_string()), "after".to_string())
            .await;

        let undone = journals.undo("turn", &dir).await;
        assert!(undone.errors.is_empty(), "{:?}", undone.errors);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "before");

        let redone = journals.redo("turn", &dir).await;
        assert!(redone.errors.is_empty(), "{:?}", redone.errors);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "after");

        let again = journals.undo("turn", &dir).await;
        assert!(again.errors.is_empty(), "{:?}", again.errors);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "before");

        std::fs::remove_dir_all(&dir).unwrap();
    }
}



#[cfg(test)]
mod glob_and_fuzzy_tests {
    use super::*;

    #[test]
    fn glob_matches_the_expected_paths() {
        let pattern = glob_regex("src/**/*.ts").expect("pattern");
        assert!(pattern.is_match("src/app.ts"));
        assert!(pattern.is_match("src/components/Header.ts"));
        assert!(!pattern.is_match("src/app.tsx"));
        assert!(!pattern.is_match("lib/app.ts"));
        let any = glob_regex("**/*.css").expect("pattern");
        assert!(any.is_match("styles.css"));
        assert!(any.is_match("src/styles.css"));
    }

    #[test]
    fn reads_page_text_from_html() {
        let html = "<html><head><title>Contact us</title><style>.a{color:red}</style></head>\
<body><h1>Hello</h1><script>var x=1;</script><p>World &amp; more</p></body></html>";
        let text = html_to_text(html);
        assert!(text.contains("Title: Contact us"));
        assert!(text.contains("Hello"));
        assert!(text.contains("World & more"));
        assert!(!text.contains("color:red"));
        assert!(!text.contains("var x"));
        assert!(web_url("localhost:8000/contact")
            .unwrap()
            .starts_with("http://"));
        assert!(web_url("  ").is_err());
    }

    #[test]
    fn reads_an_image_file_as_an_image_part() {
        let root = std::env::temp_dir().join(format!(
            "shaurya-image-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let png: &[u8] = &[
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52,
        ];
        std::fs::write(root.join("shot.png"), png).unwrap();
        let outcome = tool_read_files(&root, &json!({ "files": ["shot.png"] }));
        assert!(outcome.ok, "{}", outcome.output);
        assert_eq!(outcome.images.len(), 1);
        assert_eq!(outcome.images[0].media_type, "image/png");
        assert!(outcome.output.contains("kind=\"image\""));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn fuzzy_replace_ignores_trailing_spaces() {
        let before = "one   \ntwo\nthree\n";
        let after = fuzzy_replace(before, "one\ntwo", "ONE\nTWO").expect("match");
        assert_eq!(after, "ONE\nTWO\nthree\n");
        assert!(fuzzy_replace(before, "one", "ONE").is_some());
        assert!(fuzzy_replace("a\na\n", "a", "b").is_none());
    }

    #[tokio::test]
    async fn stores_and_reads_a_long_output() {
        let outputs = ToolOutputs::default();
        let id = outputs.store("line one\nline two\nline three".to_string()).await;
        let page = outputs.read(&id, 2, 1).await.expect("page");
        assert!(page.contains("line two"));
        assert!(!page.contains("line one"));
    }

    #[test]
    fn duckduckgo_results_give_title_url_and_snippet() {
        let html = r#"
        <div class="result__body">
          <h2 class="result__title">
            <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Flaravel.com%2Fdocs%2F%7Bversion%7D%2Fvalidation&amp;rut=abc">Laravel <b>validation</b> docs</a>
          </h2>
          <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Flaravel.com%2Fdocs">Required fields &amp; rules explained.</a>
        </div>
        <div class="result__body">
          <h2 class="result__title">
            <a rel="nofollow" class="result__a" href="https://example.org/guide">A plain link</a>
          </h2>
          <a class="result__snippet" href="https://example.org/guide">Second snippet.</a>
        </div>
        "#;
        let results = duckduckgo_results(html);
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].0, "Laravel validation docs");
        assert_eq!(results[0].1, "https://laravel.com/docs/{version}/validation");
        assert_eq!(results[0].2, "Required fields & rules explained.");
        assert_eq!(results[1].1, "https://example.org/guide");
        assert_eq!(url_encode_query("laravel validation"), "laravel+validation");
        assert_eq!(percent_decode("a%20b%2Fc+d"), "a b/c+d");
    }
}
