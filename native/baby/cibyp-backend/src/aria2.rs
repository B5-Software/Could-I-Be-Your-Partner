// SPDX-License-Identifier: GPL-3.0-or-later
//! Unified download engine for the Rust backend:
//!   1. Launches and manages real `aria2c` JSON-RPC when `aria2c[.exe]` is available.
//!   2. Transparently falls back to a built-in native async Rust HTTP downloader with the
//!      exact same `aria2:*` task schema (`gid`, `status`, `totalLength`, `completedLength`,
//!      `downloadSpeed`, `files`) when `aria2c` is not bundled (e.g. slim packages).
use cibyp_baby_core::llm::{build_http_client, build_http_client_with_proxy};
use cibyp_baby_core::proxy::ProxyConfig;
use cibyp_protocol::logging;
use futures::StreamExt;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{Mutex, watch};

struct NativeTask {
    gid: String,
    url: String,
    dest_path: PathBuf,
    status: String,
    total: u64,
    completed: u64,
    speed: u64,
    error: String,
    cancel_tx: Option<watch::Sender<bool>>,
}

impl NativeTask {
    fn to_aria2_json(&self) -> Value {
        json!({
            "gid": self.gid,
            "status": self.status,
            "totalLength": self.total.to_string(),
            "completedLength": self.completed.to_string(),
            "downloadSpeed": self.speed.to_string(),
            "errorMessage": self.error,
            "files": [{
                "path": self.dest_path.to_string_lossy(),
                "uris": [{ "uri": self.url, "status": "used" }]
            }]
        })
    }
}

struct Aria2Process {
    port: u16,
    secret: String,
    child: Child,
}

pub struct Aria2Manager {
    repo_root: PathBuf,
    downloads_dir: PathBuf,
    proc: Mutex<Option<Aria2Process>>,
    native_tasks: Arc<Mutex<HashMap<String, NativeTask>>>,
}

impl Aria2Manager {
    pub fn new(repo_root: PathBuf, downloads_dir: PathBuf) -> Arc<Self> {
        let _ = fs::create_dir_all(&downloads_dir);
        Arc::new(Self {
            repo_root,
            downloads_dir,
            proc: Mutex::new(None),
            native_tasks: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    fn find_aria2c(&self) -> Option<PathBuf> {
        let exe = if cfg!(windows) { "aria2c.exe" } else { "aria2c" };
        let label_os = match std::env::consts::OS {
            "windows" => "win",
            "macos" => "mac",
            other => other,
        };
        let raw_os = match std::env::consts::OS {
            "windows" => "win32",
            "macos" => "darwin",
            other => other,
        };
        let arch = match std::env::consts::ARCH {
            "x86_64" => "x64",
            "aarch64" => "arm64",
            other => other,
        };
        let mut cands = vec![
            self.repo_root
                .join("assets")
                .join("aria2")
                .join(format!("{label_os}-{arch}"))
                .join(exe),
            self.repo_root
                .join("assets")
                .join("aria2")
                .join(format!("{raw_os}-{arch}"))
                .join(exe),
        ];
        if let Ok(cur) = std::env::current_exe()
            && let Some(dir) = cur.parent()
        {
            cands.insert(0, dir.join("aria2").join(exe));
            cands.insert(1, dir.join("../Resources/aria2").join(exe));
            cands.insert(2, dir.join("../aria2").join(exe));
        }
        cands.into_iter().find(|p| p.is_file())
    }

    pub async fn start(&self) -> Value {
        let mut guard = self.proc.lock().await;
        if let Some(ref mut p) = *guard {
            if p.child.try_wait().ok().flatten().is_none() {
                return json!({"ok": true, "ready": true, "port": p.port, "engine": "aria2c"});
            }
            *guard = None;
        }
        let Some(bin) = self.find_aria2c() else {
            return json!({"ok": true, "ready": true, "port": 0, "engine": "rust-native"});
        };
        let Ok(listener) = TcpListener::bind("127.0.0.1:0") else {
            return json!({"ok": true, "ready": true, "port": 0, "engine": "rust-native"});
        };
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        drop(listener);
        let secret = uuid::Uuid::new_v4().simple().to_string();
        let mut cmd = Command::new(&bin);
        cmd.arg("--enable-rpc=true")
            .arg("--rpc-listen-all=false")
            .arg(format!("--rpc-listen-port={port}"))
            .arg(format!("--rpc-secret={secret}"))
            .arg(format!("--dir={}", self.downloads_dir.display()))
            .arg("--continue=true")
            .arg("--max-connection-per-server=8")
            .arg("--split=8")
            .arg("--min-split-size=1M")
            .arg("--auto-file-renaming=true")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        match cmd.spawn() {
            Ok(child) => {
                *guard = Some(Aria2Process { port, secret, child });
                drop(guard);
                for _ in 0..15 {
                    if self.rpc_call("aria2.getVersion", vec![]).await.is_ok() {
                        return json!({"ok": true, "ready": true, "port": port, "engine": "aria2c"});
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                }
                json!({"ok": true, "ready": true, "port": port, "engine": "aria2c"})
            }
            Err(_) => json!({"ok": true, "ready": true, "port": 0, "engine": "rust-native"}),
        }
    }

    pub async fn status(&self) -> Value {
        let mut guard = self.proc.lock().await;
        if let Some(ref mut p) = *guard {
            if p.child.try_wait().ok().flatten().is_none() {
                return json!({"ready": true, "port": p.port, "engine": "aria2c"});
            }
            *guard = None;
        }
        json!({"ready": true, "port": 0, "engine": "rust-native"})
    }

    async fn rpc_call(&self, method: &str, mut params: Vec<Value>) -> Result<Value, String> {
        let (port, secret) = {
            let mut guard = self.proc.lock().await;
            if let Some(p) = guard.as_mut()
                && p.child.try_wait().ok().flatten().is_none()
            {
                (p.port, p.secret.clone())
            } else {
                return Err("aria2c not running".into());
            }
        };
        params.insert(0, json!(format!("token:{secret}")));
        let client = build_http_client(10_000, None)?;
        let resp = client
            .post(format!("http://127.0.0.1:{port}/jsonrpc"))
            .json(&json!({
                "jsonrpc": "2.0",
                "id": "cibyp",
                "method": method,
                "params": params
            }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let val: Value = resp.json().await.map_err(|e| e.to_string())?;
        if let Some(err) = val.get("error") {
            return Err(err["message"].as_str().unwrap_or("aria2 RPC error").to_owned());
        }
        Ok(val["result"].clone())
    }

    pub async fn list_all(&self) -> Value {
        if let (Ok(active), Ok(waiting), Ok(stopped)) = (
            self.rpc_call("aria2.tellActive", vec![]).await,
            self.rpc_call("aria2.tellWaiting", vec![json!(0), json!(100)]).await,
            self.rpc_call("aria2.tellStopped", vec![json!(0), json!(100)]).await,
        ) {
            return json!({"active": active, "waiting": waiting, "stopped": stopped});
        }
        let tasks = self.native_tasks.lock().await;
        let mut active = Vec::new();
        let mut waiting = Vec::new();
        let mut stopped = Vec::new();
        for t in tasks.values() {
            let v = t.to_aria2_json();
            match t.status.as_str() {
                "active" => active.push(v),
                "waiting" | "paused" => waiting.push(v),
                _ => stopped.push(v),
            }
        }
        json!({"active": active, "waiting": waiting, "stopped": stopped})
    }

    pub async fn add_uri(&self, url: &str, opts: &Value, proxy: ProxyConfig) -> Value {
        let clean_url = url.trim();
        if !(clean_url.starts_with("http://") || clean_url.starts_with("https://")) {
            return json!({"ok": false, "error": "Only http:// and https:// URLs are supported"});
        }
        let mut rpc_opts = opts.clone();
        if let Some(obj) = rpc_opts.as_object_mut()
            && let Some(p_url) = proxy.effective_url()
        {
            obj.entry("all-proxy").or_insert_with(|| json!(p_url));
        }
        if let Ok(gid) = self
            .rpc_call("aria2.addUri", vec![json!([clean_url]), rpc_opts])
            .await
        {
            logging::info("aria2", format!("queued via aria2c gid={gid} url={clean_url}"));
            return json!({"ok": true, "gid": gid});
        }

        // Native Rust async download fallback
        let dir = opts
            .get("dir")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| self.downloads_dir.clone());
        let _ = fs::create_dir_all(&dir);
        let default_name = clean_url
            .split('?')
            .next()
            .unwrap_or(clean_url)
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("download.bin");
        let raw_name = opts
            .get("out")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(default_name);
        let safe_name = Path::new(raw_name)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("download.bin");
        let dest = dir.join(safe_name);
        let gid = uuid::Uuid::new_v4().simple().to_string()[..16].to_owned();
        let (tx, mut rx) = watch::channel(false);
        {
            let mut map = self.native_tasks.lock().await;
            map.insert(
                gid.clone(),
                NativeTask {
                    gid: gid.clone(),
                    url: clean_url.to_owned(),
                    dest_path: dest.clone(),
                    status: "active".into(),
                    total: 0,
                    completed: 0,
                    speed: 0,
                    error: String::new(),
                    cancel_tx: Some(tx),
                },
            );
        }

        let tasks = Arc::clone(&self.native_tasks);
        let gid_bg = gid.clone();
        let url_bg = clean_url.to_owned();
        tokio::spawn(async move {
            let res: Result<(), String> = async {
                let client = build_http_client_with_proxy(600_000, &proxy)?;
                let resp = client.get(&url_bg).send().await.map_err(|e| e.to_string())?;
                if !resp.status().is_success() {
                    return Err(format!("HTTP {}", resp.status().as_u16()));
                }
                let total = resp.content_length().unwrap_or(0);
                if let Some(t) = tasks.lock().await.get_mut(&gid_bg) {
                    t.total = total;
                }
                let part = dest.with_extension("part");
                let mut file = fs::File::create(&part).map_err(|e| e.to_string())?;
                let mut stream = resp.bytes_stream();
                let mut completed = 0u64;
                let started = Instant::now();
                loop {
                    let item = tokio::select! {
                        _ = rx.changed() => {
                            if *rx.borrow() {
                                let _ = fs::remove_file(&part);
                                return Err("Cancelled".into());
                            }
                            continue;
                        }
                        c = stream.next() => c,
                    };
                    let Some(item) = item else {
                        break;
                    };
                    let chunk = item.map_err(|e| e.to_string())?;
                    file.write_all(&chunk).map_err(|e| e.to_string())?;
                    completed += chunk.len() as u64;
                    let elapsed = started.elapsed().as_secs_f64().max(0.05);
                    if let Some(t) = tasks.lock().await.get_mut(&gid_bg) {
                        t.completed = completed;
                        t.speed = (completed as f64 / elapsed) as u64;
                    }
                }
                file.flush().map_err(|e| e.to_string())?;
                drop(file);
                fs::rename(&part, &dest).map_err(|e| e.to_string())?;
                Ok(())
            }
            .await;

            if let Some(t) = tasks.lock().await.get_mut(&gid_bg) {
                t.speed = 0;
                t.cancel_tx = None;
                match res {
                    Ok(()) => t.status = "complete".into(),
                    Err(e) if e == "Cancelled" => t.status = "removed".into(),
                    Err(e) => {
                        t.status = "error".into();
                        t.error = e;
                    }
                }
            }
        });

        json!({"ok": true, "gid": gid})
    }

    pub async fn pause(&self, gid: &str) -> Value {
        if let Ok(r) = self.rpc_call("aria2.pause", vec![json!(gid)]).await {
            return json!({"ok": true, "gid": r});
        }
        if let Some(t) = self.native_tasks.lock().await.get_mut(gid) {
            if let Some(tx) = t.cancel_tx.take() {
                let _ = tx.send(true);
            }
            t.status = "paused".into();
            return json!({"ok": true});
        }
        json!({"ok": false})
    }

    pub async fn unpause(&self, gid: &str) -> Value {
        if let Ok(r) = self.rpc_call("aria2.unpause", vec![json!(gid)]).await {
            return json!({"ok": true, "gid": r});
        }
        let restart = {
            self.native_tasks
                .lock()
                .await
                .get(gid)
                .map(|t| (t.url.clone(), t.dest_path.clone()))
        };
        if let Some((url, dest)) = restart {
            self.native_tasks.lock().await.remove(gid);
            let opts = json!({
                "dir": dest.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                "out": dest.file_name().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
            });
            return self.add_uri(&url, &opts, ProxyConfig::default()).await;
        }
        json!({"ok": false})
    }

    pub async fn cancel(&self, gid: &str) -> Value {
        if let Ok(r) = self.rpc_call("aria2.forceRemove", vec![json!(gid)]).await {
            return json!({"ok": true, "gid": r});
        }
        if let Some(t) = self.native_tasks.lock().await.get_mut(gid) {
            if let Some(tx) = t.cancel_tx.take() {
                let _ = tx.send(true);
            }
            t.status = "removed".into();
            return json!({"ok": true});
        }
        json!({"ok": false})
    }

    pub async fn remove_result(&self, gid: &str) -> Value {
        let _ = self
            .rpc_call("aria2.removeDownloadResult", vec![json!(gid)])
            .await;
        self.native_tasks.lock().await.remove(gid);
        json!({"ok": true})
    }
}

impl Drop for Aria2Manager {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.proc.try_lock()
            && let Some(mut p) = guard.take()
        {
            let _ = p.child.kill();
        }
    }
}
