use anyhow::{bail, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::path::Path;

/// Freebuff caps an attachment at 25 MB, and so does Shaurya.
pub const MAX_BYTES: u64 = 25 * 1024 * 1024;

/// Models accept a smaller image than they accept a text file.
pub const MAX_IMAGE_BYTES: u64 = 5 * 1024 * 1024;

/// The model gets at most this much text from one file. The rest is cut and
/// marked, so the agent knows the file was longer.
const MAX_TEXT_CHARS: usize = 200_000;

#[derive(Clone, Serialize)]
pub struct Attachment {
    pub name: String,
    pub path: String,
    pub size: u64,
    /// "text" or "image".
    pub kind: String,
    /// Empty for text files.
    pub media_type: String,
    /// The image as a data URL. Empty for text files.
    pub data_url: String,
    pub text: String,
    pub clipped: bool,
}

/// The image types that every supported provider accepts.
fn image_type(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_string_lossy().to_lowercase();
    match extension.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// Read one file the user picked in the attach dialog. The path can be outside
/// the project on purpose: the user chose it.
pub fn read(path: &Path) -> Result<Attachment> {
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string());

    let meta = std::fs::metadata(path)
        .map_err(|error| anyhow::anyhow!("Cannot read {}: {error}", path.display()))?;
    if !meta.is_file() {
        bail!("{name} is not a file.");
    }
    if meta.len() > MAX_BYTES {
        bail!("{name} is larger than 25 MB.");
    }

    if let Some(media_type) = image_type(path) {
        if meta.len() > MAX_IMAGE_BYTES {
            bail!("{name} is larger than 5 MB. Models accept images up to 5 MB.");
        }
        let bytes = std::fs::read(path)?;
        let encoded = STANDARD.encode(&bytes);
        return Ok(Attachment {
            name,
            path: path.display().to_string(),
            size: meta.len(),
            kind: "image".to_string(),
            media_type: media_type.to_string(),
            data_url: format!("data:{media_type};base64,{encoded}"),
            text: String::new(),
            clipped: false,
        });
    }

    let bytes = std::fs::read(path)?;
    let probe = &bytes[..bytes.len().min(8_000)];
    if probe.contains(&0) {
        bail!("{name} is not a text file. Attach text, code or an image.");
    }

    let content = String::from_utf8_lossy(&bytes).to_string();
    let clipped = content.chars().count() > MAX_TEXT_CHARS;
    let text = if clipped {
        let kept: String = content.chars().take(MAX_TEXT_CHARS).collect();
        format!("{kept}\n… [file clipped at {MAX_TEXT_CHARS} characters]")
    } else {
        content
    };

    Ok(Attachment {
        name,
        path: path.display().to_string(),
        size: meta.len(),
        kind: "text".to_string(),
        media_type: String::new(),
        data_url: String::new(),
        text,
        clipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn reads_a_text_file() {
        let dir = std::env::temp_dir().join(format!("shaurya-attach-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("note.txt");
        let mut file = std::fs::File::create(&path).unwrap();
        file.write_all(b"hello").unwrap();
        let attachment = read(&path).unwrap();
        assert_eq!(attachment.kind, "text");
        assert_eq!(attachment.text, "hello");
        assert!(attachment.data_url.is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn reads_an_image_as_a_data_url() {
        let dir = std::env::temp_dir().join(format!("shaurya-image-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pixel.png");
        std::fs::write(&path, [0x89, b'P', b'N', b'G', 0, 0, 0]).unwrap();
        let attachment = read(&path).unwrap();
        assert_eq!(attachment.kind, "image");
        assert_eq!(attachment.media_type, "image/png");
        assert!(attachment.data_url.starts_with("data:image/png;base64,"));
        assert!(attachment.text.is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }
}
