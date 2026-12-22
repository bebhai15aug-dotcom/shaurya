use serde::Serialize;
use std::path::{Path, PathBuf};

/// A skill is a folder with a SKILL.md file: a short front matter block and a
/// body of instructions. Global skills live in ~/.agents/skills, project skills
/// in <project>/.agents/skills.
#[derive(Clone, Serialize)]
pub struct Skill {
    pub id: String,
    pub name: String,
    pub description: String,
    pub source: String,
    pub path: String,
    pub body: String,
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// Read `name` and `description` from a front matter block. A file without
/// front matter uses its folder name.
fn parse(text: &str, folder: &str) -> (String, String, String) {
    let mut name = String::new();
    let mut description = String::new();
    let mut body = text.trim().to_string();

    if let Some(rest) = text.strip_prefix("---") {
        if let Some(end) = rest.find("\n---") {
            let head = &rest[..end];
            body = rest[end + 4..].trim().to_string();
            for line in head.lines() {
                let Some((key, value)) = line.split_once(':') else {
                    continue;
                };
                let value = value.trim().trim_matches('"').trim_matches('\'').to_string();
                match key.trim() {
                    "name" => name = value,
                    "description" => description = value,
                    _ => {}
                }
            }
        }
    }

    if name.is_empty() {
        name = folder.to_string();
    }
    (name, description, body)
}

fn read_dir(dir: &Path, source: &str, out: &mut Vec<Skill>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut folders: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    folders.sort();

    for folder in folders {
        let id = folder
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_default();
        if id.is_empty() || id.starts_with('.') {
            continue;
        }
        let mut file = None;
        for name in ["SKILL.md", "skill.md", "README.md"] {
            let candidate = folder.join(name);
            if candidate.is_file() {
                file = Some(candidate);
                break;
            }
        }
        let Some(file) = file else {
            continue;
        };
        let Ok(text) = std::fs::read_to_string(&file) else {
            continue;
        };
        if text.len() > 400_000 {
            continue;
        }
        let (name, description, body) = parse(&text, &id);
        if body.trim().is_empty() {
            continue;
        }
        out.push(Skill {
            id,
            name,
            description,
            source: source.to_string(),
            path: file.display().to_string(),
            body,
        });
    }
}

/// Project skills come first, so a project can replace a global skill by using
/// the same folder name.
pub fn list(root: Option<&Path>) -> Vec<Skill> {
    let mut out: Vec<Skill> = Vec::new();
    if let Some(root) = root {
        read_dir(&root.join(".agents/skills"), "project", &mut out);
    }
    if let Some(home) = home() {
        read_dir(&home.join(".agents/skills"), "global", &mut out);
    }
    out.dedup_by(|left, right| left.id == right.id);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_front_matter() {
        let (name, description, body) =
            parse("---\nname: Tests\ndescription: Write tests\n---\nBody here", "folder");
        assert_eq!(name, "Tests");
        assert_eq!(description, "Write tests");
        assert_eq!(body, "Body here");
    }

    #[test]
    fn falls_back_to_the_folder_name() {
        let (name, description, body) = parse("Just the body", "my-skill");
        assert_eq!(name, "my-skill");
        assert!(description.is_empty());
        assert_eq!(body, "Just the body");
    }
}
