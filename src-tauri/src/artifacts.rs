use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::path::Path;

/// Artifacts are files the chat makes for the user to look at: a report, a
/// chart, a small page. They live inside the project so they can be opened
/// from the Files panel.
const FOLDER: &str = "shaurya-artifacts";

#[derive(Clone, Serialize)]
pub struct Artifact {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub content: String,
}

fn slug(value: &str) -> String {
    let mut out = String::new();
    for character in value.trim().chars() {
        if character.is_ascii_alphanumeric() {
            out.push(character.to_ascii_lowercase());
        } else if (character == '-' || character == '_' || character == ' ' || character == '.')
            && !out.ends_with('-')
        {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "artifact".to_string()
    } else {
        trimmed.chars().take(60).collect()
    }
}

fn kind_of(extension: &str) -> &'static str {
    match extension {
        "html" | "htm" => "html",
        "md" | "markdown" => "markdown",
        "svg" => "svg",
        "json" => "json",
        "csv" => "csv",
        _ => "text",
    }
}

/// Write one artifact. The name keeps a known extension, or gets `.md`.
pub fn create(root: &Path, name: &str, content: &str) -> Result<Artifact> {
    if content.trim().is_empty() {
        bail!("An artifact needs some content.");
    }
    let lower = name.trim().to_lowercase();
    let (base, extension) = match lower.rsplit_once('.') {
        Some((base, extension))
            if matches!(extension, "html" | "htm" | "md" | "markdown" | "svg" | "json" | "csv") =>
        {
            (base.to_string(), extension.to_string())
        }
        _ => (name.to_string(), "md".to_string()),
    };

    let folder = root.join(FOLDER);
    std::fs::create_dir_all(&folder).context("Could not create the artifacts folder.")?;
    let file = folder.join(format!("{}.{}", slug(&base), extension));
    std::fs::write(&file, content).context("Could not write the artifact.")?;

    Ok(Artifact {
        name: name.trim().to_string(),
        path: format!(
            "{FOLDER}/{}",
            file.file_name()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_default()
        ),
        kind: kind_of(&extension).to_string(),
        content: content.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_a_markdown_artifact() {
        let dir = std::env::temp_dir().join(format!("shaurya-art-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let artifact = create(&dir, "Report Card", "# Hello").unwrap();
        assert_eq!(artifact.kind, "markdown");
        assert!(artifact.path.starts_with("shaurya-artifacts/"));
        assert!(dir.join(&artifact.path).is_file());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn keeps_a_known_extension() {
        let dir = std::env::temp_dir().join(format!("shaurya-art2-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let artifact = create(&dir, "chart.html", "<p>hi</p>").unwrap();
        assert_eq!(artifact.kind, "html");
        assert!(artifact.path.ends_with("chart.html"));
        std::fs::remove_dir_all(&dir).ok();
    }
}
