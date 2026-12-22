use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_SESSION_BYTES: usize = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub updated_at: i64,
    pub root: String,
    pub main_root: String,
    pub provider: String,
    pub model: String,
    pub tokens: u64,
    pub runs: usize,
}

pub fn dir(config_dir: &Path) -> PathBuf {
    config_dir.join("sessions")
}

fn safe_id(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > 80 {
        bail!("Invalid session id.");
    }
    if !id
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_')
    {
        bail!("Invalid session id.");
    }
    Ok(())
}

pub fn save(config_dir: &Path, session: &Value) -> Result<()> {
    let id = session
        .get("id")
        .and_then(|value| value.as_str())
        .context("The session has no id.")?;
    safe_id(id)?;
    let text = serde_json::to_string_pretty(session).context("Could not encode the session.")?;
    if text.len() > MAX_SESSION_BYTES {
        bail!("This session is larger than 20 MB and was not saved.");
    }
    let folder = dir(config_dir);
    fs::create_dir_all(&folder)?;
    let path = folder.join(format!("{id}.json"));
    let temp = folder.join(format!("{id}.json.tmp"));
    fs::write(&temp, text)?;
    fs::rename(&temp, path)?;
    Ok(())
}

fn clip_title(prompt: &str) -> String {
    let text = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return "New chat".to_string();
    }
    if text.chars().count() > 46 {
        let short: String = text.chars().take(46).collect();
        format!("{short}…")
    } else {
        text
    }
}

fn title_of(value: &Value) -> String {
    let stored = value
        .get("title")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim();
    if !stored.is_empty()
        && stored != "New session"
        && stored != "New chat"
        && stored != "Untitled session"
    {
        return stored.to_string();
    }
    let prompt = value
        .get("runs")
        .and_then(|item| item.as_array())
        .and_then(|runs| {
            runs.iter().find_map(|run| {
                run.get("prompt")
                    .and_then(|prompt| prompt.as_str())
                    .filter(|prompt| !prompt.trim().is_empty())
            })
        });
    match prompt {
        Some(prompt) => clip_title(prompt),
        None if !stored.is_empty() => stored.to_string(),
        None => "New chat".to_string(),
    }
}

pub fn list(config_dir: &Path) -> Vec<SessionSummary> {
    let folder = dir(config_dir);
    let Ok(read) = fs::read_dir(&folder) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in read.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(id) = value.get("id").and_then(|item| item.as_str()) else {
            continue;
        };
        let runs = value
            .get("runs")
            .and_then(|item| item.as_array())
            .map(|items| items.len())
            .unwrap_or(0);
        out.push(SessionSummary {
            id: id.to_string(),
            title: title_of(&value),
            updated_at: value
                .get("updated_at")
                .and_then(|item| item.as_i64())
                .unwrap_or(0),
            root: value
                .get("root")
                .and_then(|item| item.as_str())
                .unwrap_or("")
                .to_string(),
            main_root: value
                .get("main_root")
                .and_then(|item| item.as_str())
                .unwrap_or_else(|| value.get("root").and_then(|item| item.as_str()).unwrap_or(""))
                .to_string(),
            provider: value
                .get("provider")
                .and_then(|item| item.as_str())
                .unwrap_or("")
                .to_string(),
            model: value
                .get("model")
                .and_then(|item| item.as_str())
                .unwrap_or("")
                .to_string(),
            tokens: value
                .get("tokens")
                .and_then(|item| item.as_u64())
                .unwrap_or(0),
            runs,
        });
    }
    out.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    out.truncate(200);
    out
}

pub fn load(config_dir: &Path, id: &str) -> Result<Value> {
    safe_id(id)?;
    let path = dir(config_dir).join(format!("{id}.json"));
    let text = fs::read_to_string(&path).context("Could not read this session.")?;
    let mut value: Value =
        serde_json::from_str(&text).context("This session file is not valid JSON.")?;
    let title = title_of(&value);
    if let Some(object) = value.as_object_mut() {
        object.insert("title".to_string(), Value::String(title));
    }
    Ok(value)
}

pub fn delete(config_dir: &Path, id: &str) -> Result<()> {
    safe_id(id)?;
    let path = dir(config_dir).join(format!("{id}.json"));
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}
