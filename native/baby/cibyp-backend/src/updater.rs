// SPDX-License-Identifier: GPL-3.0-or-later
//! Complete GitHub Releases software update checker & installer manager for the Rust backend,
//! matching `src/main/update-checker.js` and `src/main/services/app-updates.js`.
use cibyp_baby_core::agent::AgentRuntime;
use cibyp_baby_core::llm::build_http_client_with_proxy;
use cibyp_baby_core::proxy::ProxyConfig;
use cibyp_protocol::discovery::now_ms;
use cibyp_protocol::disk::read_json_or;
use cibyp_protocol::integrity::{ct_hex_eq, is_sealed_build, sha256_file};
use cibyp_protocol::logging;
use futures::StreamExt;
use serde_json::{Value, json};
use std::cmp::Ordering;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use tokio::sync::Mutex;

pub const UPDATE_REPO: &str = "B5-Software/Could-I-Be-Your-Partner";
const GITHUB_API: &str = "https://api.github.com";
const CN_UPDATE_MIRRORS: &[&str] = &[
    "https://ghfast.top/",
    "https://gh-proxy.com/",
    "https://mirror.ghproxy.com/",
];
const RELEASE_BODY_PREVIEW_CHARS: usize = 2000;

pub fn app_version(repo_root: &Path) -> String {
    let pkg = read_json_or(&repo_root.join("package.json"), Value::Null);
    pkg.get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(env!("CARGO_PKG_VERSION"))
        .to_owned()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub prerelease: Vec<String>,
}

pub fn parse_version(raw: &str) -> Option<SemVer> {
    let clean = raw
        .trim()
        .trim_start_matches(['v', 'V'])
        .split('+')
        .next()?;
    let (core, pre) = match clean.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (clean, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let prerelease = pre
        .filter(|s| !s.is_empty())
        .map(|s| s.split('.').map(str::to_owned).collect())
        .unwrap_or_default();
    Some(SemVer {
        major,
        minor,
        patch,
        prerelease,
    })
}

pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let (Some(pa), Some(pb)) = (parse_version(a), parse_version(b)) else {
        return a.cmp(b);
    };
    (pa.major, pa.minor, pa.patch)
        .cmp(&(pb.major, pb.minor, pb.patch))
        .then_with(|| match (pa.prerelease.is_empty(), pb.prerelease.is_empty()) {
            (true, true) => Ordering::Equal,
            (true, false) => Ordering::Greater, // stable > prerelease
            (false, true) => Ordering::Less,
            (false, false) => {
                let len = pa.prerelease.len().max(pb.prerelease.len());
                for i in 0..len {
                    match (pa.prerelease.get(i), pb.prerelease.get(i)) {
                        (None, Some(_)) => return Ordering::Less,
                        (Some(_), None) => return Ordering::Greater,
                        (Some(x), Some(y)) => {
                            let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
                                (Ok(nx), Ok(ny)) => nx.cmp(&ny),
                                (Ok(_), Err(_)) => Ordering::Less,
                                (Err(_), Ok(_)) => Ordering::Greater,
                                (Err(_), Err(_)) => x.cmp(y),
                            };
                            if ord != Ordering::Equal {
                                return ord;
                            }
                        }
                        (None, None) => break,
                    }
                }
                Ordering::Equal
            }
        })
}

pub fn pick_latest_release(releases: &[Value], channel: &str) -> Option<Value> {
    let stable_only = channel == "stable";
    let mut best: Option<Value> = None;
    for r in releases {
        if r.get("draft").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let is_pre = r.get("prerelease").and_then(Value::as_bool) == Some(true);
        if stable_only && is_pre {
            continue;
        }
        let tag = r.get("tag_name").and_then(Value::as_str).unwrap_or("");
        if parse_version(tag).is_none() {
            continue;
        }
        let mut body = r
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        if body.chars().count() > RELEASE_BODY_PREVIEW_CHARS {
            body = format!(
                "{}\n...",
                body.chars()
                    .take(RELEASE_BODY_PREVIEW_CHARS)
                    .collect::<String>()
            );
        }
        let entry = json!({
            "tagName": tag,
            "version": tag,
            "htmlUrl": r.get("html_url").and_then(Value::as_str).unwrap_or(""),
            "body": body,
            "publishedAt": r.get("published_at").and_then(Value::as_str).unwrap_or(""),
            "prerelease": is_pre,
            "assets": r.get("assets").cloned().unwrap_or_else(|| json!([]))
        });
        let better = match &best {
            None => true,
            Some(prev) => {
                compare_versions(
                    tag,
                    prev.get("version").and_then(Value::as_str).unwrap_or(""),
                ) == Ordering::Greater
            }
        };
        if better {
            best = Some(entry);
        }
    }
    best
}

fn select_platform_asset(assets: &[Value]) -> Option<Value> {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    let prefer_slim = is_sealed_build();
    let matches_arch = |name: &str| {
        let lower = name.to_ascii_lowercase();
        lower.contains(arch)
            || (cfg!(target_os = "linux") && arch == "x64" && lower.contains("amd64"))
    };
    // 1. On Windows prefer lightweight NSIS slim setup `.exe`, then slim `.zip`, then any `.exe`.
    if cfg!(windows) {
        if let Some(a) = assets.iter().find(|a| {
            let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
            n.starts_with("cibyp-setup-") && n.contains("win") && matches_arch(&n) && n.ends_with(".exe")
        }) {
            return Some(a.clone());
        }
        if prefer_slim
            && let Some(a) = assets.iter().find(|a| {
                let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
                n.contains("slim") && n.contains("win") && matches_arch(&n) && n.ends_with(".zip")
            })
        {
            return Some(a.clone());
        }
        if let Some(a) = assets.iter().find(|a| {
            let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
            n.ends_with(".exe") && matches_arch(&n)
        }) {
            return Some(a.clone());
        }
        return assets.iter().find(|a| {
            let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
            n.contains("win") && matches_arch(&n) && (n.ends_with(".zip") || n.ends_with(".exe"))
        }).cloned();
    }
    if cfg!(target_os = "macos") {
        if let Some(a) = assets.iter().find(|a| {
            let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
            n.starts_with("cibyp-setup-")
                && (n.contains("mac") || n.contains("darwin"))
                && matches_arch(&n)
                && n.ends_with(".dmg")
        }) {
            return Some(a.clone());
        }
        if prefer_slim
            && let Some(a) = assets.iter().find(|a| {
                let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
                n.contains("slim")
                    && (n.contains("mac") || n.contains("darwin"))
                    && matches_arch(&n)
                    && (n.ends_with(".tar.gz") || n.ends_with(".zip"))
            })
        {
            return Some(a.clone());
        }
        return assets
            .iter()
            .find(|a| {
                let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
                (n.ends_with(".pkg")
                    || n.ends_with(".dmg")
                    || n.ends_with(".tar.gz")
                    || n.ends_with(".zip"))
                    && matches_arch(&n)
                    && (n.contains("mac") || n.contains("darwin") || !n.contains("win"))
            })
            .cloned();
    }
    if let Some(a) = assets.iter().find(|a| {
        let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
        n.starts_with("cibyp-setup-")
            && n.contains("linux")
            && matches_arch(&n)
            && n.ends_with(".deb")
    }) {
        return Some(a.clone());
    }
    if prefer_slim
        && let Some(a) = assets.iter().find(|a| {
            let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
            n.contains("slim")
                && n.contains("linux")
                && matches_arch(&n)
                && n.ends_with(".tar.gz")
        })
    {
        return Some(a.clone());
    }
    assets
        .iter()
        .find(|a| {
            let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
            (n.ends_with(".appimage") || n.ends_with(".deb") || n.ends_with(".tar.gz"))
                && matches_arch(&n)
        })
        .cloned()
}

struct UpdateState {
    phase: String,
    version: String,
    html_url: String,
    release_notes: String,
    downloaded: u64,
    total: u64,
    error: String,
    downloaded_file: Option<PathBuf>,
    busy: bool,
}

pub struct UpdateManager {
    user_data: PathBuf,
    repo_root: PathBuf,
    state: Arc<Mutex<UpdateState>>,
}

impl UpdateManager {
    pub fn new(user_data: PathBuf, repo_root: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            user_data,
            repo_root,
            state: Arc::new(Mutex::new(UpdateState {
                phase: "idle".into(),
                version: String::new(),
                html_url: String::new(),
                release_notes: String::new(),
                downloaded: 0,
                total: 0,
                error: String::new(),
                downloaded_file: None,
                busy: false,
            })),
        })
    }

    fn installation_json(&self) -> Value {
        let source = if is_sealed_build() {
            "release"
        } else {
            "development"
        };
        let os = match std::env::consts::OS {
            "windows" => "win32",
            "macos" => "darwin",
            other => other,
        };
        let arch = match std::env::consts::ARCH {
            "x86_64" => "x64",
            "aarch64" => "arm64",
            other => other,
        };
        json!({
            "source": source,
            "platform": os,
            "arch": arch,
            "format": if cfg!(windows) { if is_sealed_build() { "zip" } else { "exe" } } else { "archive" }
        })
    }

    pub async fn status(&self) -> Value {
        let st = self.state.lock().await;
        json!({
            "ok": true,
            "phase": st.phase,
            "currentVersion": app_version(&self.repo_root),
            "version": st.version,
            "htmlUrl": st.html_url,
            "releaseNotes": st.release_notes,
            "downloaded": st.downloaded,
            "total": st.total,
            "error": st.error,
            "readyFile": st.downloaded_file.as_ref().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
            "installation": self.installation_json()
        })
    }

    async fn fetch_releases(&self, settings: &Value) -> Result<Vec<Value>, String> {
        let proxy = ProxyConfig::from_settings(settings);
        let client = build_http_client_with_proxy(12_000, &proxy)?;
        let url = format!("{GITHUB_API}/repos/{UPDATE_REPO}/releases?per_page=20");
        let resp = client
            .get(&url)
            .header("Accept", "application/vnd.github+json")
            .header("User-Agent", "Could-I-Be-Your-Partner")
            .send()
            .await
            .map_err(|e| format!("Network error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status().as_u16()));
        }
        let val: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid GitHub API JSON: {e}"))?;
        val.as_array()
            .cloned()
            .ok_or_else(|| "Unexpected releases payload".to_owned())
    }

    pub async fn check(&self, settings: &Value, runtime: &Arc<AgentRuntime>) -> Value {
        let current = app_version(&self.repo_root);
        let channel = settings
            .pointer("/updates/channel")
            .and_then(Value::as_str)
            .unwrap_or("stable");
        logging::info(
            "updates",
            format!("checking updates current={current} channel={channel}"),
        );
        {
            let mut st = self.state.lock().await;
            st.phase = "checking".into();
            st.error.clear();
        }
        let _ = runtime.publish("updates:state", self.status().await).await;

        let list = match self.fetch_releases(settings).await {
            Ok(l) => l,
            Err(err) => {
                logging::warn("updates", format!("check failed: {err}"));
                {
                    let mut st = self.state.lock().await;
                    st.phase = "error".into();
                    st.error = err.clone();
                }
                let _ = runtime.publish("updates:state", self.status().await).await;
                return json!({"ok": false, "current": current, "error": err});
            }
        };

        let Some(latest) = pick_latest_release(&list, channel) else {
            {
                let mut st = self.state.lock().await;
                st.phase = "current".into();
                st.error.clear();
            }
            let _ = runtime.publish("updates:state", self.status().await).await;
            return json!({"ok": false, "current": current, "error": "no releases found"});
        };

        let latest_ver = latest["version"]
            .as_str()
            .unwrap_or("")
            .trim_start_matches(['v', 'V'])
            .to_owned();
        let available = compare_versions(&latest_ver, &current) == Ordering::Greater;
        let html_url = latest["htmlUrl"].as_str().unwrap_or("").to_owned();
        let body = latest["body"].as_str().unwrap_or("").to_owned();

        {
            let mut st = self.state.lock().await;
            st.phase = if available { "available" } else { "current" }.into();
            st.version = latest_ver.clone();
            st.html_url = html_url.clone();
            st.release_notes = body.clone();
            st.error.clear();
        }
        let persisted = json!({
            "updates": {
                "lastCheckedAt": now_ms(),
                "lastResult": {
                    "version": latest_ver,
                    "tagName": latest["tagName"],
                    "htmlUrl": html_url,
                    "body": body,
                    "publishedAt": latest["publishedAt"],
                    "prerelease": latest["prerelease"],
                    "updateAvailable": available
                }
            }
        });
        let _ = runtime.save_settings(&persisted).await;
        let status_now = self.status().await;
        let _ = runtime.publish("updates:state", status_now).await;
        logging::info(
            "updates",
            format!("check done current={current} latest={latest_ver} available={available}"),
        );
        json!({
            "ok": true,
            "current": current,
            "updateAvailable": available,
            "latest": {
                "version": latest_ver,
                "tagName": latest["tagName"],
                "htmlUrl": html_url,
                "body": body,
                "publishedAt": latest["publishedAt"],
                "prerelease": latest["prerelease"]
            }
        })
    }

    pub async fn start_download(
        self: &Arc<Self>,
        settings: &Value,
        runtime: &Arc<AgentRuntime>,
    ) -> Value {
        {
            let mut st = self.state.lock().await;
            if st.busy {
                return self.status().await;
            }
            st.busy = true;
            st.phase = "checking".into();
            st.error.clear();
            st.downloaded = 0;
            st.total = 0;
        }
        let _ = runtime.publish("updates:state", self.status().await).await;

        let mgr = Arc::clone(self);
        let settings_owned = settings.clone();
        let rt = Arc::clone(runtime);
        tokio::spawn(async move {
            let res = mgr.download_inner(&settings_owned, &rt).await;
            if let Err(err) = res {
                logging::error("updates", format!("download failed: {err}"));
                let mut st = mgr.state.lock().await;
                st.phase = "error".into();
                st.error = err;
                st.busy = false;
            } else {
                let mut st = mgr.state.lock().await;
                st.busy = false;
            }
            let _ = rt.publish("updates:state", mgr.status().await).await;
        });

        self.status().await
    }

    async fn download_inner(
        &self,
        settings: &Value,
        runtime: &Arc<AgentRuntime>,
    ) -> Result<(), String> {
        let current = app_version(&self.repo_root);
        let channel = settings
            .pointer("/updates/channel")
            .and_then(Value::as_str)
            .unwrap_or("stable");
        let list = self.fetch_releases(settings).await?;
        let latest = pick_latest_release(&list, channel)
            .ok_or_else(|| "No published release exists on the selected channel".to_owned())?;
        let latest_ver = latest["version"]
            .as_str()
            .unwrap_or("")
            .trim_start_matches(['v', 'V'])
            .to_owned();
        if compare_versions(&latest_ver, &current) != Ordering::Greater {
            let mut st = self.state.lock().await;
            st.phase = "current".into();
            st.version = latest_ver;
            return Ok(());
        }
        let assets = latest["assets"].as_array().cloned().unwrap_or_default();
        let asset = select_platform_asset(&assets)
            .ok_or_else(|| "No matching update package found for this platform/architecture".to_owned())?;
        let name = asset["name"]
            .as_str()
            .ok_or("Missing asset name")?
            .to_owned();
        let raw_url = asset["browser_download_url"]
            .as_str()
            .ok_or("Missing download URL")?
            .to_owned();
        let expected_sha = asset["digest"]
            .as_str()
            .and_then(|d| d.strip_prefix("sha256:"))
            .map(str::to_owned);
        let total = asset["size"].as_u64().unwrap_or(0);

        {
            let mut st = self.state.lock().await;
            st.phase = "downloading".into();
            st.version = latest_ver.clone();
            st.total = total;
            st.downloaded = 0;
        }
        let _ = runtime.publish("updates:state", self.status().await).await;

        let updates_dir = self.user_data.join("updates");
        fs::create_dir_all(&updates_dir).map_err(|e| e.to_string())?;
        let safe_name = Path::new(&name)
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Unsafe asset filename")?;
        let dest = updates_dir.join(safe_name);
        let part = dest.with_extension("part");

        let mirror_pref = settings
            .pointer("/resources/mirror")
            .and_then(Value::as_str)
            .unwrap_or("cn");
        let mut urls: Vec<String> = Vec::new();
        if mirror_pref != "official" {
            for prefix in CN_UPDATE_MIRRORS {
                urls.push(format!("{prefix}{raw_url}"));
            }
        }
        urls.push(raw_url.clone());

        let proxy = ProxyConfig::from_settings(settings);
        let client = build_http_client_with_proxy(600_000, &proxy)?;
        let mut ok = false;
        let mut last_err = String::new();
        for url in &urls {
            logging::info("updates", format!("downloading update from {url}"));
            let resp = match client.get(url).send().await {
                Ok(r) if r.status().is_success() => r,
                Ok(r) => {
                    last_err = format!("HTTP {}", r.status().as_u16());
                    continue;
                }
                Err(e) => {
                    last_err = e.to_string();
                    continue;
                }
            };
            let content_len = resp.content_length().unwrap_or(total);
            let mut file = fs::File::create(&part).map_err(|e| e.to_string())?;
            let mut stream = resp.bytes_stream();
            let mut got = 0u64;
            let mut stream_ok = true;
            let mut last_emit = tokio::time::Instant::now();
            while let Some(item) = stream.next().await {
                match item {
                    Ok(chunk) => {
                        if file.write_all(&chunk).is_err() {
                            stream_ok = false;
                            last_err = "Disk write failed".into();
                            break;
                        }
                        got += chunk.len() as u64;
                        {
                            let mut st = self.state.lock().await;
                            st.downloaded = got;
                            st.total = content_len;
                        }
                        if last_emit.elapsed() >= std::time::Duration::from_millis(500) {
                            last_emit = tokio::time::Instant::now();
                            let _ = runtime.publish("updates:state", self.status().await).await;
                        }
                    }
                    Err(e) => {
                        stream_ok = false;
                        last_err = e.to_string();
                        break;
                    }
                }
            }
            let _ = file.flush();
            drop(file);
            if !stream_ok {
                let _ = fs::remove_file(&part);
                continue;
            }
            if let Some(ref exp) = expected_sha {
                let actual = sha256_file(&part)?;
                if !ct_hex_eq(&actual, exp) {
                    let _ = fs::remove_file(&part);
                    last_err = format!("SHA-256 mismatch (expected {exp}, got {actual})");
                    logging::warn("updates", format!("checksum mismatch from {url}: {last_err}"));
                    continue;
                }
            }
            let _ = fs::remove_file(&dest);
            fs::rename(&part, &dest).map_err(|e| e.to_string())?;
            ok = true;
            break;
        }
        if !ok {
            return Err(format!("Failed downloading update: {last_err}"));
        }
        {
            let mut st = self.state.lock().await;
            st.phase = "ready".into();
            st.downloaded_file = Some(dest.clone());
        }
        logging::info("updates", format!("update ready at {}", dest.display()));
        Ok(())
    }

    pub async fn install(&self) -> Value {
        let file_opt = self.state.lock().await.downloaded_file.clone();
        let Some(file) = file_opt.filter(|p| p.is_file()) else {
            return json!({"ok": false, "error": "No downloaded update package ready to install"});
        };
        let is_exe = file
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("exe"));
        let res = if cfg!(windows) && is_exe {
            Command::new(&file)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
        } else {
            let target = file.parent().unwrap_or(&file);
            let prog = if cfg!(windows) {
                "explorer.exe"
            } else if cfg!(target_os = "macos") {
                "open"
            } else {
                "xdg-open"
            };
            Command::new(prog)
                .arg(target)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
        };
        match res {
            Ok(_) => {
                self.state.lock().await.phase = "installing".into();
                json!({"ok": true, "file": file})
            }
            Err(e) => json!({"ok": false, "error": e.to_string()}),
        }
    }

    pub async fn open_release_page(&self, settings: &Value) -> Value {
        let st_url = self.state.lock().await.html_url.clone();
        let url = if !st_url.is_empty() {
            st_url
        } else if let Some(u) = settings
            .pointer("/updates/lastResult/htmlUrl")
            .and_then(Value::as_str)
            .filter(|s| s.starts_with("https://"))
        {
            u.to_owned()
        } else {
            format!("https://github.com/{UPDATE_REPO}/releases")
        };
        #[cfg(windows)]
        let spawned = {
            use std::os::windows::process::CommandExt;
            Command::new("cmd.exe")
                .args(["/C", "start", "", &url])
                .creation_flags(0x08000000)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
        };
        #[cfg(not(windows))]
        let spawned = Command::new(if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        })
        .arg(&url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
        match spawned {
            Ok(_) => json!({"ok": true, "url": url}),
            Err(e) => json!({"ok": false, "error": e.to_string()}),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_matches_node_update_checker() {
        assert_eq!(compare_versions("1.10.0", "1.10.0-alpha.11"), Ordering::Greater);
        assert_eq!(compare_versions("1.10.0-alpha.12", "1.10.0-alpha.11"), Ordering::Greater);
        assert_eq!(compare_versions("1.10.0-alpha.2", "1.10.0-alpha.11"), Ordering::Less);
        assert_eq!(compare_versions("v2.0.0", "1.99.99"), Ordering::Greater);
        assert_eq!(compare_versions("1.10.0-beta.1", "1.10.0-alpha.99"), Ordering::Greater);
    }

    #[test]
    fn pick_latest_release_respects_channel_and_draft() {
        let releases = vec![
            json!({"tag_name": "v1.11.0", "draft": true, "prerelease": false}),
            json!({"tag_name": "v1.10.1-alpha.1", "draft": false, "prerelease": true}),
            json!({"tag_name": "v1.10.0", "draft": false, "prerelease": false}),
        ];
        let stable = pick_latest_release(&releases, "stable").unwrap();
        assert_eq!(stable["version"], "v1.10.0");
        let all = pick_latest_release(&releases, "all").unwrap();
        assert_eq!(all["version"], "v1.10.1-alpha.1");
    }
}
