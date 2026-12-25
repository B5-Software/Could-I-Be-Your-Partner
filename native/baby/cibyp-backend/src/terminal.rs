// SPDX-License-Identifier: GPL-3.0-or-later
//! Interactive persistent terminal sessions for the Rust backend.
//! Streams stdout/stderr via `terminal:data` & `terminal:exit` events with ring-buffer history.
use cibyp_baby_core::agent::AgentRuntime;
use cibyp_baby_core::proxy::ProxyConfig;
use cibyp_protocol::logging;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::Mutex;

const HISTORY_MAX_BYTES: usize = 128 * 1024;

struct TermSession {
    id: u64,
    cwd: String,
    shell_name: String,
    last_command: String,
    stdin: Option<ChildStdin>,
    child: Child,
    history: Arc<Mutex<String>>,
    end_offset: Arc<AtomicU64>,
}

pub struct TerminalManager {
    next_id: AtomicU64,
    sessions: Arc<Mutex<HashMap<u64, TermSession>>>,
}

impl TerminalManager {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            next_id: AtomicU64::new(1),
            sessions: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    fn resolve_shell() -> (String, Vec<&'static str>, String) {
        #[cfg(windows)]
        {
            if let Ok(path_var) = std::env::var("PATH") {
                for dir in std::env::split_paths(&path_var) {
                    if dir.join("pwsh.exe").is_file() {
                        return (
                            "pwsh.exe".into(),
                            vec!["-NoLogo", "-NoProfile", "-NoExit", "-Command", "-"],
                            "PowerShell 7".into(),
                        );
                    }
                }
            }
            (
                "powershell.exe".into(),
                vec!["-NoLogo", "-NoProfile", "-NoExit", "-Command", "-"],
                "PowerShell".into(),
            )
        }
        #[cfg(not(windows))]
        {
            let sh = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
            let name = std::path::Path::new(&sh)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("sh")
                .to_owned();
            (sh, vec!["-i"], name)
        }
    }

    pub async fn create(
        &self,
        cwd_raw: &str,
        runtime: &Arc<AgentRuntime>,
    ) -> Result<Value, String> {
        let cwd = if !cwd_raw.trim().is_empty() && PathBuf::from(cwd_raw.trim()).is_dir() {
            cwd_raw.trim().to_owned()
        } else {
            std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .to_string_lossy()
                .into_owned()
        };
        let (program, args, shell_name) = Self::resolve_shell();
        let settings = runtime.get_settings().await;
        let proxy = ProxyConfig::from_settings(&settings);
        let mut cmd = Command::new(&program);
        cmd.args(&args)
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (k, v) in proxy.env_overrides() {
            cmd.env(k, v);
        }
        logging::info("terminal", format!("spawning {shell_name} in {cwd}"));
        #[cfg(windows)]
        {
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd.spawn().map_err(|e| format!("Failed spawning shell: {e}"))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let history = Arc::new(Mutex::new(String::new()));
        let end_offset = Arc::new(AtomicU64::new(0));

        let spawn_reader = |mut reader: Box<dyn tokio::io::AsyncRead + Unpin + Send>,
                            hist: Arc<Mutex<String>>,
                            off: Arc<AtomicU64>,
                            rt: Arc<AgentRuntime>,
                            tid: u64| {
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                loop {
                    match reader.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                            let prev = off.fetch_add(chunk.len() as u64, Ordering::SeqCst);
                            {
                                let mut h = hist.lock().await;
                                h.push_str(&chunk);
                                if h.len() > HISTORY_MAX_BYTES {
                                    let cut = h.len() - HISTORY_MAX_BYTES;
                                    let safe = h.ceil_char_boundary(cut);
                                    h.drain(..safe);
                                }
                            }
                            rt.publish(
                                "terminal:data",
                                json!({
                                    "id": tid,
                                    "data": chunk,
                                    "offset": prev,
                                    "endOffset": prev + chunk.len() as u64
                                }),
                            )
                            .await;
                        }
                    }
                }
            });
        };

        if let Some(out) = stdout {
            spawn_reader(
                Box::new(out),
                Arc::clone(&history),
                Arc::clone(&end_offset),
                Arc::clone(runtime),
                id,
            );
        }
        if let Some(err) = stderr {
            spawn_reader(
                Box::new(err),
                Arc::clone(&history),
                Arc::clone(&end_offset),
                Arc::clone(runtime),
                id,
            );
        }

        let session = TermSession {
            id,
            cwd: cwd.clone(),
            shell_name: shell_name.clone(),
            last_command: format!("{shell_name} #{id}"),
            stdin,
            child,
            history,
            end_offset,
        };
        self.sessions.lock().await.insert(id, session);
        runtime
            .publish(
                "terminal:created",
                json!({"id": id, "cwd": cwd, "shellName": shell_name}),
            )
            .await;
        Ok(json!({"ok": true, "terminalId": id, "id": id, "cwd": cwd, "shellName": shell_name}))
    }

    pub async fn list(&self) -> Value {
        let mut map = self.sessions.lock().await;
        let mut dead = Vec::new();
        let mut items = Vec::new();
        for (id, s) in map.iter_mut() {
            if s.child.try_wait().ok().flatten().is_some() {
                dead.push(*id);
                continue;
            }
            items.push(json!({
                "id": s.id,
                "cwd": s.cwd,
                "shellName": s.shell_name,
                "lastCommand": s.last_command,
            }));
        }
        for id in dead {
            map.remove(&id);
        }
        items.sort_by_key(|v| v["id"].as_u64().unwrap_or(0));
        json!({"ok": true, "terminals": items})
    }

    pub async fn get_history(&self, id: u64) -> Value {
        let (hist, off) = {
            let map = self.sessions.lock().await;
            let Some(s) = map.get(&id) else {
                return json!({"ok": false, "error": "Terminal not found"});
            };
            (Arc::clone(&s.history), Arc::clone(&s.end_offset))
        };
        let text = hist.lock().await.clone();
        json!({"ok": true, "history": text, "endOffset": off.load(Ordering::SeqCst)})
    }

    pub async fn write(&self, id: u64, data: &str) -> Result<Value, String> {
        let mut map = self.sessions.lock().await;
        let s = map.get_mut(&id).ok_or("Terminal not found")?;
        if let Some(ref mut stdin) = s.stdin {
            let normalized = if cfg!(windows) && data.ends_with('\r') && !data.ends_with("\r\n") {
                format!("{}\r\n", data.trim_end_matches('\r'))
            } else {
                data.to_owned()
            };
            let trimmed = normalized.trim();
            if !trimmed.is_empty() && trimmed.len() <= 80 {
                s.last_command = trimmed.to_owned();
            }
            stdin
                .write_all(normalized.as_bytes())
                .await
                .map_err(|e| e.to_string())?;
            let _ = stdin.flush().await;
        }
        Ok(json!({"ok": true}))
    }

    pub async fn run(&self, id: u64, command: &str) -> Result<Value, String> {
        let line = if command.ends_with('\n') {
            command.to_owned()
        } else {
            format!("{command}\n")
        };
        self.write(id, &line).await?;
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        let h = self.get_history(id).await;
        Ok(json!({"ok": true, "output": h["history"]}))
    }

    pub async fn kill(&self, id: u64, runtime: &Arc<AgentRuntime>) -> Value {
        if let Some(mut s) = self.sessions.lock().await.remove(&id) {
            let _ = s.child.kill().await;
            runtime
                .publish("terminal:exit", json!({"id": id, "exitCode": 0}))
                .await;
            return json!({"ok": true});
        }
        json!({"ok": false})
    }
}
