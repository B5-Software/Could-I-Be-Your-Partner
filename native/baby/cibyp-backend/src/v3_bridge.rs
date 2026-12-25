// SPDX-License-Identifier: GPL-3.0-or-later
//! Native pure-Rust GUI V3 JSONL bridge (`cibyp-backend-rs --v3-bridge`).
//! Speaks the exact stdin/stdout JSONL frame contract of `src/gui-v3/bridge.cjs`
//! directly against the shared `cibyp-backend-rs --desktop-owner` HTTP+WS server,
//! eliminating `node.exe` completely when running on the Rust backend!
use crate::v3_settings;
use cibyp_baby_core::tools::confine_path;
use cibyp_protocol::capabilities::features_json;
use cibyp_protocol::client::BackendClient;
use cibyp_protocol::discovery::read_backend;
use serde_json::{Value, json};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tokio::io::{AsyncBufReadExt, BufReader};

fn emit(frame: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{frame}");
    let _ = out.flush();
}

async fn ensure_rust_owner(
    user_data: &Path,
    repo_root: &Path,
) -> Result<(BackendClient, u32), String> {
    if let Some((client, disc)) = BackendClient::from_discovery(user_data)
        && disc.engine == "rust"
        && client.snapshot(true).await.is_ok()
    {
        return Ok((client, disc.pid));
    }
    // If a Node -> Rust handoff is already in progress, wait briefly for the spawned owner
    // to finish --wait-pid and publish backend.json before spawning a fallback instance.
    let pending = user_data.join("data").join(".engine-switch-pending.json");
    if pending.exists() || read_backend(user_data).is_some_and(|d| d.engine != "rust") {
        let wait_deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(6);
        while tokio::time::Instant::now() < wait_deadline {
            if let Some((client, disc)) = BackendClient::from_discovery(user_data)
                && disc.engine == "rust"
                && client.snapshot(true).await.is_ok()
            {
                return Ok((client, disc.pid));
            }
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        }
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(exe);
    cmd.arg("--desktop-owner")
        .arg("--user-data")
        .arg(user_data)
        .arg("--root")
        .arg(repo_root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000 | 0x00000008);
    }
    cmd.spawn()
        .map_err(|e| format!("Failed to spawn Rust backend owner: {e}"))?;

    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
    while tokio::time::Instant::now() < deadline {
        if let Some((client, disc)) = BackendClient::from_discovery(user_data)
            && disc.engine == "rust"
            && client.snapshot(true).await.is_ok()
        {
            return Ok((client, disc.pid));
        }
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
    }
    Err("Timed out waiting for Rust backend owner".into())
}

fn text<'a>(data: &'a Value, key: &str) -> &'a str {
    data[key].as_str().unwrap_or_default()
}

fn stats_frame(view: &Value) -> Value {
    let ctx = &view["stats"]["context"];
    let mut stats = ctx["detail"].clone();
    if !stats.is_object() {
        stats = json!({});
    }
    for key in ["used", "max", "reserve", "exact"] {
        if !ctx[key].is_null() {
            stats[key] = ctx[key].clone();
        }
    }
    stats["id"] = view["key"].clone();
    stats["status"] = view["status"].clone();
    stats["workspace"] = view["workspace"].clone();
    stats
}

fn view_frame(view: &Value) -> Value {
    let msgs: Vec<Value> = view["messages"].as_array().into_iter().flatten()
        .filter(|m| m["role"] != "tool")
        .map(|m| {
            let content = m["content"].as_str().map(str::to_owned).unwrap_or_else(||
                m["content"].as_array().into_iter().flatten().filter_map(|part|part["text"].as_str()).collect::<Vec<_>>().join("\n"));
            json!({
                "id":text(m,"id"), "role":text(m,"role"), "text":content, "reasoning":text(m,"reasoning")
            })
        }).collect();
    let stats = stats_frame(view);
    let pending = &view["pendingInteraction"];
    let prompt = pending.is_object().then(|| {
        json!({
            "id":pending["id"],"kind":pending["kind"],"detail":pending.to_string()
        })
    });
    json!({
        "type":"view","key":view["key"],"mode":view["mode"],"title":view["title"],
        "busy":view["busy"],"temp":view["temporary"],"workspace":view["workspace"],
        "model":view["model"],"effort":view["reasoningEffort"],
        "approvalDefault":view["approvalDefault"],"approvalOverride":view["approvalOverride"],
        "contextUsed":stats["used"].as_u64().unwrap_or_default().saturating_add(stats["reserve"].as_u64().unwrap_or_default()),
        "contextMax":stats["max"].as_u64().unwrap_or_default(),"stats":stats,
        "messages":msgs,"prompt":prompt,"online":true
    })
}

fn open_directory(path: &Path) -> Result<(), String> {
    if !path.is_absolute() || !path.is_dir() {
        return Err("Workspace directory is unavailable".into());
    }
    let program = if cfg!(windows) {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(program)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn code_tree(view: &Value, path: &str, reset: bool) -> Result<(), String> {
    let workspace = Path::new(text(view, "workspace"));
    let dir = confine_path(workspace, path, false)?;
    let mut entries = Vec::new();
    if dir.exists() || dir != workspace {
        for entry in std::fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .flatten()
        {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            entries.push(json!({"name":entry.file_name().to_string_lossy(),"path":entry.path(),"isDir":kind.is_dir()}));
        }
        entries.sort_by_cached_key(|row| (row["isDir"] != true, text(row, "name").to_lowercase()));
    }
    emit(
        json!({"type":"code_tree","key":view["key"],"root":dir,"resetRoot":reset,"entries":entries}),
    );
    Ok(())
}

struct Bridge {
    client: BackendClient,
    user_data: PathBuf,
    key: String,
    mode: String,
    settings: Value,
    catalog: Value,
    history: Vec<Value>,
    code_root: String,
}

impl Bridge {
    async fn load_settings(&mut self) -> Result<(), String> {
        let settings = self.client.rpc("getSettings", vec![]).await?;
        if !settings.is_object() {
            return Err("Invalid settings from backend".into());
        }
        self.settings = settings;
        let s = &self.settings;
        emit(json!({"type":"ui_locale","language":text(s,"language")}));
        emit(
            json!({"type":"ime_config","config":s.get("ime").cloned().unwrap_or_else(||json!({"enabled":false,"mode":"zh","schema":"quanpin"})),
                    "userDbPath":self.user_data.join("data/v3-ime-userdb.json")}),
        );
        emit(v3_settings::settings_frame(
            &self.catalog,
            s,
            &self.user_data,
        ));
        emit(v3_settings::section_frame("llm", s));
        Ok(())
    }

    async fn models(&self) -> Result<(), String> {
        let mut state = self
            .client
            .rpc("getSessionModels", vec![json!(self.key)])
            .await?;
        let entries = state["entries"]
            .as_array()
            .ok_or("Invalid session model list")?;
        let items: Vec<_> = entries
            .iter()
            .map(|e| json!({"id":e["id"],"title":e["label"]}))
            .collect();
        let mut models = v3_settings::appearance(&self.settings, &self.user_data);
        models["type"] = json!("models");
        models["key"] = json!(self.key);
        models["model"] = state["model"].clone();
        models["items"] = Value::Array(items);
        emit(models);
        state["type"] = json!("session_models");
        state["key"] = json!(self.key);
        emit(state);
        Ok(())
    }

    async fn sidebar(&mut self, reload: bool) -> Result<(), String> {
        let sessions = self.client.rpc("listSessions", vec![]).await?;
        if reload {
            let rows = self
                .client
                .rpc("listHistory", vec![json!(self.mode)])
                .await?;
            self.history = serde_json::from_value(rows).map_err(|e| e.to_string())?;
        }
        let mut opened = std::collections::HashSet::new();
        let mut items = Vec::new();
        for s in sessions
            .as_array()
            .into_iter()
            .flatten()
            .rev()
            .filter(|s| s["mode"] == self.mode)
        {
            opened.insert(text(s, "historyId"));
            items.push(json!({"id":s["key"],"title":s["title"],"live":true,"busy":s["busy"],"temp":s["temporary"]}));
        }
        for row in &self.history {
            if !opened.contains(text(row, "id")) {
                items.push(json!({"id":row["id"],"title":row["title"],"live":false}));
            }
        }
        emit(json!({"type":"sidebar","mode":self.mode,"items":items}));
        Ok(())
    }

    async fn view(&self, key: &str) -> Result<Value, String> {
        let view = self.client.rpc("getView", vec![json!(key)]).await?;
        if key.is_empty() || view["key"] != key {
            return Err("Session not found".into());
        }
        Ok(view)
    }

    fn show_view(&mut self, view: &Value) {
        emit(view_frame(view));
        if view["mode"] != "code" {
            self.code_root.clear();
        } else if text(view, "workspace") != self.code_root {
            self.code_root = text(view, "workspace").to_owned();
            if let Err(error) = code_tree(view, "", true) {
                emit(
                    json!({"type":"code_tree","key":self.key,"root":self.code_root,"resetRoot":true,"entries":[],"error":error}),
                );
            }
        }
    }

    async fn activate(&mut self, msg: &Value) -> Result<(), String> {
        let mode = match text(msg, "mode") {
            "code" | "babe" | "chat" => text(msg, "mode"),
            _ => &self.mode,
        };
        let id = text(msg, "id");
        let op = text(msg, "op");
        let mut key = String::new();
        if op == "open" && msg["live"] == true {
            key = id.to_owned();
        } else if op != "new" {
            let sessions = self.client.rpc("listSessions", vec![]).await?;
            if let Some(existing) = sessions.as_array().into_iter().flatten().rev().find(|s| {
                s["mode"] == mode
                    && (id.is_empty() || s["historyId"] == id)
                    && (mode != "code"
                        || text(msg, "workspace").is_empty()
                        || s["workspace"] == msg["workspace"])
            }) {
                key = text(existing, "key").to_owned();
            }
        }
        let view = if !key.is_empty() {
            self.view(&key).await?
        } else if !id.is_empty() {
            let session = self
                .client
                .rpc("openHistory", vec![json!(mode), json!(id)])
                .await?;
            self.view(text(&session, "key")).await?
        } else {
            let opts = json!({"key":text(msg,"initialKey"),"mode":mode,"temporary":msg["temp"] == true,"workspacePath":text(msg,"workspace")});
            self.client.rpc("initialize", vec![opts]).await?
        };
        if text(&view, "key").is_empty() || view["stats"]["context"]["max"].as_u64().is_none() {
            return Err("Invalid initialized session from Rust backend".into());
        }
        let reload = self.key.is_empty() || self.mode != view["mode"];
        self.key = text(&view, "key").to_owned();
        self.mode = text(&view, "mode").to_owned();
        self.show_view(&view);
        self.models().await?;
        self.sidebar(reload).await
    }

    async fn refresh(&mut self) -> Result<(), String> {
        self.load_settings().await?;
        emit(view_frame(&self.view(&self.key).await?));
        self.models().await
    }

    async fn event(&mut self, frame: &Value) -> Result<(), String> {
        let p = &frame["payload"];
        match text(frame, "channel") {
            "settings:changed" => self.refresh().await?,
            "backend:switching" => emit(
                json!({"type":"note","text":format!("Switching to {} backend...",text(p,"to"))}),
            ),
            "agent:session-event" => {
                let kind = text(p, "type");
                if p["key"] == self.key {
                    match kind {
                        "stream" => emit(json!({"type":"delta","key":self.key,"text":p["chunk"]})),
                        "reasoning" => {
                            emit(json!({"type":"delta","key":self.key,"reasoning":p["chunk"]}))
                        }
                        "error" => emit(json!({"type":"error","key":self.key,"text":p["error"]})),
                        "session-closed" => {
                            self.key.clear();
                            return self.activate(&json!({"op":"switch_mode"})).await;
                        }
                        "message" | "status" | "stream-end" | "interaction" | "view-changed" => {
                            let view = self.view(&self.key).await?;
                            self.show_view(&view);
                            if kind == "view-changed" {
                                self.models().await?;
                            }
                        }
                        _ => {}
                    }
                }
                if kind == "session-closed"
                    || kind == "status"
                    || (kind == "session-created" && p["key"] != self.key)
                {
                    self.sidebar(kind == "session-closed").await?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    async fn command(&mut self, msg: &Value) -> Result<(), String> {
        let op = text(msg, "op");
        let key = json!(self.key);
        if !text(msg, "key").is_empty() && msg["key"] != key {
            return Err("Session changed".into());
        }
        match op {
            "open" | "new" | "switch_mode" | "history_open" => self.activate(msg).await?,
            "set_workspace" => {
                let result = self
                    .client
                    .rpc(
                        "setWorkspace",
                        vec![key, msg["path"].clone(), json!({"local":true})],
                    )
                    .await?;
                if result["ok"] != true {
                    return Err(text(&result, "error").to_owned());
                }
                self.sidebar(true).await?;
            }
            "open_workspace" => {
                let view = self.view(&self.key).await?;
                let path = text(msg, "path");
                if path.is_empty() || path == text(&view, "workspace") {
                    let result = self.client.rpc("prepareWorkspace", vec![key]).await?;
                    if result["ok"] != true {
                        return Err(text(&result, "error").to_owned());
                    }
                    open_directory(Path::new(text(&result, "hostPath")))?;
                } else {
                    // History rows can refer to a different, already existing project.
                    open_directory(Path::new(path))?;
                }
            }
            "code_tree" if self.mode == "code" => {
                code_tree(
                    &self.view(&self.key).await?,
                    text(msg, "path"),
                    msg["resetRoot"] == true,
                )?;
            }
            "close_session" => {
                self.client.rpc("close", vec![msg["id"].clone()]).await?;
            }
            "session_models" => self.models().await?,
            "session_stats" => {
                let id = text(msg, "id");
                let view = self.view(id).await?;
                emit(json!({"type":"session_stats","key":id,"stats":stats_frame(&view)}));
            }
            "model" => {
                self.client
                    .rpc("selectSessionModel", vec![key, msg["id"].clone()])
                    .await?;
            }
            "send" => {
                self.client
                    .rpc("sendMessage", vec![key.clone(), msg["text"].clone()])
                    .await?;
                emit(json!({"type":"accepted","key":key}));
            }
            "stop" => {
                self.client.rpc("stop", vec![key]).await?;
            }
            "answer" => {
                let result = self
                    .client
                    .rpc(
                        "respond",
                        vec![key, json!(msg["allow"] == true), msg["id"].clone()],
                    )
                    .await?;
                if result["ok"] == false {
                    return Err(text(&result, "error").to_owned());
                }
                emit(view_frame(&self.view(&self.key).await?));
            }
            "backend_switch" | "settings_set"
                if op == "backend_switch" || msg["path"] == "runtime.backendEngine" =>
            {
                let target = if op == "backend_switch" {
                    text(msg, "engine")
                } else {
                    text(msg, "value")
                };
                let res = self
                    .client
                    .switch_engine(target, msg["force"] == true)
                    .await?;
                if res["ok"] == false {
                    return Err(text(&res, "error").to_owned());
                }
            }
            "settings_load" => self.refresh().await?,
            "settings_section" => emit(v3_settings::section_frame(
                text(msg, "category"),
                &self.settings,
            )),
            "settings_set" | "settings_section_action" => {
                let (path, value) = if op == "settings_set" {
                    (text(msg, "path"), msg["value"].clone())
                } else if msg["category"] == "llm" && msg["action"] == "model-default" {
                    ("llm.activeEntryId", msg["target"].clone())
                } else {
                    return Err("Unsupported settings action".into());
                };
                let current = self.client.rpc("getSettings", vec![]).await?;
                let patch = v3_settings::setting_patch(&current, path, value)?;
                self.client.rpc("saveSettings", vec![patch]).await?;
                if msg["editor"] == true {
                    emit(json!({"type":"record_saved","id":path}));
                }
            }
            "history_load" => {
                let mode = msg["mode"].as_str().unwrap_or(&self.mode);
                let rows = self.client.rpc("listHistory", vec![json!(mode)]).await?;
                let query = text(msg, "query").to_lowercase();
                let items:Vec<_> = rows.as_array().into_iter().flatten()
                    .filter(|row|text(row,"title").to_lowercase().contains(&query))
                    .map(|row| json!({
                        "id":row["id"],"title":row["title"],"count":row["messageCount"],
                        "updatedAt":row["updatedAt"].to_string(),"workspace":row["workspace"],"topics":row["topics"]
                    })).collect();
                emit(
                    json!({"type":"history_data","mode":mode,"total":items.len(),"items":items,"hasMore":false}),
                );
            }
            "todo_load" => {
                let items = self.client.rpc("getTodos", vec![]).await?;
                emit(json!({"type":"todo_data","items":items}));
            }
            "memory_load" => {
                let items = self
                    .client
                    .rpc(
                        "ipc:invoke",
                        vec![json!("memory:search"), msg["query"].clone()],
                    )
                    .await?;
                emit(json!({"type":"memory_data","items":items}));
            }
            "skills_load" => {
                let items = self
                    .client
                    .rpc("ipc:invoke", vec![json!("skills:list")])
                    .await?;
                emit(json!({"type":"skills_data","items":items}));
            }
            _ => {}
        }
        Ok(())
    }
}

pub async fn run_v3_bridge(user_data: PathBuf, repo_root: PathBuf) {
    if let Err(error) = run(user_data, repo_root).await {
        emit(json!({"type":"error","text":error}));
    }
}

async fn run(user_data: PathBuf, repo_root: PathBuf) -> Result<(), String> {
    let (client, owner_pid) = ensure_rust_owner(&user_data, &repo_root).await?;
    let mut bridge = Bridge {
        client,
        user_data,
        mode: "chat".into(),
        key: std::env::var("CIBYP_V3_SESSION").unwrap_or_default(),
        settings: Value::Null,
        catalog: Value::Null,
        history: vec![],
        code_root: String::new(),
    };
    let mut stdin_lines = BufReader::new(tokio::io::stdin()).lines();
    let mut pid = owner_pid;
    loop {
        let snap = bridge.client.snapshot(true).await?;
        let seq = snap["sequence"].as_u64().unwrap_or(0);
        let mut events = bridge.client.subscribe_events(seq).await?;
        bridge.catalog = bridge.client.rpc("settings:catalog", vec![]).await?;
        bridge.load_settings().await?;
        emit(json!({"type":"connection","online":true,"shared":true,"ownerPid":pid}));
        emit(
            json!({"type":"backend_capabilities","engine":"rust","availableEngines":snap["availableEngines"],
                    "features":snap.get("features").cloned().unwrap_or_else(||features_json("rust"))}),
        );
        emit(json!({"type":"splash_boot","ready":true,"vmMode":false}));
        let requested = std::mem::take(&mut bridge.key);
        if !requested.is_empty() {
            let s = bridge
                .client
                .rpc("getSession", vec![json!(requested)])
                .await?;
            if s.is_null() {
                bridge
                    .activate(&json!({"op":"new","initialKey":requested}))
                    .await?;
            } else {
                bridge
                    .activate(&json!({"op":"open","live":true,"id":requested}))
                    .await?;
            }
        } else {
            bridge.activate(&json!({"op":"switch_mode"})).await?;
        }
        loop {
            tokio::select! {
                ev = events.recv() => {
                    let Some(frame) = ev else {break};
                    if let Err(error) = bridge.event(&frame).await {
                        emit(json!({"type":"error","text":error}));
                    }
                }
                line = stdin_lines.next_line() => {
                    let Some(raw) = line.map_err(|e|e.to_string())? else {return Ok(())};
                    let Ok(msg) = serde_json::from_str::<Value>(&raw) else {continue};
                    let op = text(&msg,"op");
                    if op == "quit" {
                        if msg["force"] == true || msg["shutdownOwner"] == true {
                            let _ = bridge.client.rpc("backend:shutdown",vec![]).await;
                        }
                        return Ok(());
                    }
                    if let Err(error) = bridge.command(&msg).await {
                        if op == "send" {
                            emit(json!({"type":"rejected","key":msg.get("key").unwrap_or(&json!(bridge.key)),
                                "text":text(&msg,"text"),"file":text(&msg,"file"),"files":msg["files"]}));
                        }
                        if op == "settings_section_action" {
                            emit(json!({"type":"settings_section_data","category":msg["category"],"error":error,"items":[]}));
                        }
                        let kind = if matches!(op,"history_open"|"switch_mode") {"mode_error"} else {"error"};
                        emit(json!({"type":kind,"key":bridge.key,"text":error}));
                    }
                }
            }
        }
        // Re-establish the subscription and session together after an owner restart.
        emit(json!({"type":"connection","online":false}));
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            if let Some((client, disc)) = BackendClient::from_discovery(&bridge.user_data)
                && client.snapshot(true).await.is_ok()
            {
                if disc.engine == "node" {
                    emit(json!({"type":"backend_switch_reconnect","engine":"node"}));
                    return Ok(());
                }
                bridge.client = client;
                pid = disc.pid;
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                return Err("Backend reconnect timed out".into());
            }
        }
    }
}
