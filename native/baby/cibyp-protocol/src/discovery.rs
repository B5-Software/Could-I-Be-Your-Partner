// SPDX-License-Identifier: GPL-3.0-or-later
//! Shared backend discovery file (cibyp-backend-<hash24>.json), switch-session
//! handoff, and cross-platform PID exit waiting.
use crate::instance_lock::instance_identity;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BackendDiscovery {
    pub url: String,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub token: String,
    pub pid: u32,
    pub protocol: u32,
    #[serde(default = "default_engine")]
    pub engine: String,
    #[serde(default)]
    pub native: bool,
    #[serde(rename = "desktopCapable", default)]
    pub desktop_capable: bool,
}

fn default_engine() -> String {
    "node".into()
}

pub struct DiscoveryGuard {
    file: PathBuf,
    token: String,
}

impl Drop for DiscoveryGuard {
    fn drop(&mut self) {
        if let Ok(raw) = fs::read_to_string(&self.file)
            && let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw)
            && parsed.get("token").and_then(|v| v.as_str()) == Some(self.token.as_str())
        {
            let _ = fs::remove_file(&self.file);
        }
    }
}

/// Exact same discovery path as src/main/core/backend-discovery.js `fileFor(userData)`.
pub fn discovery_file_for(user_data: &Path) -> PathBuf {
    let identity = instance_identity(user_data);
    let mut hasher = Sha256::new();
    hasher.update(identity.as_bytes());
    let digest = hex::encode(hasher.finalize());
    std::env::temp_dir().join(format!("cibyp-backend-{}.json", &digest[..24]))
}

pub fn publish_backend(
    user_data: &Path,
    url: &str,
    host: &str,
    port: u16,
    token: &str,
    engine: &str,
) -> Result<DiscoveryGuard, String> {
    let file = discovery_file_for(user_data);
    let payload = BackendDiscovery {
        url: url.to_owned(),
        host: Some(host.to_owned()),
        port: Some(port),
        token: token.to_owned(),
        pid: std::process::id(),
        protocol: 1,
        engine: engine.to_owned(),
        native: false,
        desktop_capable: false,
    };
    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let tmp = file.with_extension(format!("json.{}.tmp", std::process::id()));
    write_private_file(&tmp, json.as_bytes())?;
    fs::rename(&tmp, &file).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })?;
    Ok(DiscoveryGuard {
        file,
        token: token.to_owned(),
    })
}

pub fn read_backend(user_data: &Path) -> Option<BackendDiscovery> {
    let file = discovery_file_for(user_data);
    let raw = fs::read_to_string(&file).ok()?;
    let mut parsed: BackendDiscovery = serde_json::from_str(&raw).ok()?;
    let url = url::Url::parse(&parsed.url).ok()?;
    if parsed.protocol != 1
        || url.host_str() != Some("127.0.0.1")
        || parsed.token.len() != 64
        || !parsed.token.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    if !is_pid_alive(parsed.pid) {
        return None;
    }
    if parsed.engine != "rust" {
        parsed.engine = "node".into();
    }
    Some(parsed)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SwitchSessionToken {
    pub token: String,
    pub expires: u64,
    #[serde(default)]
    pub scopes: Option<Vec<String>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SwitchWebInfo {
    pub running: bool,
    pub host: String,
    pub port: u16,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SwitchSessionHandoff {
    pub v: u32,
    #[serde(rename = "createdAt")]
    pub created_at: u64,
    #[serde(rename = "expiresAt")]
    pub expires_at: u64,
    #[serde(default)]
    pub sessions: Vec<SwitchSessionToken>,
    #[serde(default)]
    pub web: Option<SwitchWebInfo>,
    #[serde(rename = "hotSessions", default)]
    pub hot_sessions: Vec<serde_json::Value>,
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn write_switch_session(
    user_data: &Path,
    sessions: Vec<SwitchSessionToken>,
    web: Option<SwitchWebInfo>,
) -> Result<(), String> {
    write_switch_session_with_hot(user_data, sessions, web, Vec::new())
}

pub fn write_switch_session_with_hot(
    user_data: &Path,
    sessions: Vec<SwitchSessionToken>,
    web: Option<SwitchWebInfo>,
    hot_sessions: Vec<serde_json::Value>,
) -> Result<(), String> {
    let file = user_data.join("data").join(".switch-session.json");
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let now = now_ms();
    let payload = SwitchSessionHandoff {
        v: 1,
        created_at: now,
        expires_at: now + 30_000,
        sessions,
        web,
        hot_sessions,
    };
    let bytes = serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?;
    let tmp = file.with_extension(format!("json.{}.tmp", std::process::id()));
    write_private_file(&tmp, &bytes)?;
    fs::rename(&tmp, &file).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

pub fn consume_switch_session(user_data: &Path) -> Option<SwitchSessionHandoff> {
    let file = user_data.join("data").join(".switch-session.json");
    let raw = fs::read_to_string(&file).ok()?;
    let _ = fs::remove_file(&file);
    let parsed: SwitchSessionHandoff = serde_json::from_str(&raw).ok()?;
    if parsed.v != 1 || parsed.expires_at < now_ms() {
        return None;
    }
    Some(parsed)
}

pub fn clear_switch_pending(user_data: &Path) {
    let _ = fs::remove_file(user_data.join("data").join(".engine-switch-pending.json"));
}

pub fn write_private_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| e.to_string())?;
        f.write_all(bytes).map_err(|e| e.to_string())
    }
    #[cfg(not(unix))]
    {
        fs::write(path, bytes).map_err(|e| e.to_string())
    }
}

pub fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok != 0 && code == STILL_ACTIVE as u32
    }
    #[cfg(unix)]
    {
        std::path::Path::new(&format!("/proc/{pid}")).exists()
    }
}

pub async fn wait_for_pid_exit(pid: u32, timeout_ms: u64) -> bool {
    if pid == 0 || pid == std::process::id() {
        return true;
    }
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(timeout_ms.max(500));
    while tokio::time::Instant::now() < deadline {
        if !is_pid_alive(pid) {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    !is_pid_alive(pid)
}
