use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{Duration, NaiveDate, Utc};
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{Ed25519KeyPair, UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// Ed25519 public key that matches tools/license/private-key.pem. The private
/// key never ships with the app, so only keys signed by it can be activated.
const PUBLIC_KEY: &str = "CAw5DgRJoEImcqZwP0MRhnoWpRuCMumzs4bUht4BNcw";
const LICENSE_FILE: &str = "license.json";
const ATTEMPTS_FILE: &str = "license-attempts.json";
const MAX_ATTEMPTS: usize = 50;
/// The owner's signing key, copied here by the owner from the project folder.
/// It is never bundled with the app.
const OWNER_KEY_FILE: &str = "owner-key.pem";
/// Keys the owner made on this Mac, so the owner can copy them again.
const ISSUED_FILE: &str = "issued-licenses.json";
const MAX_ISSUED: usize = 500;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LicenseInfo {
    pub v: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub plan: String,
    pub issued: String,
    #[serde(default)]
    pub expires: Option<String>,
}

/// One activation, import, or revoke try. Shown in Settings and kept on disk.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LicenseAttempt {
    /// UTC time in RFC 3339 format.
    pub at: String,
    /// "activate", "import", or "revoke".
    pub action: String,
    pub key_hint: String,
    pub ok: bool,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LicenseState {
    pub active: bool,
    pub reason: Option<String>,
    pub license: Option<LicenseInfo>,
    pub key_hint: Option<String>,
    pub path: String,
    pub attempts: Vec<LicenseAttempt>,
}

#[derive(Deserialize, Serialize)]
struct StoredLicense {
    key: String,
}

fn license_path(dir: &Path) -> PathBuf {
    dir.join(LICENSE_FILE)
}

fn attempts_path(dir: &Path) -> PathBuf {
    dir.join(ATTEMPTS_FILE)
}

fn public_key_bytes() -> Result<Vec<u8>, String> {
    URL_SAFE_NO_PAD
        .decode(PUBLIC_KEY)
        .map_err(|_| "The license checker is not set up correctly.".to_string())
        .and_then(|bytes| {
            if bytes.len() == 32 {
                Ok(bytes)
            } else {
                Err("The license checker is not set up correctly.".to_string())
            }
        })
}

fn mask_key(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.len() <= 12 {
        return "SHRY1…".to_string();
    }
    format!("{}…{}", &trimmed[..10], &trimmed[trimmed.len() - 6..])
}

pub fn load_attempts(dir: &Path) -> Vec<LicenseAttempt> {
    fs::read_to_string(attempts_path(dir))
        .ok()
        .and_then(|text| serde_json::from_str::<Vec<LicenseAttempt>>(&text).ok())
        .unwrap_or_default()
}

fn log_attempt(
    dir: &Path,
    action: &str,
    key: &str,
    result: &Result<LicenseInfo, String>,
) {
    let _ = fs::create_dir_all(dir);
    let mut attempts = load_attempts(dir);
    attempts.insert(
        0,
        LicenseAttempt {
            at: Utc::now().to_rfc3339(),
            action: action.to_string(),
            key_hint: mask_key(key),
            ok: result.is_ok(),
            reason: result.as_ref().err().cloned(),
        },
    );
    attempts.truncate(MAX_ATTEMPTS);
    if let Ok(text) = serde_json::to_string_pretty(&attempts) {
        let path = attempts_path(dir);
        let _ = fs::write(&path, text);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
    }
}

/// Check the signature, the version, and the expiry date of a license key.
pub fn verify_key(key: &str) -> Result<LicenseInfo, String> {
    let key = key.trim();
    let mut parts = key.split('.');
    let prefix = parts.next().unwrap_or_default();
    let body = parts.next().unwrap_or_default();
    let signature = parts.next().unwrap_or_default();
    if prefix != "SHRY1" || body.is_empty() || signature.is_empty() || parts.next().is_some() {
        return Err("That does not look like a Shaurya license key.".to_string());
    }
    let signature_bytes = URL_SAFE_NO_PAD
        .decode(signature)
        .map_err(|_| "That license key is damaged.".to_string())?;
    let public_bytes = public_key_bytes()?;
    UnparsedPublicKey::new(&ED25519, &public_bytes)
        .verify(body.as_bytes(), &signature_bytes)
        .map_err(|_| "This license key is not valid.".to_string())?;
    let payload = URL_SAFE_NO_PAD
        .decode(body)
        .map_err(|_| "That license key is damaged.".to_string())?;
    let info: LicenseInfo = serde_json::from_slice(&payload)
        .map_err(|_| "That license key is damaged.".to_string())?;
    if info.v != 1 {
        return Err("This license key needs a newer version of Shaurya.".to_string());
    }
    if let Some(expires) = info.expires.as_deref() {
        let date = NaiveDate::parse_from_str(expires, "%Y-%m-%d")
            .map_err(|_| "This license key has a bad expiry date.".to_string())?;
        if Utc::now().date_naive() > date {
            return Err(format!("This license key expired on {expires}."));
        }
    }
    Ok(info)
}

/// Read the saved key from disk and check it again, so expired keys stop working.
pub fn load(dir: &Path) -> LicenseState {
    let path = license_path(dir).display().to_string();
    let attempts = load_attempts(dir);
    let text = match fs::read_to_string(license_path(dir)) {
        Ok(text) => text,
        Err(_) => {
            return LicenseState {
                active: false,
                reason: Some("No license is activated on this Mac.".to_string()),
                license: None,
                key_hint: None,
                path,
                attempts,
            }
        }
    };
    let stored: StoredLicense = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(_) => {
            return LicenseState {
                active: false,
                reason: Some("The saved license file is damaged.".to_string()),
                license: None,
                key_hint: None,
                path,
                attempts,
            }
        }
    };
    match verify_key(&stored.key) {
        Ok(info) => LicenseState {
            active: true,
            reason: None,
            license: Some(info),
            key_hint: Some(mask_key(&stored.key)),
            path,
            attempts,
        },
        Err(reason) => LicenseState {
            active: false,
            reason: Some(reason),
            license: None,
            key_hint: Some(mask_key(&stored.key)),
            path,
            attempts,
        },
    }
}

/// Check a key, save it to the app data folder, and record the try.
pub fn activate(dir: &Path, key: &str) -> Result<LicenseState, String> {
    activate_as(dir, key, "activate")
}

/// Same as `activate`, but records the try as a file import.
pub fn import_key(dir: &Path, key: &str) -> Result<LicenseState, String> {
    activate_as(dir, key, "import")
}

fn activate_as(dir: &Path, key: &str, action: &str) -> Result<LicenseState, String> {
    let result = verify_key(key);
    log_attempt(dir, action, key, &result);
    let info = result?;
    fs::create_dir_all(dir).map_err(|error| format!("Could not save the license: {error}"))?;
    let stored = StoredLicense {
        key: key.trim().to_string(),
    };
    let text = serde_json::to_string_pretty(&stored).map_err(|error| error.to_string())?;
    let path = license_path(dir);
    fs::write(&path, text).map_err(|error| format!("Could not save the license: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(LicenseState {
        active: true,
        reason: None,
        license: Some(info),
        key_hint: Some(mask_key(key)),
        path: path.display().to_string(),
        attempts: load_attempts(dir),
    })
}

/// Remove the saved license from this Mac. Other Macs are not touched, because
/// checking is offline.
pub fn revoke(dir: &Path) -> Result<LicenseState, String> {
    let saved_hint = fs::read_to_string(license_path(dir))
        .ok()
        .and_then(|text| serde_json::from_str::<StoredLicense>(&text).ok())
        .map(|stored| stored.key)
        .unwrap_or_default();
    match fs::remove_file(license_path(dir)) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Could not remove the license: {error}")),
    }
    let result: Result<LicenseInfo, String> = Ok(LicenseInfo {
        v: 1,
        id: String::new(),
        name: String::new(),
        email: String::new(),
        plan: String::new(),
        issued: String::new(),
        expires: None,
    });
    log_attempt(dir, "revoke", &saved_hint, &result);
    Ok(load(dir))
}

/// A license key the owner made on this Mac.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct IssuedLicense {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub plan: String,
    pub issued: String,
    #[serde(default)]
    pub expires: Option<String>,
    pub key: String,
    pub created_at: String,
}

/// State of the owner tools. The key itself is never sent to the screen.
#[derive(Clone, Debug, Serialize)]
pub struct OwnerStatus {
    pub key_loaded: bool,
    pub issued: Vec<IssuedLicense>,
}

fn owner_key_path(dir: &Path) -> PathBuf {
    dir.join(OWNER_KEY_FILE)
}

fn issued_path(dir: &Path) -> PathBuf {
    dir.join(ISSUED_FILE)
}

fn write_private(path: &Path, text: &str) -> Result<(), String> {
    fs::write(path, text).map_err(|error| format!("Could not save the owner key: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Read a PEM file and return the Ed25519 key pair. The key must match the
/// public key that is built into the app, so a random key file is rejected.
fn parse_owner_key(pem: &str) -> Result<Ed25519KeyPair, String> {
    let body: String = pem
        .lines()
        .filter(|line| !line.trim().starts_with("-----"))
        .collect::<Vec<_>>()
        .join("");
    let body: String = body.split_whitespace().collect();
    let der = base64::engine::general_purpose::STANDARD
        .decode(body)
        .map_err(|_| "That file is not the Shaurya owner key.".to_string())?;
    let pair = Ed25519KeyPair::from_pkcs8_maybe_unchecked(&der)
        .map_err(|_| "That file is not the Shaurya owner key.".to_string())?;
    let expected = public_key_bytes()?;
    let probe = b"shaurya-owner-key-check";
    UnparsedPublicKey::new(&ED25519, &expected)
        .verify(probe, pair.sign(probe).as_ref())
        .map_err(|_| "That key does not match this copy of Shaurya.".to_string())?;
    Ok(pair)
}

fn load_issued(dir: &Path) -> Vec<IssuedLicense> {
    fs::read_to_string(issued_path(dir))
        .ok()
        .and_then(|text| serde_json::from_str::<Vec<IssuedLicense>>(&text).ok())
        .unwrap_or_default()
}

fn owner_loaded(dir: &Path) -> Option<Ed25519KeyPair> {
    let pem = fs::read_to_string(owner_key_path(dir)).ok()?;
    parse_owner_key(&pem).ok()
}

pub fn owner_status(dir: &Path) -> OwnerStatus {
    OwnerStatus {
        key_loaded: owner_loaded(dir).is_some(),
        issued: load_issued(dir),
    }
}

/// Save the owner key on this Mac after checking that it matches the app.
pub fn owner_load_key(dir: &Path, pem: &str) -> Result<OwnerStatus, String> {
    parse_owner_key(pem)?;
    fs::create_dir_all(dir).map_err(|error| format!("Could not save the owner key: {error}"))?;
    write_private(&owner_key_path(dir), pem.trim())?;
    Ok(owner_status(dir))
}

/// Remove the owner key from this Mac. Keys made before are kept in the list.
pub fn owner_remove_key(dir: &Path) -> OwnerStatus {
    let _ = fs::remove_file(owner_key_path(dir));
    owner_status(dir)
}

fn random_license_id() -> String {
    let mut bytes = [0u8; 4];
    let _ = SystemRandom::new().fill(&mut bytes);
    let hex: String = bytes.iter().map(|byte| format!("{byte:02X}")).collect();
    format!("SHRY-{}-{}", &hex[0..4], &hex[4..8])
}

/// Make a new signed license key with the owner key saved on this Mac.
/// `days` of `None` or `0` makes a lifetime license.
pub fn owner_issue(
    dir: &Path,
    name: &str,
    email: &str,
    plan: &str,
    days: Option<i64>,
    id: Option<String>,
) -> Result<IssuedLicense, String> {
    let pair = owner_loaded(dir)
        .ok_or_else(|| "Load your owner key file first.".to_string())?;
    let name = name.trim();
    if name.is_empty() {
        return Err("Add the client's name.".to_string());
    }
    let today = Utc::now().date_naive();
    let expires = match days {
        Some(days) if days > 0 => Some((today + Duration::days(days)).format("%Y-%m-%d").to_string()),
        Some(_) => return Err("Days must be 1 or more, or leave it empty for a lifetime license.".to_string()),
        None => None,
    };
    let id = match id.map(|value| value.trim().to_uppercase()).filter(|value| !value.is_empty()) {
        Some(value) => value,
        None => random_license_id(),
    };
    let info = LicenseInfo {
        v: 1,
        id: id.clone(),
        name: name.to_string(),
        email: email.trim().to_string(),
        plan: if plan.trim().is_empty() { "Personal".to_string() } else { plan.trim().to_string() },
        issued: today.format("%Y-%m-%d").to_string(),
        expires: expires.clone(),
    };
    let payload = serde_json::to_vec(&info).map_err(|error| error.to_string())?;
    let body = URL_SAFE_NO_PAD.encode(payload);
    let signature = pair.sign(body.as_bytes());
    let key = format!("SHRY1.{body}.{}", URL_SAFE_NO_PAD.encode(signature.as_ref()));
    verify_key(&key)?;
    let issued = IssuedLicense {
        id,
        name: info.name.clone(),
        email: info.email.clone(),
        plan: info.plan.clone(),
        issued: info.issued.clone(),
        expires: info.expires.clone(),
        key,
        created_at: Utc::now().to_rfc3339(),
    };
    let mut list = load_issued(dir);
    list.insert(0, issued.clone());
    list.truncate(MAX_ISSUED);
    fs::create_dir_all(dir).map_err(|error| format!("Could not save the key: {error}"))?;
    let text = serde_json::to_string_pretty(&list).map_err(|error| error.to_string())?;
    write_private(&issued_path(dir), &text)?;
    Ok(issued)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_signed_key_against_public_key() {
        let key = match std::env::var("SHAURYA_TEST_KEY") {
            Ok(value) => value,
            Err(_) => return,
        };
        let info = verify_key(&key).expect("valid key must verify");
        assert_eq!(info.v, 1);
        assert!(!info.name.is_empty());
        let tampered = format!("{}x", key);
        assert!(verify_key(&tampered).is_err());
        let bad_body = key.replacen("SHRY1.", "SHRY1.eyJ2IjoxfQ.", 1);
        assert!(verify_key(&bad_body).is_err());
    }

    #[test]
    fn owner_issues_a_key_that_verifies() {
        let pem = match fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../tools/license/private-key.pem"),
        ) {
            Ok(text) => text,
            Err(_) => return,
        };
        let dir = std::env::temp_dir().join(format!("shaurya-owner-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        assert!(owner_issue(&dir, "No Key", "", "Personal", None, None).is_err());
        let status = owner_load_key(&dir, &pem).expect("owner key must load");
        assert!(status.key_loaded);
        assert!(owner_load_key(&dir, "not a key").is_err());

        let made = owner_issue(
            &dir,
            "Test Client",
            "test@example.com",
            "Personal",
            Some(30),
            None,
        )
        .expect("owner must issue a key");
        let info = verify_key(&made.key).expect("made key must verify");
        assert_eq!(info.name, "Test Client");
        assert!(info.expires.is_some());
        assert!(status.issued.is_empty());
        assert_eq!(owner_status(&dir).issued.len(), 1);

        let lifetime = owner_issue(&dir, "Lifetime", "", "Owner", None, Some("SHRY-TEST-0001".into()))
            .expect("lifetime key must work");
        assert_eq!(lifetime.id, "SHRY-TEST-0001");
        assert!(lifetime.expires.is_none());
        assert_eq!(owner_status(&dir).issued.len(), 2);

        let status = owner_remove_key(&dir);
        assert!(!status.key_loaded);
        assert!(owner_issue(&dir, "After Remove", "", "", None, None).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn logs_activate_import_and_revoke_attempts() {
        let key = match std::env::var("SHAURYA_TEST_KEY") {
            Ok(value) => value,
            Err(_) => return,
        };
        let dir = std::env::temp_dir().join(format!("shaurya-license-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        assert!(activate(&dir, "bad-key").is_err());
        let state = activate(&dir, &key).expect("valid key must activate");
        assert!(state.active);
        assert_eq!(state.attempts.len(), 2);
        // Newest first: the valid key is at [0], the failed try at [1].
        assert!(state.attempts[0].ok);
        assert_eq!(state.attempts[0].action, "activate");
        assert!(!state.attempts[1].ok);
        assert!(state.attempts[1].reason.is_some());

        let state = import_key(&dir, &key).expect("valid key must import");
        assert_eq!(state.attempts[0].action, "import");
        assert!(state.attempts[0].ok);

        let state = revoke(&dir).expect("revoke must work");
        assert!(!state.active);
        assert_eq!(state.attempts[0].action, "revoke");
        assert!(state.attempts[0].ok);

        let _ = fs::remove_dir_all(&dir);
    }
}
