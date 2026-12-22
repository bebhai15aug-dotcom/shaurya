use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const PROJECTS_FILE: &str = "projects.json";

/// One folder the user added to Shaurya. `archived` hides it from the active
/// list without touching the folder or its sessions.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Project {
    pub name: String,
    pub path: String,
    pub added_at: i64,
    pub opened_at: i64,
    pub archived: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectStore {
    pub projects: Vec<Project>,
}

impl ProjectStore {
    /// Add a folder, or touch an existing entry and bring it back from the
    /// archive. Returns `None` when the folder is missing.
    pub fn add(&mut self, path: &Path) -> Option<Project> {
        let canonical = canonical(path)?;
        let text = canonical.display().to_string();
        let now = Utc::now().timestamp_millis();
        let name = folder_name(&canonical, &text);
        if let Some(existing) = self.projects.iter_mut().find(|item| item.path == text) {
            existing.name = name;
            existing.opened_at = now;
            existing.archived = false;
            return Some(existing.clone());
        }
        let entry = Project {
            name,
            path: text,
            added_at: now,
            opened_at: now,
            archived: false,
        };
        self.projects.push(entry.clone());
        Some(entry)
    }

    pub fn touch(&mut self, path: &Path) -> bool {
        let Some(canonical) = canonical(path) else {
            return false;
        };
        let text = canonical.display().to_string();
        let now = Utc::now().timestamp_millis();
        match self.projects.iter_mut().find(|item| item.path == text) {
            Some(existing) => {
                existing.opened_at = now;
                true
            }
            None => false,
        }
    }

    pub fn set_archived(&mut self, path: &str, archived: bool) -> bool {
        match self.projects.iter_mut().find(|item| item.path == path) {
            Some(item) => {
                item.archived = archived;
                true
            }
            None => false,
        }
    }

    pub fn remove(&mut self, path: &str) -> bool {
        let before = self.projects.len();
        self.projects.retain(|item| item.path != path);
        self.projects.len() != before
    }
}

fn folder_name(path: &Path, fallback: &str) -> String {
    path.file_name()
        .map(|value| value.to_string_lossy().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| fallback.to_string())
}

fn canonical(path: &Path) -> Option<PathBuf> {
    let value = path.canonicalize().ok()?;
    if value.is_dir() {
        Some(value)
    } else {
        None
    }
}

pub fn file_path(dir: &Path) -> PathBuf {
    dir.join(PROJECTS_FILE)
}

pub fn load(dir: &Path) -> ProjectStore {
    match fs::read_to_string(file_path(dir)) {
        Ok(text) => serde_json::from_str::<ProjectStore>(&text).unwrap_or_default(),
        Err(_) => ProjectStore::default(),
    }
}

pub fn save(dir: &Path, store: &ProjectStore) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let text = serde_json::to_string_pretty(store).map_err(io::Error::other)?;
    fs::write(file_path(dir), text)
}
