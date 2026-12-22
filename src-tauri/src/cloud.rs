use crate::license::LicenseInfo;
use chrono::{NaiveDate, Utc};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The owner's cloud backend (Supabase). The publishable key can be shared; all
/// writes go through narrow functions and the owner's rows stay behind a login.
const CLOUD_URL: &str = "https://twzzdcqusjciyaanybjx.supabase.co";
const CLOUD_KEY: &str = "sb_publishable_cZ3UbDos9fm7qWJZYyAJiA_fAQZjR6l";

const CLOUD_FILE: &str = "cloud.json";
const ADMIN_FILE: &str = "admin-session.json";

pub fn configured() -> bool {
    !CLOUD_URL.is_empty() && !CLOUD_KEY.is_empty()
}

/// One user (Mac) as the owner sees it. The app also uses it for itself.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CloudDevice {
    #[serde(alias = "id")]
    pub device_id: String,
    pub status: String,
    pub plan: String,
    pub expires: Option<String>,
    pub license_id: Option<String>,
    pub name: String,
    pub email: String,
    pub activated_at: Option<String>,
    pub first_seen: Option<String>,
    pub last_seen: Option<String>,
    pub launches: i64,
    pub chats: i64,
    pub os_version: String,
    pub mac_model: String,
    pub chip: String,
    pub app_version: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct CloudState {
    pub configured: bool,
    pub online: bool,
    pub device: Option<CloudDevice>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoredCloud {
    device_id: String,
    token: String,
    #[serde(default)]
    cached: Option<CloudDevice>,
}

#[derive(Clone, Debug, Serialize)]
pub struct AdminState {
    pub configured: bool,
    pub signed_in: bool,
    pub email: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct AdminList {
    pub users: Vec<CloudDevice>,
    pub total: usize,
    pub pending: usize,
    pub active: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CloudEvent {
    pub id: i64,
    pub device_id: String,
    pub kind: String,
    pub detail: String,
    pub app_version: String,
    pub at: String,
}

enum CloudError {
    Network(String),
    Api(String),
}

impl CloudError {
    fn message(&self) -> String {
        match self {
            CloudError::Network(message) => message.clone(),
            CloudError::Api(message) => message.clone(),
        }
    }
}

fn cloud_path(dir: &Path) -> PathBuf {
    dir.join(CLOUD_FILE)
}

fn admin_path(dir: &Path) -> PathBuf {
    dir.join(ADMIN_FILE)
}

fn write_private(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not save: {error}"))?;
    }
    fs::write(path, text).map_err(|error| format!("Could not save: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn read_stored(dir: &Path) -> Option<StoredCloud> {
    fs::read_to_string(cloud_path(dir))
        .ok()
        .and_then(|text| serde_json::from_str::<StoredCloud>(&text).ok())
}

fn save_stored(dir: &Path, stored: &StoredCloud) -> Result<(), String> {
    let text = serde_json::to_string_pretty(stored).map_err(|error| error.to_string())?;
    write_private(&cloud_path(dir), &text)
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| format!("Could not start the network client: {error}"))
}

/// Short, plain error text from a Supabase response.
fn server_error(status: reqwest::StatusCode, body: &str) -> CloudError {
    let parsed = serde_json::from_str::<Value>(body).ok();
    let text = parsed
        .as_ref()
        .and_then(|value| {
            value
                .get("message")
                .or_else(|| value.get("msg"))
                .or_else(|| value.get("error_description"))
                .or_else(|| value.get("error"))
                .and_then(|item| item.as_str())
                .map(|item| item.to_string())
        })
        .unwrap_or_else(|| body.chars().take(160).collect());
    if text.trim().is_empty() {
        return CloudError::Api(format!("The license server answered with an error ({}).", status.as_u16()));
    }
    CloudError::Api(text)
}

async fn post_json(url: &str, bearer: Option<&str>, body: &Value) -> Result<Value, CloudError> {
    let client = client().map_err(CloudError::Api)?;
    let mut request = client
        .post(url)
        .header("apikey", CLOUD_KEY)
        .header("Content-Type", "application/json")
        .json(body);
    if let Some(token) = bearer {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let response = request
        .send()
        .await
        .map_err(|_| CloudError::Network("Could not reach the license server. Check your internet.".to_string()))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(server_error(status, &text));
    }
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str::<Value>(&text).map_err(|_| CloudError::Api("The license server sent an answer that Shaurya could not read.".to_string()))
}

async fn get_json(url: &str, bearer: &str) -> Result<Value, CloudError> {
    let client = client().map_err(CloudError::Api)?;
    let response = client
        .get(url)
        .header("apikey", CLOUD_KEY)
        .header("Authorization", format!("Bearer {bearer}"))
        .send()
        .await
        .map_err(|_| CloudError::Network("Could not reach the license server. Check your internet.".to_string()))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(server_error(status, &text));
    }
    serde_json::from_str::<Value>(&text).map_err(|_| CloudError::Api("The license server sent an answer that Shaurya could not read.".to_string()))
}

fn rpc_url(name: &str) -> String {
    format!("{CLOUD_URL}/rest/v1/rpc/{name}")
}

fn new_token() -> String {
    let mut bytes = [0u8; 32];
    if SystemRandom::new().fill(&mut bytes).is_err() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        return format!("{nanos:032x}{nanos:032x}");
    }
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn command_output(program: &str, args: &[&str]) -> String {
    std::process::Command::new(program)
        .args(args)
        .output()
        .ok()
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
        .unwrap_or_default()
}

/// macOS version, Mac model name, and chip name of this Mac.
fn machine_info() -> (String, String, String) {
    let os = command_output("sw_vers", &["-productVersion"]);
    let model_code = command_output("sysctl", &["-n", "hw.model"]);
    let chip = command_output("sysctl", &["-n", "machdep.cpu.brand_string"]);
    let model_name = command_output("system_profiler", &["SPHardwareDataType", "-detailLevel", "mini"])
        .lines()
        .find_map(|line| line.trim().strip_prefix("Model Name:").map(|value| value.trim().to_string()))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| model_code.clone());
    let model = if model_code.is_empty() {
        model_name
    } else if model_name.is_empty() || model_name == model_code {
        model_code
    } else {
        format!("{model_name} ({model_code})")
    };
    let chip = if chip.is_empty() {
        command_output("sysctl", &["-n", "hw.chip"])
    } else {
        chip
    };
    (os, model, chip)
}

/// Cloud license for this Mac, when the owner has activated it.
pub fn license_from_device(device: &CloudDevice) -> Option<LicenseInfo> {
    if device.status != "active" {
        return None;
    }
    if let Some(expires) = device.expires.as_deref() {
        let date = NaiveDate::parse_from_str(expires, "%Y-%m-%d").ok()?;
        if Utc::now().date_naive() > date {
            return None;
        }
    }
    if device.license_id.as_deref().unwrap_or_default().is_empty() {
        return None;
    }
    let issued = device
        .activated_at
        .as_deref()
        .and_then(|value| value.get(0..10))
        .unwrap_or("")
        .to_string();
    Some(LicenseInfo {
        v: 1,
        id: device.license_id.clone().unwrap_or_default(),
        name: device.name.clone(),
        email: device.email.clone(),
        plan: device.plan.clone(),
        issued,
        expires: device.expires.clone(),
    })
}

/// License saved from the last cloud check on this Mac (works offline).
pub fn cached_license(dir: &Path) -> Option<LicenseInfo> {
    let stored = read_stored(dir)?;
    license_from_device(stored.cached.as_ref()?)
}

fn state_from_stored(stored: Option<StoredCloud>, online: bool, reason: Option<String>) -> CloudState {
    CloudState {
        configured: configured(),
        online,
        device: stored.and_then(|value| value.cached),
        reason,
    }
}

/// Local view: no network call.
pub fn local_state(dir: &Path) -> CloudState {
    state_from_stored(read_stored(dir), true, None)
}

fn parse_device(value: Value) -> Result<CloudDevice, String> {
    serde_json::from_value::<CloudDevice>(value)
        .map_err(|error| format!("The license server sent an answer that Shaurya could not read: {error}"))
}

fn api_error_text(error: CloudError) -> String {
    match error {
        CloudError::Network(message) => message,
        CloudError::Api(message) => friendly(message),
    }
}

fn friendly(message: String) -> String {
    let lower = message.to_lowercase();
    if lower.contains("invalid login credentials") {
        return "That email or password is not correct.".to_string();
    }
    if lower.contains("add a valid email") {
        return "Add a valid email address.".to_string();
    }
    if lower.contains("unknown device") {
        return "This Mac is not known to the license server any more. Send a new request.".to_string();
    }
    message
}

/// First start (or a new request from the same user): make this Mac visible to
/// the owner and count the launch.
pub async fn register(dir: &Path, app_version: &str, name: &str, email: &str) -> Result<CloudState, String> {
    if !configured() {
        return Err("The license server is not set up in this copy of Shaurya.".to_string());
    }
    let name = name.trim();
    let email = email.trim();
    if name.is_empty() {
        return Err("Add your name.".to_string());
    }
    if email.is_empty() || !email.contains('@') || email.contains(' ') {
        return Err("Add a valid email address.".to_string());
    }
    let mut stored = read_stored(dir).unwrap_or_else(|| StoredCloud {
        device_id: String::new(),
        token: new_token(),
        cached: None,
    });
    let (os, model, chip) = machine_info();
    let body = json!({
        "p_name": name,
        "p_email": email,
        "p_token": stored.token,
        "p_os": os,
        "p_model": model,
        "p_chip": chip,
        "p_version": app_version,
    });
    let answer = post_json(&rpc_url("shy_register"), Some(CLOUD_KEY), &body)
        .await
        .map_err(api_error_text)?;
    let device = parse_device(answer)?;
    stored.device_id = device.device_id.clone();
    stored.cached = Some(device);
    save_stored(dir, &stored)?;
    Ok(state_from_stored(Some(stored), true, None))
}

/// Ask the server for this Mac's current status. On a network error the last
/// saved status stays in use (offline grace). A blocked or expired answer wins.
pub async fn sync(dir: &Path, app_version: &str) -> Result<CloudState, String> {
    if !configured() {
        return Ok(local_state(dir));
    }
    let Some(mut stored) = read_stored(dir) else {
        return Ok(local_state(dir));
    };
    let body = json!({ "p_id": stored.device_id, "p_token": stored.token });
    match post_json(&rpc_url("shy_poll"), Some(CLOUD_KEY), &body).await {
        Ok(answer) => {
            let mut device = parse_device(answer)?;
            if device.app_version != app_version && !app_version.is_empty() {
                device.app_version = app_version.to_string();
            }
            stored.cached = Some(device);
            save_stored(dir, &stored)?;
            Ok(state_from_stored(Some(stored), true, None))
        }
        Err(CloudError::Network(message)) => Ok(state_from_stored(
            Some(stored),
            false,
            Some(message),
        )),
        Err(CloudError::Api(message)) => {
            if message.to_lowercase().contains("unknown device") {
                let _ = fs::remove_file(cloud_path(dir));
                return Ok(CloudState {
                    configured: true,
                    online: true,
                    device: None,
                    reason: Some(friendly(message)),
                });
            }
            Ok(state_from_stored(Some(stored), false, Some(friendly(message))))
        }
    }
}

/// Report something the user did. Errors are ignored on purpose: activity
/// never blocks the app.
pub async fn event(dir: &Path, kind: &str, detail: &str) {
    if !configured() {
        return;
    }
    let Some(stored) = read_stored(dir) else {
        return;
    };
    let body = json!({
        "p_id": stored.device_id,
        "p_token": stored.token,
        "p_kind": kind,
        "p_detail": detail,
    });
    let _ = post_json(&rpc_url("shy_event"), Some(CLOUD_KEY), &body).await;
}

// ---------------------------------------------------------------------------
// Owner (admin) side
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize)]
struct AdminSession {
    access_token: String,
    refresh_token: String,
    expires_at: i64,
    email: String,
}

fn read_admin(dir: &Path) -> Option<AdminSession> {
    fs::read_to_string(admin_path(dir))
        .ok()
        .and_then(|text| serde_json::from_str::<AdminSession>(&text).ok())
}

fn save_admin(dir: &Path, session: &AdminSession) -> Result<(), String> {
    let text = serde_json::to_string_pretty(session).map_err(|error| error.to_string())?;
    write_private(&admin_path(dir), &text)
}

fn session_from_answer(answer: &Value, email_fallback: &str) -> Result<AdminSession, String> {
    let access_token = answer
        .get("access_token")
        .and_then(|value| value.as_str())
        .ok_or_else(|| "Sign in failed. Try again.".to_string())?
        .to_string();
    let refresh_token = answer
        .get("refresh_token")
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_string();
    let expires_in = answer
        .get("expires_in")
        .and_then(|value| value.as_i64())
        .unwrap_or(3600);
    let email = answer
        .get("user")
        .and_then(|user| user.get("email"))
        .and_then(|value| value.as_str())
        .unwrap_or(email_fallback)
        .to_string();
    Ok(AdminSession {
        access_token,
        refresh_token,
        expires_at: Utc::now().timestamp() + expires_in - 60,
        email,
    })
}

pub fn admin_state(dir: &Path) -> AdminState {
    match read_admin(dir) {
        Some(session) => AdminState {
            configured: configured(),
            signed_in: true,
            email: session.email,
        },
        None => AdminState {
            configured: configured(),
            signed_in: false,
            email: String::new(),
        },
    }
}

pub async fn admin_login(dir: &Path, email: &str, password: &str) -> Result<AdminState, String> {
    if !configured() {
        return Err("The license server is not set up in this copy of Shaurya.".to_string());
    }
    let email = email.trim();
    if email.is_empty() || password.is_empty() {
        return Err("Type your owner email and password.".to_string());
    }
    let url = format!("{CLOUD_URL}/auth/v1/token?grant_type=password");
    let body = json!({ "email": email, "password": password });
    let answer = post_json(&url, None, &body).await.map_err(api_error_text)?;
    let session = session_from_answer(&answer, email)?;
    save_admin(dir, &session)?;
    Ok(admin_state(dir))
}

pub fn admin_logout(dir: &Path) -> AdminState {
    let _ = fs::remove_file(admin_path(dir));
    admin_state(dir)
}

async fn admin_token(dir: &Path) -> Result<String, String> {
    let Some(mut session) = read_admin(dir) else {
        return Err("Sign in as the owner first.".to_string());
    };
    if Utc::now().timestamp() < session.expires_at {
        return Ok(session.access_token);
    }
    let url = format!("{CLOUD_URL}/auth/v1/token?grant_type=refresh_token");
    let body = json!({ "refresh_token": session.refresh_token });
    match post_json(&url, None, &body).await {
        Ok(answer) => {
            let mut fresh = session_from_answer(&answer, &session.email)?;
            if fresh.refresh_token.is_empty() {
                fresh.refresh_token = session.refresh_token.clone();
            }
            fresh.email = session.email.clone();
            session = fresh;
            save_admin(dir, &session)?;
            Ok(session.access_token)
        }
        Err(_) => {
            let _ = fs::remove_file(admin_path(dir));
            Err("Your owner sign-in ended. Sign in again.".to_string())
        }
    }
}

async fn admin_call(dir: &Path, url: &str) -> Result<Value, String> {
    let token = admin_token(dir).await?;
    get_json(url, &token).await.map_err(api_error_text)
}

pub async fn admin_list(dir: &Path) -> Result<AdminList, String> {
    let url = format!("{CLOUD_URL}/rest/v1/shy_devices?select=*&order=last_seen.desc&limit=500");
    let answer = admin_call(dir, &url).await?;
    let users: Vec<CloudDevice> = serde_json::from_value(answer)
        .map_err(|error| format!("Could not read the user list: {error}"))?;
    let total = users.len();
    let pending = users.iter().filter(|user| user.status == "pending").count();
    let active = users.iter().filter(|user| user.status == "active").count();
    Ok(AdminList {
        users,
        total,
        pending,
        active,
    })
}

pub async fn admin_activate(
    dir: &Path,
    device_id: &str,
    plan: &str,
    days: Option<i64>,
) -> Result<CloudDevice, String> {
    let token = admin_token(dir).await?;
    let url = rpc_url("shy_admin_activate");
    let body = json!({
        "p_id": device_id,
        "p_plan": plan,
        "p_days": days.unwrap_or(0),
    });
    let bearer = token.as_str();
    let client = client()?;
    let response = client
        .post(&url)
        .header("apikey", CLOUD_KEY)
        .header("Authorization", format!("Bearer {bearer}"))
        .json(&body)
        .send()
        .await
        .map_err(|_| "Could not reach the license server. Check your internet.".to_string())?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(friendly(server_error(status, &text).message()));
    }
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| "The license server sent an answer that Shaurya could not read.".to_string())?;
    parse_device(value)
}

pub async fn admin_set_status(dir: &Path, device_id: &str, next_status: &str) -> Result<CloudDevice, String> {
    let token = admin_token(dir).await?;
    let url = rpc_url("shy_admin_set_status");
    let body = json!({ "p_id": device_id, "p_status": next_status });
    let client = client()?;
    let response = client
        .post(&url)
        .header("apikey", CLOUD_KEY)
        .header("Authorization", format!("Bearer {token}"))
        .json(&body)
        .send()
        .await
        .map_err(|_| "Could not reach the license server. Check your internet.".to_string())?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(friendly(server_error(status, &text).message()));
    }
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| "The license server sent an answer that Shaurya could not read.".to_string())?;
    parse_device(value)
}

pub async fn admin_events(dir: &Path, device_id: &str, limit: usize) -> Result<Vec<CloudEvent>, String> {
    let limit = limit.clamp(1, 100);
    let clean: String = device_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || *character == '-')
        .collect();
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    let url = format!(
        "{CLOUD_URL}/rest/v1/shy_events?select=*&device_id=eq.{clean}&order=at.desc&limit={limit}"
    );
    let answer = admin_call(dir, &url).await?;
    serde_json::from_value::<Vec<CloudEvent>>(answer)
        .map_err(|error| format!("Could not read the activity list: {error}"))
}

/// CSV export for the owner dashboard. One row per Mac.
pub fn users_csv(users: &[CloudDevice]) -> String {
    fn quote(value: &str) -> String {
        format!("\"{}\"", value.replace('"', "\"\""))
    }

    fn when(value: Option<&str>) -> String {
        match value {
            Some(raw) if raw.len() >= 16 => raw
                .get(0..16)
                .map(|text| text.replace('T', " "))
                .unwrap_or_else(|| raw.to_string()),
            Some(raw) => raw.to_string(),
            None => String::new(),
        }
    }

    fn status_label(status: &str) -> &'static str {
        match status {
            "active" => "Active",
            "pending" => "Waiting",
            "blocked" => "On hold",
            "expired" => "Expired",
            _ => "Unknown",
        }
    }

    let headers = [
        "Name",
        "Email",
        "Status",
        "Plan",
        "License ID",
        "Expires",
        "Activated",
        "First seen",
        "Last seen",
        "Opens",
        "Chat requests",
        "App version",
        "Mac model",
        "Chip",
        "macOS",
        "Request ID",
    ];
    let mut out = String::from("\u{feff}");
    out.push_str(&headers.join(","));
    out.push('\n');
    for user in users {
        let row = [
            quote(&user.name),
            quote(&user.email),
            quote(status_label(&user.status)),
            quote(&user.plan),
            quote(user.license_id.as_deref().unwrap_or("")),
            quote(user.expires.as_deref().unwrap_or("Lifetime")),
            quote(&when(user.activated_at.as_deref())),
            quote(&when(user.first_seen.as_deref())),
            quote(&when(user.last_seen.as_deref())),
            user.launches.to_string(),
            user.chats.to_string(),
            quote(&user.app_version),
            quote(&user.mac_model),
            quote(&user.chip),
            quote(&user.os_version),
            quote(&user.device_id),
        ];
        out.push_str(&row.join(","));
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Live check against the Shaurya cloud backend. Skipped unless
    /// SHAURYA_CLOUD_TEST=1 and tools/cloud/owner-login.json are present.
    #[tokio::test]
    async fn cloud_owner_flow_works() {
        if std::env::var("SHAURYA_CLOUD_TEST").ok().as_deref() != Some("1") {
            return;
        }
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let login_text = match fs::read_to_string(manifest.join("../tools/cloud/owner-login.json")) {
            Ok(text) => text,
            Err(_) => return,
        };
        let login: Value = serde_json::from_str(&login_text).expect("login file");
        let owner_email = login["email"].as_str().expect("email");
        let owner_password = login["password"].as_str().expect("password");

        let dir = std::env::temp_dir().join(format!("shaurya-cloud-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        let state = register(&dir, "0.2.0", "Cloud Test", "cloud-test@example.com")
            .await
            .expect("register must work");
        assert!(state.online);
        let device = state.device.clone().expect("device");
        assert_eq!(device.status, "pending");
        assert!(!device.device_id.is_empty());
        assert!(license_from_device(&device).is_none());
        assert!(register(&dir, "0.2.0", "", "").await.is_err());

        // Second register (next app start) counts a launch.
        let again = register(&dir, "0.2.0", "Cloud Test", "cloud-test@example.com")
            .await
            .expect("second register");
        assert_eq!(again.device.as_ref().unwrap().launches, 2);
        assert_eq!(again.device.as_ref().unwrap().device_id, device.device_id);

        let admin = admin_login(&dir, owner_email, "wrong-password").await;
        assert!(admin.is_err());
        let admin = admin_login(&dir, owner_email, owner_password)
            .await
            .expect("owner login");
        assert!(admin.signed_in);

        let listed = admin_list(&dir).await.expect("list");
        assert!(listed
            .users
            .iter()
            .any(|user| user.device_id == device.device_id && user.status == "pending"));

        let activated = admin_activate(&dir, &device.device_id, "Personal", Some(30))
            .await
            .expect("activate");
        assert_eq!(activated.status, "active");
        assert!(activated.license_id.is_some());
        assert!(activated.expires.is_some());

        let synced = sync(&dir, "0.2.0").await.expect("sync");
        assert_eq!(synced.device.as_ref().unwrap().status, "active");
        assert!(cached_license(&dir).is_some());

        event(&dir, "chat", "").await;
        let events = admin_events(&dir, &device.device_id, 20).await.expect("events");
        assert!(events.iter().any(|item| item.kind == "activated"));
        assert!(events.iter().any(|item| item.kind == "launch"));
        assert!(events.iter().any(|item| item.kind == "chat"));

        let held = admin_set_status(&dir, &device.device_id, "blocked")
            .await
            .expect("block");
        assert_eq!(held.status, "blocked");
        let synced = sync(&dir, "0.2.0").await.expect("sync after block");
        assert_eq!(synced.device.as_ref().unwrap().status, "blocked");
        assert!(cached_license(&dir).is_none());

        // Lifetime activate again.
        let life = admin_activate(&dir, &device.device_id, "Business", None)
            .await
            .expect("lifetime activate");
        assert_eq!(life.status, "active");
        assert!(life.expires.is_none());
        assert_eq!(life.plan, "Business");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn users_csv_escapes_fields() {
        let user = CloudDevice {
            device_id: "id-1".into(),
            status: "active".into(),
            plan: "Personal".into(),
            expires: None,
            license_id: Some("SHRY-1".into()),
            name: "A, \"B\"".into(),
            email: "a@example.com".into(),
            activated_at: Some("2026-12-21T17:00:00.123+00:00".into()),
            first_seen: Some("2026-12-20T10:00:00+00:00".into()),
            last_seen: Some("2026-12-21T17:05:00+00:00".into()),
            launches: 2,
            chats: 1,
            os_version: "15.0".into(),
            mac_model: "Mac16,1".into(),
            chip: "Apple M4".into(),
            app_version: "0.2.1".into(),
        };
        let csv = users_csv(&[user]);
        assert!(csv.contains("\"A, \"\"B\"\"\""));
        assert!(csv.contains("\"Lifetime\""));
        assert!(csv.contains("\"2026-12-20 10:00\""));
        assert!(csv.contains("\"Mac16,1\""));
    }
}
