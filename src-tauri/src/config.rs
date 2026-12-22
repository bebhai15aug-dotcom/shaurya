use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const DEFAULT_PRIMARY_BASE_URL: &str = "https://api.sandbase.ai/v1";
pub const DEFAULT_PRIMARY_MODEL: &str = "deepseek/deepseek-v4.1-flash:free";
pub const DEFAULT_FALLBACK_BASE_URL: &str = "https://api.apinex.bond/v1";
pub const DEFAULT_FALLBACK_MODEL: &str = "free/deepseek-v4.1-flash";
/// Link to the latest.json file on the release host. It is filled in when the
/// release host is set up. The owner can also change it in Settings.
pub const DEFAULT_UPDATE_URL: &str =
    "https://github.com/bebhai15aug-dotcom/shaurya/releases/latest/download/latest.json";
/// Public download link for the DMG. The owner can change it in Settings.
pub const DEFAULT_DOWNLOAD_URL: &str =
    "https://github.com/bebhai15aug-dotcom/shaurya/releases/latest/download/Shaurya.dmg";

const CONFIG_FILE: &str = "settings.json";

/// One OpenAI-compatible or Anthropic endpoint. `kind` selects the wire
/// protocol; every other provider in the app uses the OpenAI protocol.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ProviderConfig {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub base_url: String,
    pub model: String,
    /// The short name shown in the model menu. Empty means use `model`.
    pub model_name: String,
    pub api_key: String,
}

/// Settings live in the user's macOS app data folder, never in the project and
/// never in the release binary.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Kept for settings files written by older versions. New code reads
    /// `providers`; `normalized()` copies these values into the provider list.
    pub primary_base_url: String,
    pub primary_model: String,
    pub primary_api_key: String,
    pub fallback_base_url: String,
    pub fallback_model: String,
    pub fallback_api_key: String,
    pub providers: Vec<ProviderConfig>,
    pub active_provider: String,
    pub temperature: f64,
    /// "", "low", "medium" or "high". Sent to models that take it.
    pub reasoning_effort: String,
    pub preferred_provider: String,
    /// Link to the latest.json file of the latest release. Empty means no source.
    pub update_url: String,
    /// Public link where new users download Shaurya. Shown in the share tools.
    pub download_url: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            primary_base_url: DEFAULT_PRIMARY_BASE_URL.to_string(),
            primary_model: DEFAULT_PRIMARY_MODEL.to_string(),
            primary_api_key: String::new(),
            fallback_base_url: DEFAULT_FALLBACK_BASE_URL.to_string(),
            fallback_model: DEFAULT_FALLBACK_MODEL.to_string(),
            fallback_api_key: String::new(),
            providers: Vec::new(),
            active_provider: String::new(),
            temperature: 0.2,
            reasoning_effort: String::new(),
            preferred_provider: "primary".to_string(),
            update_url: DEFAULT_UPDATE_URL.to_string(),
            download_url: DEFAULT_DOWNLOAD_URL.to_string(),
        }
    }
}

impl Settings {
    /// Trim user input, restore defaults for empty legacy fields, migrate old
    /// primary/fallback keys into the provider list, and make provider ids
    /// unique.
    pub fn normalized(mut self) -> Self {
        let defaults = Settings::default();
        self.primary_base_url = normalize(self.primary_base_url, &defaults.primary_base_url, true);
        self.primary_model = normalize(self.primary_model, &defaults.primary_model, false);
        self.primary_api_key = self.primary_api_key.trim().to_string();
        self.fallback_base_url =
            normalize(self.fallback_base_url, &defaults.fallback_base_url, true);
        self.fallback_model = normalize(self.fallback_model, &defaults.fallback_model, false);
        self.fallback_api_key = self.fallback_api_key.trim().to_string();
        self.temperature = if self.temperature.is_finite() {
            self.temperature.clamp(0.0, 1.5)
        } else {
            0.2
        };
        self.reasoning_effort = match self.reasoning_effort.trim().to_lowercase().as_str() {
            "low" => "low".to_string(),
            "medium" => "medium".to_string(),
            "high" => "high".to_string(),
            _ => String::new(),
        };
        self.preferred_provider = if self.preferred_provider.trim() == "fallback" {
            "fallback".to_string()
        } else {
            "primary".to_string()
        };
        let update_url = self.update_url.trim().to_string();
        self.update_url = if update_url.is_empty() {
            DEFAULT_UPDATE_URL.to_string()
        } else {
            update_url
        };
        let download_url = self.download_url.trim().to_string();
        self.download_url = if download_url.is_empty() {
            DEFAULT_DOWNLOAD_URL.to_string()
        } else {
            download_url
        };

        if self.providers.is_empty() {
            self.providers = vec![
                ProviderConfig {
                    id: "sandbase".to_string(),
                    name: "SandBase AI".to_string(),
                    kind: "openai".to_string(),
                    base_url: self.primary_base_url.clone(),
                    model: self.primary_model.clone(),
                    model_name: String::new(),
                    api_key: self.primary_api_key.clone(),
                },
                ProviderConfig {
                    id: "apinex".to_string(),
                    name: "APInex".to_string(),
                    kind: "openai".to_string(),
                    base_url: self.fallback_base_url.clone(),
                    model: self.fallback_model.clone(),
                    model_name: String::new(),
                    api_key: self.fallback_api_key.clone(),
                },
            ];
        }

        let mut used = HashSet::new();
        let mut providers = Vec::new();
        for (index, provider) in self.providers.into_iter().enumerate() {
            let base_url = provider.base_url.trim().trim_end_matches('/').to_string();
            let model = provider.model.trim().to_string();
            if base_url.is_empty() || model.is_empty() {
                continue;
            }
            let name = if provider.name.trim().is_empty() {
                format!("Provider {}", index + 1)
            } else {
                provider.name.trim().to_string()
            };
            let mut id = slugify(&provider.id);
            if id.is_empty() {
                id = slugify(&name);
            }
            if id.is_empty() {
                id = format!("provider-{}", index + 1);
            }
            let mut candidate = id.clone();
            let mut suffix = 2;
            while used.contains(&candidate) {
                candidate = format!("{id}-{suffix}");
                suffix += 1;
            }
            used.insert(candidate.clone());
            providers.push(ProviderConfig {
                id: candidate,
                name,
                kind: if provider.kind.trim().eq_ignore_ascii_case("anthropic") {
                    "anthropic".to_string()
                } else {
                    "openai".to_string()
                },
                base_url,
                model,
                model_name: provider.model_name.trim().to_string(),
                api_key: provider.api_key.trim().to_string(),
            });
        }

        if providers.is_empty() {
            providers = vec![ProviderConfig {
                id: "sandbase".to_string(),
                name: "SandBase AI".to_string(),
                kind: "openai".to_string(),
                base_url: self.primary_base_url.clone(),
                model: self.primary_model.clone(),
                model_name: String::new(),
                api_key: self.primary_api_key.clone(),
            }];
        }

        if !providers
            .iter()
            .any(|provider| provider.id == self.active_provider)
        {
            self.active_provider = providers[0].id.clone();
        }
        self.providers = providers;
        self
    }
}

fn slugify(value: &str) -> String {
    let mut out = String::new();
    for character in value.trim().chars() {
        if character.is_ascii_alphanumeric() {
            out.push(character.to_ascii_lowercase());
        } else if (character == '-' || character == '_' || character == ' ') && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

fn normalize(value: String, fallback: &str, trim_slash: bool) -> String {
    let mut value = value.trim().to_string();
    if trim_slash {
        while value.ends_with('/') {
            value.pop();
        }
    }
    if value.is_empty() {
        fallback.to_string()
    } else {
        value
    }
}

pub fn config_path(dir: &Path) -> PathBuf {
    dir.join(CONFIG_FILE)
}

pub fn load(dir: &Path) -> Settings {
    match fs::read_to_string(config_path(dir)) {
        Ok(text) => serde_json::from_str::<Settings>(&text)
            .map(Settings::normalized)
            .unwrap_or_else(|_| Settings::default().normalized()),
        Err(_) => Settings::default().normalized(),
    }
}

pub fn save(dir: &Path, settings: &Settings) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let path = config_path(dir);
    let text = serde_json::to_string_pretty(settings).map_err(io::Error::other)?;
    fs::write(&path, text)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_known_reasoning_effort_values() {
        let high = Settings {
            reasoning_effort: " HIGH ".into(),
            ..Settings::default()
        }
        .normalized();
        assert_eq!(high.reasoning_effort, "high");
        let odd = Settings {
            reasoning_effort: "extreme".into(),
            ..Settings::default()
        }
        .normalized();
        assert_eq!(odd.reasoning_effort, "");
        let empty = Settings::default().normalized();
        assert_eq!(empty.reasoning_effort, "");
    }
}
