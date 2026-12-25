// SPDX-License-Identifier: GPL-3.0-or-later
//! Unified pure-Rust CIBYP Backend (`cibyp-backend-rs`):
//! - `--probe`         : Fast health/version probe for engine switching
//! - `--desktop-owner` : Desktop lightweight backend (backend.json + /api/rpc + /api/events + optional WebUI)
//! - `--mini`          : Pure-Rust CIBYP-Mini headless daemon (mini.json + endpoint.json + Remote v2 + Micro devices)
mod aria2;
mod avatars;
mod remote_v2;
mod runtime_resources;
mod switcher;
mod terminal;
mod updater;
mod v3_bridge;
mod v3_settings;

use bytes::Bytes;
use cibyp_baby_core::agent::AgentRuntime;
use cibyp_baby_core::budget::{
    budget_get_status, budget_summary_text, check_budget_exceeded, is_pricing_stale,
    pricing_cache_status, refresh_models_dev_pricing, reset_daily_usage_patch,
    resolve_model_pricing, usage_get_range,
};
use cibyp_baby_core::proxy::ProxyConfig;
use cibyp_baby_core::tools::tool_catalog_items;
use cibyp_protocol::capabilities::{
    CAPABILITIES_VERSION, capability_unavailable_error, feature_for_channel, feature_for_rpc,
    features_json,
};
use cibyp_protocol::discovery::{
    SwitchSessionToken, clear_switch_pending, consume_switch_session, now_ms, publish_backend,
    wait_for_pid_exit,
};
use cibyp_protocol::disk::{
    DataPaths, add_knowledge, add_memory, atomic_write_json, clear_auto_memories,
    default_babe_relationship, delete_knowledge, delete_memory, delete_skill, edit_auto_memory,
    load_auto_memories, load_babe_relationship, load_bundled_skills, load_knowledge, load_memories,
    load_skills, load_todo_state, load_todos, mutate_todos, read_json_or, remove_auto_memory,
    save_babe_relationship, save_skill, update_knowledge, update_memory,
};
use cibyp_protocol::logging::{self, LogLevel};
use cibyp_protocol::instance_lock::{LockAcquireResult, acquire_instance_lock};
use cibyp_protocol::ws::{WsMessage, read_ws_frame, write_ws_frame, write_ws_text, ws_accept_key};
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use rand::RngCore;
use remote_v2::RemoteV2State;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use subtle::ConstantTimeEq;
use switcher::{SwitchContext, ensure_node_installed_and_switch, perform_rust_to_node_switch};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, watch};

struct CliArgs {
    probe: bool,
    verify_integrity: bool,
    expected_root: Option<String>,
    verify_node: Option<PathBuf>,
    mini: bool,
    v3_bridge: bool,
    user_data: PathBuf,
    repo_root: PathBuf,
    wait_pid: u32,
    host: String,
    port: u16,
    token: String,
    web: bool,
    open_browser: bool,
    web_host: String,
    web_port: u16,
}

fn parse_args() -> CliArgs {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut probe = false;
    let mut verify_integrity = false;
    let mut expected_root = None;
    let mut verify_node = None;
    let mut mini = false;
    let mut v3_bridge = false;
    let mut user_data = cibyp_protocol::disk::default_user_data_dir();
    let mut repo_root = default_repo_root();
    let mut wait_pid = 0u32;
    let mut host = "127.0.0.1".to_owned();
    let mut port = 0u16;
    let mut token = String::new();
    let mut web = false;
    let mut open_browser = false;
    let mut web_host = "127.0.0.1".to_owned();
    let mut web_port = 3456u16;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--probe" => probe = true,
            "--verify-integrity" => verify_integrity = true,
            "--expected-root" if i + 1 < args.len() => {
                i += 1;
                expected_root = Some(args[i].clone());
            }
            "--verify-node" if i + 1 < args.len() => {
                i += 1;
                verify_node = Some(PathBuf::from(&args[i]));
            }
            "--mini" => mini = true,
            "--v3-bridge" => v3_bridge = true,
            "--desktop-owner" => mini = false,
            "--web" => web = true,
            "--open-browser" => {
                web = true;
                open_browser = true;
            }
            "--user-data" | "--data-dir" if i + 1 < args.len() => {
                i += 1;
                user_data = PathBuf::from(&args[i]);
            }
            "--root" if i + 1 < args.len() => {
                i += 1;
                repo_root = PathBuf::from(&args[i]);
            }
            "--wait-pid" if i + 1 < args.len() => {
                i += 1;
                wait_pid = args[i].parse().unwrap_or(0);
            }
            "--host" if i + 1 < args.len() => {
                i += 1;
                host = args[i].clone();
            }
            "--port" if i + 1 < args.len() => {
                i += 1;
                port = args[i].parse().unwrap_or(0);
            }
            "--token" if i + 1 < args.len() => {
                i += 1;
                token = args[i].clone();
            }
            "--web-host" if i + 1 < args.len() => {
                i += 1;
                web_host = args[i].clone();
            }
            "--web-port" if i + 1 < args.len() => {
                i += 1;
                web_port = args[i].parse().unwrap_or(3456);
            }
            _ => {}
        }
        i += 1;
    }
    CliArgs {
        probe,
        verify_integrity,
        expected_root,
        verify_node,
        mini,
        v3_bridge,
        user_data,
        repo_root,
        wait_pid,
        host,
        port,
        token,
        web,
        open_browser,
        web_host,
        web_port,
    }
}

fn default_repo_root() -> PathBuf {
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for rel in [
            "app",
            "../Resources/app",
            "../app.asar.unpacked",
            "../..",
            "../../..",
        ] {
            let cand = dir.join(rel);
            if cand.join("integrity-manifest.json").is_file()
                || cand.join("src").join("renderer").exists()
                || cand.join("package.json").is_file()
            {
                return cand.canonicalize().unwrap_or(cand);
            }
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn open_url_in_os_browser(url: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("cmd.exe")
            .args(["/C", "start", "", url])
            .creation_flags(0x08000000)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .arg(url)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open")
            .arg(url)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
}

struct ServerState {
    runtime: Arc<AgentRuntime>,
    remote: Arc<RemoteV2State>,
    aria2: Arc<aria2::Aria2Manager>,
    terminals: Arc<terminal::TerminalManager>,
    updater: Arc<updater::UpdateManager>,
    token: String,
    web_sessions: Mutex<HashMap<String, u64>>,
    web_password: Option<String>,
    switch_ctx: Mutex<SwitchContext>,
    shutdown_tx: watch::Sender<Option<i32>>,
    serve_ui: bool,
    repo_root: PathBuf,
}

impl ServerState {
    async fn is_authorized(&self, req: &Request<Incoming>) -> bool {
        let cand = extract_credential(req);
        if cand.is_empty() || cand.len() > 1024 {
            return false;
        }
        if !self.token.is_empty()
            && cand.len() == self.token.len()
            && cand.as_bytes().ct_eq(self.token.as_bytes()).into()
        {
            return true;
        }
        let now = now_ms();
        let sessions = self.web_sessions.lock().await;
        sessions.get(&cand).is_some_and(|&exp| exp > now)
    }

    async fn export_web_sessions(&self) -> Vec<SwitchSessionToken> {
        let now = now_ms();
        self.web_sessions
            .lock()
            .await
            .iter()
            .filter(|(_, exp)| **exp > now)
            .map(|(tok, exp)| SwitchSessionToken {
                token: tok.clone(),
                expires: *exp,
                scopes: None,
            })
            .collect()
    }
}

fn extract_credential(req: &Request<Incoming>) -> String {
    if let Some(auth) = req.headers().get("authorization").and_then(|v| v.to_str().ok())
        && let Some(tok) = auth.strip_prefix("Bearer ")
    {
        return tok.trim().to_owned();
    }
    if let Some(cookie) = req.headers().get("cookie").and_then(|v| v.to_str().ok()) {
        for part in cookie.split(';') {
            let trimmed = part.trim();
            if let Some(val) = trimmed.strip_prefix("cibyp_session=") {
                return val.to_owned();
            }
        }
    }
    String::new()
}

fn json_resp(status: StatusCode, body: Value) -> Response<Full<Bytes>> {
    let bytes = serde_json::to_vec(&body).unwrap_or_else(|_| b"{}".to_vec());
    Response::builder()
        .status(status)
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Full::new(Bytes::from(bytes)))
        .unwrap()
}

async fn handle_http(
    state: Arc<ServerState>,
    req: Request<Incoming>,
) -> Result<Response<Full<Bytes>>, hyper::Error> {
    let method = req.method().clone();
    let path = req.uri().path().to_owned();
    let query = req.uri().query().unwrap_or("").to_owned();

    // WebSocket upgrade handling (/api/events, /remote/v2/events, /remote/v2/devices)
    if req
        .headers()
        .get("upgrade")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
    {
        return Ok(handle_ws_upgrade(state, req, &path, &query).await);
    }

    if method == Method::GET && path == "/api/health" {
        return Ok(json_resp(
            StatusCode::OK,
            json!({
                "ok": true,
                "service": "cibyp-backend",
                "protocol": 1,
                "engine": "rust",
                "version": updater::app_version(&state.repo_root),
                "features": features_json("rust")
            }),
        ));
    }

    if method == Method::POST && (path == "/api/login" || path == "/remote/v2/auth/login") {
        let bytes = req
            .into_body()
            .collect()
            .await
            .map(|c| c.to_bytes())
            .unwrap_or_default();
        let body: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
        let supplied = body.get("password").and_then(Value::as_str).unwrap_or("");
        let ok = if let Some(expected) = &state.web_password {
            !supplied.is_empty()
                && supplied.len() == expected.len()
                && supplied.as_bytes().ct_eq(expected.as_bytes()).into()
        } else {
            !supplied.is_empty()
                && supplied.len() == state.token.len()
                && supplied.as_bytes().ct_eq(state.token.as_bytes()).into()
        };
        if !ok {
            return Ok(json_resp(
                StatusCode::UNAUTHORIZED,
                json!({"ok": false, "error": "Invalid credentials"}),
            ));
        }
        let mut raw = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut raw);
        let sess_tok = hex::encode(raw);
        let exp = now_ms() + 86_400_000;
        state.web_sessions.lock().await.insert(sess_tok.clone(), exp);
        let mut resp = json_resp(StatusCode::OK, json!({"ok": true, "token": sess_tok}));
        resp.headers_mut().insert(
            "Set-Cookie",
            format!("cibyp_session={sess_tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400")
                .parse()
                .unwrap(),
        );
        return Ok(resp);
    }

    if method == Method::POST && path == "/api/rpc" {
        if !state.is_authorized(&req).await {
            return Ok(json_resp(
                StatusCode::UNAUTHORIZED,
                json!({"error": "Authentication required"}),
            ));
        }
        let bytes = req
            .into_body()
            .collect()
            .await
            .map(|c| c.to_bytes())
            .unwrap_or_default();
        let body: Value = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => {
                return Ok(json_resp(
                    StatusCode::BAD_REQUEST,
                    json!({"error": "Invalid JSON body"}),
                ));
            }
        };
        let rpc_method = body.get("method").and_then(Value::as_str).unwrap_or("");
        let args = body
            .get("args")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let reply = dispatch_rpc(&state, rpc_method, args).await;
        return Ok(json_resp(StatusCode::OK, reply));
    }

    if method == Method::POST && path == "/remote/v2/rpc" {
        if !state.is_authorized(&req).await {
            return Ok(json_resp(
                StatusCode::UNAUTHORIZED,
                json!({"error": "Authentication required"}),
            ));
        }
        let bytes = req
            .into_body()
            .collect()
            .await
            .map(|c| c.to_bytes())
            .unwrap_or_default();
        let body: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
        let st_switch = Arc::clone(&state);
        let sd_tx = state.shutdown_tx.clone();
        let on_stop = Arc::new(move || {
            let _ = sd_tx.send(Some(0));
        });
        let reply = state
            .remote
            .handle_rpc(
                &state.runtime,
                &body,
                move |eng, force| {
                    let st = Arc::clone(&st_switch);
                    async move {
                        let ctx = st.switch_ctx.lock().await.clone();
                        let sessions = st.export_web_sessions().await;
                        let tx = st.shutdown_tx.clone();
                        perform_rust_to_node_switch(
                            &ctx,
                            &st.runtime,
                            &eng,
                            force,
                            sessions,
                            Arc::new(move |code| {
                                let _ = tx.send(Some(code));
                            }),
                        )
                        .await
                    }
                },
                on_stop,
            )
            .await;
        return Ok(json_resp(StatusCode::OK, reply));
    }

    // Optional WebUI static file hosting
    if state.serve_ui && method == Method::GET {
        return Ok(serve_static_ui(&state, &req, &path).await);
    }

    Ok(json_resp(
        StatusCode::NOT_FOUND,
        json!({"error": "Not found"}),
    ))
}

async fn handle_ws_upgrade(
    state: Arc<ServerState>,
    req: Request<Incoming>,
    path: &str,
    query: &str,
) -> Response<Full<Bytes>> {
    let Some(ws_key) = req
        .headers()
        .get("sec-websocket-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
    else {
        return json_resp(StatusCode::BAD_REQUEST, json!({"error": "Missing Sec-WebSocket-Key"}));
    };

    if path == "/remote/v2/devices" {
        let tok = extract_credential(&req);
        let Some(dev) = state.remote.authenticate_device_token(&tok).await else {
            return json_resp(StatusCode::UNAUTHORIZED, json!({"error": "Invalid device token"}));
        };
        let accept = ws_accept_key(&ws_key);
        let remote = Arc::clone(&state.remote);
        let rt = Arc::clone(&state.runtime);
        tokio::spawn(async move {
            if let Ok(upgraded) = hyper::upgrade::on(req).await {
                let io = TokioIo::new(upgraded);
                remote.handle_device_ws(rt, dev, io).await;
            }
        });
        return Response::builder()
            .status(StatusCode::SWITCHING_PROTOCOLS)
            .header("Upgrade", "websocket")
            .header("Connection", "Upgrade")
            .header("Sec-WebSocket-Accept", accept)
            .body(Full::new(Bytes::new()))
            .unwrap();
    }

    if path != "/api/events" && path != "/remote/v2/events" {
        return json_resp(StatusCode::NOT_FOUND, json!({"error": "Unknown WS route"}));
    }

    let initially_authed = state.is_authorized(&req).await;
    let after: u64 = query
        .split('&')
        .find_map(|p| p.strip_prefix("after="))
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let accept = ws_accept_key(&ws_key);
    let st = Arc::clone(&state);

    tokio::spawn(async move {
        let Ok(upgraded) = hyper::upgrade::on(req).await else {
            return;
        };
        let io = TokioIo::new(upgraded);
        let (mut reader, mut writer) = tokio::io::split(io);
        let mut authed = initially_authed;

        if !authed {
            // Wait for first `{ type: "auth", token }` frame from BackendClient.
            if let Ok(Ok(Some(WsMessage::Text(txt)))) =
                tokio::time::timeout(std::time::Duration::from_secs(5), read_ws_frame(&mut reader))
                    .await
                && let Ok(val) = serde_json::from_str::<Value>(&txt)
                && val.get("type").and_then(Value::as_str) == Some("auth")
                && let Some(tok) = val.get("token").and_then(Value::as_str)
            {
                let matches_owner = !st.token.is_empty()
                    && tok.len() == st.token.len()
                    && bool::from(tok.as_bytes().ct_eq(st.token.as_bytes()));
                let matches_sess = st
                    .web_sessions
                    .lock()
                    .await
                    .get(tok)
                    .is_some_and(|&exp| exp > now_ms());
                authed = matches_owner || matches_sess;
            }
        }
        if !authed {
            let _ = cibyp_protocol::ws::write_ws_close(&mut writer, 1008, "Unauthorized", false).await;
            return;
        }

        let _ = write_ws_text(&mut writer, &json!({"type": "connected"}).to_string(), false).await;
        for ev in st.runtime.replay_after(after).await {
            let txt = json!({
                "sequence": ev.sequence,
                "channel": ev.channel,
                "payload": ev.payload
            })
            .to_string();
            if write_ws_text(&mut writer, &txt, false).await.is_err() {
                return;
            }
        }

        let mut rx = st.runtime.subscribe();
        loop {
            tokio::select! {
                ev = rx.recv() => {
                    match ev {
                        Ok(pkt) => {
                            let txt = json!({
                                "sequence": pkt.sequence,
                                "channel": pkt.channel,
                                "payload": pkt.payload
                            }).to_string();
                            if write_ws_text(&mut writer, &txt, false).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                            let _ = write_ws_text(&mut writer, &json!({"type": "reset"}).to_string(), false).await;
                            break;
                        }
                        Err(_) => break,
                    }
                }
                frame = read_ws_frame(&mut reader) => {
                    match frame {
                        Ok(Some(WsMessage::Ping(p))) => {
                            if write_ws_frame(&mut writer, 0xA, &p, false).await.is_err() {
                                break;
                            }
                        }
                        Ok(Some(WsMessage::Close(_, _))) | Ok(None) | Err(_) => break,
                        _ => {}
                    }
                }
            }
        }
    });

    Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header("Upgrade", "websocket")
        .header("Connection", "Upgrade")
        .header("Sec-WebSocket-Accept", accept)
        .body(Full::new(Bytes::new()))
        .unwrap()
}

async fn dispatch_rpc(state: &Arc<ServerState>, method: &str, args: Vec<Value>) -> Value {
    // Hard capability gate for Node-only top-level RPC methods
    if let Some(feat) = feature_for_rpc(method) {
        return json!({ "result": capability_unavailable_error(feat) });
    }

    match method {
        "snapshot" => {
            let meta_only = args
                .first()
                .and_then(|v| v.get("metadataOnly"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let sessions = if meta_only {
                Vec::new()
            } else {
                state.runtime.list_sessions().await
            };
            let mut views = serde_json::Map::new();
            for s in &sessions {
                if let Some(k) = s.get("key").and_then(Value::as_str)
                    && let Some(v) = state.runtime.get_view(k).await
                {
                    views.insert(k.to_owned(), v);
                }
            }
            json!({
                "result": {
                    "sessions": sessions,
                    "views": Value::Object(views),
                    "boot": { "ready": true },
                    "platform": std::env::consts::OS,
                    "pid": std::process::id(),
                    "trayManaged": false,
                    "sequence": state.runtime.current_sequence().await,
                    "backendEngine": "rust",
                    "availableEngines": { "node": true, "rust": true },
                    "features": features_json("rust")
                }
            })
        }
        "backend:capabilities" => json!({
            "result": {
                "backendEngine": "rust",
                "availableEngines": { "node": true, "rust": true },
                "features": features_json("rust")
            }
        }),
        "backend:metrics" => json!({ "result": sample_process_metrics() }),
        "backend:switchEngine" => {
            let target = args
                .first()
                .and_then(|v| v.get("engine").or_else(|| v.get("targetEngine")).or(Some(v)))
                .and_then(Value::as_str)
                .unwrap_or("");
            let force = args
                .first()
                .and_then(|v| v.get("force"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let ctx = state.switch_ctx.lock().await.clone();
            let sessions = state.export_web_sessions().await;
            let tx = state.shutdown_tx.clone();
            let res = perform_rust_to_node_switch(
                &ctx,
                &state.runtime,
                target,
                force,
                sessions,
                Arc::new(move |code| {
                    let _ = tx.send(Some(code));
                }),
            )
            .await;
            json!({ "result": res })
        }
        "backend:shutdown" => {
            let _ = state.runtime.publish("backend:shutting-down", json!({"reason": "shutdown"})).await;
            let tx = state.shutdown_tx.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                let _ = tx.send(Some(0));
            });
            json!({ "result": { "ok": true } })
        }
        "boot:state" => json!({ "result": { "ready": true } }),
        "getSettings" => json!({ "result": state.runtime.get_settings().await }),
        "saveSettings" => {
            let patch = args.first().cloned().unwrap_or_else(|| json!({}));
            match state.runtime.save_settings(&patch).await {
                Ok(s) => json!({ "result": s }),
                Err(e) => json!({ "error": e }),
            }
        }
        "getLanguage" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": s.get("language").cloned().unwrap_or_else(|| json!("zh-CN")) })
        }
        "setLanguage" => {
            let lang = args.first().and_then(Value::as_str).unwrap_or("zh-CN");
            match state.runtime.save_settings(&json!({ "language": lang })).await {
                Ok(_) => json!({ "result": { "ok": true, "language": lang } }),
                Err(e) => json!({ "error": e }),
            }
        }
        "createSession" => {
            let opts = args.first().cloned().unwrap_or_else(|| json!({}));
            match state.runtime.create_session(&opts).await {
                Ok(session) => json!({"result":session}),
                Err(error) => json!({"error":error}),
            }
        }
        "initialize" => {
            let opts = match args.first() {
                Some(Value::String(key)) => json!({"key": key}),
                Some(opts) => opts.clone(),
                None => json!({}),
            };
            // create_session is idempotent for an existing key, including a live session.
            let session = match state.runtime.create_session(&opts).await {
                Ok(session) => session,
                Err(error) => return json!({"error":error}),
            };
            if args.get(1).and_then(|v| v.get("includeView")) == Some(&Value::Bool(false)) {
                return json!({"result":{"ok":true}});
            }
            let key = session["key"].as_str().unwrap_or_default();
            json!({"result":state.runtime.get_view(key).await})
        }
        "prepareWorkspace" | "setWorkspace" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let path = args.get(1).and_then(Value::as_str).unwrap_or_default();
            let result = if method == "prepareWorkspace" && path.is_empty() {
                state.runtime.prepare_workspace(key).await
            } else {
                state.runtime.set_workspace(key, path).await
            };
            match result {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"result":{"ok":false,"error":error}}),
            }
        }
        "getStats" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            json!({"result":state.runtime.get_view(key).await.map(|mut view| view["stats"].take())})
        }
        "getSessionModels" | "selectSessionModel" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let result = if method == "getSessionModels" {
                state.runtime.session_models(key).await
            } else {
                let id = args.get(1).and_then(Value::as_str).unwrap_or_default();
                state.runtime.select_session_model(key, id).await
            };
            match result {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "setSessionReasoning" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let effort = args.get(1).and_then(Value::as_str).unwrap_or("");
            match state.runtime.set_session_reasoning(key, effort).await {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "setSessionApproval" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let policy = args.get(1).and_then(Value::as_str);
            match state.runtime.set_session_approval(key, policy).await {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "renameSessionTitle" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let title = args.get(1).and_then(Value::as_str).unwrap_or("");
            match state.runtime.rename_session_title(key, title).await {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "clearSession" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            match state.runtime.clear_session(key).await {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "compactSession" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let focus = args.get(1).and_then(Value::as_str).unwrap_or("");
            match state.runtime.compact_session_with_focus(key, focus).await {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "setMinimalMode" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let enabled = args.get(1).and_then(Value::as_bool).unwrap_or(false);
            match state.runtime.set_minimal_mode(key, enabled).await {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "undo" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            match state.runtime.undo_session(key).await {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "getMessageEditPlan" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let ids: Vec<String> = args
                .get(1)
                .and_then(|v| v.get("ids").or(Some(v)))
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
                .unwrap_or_default();
            let scope = args
                .get(1)
                .and_then(|v| v.get("scope"))
                .and_then(Value::as_str)
                .unwrap_or("both");
            match state.runtime.get_message_edit_plan(key, &ids, scope).await {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "editMessages" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let ids: Vec<String> = args
                .get(1)
                .and_then(|v| v.get("ids").or(Some(v)))
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
                .unwrap_or_default();
            let scope = args
                .get(1)
                .and_then(|v| v.get("scope"))
                .and_then(Value::as_str)
                .unwrap_or("both");
            match state.runtime.edit_messages(key, &ids, scope).await {
                Ok(value) => json!({"result":value}),
                Err(error) => json!({"error":error}),
            }
        }
        "agentAction" => {
            let key = args.first().and_then(Value::as_str).unwrap_or_default();
            let action = args
                .get(1)
                .and_then(|v| v.as_str().or_else(|| v.get("action").and_then(Value::as_str)))
                .unwrap_or("");
            match action {
                "loadFromHistory" => {
                    let conv = args
                        .get(2)
                        .and_then(|v| v.as_array().and_then(|a| a.first()).or(Some(v)))
                        .cloned()
                        .unwrap_or(Value::Null);
                    match state.runtime.load_session_from_history(key, &conv).await {
                        Ok(view) => json!({"result": {"ok": true, "result": {"ok": true}, "view": view}}),
                        Err(error) => json!({"error": error}),
                    }
                }
                "saveToHistory" => match state.runtime.persist_session_now(key).await {
                    Ok(view) => json!({"result": {"ok": true, "result": {"ok": true}, "view": view}}),
                    Err(error) => json!({"error": error}),
                },
                "clearContextOnly" => match state.runtime.clear_session_context(key).await {
                    Ok(view) => json!({"result": {"ok": true, "result": {"ok": true}, "view": view}}),
                    Err(error) => json!({"error": error}),
                },
                "compact" | "compactNow" => {
                    let focus = args
                        .get(2)
                        .and_then(|v| v.as_array()?.first()?.as_str().or_else(|| v.as_str()))
                        .unwrap_or("");
                    match state.runtime.compact_session_with_focus(key, focus).await {
                        Ok(value) => {
                            let view = state.runtime.get_view(key).await;
                            json!({"result": {"ok": value["ok"] != false, "result": value, "view": view}})
                        }
                        Err(error) => json!({"error": error}),
                    }
                }
                "proactiveSend" => {
                    let prompt = "Send a warm, natural proactive check-in message in character based on our relationship and memories.".to_owned();
                    match state.runtime.send_message(key, prompt).await {
                        Ok(value) => {
                            let view = state.runtime.get_view(key).await;
                            json!({"result": {"ok": true, "result": value, "view": view}})
                        }
                        Err(error) => json!({"error": error}),
                    }
                }
                _ => json!({"result": {"ok": true}}),
            }
        }
        "chat:appearance" => {
            let s = state.runtime.get_settings().await;
            json!({"result": avatars::chat_appearance(&s, &state.runtime.paths.user_data, &state.repo_root)})
        }
        "logs:request" => {
            let op = args.first().and_then(Value::as_str).unwrap_or("status");
            let payload = args.get(1).cloned().unwrap_or_else(|| json!({}));
            json!({"result": handle_logs_request(state, op, &payload).await})
        }
        "appdata:request" => {
            let op = args.first().and_then(Value::as_str).unwrap_or("inspect");
            let payload = args.get(1).cloned().unwrap_or_else(|| json!({}));
            json!({"result": handle_appdata_request(state, op, &payload).await})
        }
        "proxy:test" => {
            let url = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("url").and_then(Value::as_str)))
                .unwrap_or("");
            let s = state.runtime.get_settings().await;
            let cfg = ProxyConfig::from_settings(&s);
            json!({"result": cfg.test_connectivity(url).await})
        }
        "proxy:status" => {
            let s = state.runtime.get_settings().await;
            let cfg = ProxyConfig::from_settings(&s);
            let (h, https, bypass, src) = cfg.effective_summary();
            json!({
                "result": {
                    "ok": true,
                    "mode": cfg.mode,
                    "source": src,
                    "httpProxy": h.unwrap_or_default(),
                    "httpsProxy": https.unwrap_or_default(),
                    "bypass": bypass
                }
            })
        }
        "listSessions" => json!({ "result": state.runtime.list_sessions().await }),
        "getSession" | "getSessionDetails" => {
            let key = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": state.runtime.get_view(key).await.unwrap_or(Value::Null) })
        }
        "getView" => {
            let key = args.first().and_then(Value::as_str).unwrap_or("");
            let include_working = args
                .get(1)
                .and_then(|v| v.get("includeWorking"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            json!({ "result": state.runtime.get_view_with_options(key, include_working).await.unwrap_or(Value::Null) })
        }
        "sendMessage" | "submitMessage" | "inject" => {
            let key = args.first().and_then(Value::as_str).unwrap_or("");
            let text = args
                .get(1)
                .and_then(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .or_else(|| v.get("text").and_then(Value::as_str).map(str::to_owned))
                })
                .unwrap_or_default();
            let attachments = args
                .get(2)
                .and_then(Value::as_array)
                .cloned()
                .or_else(|| {
                    args.get(1)
                        .and_then(|v| v.get("attachments").and_then(Value::as_array).cloned())
                })
                .unwrap_or_default();
            match state
                .runtime
                .send_message_with_attachments(key, text, attachments)
                .await
            {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "error": e }),
            }
        }
        "stop" => {
            let key = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": { "ok": state.runtime.stop_session(key).await } })
        }
        "close" => {
            let key = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": { "ok": state.runtime.close_session(key).await } })
        }
        "respond" => {
            let key = args.first().and_then(Value::as_str).unwrap_or("");
            let approved = args
                .get(1)
                .and_then(|v| {
                    v.as_bool()
                        .or_else(|| v.get("approved").and_then(Value::as_bool))
                        .or_else(|| v.get("allow").and_then(Value::as_bool))
                })
                .unwrap_or(false);
            let interaction_id = args.get(2).and_then(Value::as_str);
            match state.runtime.respond_interaction(key, approved, interaction_id).await {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "error": e }),
            }
        }
        "listHistory" => {
            let mode = args.first().and_then(Value::as_str).unwrap_or("chat");
            json!({ "result": state.runtime.list_history_rows(mode) })
        }
        "getHistory" => {
            let mode = args.first().and_then(Value::as_str).unwrap_or("chat");
            let id = args.get(1).and_then(Value::as_str).unwrap_or("");
            json!({ "result": state.runtime.get_history_doc(mode, id).unwrap_or(Value::Null) })
        }
        "openHistory" => {
            let mode = args.first().and_then(Value::as_str).unwrap_or("chat");
            let id = args.get(1).and_then(Value::as_str).unwrap_or("");
            match state.runtime.open_history(mode, id).await {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "error": e }),
            }
        }
        "deleteHistory" => {
            let mode = args.first().and_then(Value::as_str).unwrap_or("chat");
            let id = args.get(1).and_then(Value::as_str).unwrap_or("");
            json!({ "result": { "ok": state.runtime.delete_history_doc(mode, id) } })
        }
        "renameHistory" => {
            let mode = args.first().and_then(Value::as_str).unwrap_or("chat");
            let id = args.get(1).and_then(Value::as_str).unwrap_or("");
            let title = args.get(2).and_then(Value::as_str).unwrap_or("");
            match state.runtime.rename_history_doc(mode, id, title).await {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "error": e }),
            }
        }
        "getTodos" => json!({ "result": load_todos(&state.runtime.paths) }),
        "toggleTodo" => {
            let id = args.first().cloned().unwrap_or(Value::Null);
            match mutate_todos(&state.runtime.paths, &json!({"action": "toggle", "id": id})) {
                Ok(res) => {
                    state
                        .runtime
                        .publish("todo:state", json!({"items": res["items"], "state": res["state"]}))
                        .await;
                    json!({ "result": res["items"] })
                }
                Err(e) => json!({ "error": e }),
            }
        }
        "settings:catalog" => json!({ "result": v3_settings::catalog(&state.repo_root) }),
        "ipc:invoke" | "ipc:send" => {
            let channel = args.first().and_then(Value::as_str).unwrap_or("");
            let ch_args = if args.len() > 1 { &args[1..] } else { &[] };
            dispatch_ipc(state, channel, ch_args).await
        }
        _ => json!({ "result": capability_unavailable_error(method) }),
    }
}

async fn dispatch_ipc(state: &Arc<ServerState>, channel: &str, args: &[Value]) -> Value {
    match channel {
        "workspace:getBase" => json!({"result":state.runtime.workspace_base().await}),
        "code:getLastWorkspace" => json!({"result":state.runtime.get_settings().await["codeMode"]["lastWorkspace"]}),
        "settings:get" => json!({ "result": state.runtime.get_settings().await }),
        "settings:set" => {
            let patch = args.first().cloned().unwrap_or_else(|| json!({}));
            match state.runtime.save_settings(&patch).await {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "error": e }),
            }
        }
        "runtime-components:list" | "runtime-components:status" => {
            let st = runtime_resources::component_status_json(
                &state.runtime.paths.user_data,
                &state.repo_root,
            );
            json!({ "result": st })
        }
        "runtime-components:install" => {
            let id = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("id").and_then(Value::as_str)))
                .unwrap_or("")
                .to_owned();
            let s = state.runtime.get_settings().await;
            let default_mirror = s
                .pointer("/resources/mirror")
                .and_then(Value::as_str)
                .unwrap_or("cn");
            let mirror = args
                .get(1)
                .and_then(|v| v.as_str().or_else(|| v.get("mirror").and_then(Value::as_str)))
                .unwrap_or(default_mirror)
                .to_owned();
            let async_mode = args
                .get(2)
                .and_then(|v| v.get("background").and_then(Value::as_bool))
                .or_else(|| args.first().and_then(|v| v.get("background").and_then(Value::as_bool)))
                .unwrap_or(false);
            let proxy = ProxyConfig::from_settings(&s);
            if async_mode {
                let ud = state.runtime.paths.user_data.clone();
                let rr = state.repo_root.clone();
                let rt = Arc::clone(&state.runtime);
                let id_c = id.clone();
                tokio::spawn(async move {
                    if let Err(e) = runtime_resources::install_runtime_component(
                        &ud,
                        &rr,
                        &id_c,
                        &mirror,
                        &proxy,
                        Some(&rt),
                    )
                    .await
                    {
                        logging::error("resources", format!("background install failed ({id_c}): {e}"));
                    }
                });
                json!({ "result": { "ok": true, "started": true, "id": id } })
            } else {
                match runtime_resources::install_runtime_component(
                    &state.runtime.paths.user_data,
                    &state.repo_root,
                    &id,
                    &mirror,
                    &proxy,
                    Some(&state.runtime),
                )
                .await
                {
                    Ok(v) => json!({ "result": v }),
                    Err(e) => json!({ "result": { "ok": false, "error": e } }),
                }
            }
        }
        "runtime-components:uninstall" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            match runtime_resources::uninstall_runtime_component(&state.runtime.paths.user_data, id) {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "runtime:getLocation" => json!({ "result": { "location": "host", "engine": "rust" } }),
        "todo:get" => json!({ "result": load_todo_state(&state.runtime.paths) }),
        "todo:mutate" => {
            let req = args.first().cloned().unwrap_or_else(|| json!({}));
            match mutate_todos(&state.runtime.paths, &req) {
                Ok(res) => {
                    state
                        .runtime
                        .publish("todo:state", json!({"items": res["items"], "state": res["state"]}))
                        .await;
                    json!({ "result": res })
                }
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "usage:getRange" => {
            let period = args.first().and_then(Value::as_str).unwrap_or("daily");
            let s = state.runtime.get_settings().await;
            json!({ "result": usage_get_range(&s, period) })
        }
        "budget:getStatus" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": budget_get_status(&s) })
        }
        "budget:check" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": check_budget_exceeded(&s) })
        }
        "budget:summary" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": budget_summary_text(&s) })
        }
        "budget:resetUsage" | "usage:reset" => {
            let s = state.runtime.get_settings().await;
            let patch = reset_daily_usage_patch(&s);
            match state.runtime.save_settings(&patch).await {
                Ok(_) => json!({ "result": { "ok": true } }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "llm:pricing" => {
            let s = state.runtime.get_settings().await;
            let model_arg = args.first().and_then(Value::as_str).unwrap_or("");
            let provider_arg = args.get(1).and_then(Value::as_str).unwrap_or("");
            let force = args.get(2).and_then(Value::as_bool).unwrap_or(false);
            if force {
                if let Err(e) = refresh_models_dev_pricing(&state.runtime.paths, &s).await {
                    return json!({ "result": { "ok": false, "error": e, "cache": pricing_cache_status(&state.runtime.paths) } });
                }
            } else if is_pricing_stale(&state.runtime.paths) {
                let paths_bg = state.runtime.paths.clone();
                let s_bg = s.clone();
                tokio::spawn(async move {
                    let _ = refresh_models_dev_pricing(&paths_bg, &s_bg).await;
                });
            }
            let cfg = cibyp_baby_core::llm::LlmConfig::from_settings(&s, None);
            let m = if model_arg.is_empty() { cfg.model.as_str() } else { model_arg };
            let p = if provider_arg.is_empty() { cfg.provider.as_str() } else { provider_arg };
            let manual = s.pointer("/budget/models").and_then(Value::as_object).and_then(|map| map.get(m));
            let mut resolved = resolve_model_pricing(
                Some(&state.runtime.paths),
                m,
                p,
                manual,
                None,
                Some(&cfg.api_url),
            );
            if let Some(obj) = resolved.as_object_mut() {
                obj.insert("ok".into(), json!(true));
                obj.insert("cache".into(), pricing_cache_status(&state.runtime.paths));
            }
            json!({ "result": resolved })
        }
        "memory:search" | "memory:get" => {
            let q = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("query").and_then(Value::as_str)))
                .unwrap_or("")
                .to_ascii_lowercase();
            let items: Vec<Value> = load_memories(&state.runtime.paths)
                .into_iter()
                .filter(|m| {
                    q.is_empty()
                        || m.get("content")
                            .and_then(Value::as_str)
                            .is_some_and(|c| c.to_ascii_lowercase().contains(&q))
                })
                .collect();
            json!({ "result": items })
        }
        "memory:add" => {
            let content = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("content").and_then(Value::as_str)))
                .unwrap_or("");
            let cat = args
                .first()
                .and_then(|v| v.get("category").and_then(Value::as_str))
                .or_else(|| args.get(1).and_then(Value::as_str))
                .unwrap_or("general");
            match add_memory(&state.runtime.paths, content, cat) {
                Ok(mut entry) => {
                    if let Some(tags) = args.first().and_then(|v| v.get("tags"))
                        && let Some(id) = entry.get("id").and_then(Value::as_str).map(str::to_owned)
                        && let Ok(updated) = update_memory(&state.runtime.paths, &id, &json!({"tags": tags}))
                    {
                        entry = updated;
                    }
                    json!({ "result": { "ok": true, "memory": entry } })
                }
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "memory:update" => {
            let id = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("id").and_then(Value::as_str)))
                .unwrap_or("");
            let payload = if args.first().is_some_and(Value::is_object) {
                args[0].clone()
            } else {
                args.get(1).cloned().unwrap_or_else(|| json!({}))
            };
            match update_memory(&state.runtime.paths, id, &payload) {
                Ok(entry) => json!({ "result": { "ok": true, "memory": entry } }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "memory:delete" => {
            let id = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("id").and_then(Value::as_str)))
                .unwrap_or("");
            match delete_memory(&state.runtime.paths, id) {
                Ok(ok) => json!({ "result": { "ok": ok } }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "automatic-memory:list" => json!({ "result": load_auto_memories(&state.runtime.paths) }),
        "automatic-memory:edit" => {
            let id = args
                .first()
                .and_then(|v| v.get("id").and_then(Value::as_str).or_else(|| v.as_str()))
                .unwrap_or("");
            let content = args
                .first()
                .and_then(|v| v.get("content").and_then(Value::as_str))
                .or_else(|| args.get(1).and_then(Value::as_str))
                .unwrap_or("");
            match edit_auto_memory(&state.runtime.paths, id, content) {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "automatic-memory:remove" => {
            let id = args
                .first()
                .and_then(|v| v.get("id").and_then(Value::as_str).or_else(|| v.as_str()))
                .unwrap_or("");
            match remove_auto_memory(&state.runtime.paths, id) {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "automatic-memory:clear" => match clear_auto_memories(&state.runtime.paths) {
            Ok(v) => json!({ "result": v }),
            Err(e) => json!({ "result": { "ok": false, "error": e } }),
        },
        "knowledge:search" | "knowledge:list" => {
            let q = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("query").and_then(Value::as_str)))
                .unwrap_or("")
                .to_ascii_lowercase();
            let items: Vec<Value> = load_knowledge(&state.runtime.paths)
                .into_iter()
                .filter(|k| {
                    q.is_empty()
                        || k.get("title")
                            .and_then(Value::as_str)
                            .is_some_and(|t| t.to_ascii_lowercase().contains(&q))
                        || k.get("content")
                            .and_then(Value::as_str)
                            .is_some_and(|c| c.to_ascii_lowercase().contains(&q))
                })
                .collect();
            json!({ "result": items })
        }
        "knowledge:add" => {
            let title = args
                .first()
                .and_then(|v| v.get("title").and_then(Value::as_str).or_else(|| v.as_str()))
                .unwrap_or("Untitled");
            let content = args
                .first()
                .and_then(|v| v.get("content").and_then(Value::as_str))
                .or_else(|| args.get(1).and_then(Value::as_str))
                .unwrap_or("");
            match add_knowledge(&state.runtime.paths, title, content) {
                Ok(entry) => json!({ "result": { "ok": true, "item": entry } }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "knowledge:update" => {
            let id = args
                .first()
                .and_then(|v| v.get("id").and_then(Value::as_str).or_else(|| v.as_str()))
                .unwrap_or("");
            let title = args.first().and_then(|v| v.get("title").and_then(Value::as_str));
            let content = args.first().and_then(|v| v.get("content").and_then(Value::as_str));
            match update_knowledge(&state.runtime.paths, id, title, content) {
                Ok(entry) => json!({ "result": { "ok": true, "item": entry } }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "knowledge:delete" => {
            let id = args
                .first()
                .and_then(|v| v.get("id").and_then(Value::as_str).or_else(|| v.as_str()))
                .unwrap_or("");
            match delete_knowledge(&state.runtime.paths, id) {
                Ok(ok) => json!({ "result": { "ok": ok } }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "skills:list" => json!({ "result": load_skills(&state.runtime.paths) }),
        "skills:bundled" => json!({ "result": load_bundled_skills(&state.repo_root) }),
        "skills:get" | "skill-editor:getSkill" => {
            let id = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("id").and_then(Value::as_str)))
                .unwrap_or("");
            if let Some(user_sk) = load_skills(&state.runtime.paths)
                .into_iter()
                .find(|s| s["id"].as_str() == Some(id))
            {
                json!({ "result": { "ok": true, "skill": user_sk, "readonly": false } })
            } else if let Some(bundled_sk) = load_bundled_skills(&state.repo_root)
                .into_iter()
                .find(|s| s["id"].as_str() == Some(id))
            {
                json!({ "result": { "ok": true, "skill": bundled_sk, "readonly": true } })
            } else {
                json!({ "result": { "ok": false, "error": format!("Skill not found: {id}") } })
            }
        }
        "skills:create" | "skills:update" => {
            let payload = if args.len() >= 2 && args[0].is_string() && args[1].is_object() {
                let mut obj = args[1].clone();
                if obj.get("id").and_then(Value::as_str).unwrap_or("").is_empty() {
                    obj["id"] = args[0].clone();
                }
                obj
            } else {
                args.first().cloned().unwrap_or_else(|| json!({}))
            };
            match save_skill(&state.runtime.paths, payload) {
                Ok(skill) => {
                    state.runtime.publish("skills:changed", json!({})).await;
                    json!({ "result": { "ok": true, "skill": skill } })
                }
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "skills:delete" => {
            let id = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("id").and_then(Value::as_str)))
                .unwrap_or("");
            let ok = delete_skill(&state.runtime.paths, id);
            if ok {
                state.runtime.publish("skills:changed", json!({})).await;
            }
            json!({ "result": { "ok": ok } })
        }
        "tools:list" => {
            let settings = state.runtime.get_settings().await;
            let mcp_tools = state.runtime.mcp.tool_schemas().await;
            let (cats, items) = tool_catalog_items(&settings, &mcp_tools);
            json!({
                "result": {
                    "ok": true,
                    "toolCategories": cats,
                    "items": items,
                    "mcpCount": mcp_tools.len(),
                    "autoOptimize": settings.pointer("/tools/autoOptimize").and_then(Value::as_bool).unwrap_or(true)
                }
            })
        }
        "babe-relationship:get" => json!({ "result": load_babe_relationship(&state.runtime.paths) }),
        "babe-relationship:edit" => {
            let req = args.first().cloned().unwrap_or_else(|| json!({}));
            let op = req.get("action").or_else(|| req.get("op")).and_then(Value::as_str).unwrap_or("");
            let mut rel = load_babe_relationship(&state.runtime.paths);
            match op {
                "reset" => {
                    rel = default_babe_relationship();
                }
                "pause" | "toggle_pause" => {
                    let next = req
                        .get("paused")
                        .and_then(Value::as_bool)
                        .map(|p| !p)
                        .unwrap_or_else(|| rel.get("enabled") == Some(&Value::Bool(false)));
                    rel["enabled"] = json!(next);
                }
                "add_memory" => {
                    let content = req.get("content").and_then(Value::as_str).unwrap_or("").trim();
                    if !content.is_empty() {
                        if !rel["memories"].is_array() {
                            rel["memories"] = json!([]);
                        }
                        rel["memories"].as_array_mut().unwrap().push(json!({
                            "id": uuid::Uuid::new_v4().to_string(),
                            "content": content,
                            "createdAt": now_ms()
                        }));
                    }
                }
                "edit_memory" => {
                    let id = req.get("id").and_then(Value::as_str).unwrap_or("");
                    let content = req.get("content").and_then(Value::as_str).unwrap_or("").trim();
                    if let Some(arr) = rel["memories"].as_array_mut() {
                        for m in arr.iter_mut() {
                            if m.get("id").and_then(Value::as_str) == Some(id) {
                                m["content"] = json!(content);
                                m["updatedAt"] = json!(now_ms());
                            }
                        }
                    }
                }
                "delete_memory" => {
                    let id = req.get("id").and_then(Value::as_str).unwrap_or("");
                    if let Some(arr) = rel["memories"].as_array_mut() {
                        arr.retain(|m| m.get("id").and_then(Value::as_str) != Some(id));
                    }
                }
                _ => {}
            }
            match save_babe_relationship(&state.runtime.paths, rel) {
                Ok(saved) => {
                    state.runtime.publish("babe-relationship:changed", json!({})).await;
                    json!({ "result": saved })
                }
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "terminal:list" => json!({ "result": state.terminals.list().await }),
        "terminal:make" | "terminal:create" => {
            let cwd = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("cwd").and_then(Value::as_str)))
                .unwrap_or("");
            match state.terminals.create(cwd, &state.runtime).await {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "terminal:getHistory" => {
            let id = args
                .first()
                .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()).or_else(|| v.get("id")?.as_u64()))
                .unwrap_or(0);
            json!({ "result": state.terminals.get_history(id).await })
        }
        "terminal:write" => {
            let id = args
                .first()
                .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()).or_else(|| v.get("id")?.as_u64()))
                .unwrap_or(0);
            let data = args
                .get(1)
                .and_then(Value::as_str)
                .or_else(|| args.first().and_then(|v| v.get("data").and_then(Value::as_str)))
                .unwrap_or("");
            match state.terminals.write(id, data).await {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "terminal:resize" => {
            let id = args
                .first()
                .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()).or_else(|| v.get("id")?.as_u64()))
                .unwrap_or(0);
            let cols = args
                .get(1)
                .and_then(Value::as_u64)
                .or_else(|| args.first().and_then(|v| v.get("cols")?.as_u64()))
                .unwrap_or(100) as u16;
            let rows = args
                .get(2)
                .and_then(Value::as_u64)
                .or_else(|| args.first().and_then(|v| v.get("rows")?.as_u64()))
                .unwrap_or(28) as u16;
            json!({ "result": state.terminals.resize(id, cols, rows).await })
        }
        "terminal:run" => {
            let id = args
                .first()
                .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
                .unwrap_or(0);
            let cmd = args.get(1).and_then(Value::as_str).unwrap_or("");
            match state.terminals.run(id, cmd).await {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "terminal:kill" => {
            let id = args
                .first()
                .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()).or_else(|| v.get("id")?.as_u64()))
                .unwrap_or(0);
            json!({ "result": state.terminals.kill(id, &state.runtime).await })
        }
        "aria2:start" => json!({ "result": state.aria2.start().await }),
        "aria2:status" => json!({ "result": state.aria2.status().await }),
        "aria2:list-all" => json!({ "result": state.aria2.list_all().await }),
        "aria2:add-uri" => {
            let url = args.first().and_then(Value::as_str).unwrap_or("");
            let opts = args.get(1).cloned().unwrap_or_else(|| json!({}));
            let s = state.runtime.get_settings().await;
            let proxy = ProxyConfig::from_settings(&s);
            json!({ "result": state.aria2.add_uri(url, &opts, proxy).await })
        }
        "aria2:pause" => {
            let gid = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": state.aria2.pause(gid).await })
        }
        "aria2:unpause" => {
            let gid = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": state.aria2.unpause(gid).await })
        }
        "aria2:cancel" => {
            let gid = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": state.aria2.cancel(gid).await })
        }
        "aria2:remove-result" => {
            let gid = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": state.aria2.remove_result(gid).await })
        }
        "avatar-frames:list" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": avatars::list_frame_catalog(&s, &state.runtime.paths.user_data, &state.repo_root) })
        }
        "avatar-frames:get" => {
            let id = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("id").and_then(Value::as_str)))
                .unwrap_or("");
            match avatars::get_frame_svg(&state.runtime.paths.user_data, &state.repo_root, id) {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "avatar:encodeFile" => {
            let file = args.first().and_then(Value::as_str).unwrap_or("");
            match avatars::encode_avatar_file(file, &state.runtime.paths.user_data) {
                Ok(v) => json!({ "result": v }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "avatars:library" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": avatars::avatar_library_frame(&s, &state.runtime.paths.user_data, &state.repo_root) })
        }
        "avatars:data" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": avatars::avatar_data_frame(&s, &state.runtime.paths.user_data, &state.repo_root) })
        }
        "updates:status" => json!({ "result": state.updater.status().await }),
        "updates:check" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": state.updater.check(&s, &state.runtime).await })
        }
        "updates:start" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": state.updater.start_download(&s, &state.runtime).await })
        }
        "updates:install" => json!({ "result": state.updater.install().await }),
        "updates:open-release" => {
            let s = state.runtime.get_settings().await;
            json!({ "result": state.updater.open_release_page(&s).await })
        }
        "app:getVersion" => json!({ "result": updater::app_version(&state.repo_root) }),
        "codeoss:version" => {
            let lock = read_json_or(
                &state.repo_root.join("integrations/codeoss/runtime-lock.json"),
                Value::Null,
            );
            let ver = lock
                .get("version")
                .and_then(Value::as_str)
                .map(|s| Value::String(s.to_owned()))
                .unwrap_or(Value::Null);
            json!({ "result": ver })
        }
        "codeoss:open-web" | "codeoss:open" => {
            let dir = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": { "ok": true, "mode": "lite", "path": dir, "location": "host" } })
        }
        "history:list" => json!({ "result": state.runtime.list_history_rows("chat") }),
        "history:get" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": state.runtime.get_history_doc("chat", id).unwrap_or(Value::Null) })
        }
        "history:save" => {
            let mut conv = args.first().cloned().unwrap_or_else(|| json!({}));
            let id = conv.get("id").and_then(Value::as_str).unwrap_or("").to_owned();
            if id.is_empty() {
                json!({ "result": { "ok": false, "error": "invalid conversation" } })
            } else {
                let now = chrono::Utc::now().to_rfc3339();
                conv["updatedAt"] = json!(now);
                if conv.get("createdAt").is_none() {
                    conv["createdAt"] = json!(now);
                }
                match cibyp_protocol::disk::save_history(&state.runtime.paths, "chat", &id, &conv) {
                    Ok(()) => json!({ "result": { "ok": true } }),
                    Err(e) => json!({ "result": { "ok": false, "error": e } }),
                }
            }
        }
        "history:delete" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": { "ok": state.runtime.delete_history_doc("chat", id) } })
        }
        "history:rename" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            let title = args.get(1).and_then(Value::as_str).unwrap_or("");
            match state.runtime.rename_history_doc("chat", id, title).await {
                Ok(_) => json!({ "result": { "ok": true } }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "history:setTopics" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            let topics = args.get(1).cloned().unwrap_or_else(|| json!([]));
            if let Some(mut doc) = state.runtime.get_history_doc("chat", id) {
                doc["topics"] = topics;
                match cibyp_protocol::disk::save_history(&state.runtime.paths, "chat", id, &doc) {
                    Ok(()) => json!({ "result": { "ok": true } }),
                    Err(e) => json!({ "result": { "ok": false, "error": e } }),
                }
            } else {
                json!({ "result": { "ok": false, "error": "History not found" } })
            }
        }
        "history:search" => {
            let opts = args.first().cloned().unwrap_or_else(|| json!({}));
            let mode = opts.get("mode").and_then(Value::as_str).unwrap_or("chat");
            let query = opts
                .get("query")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let topic = opts
                .get("topic")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let offset = opts.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let limit = opts.get("limit").and_then(Value::as_u64).unwrap_or(20).clamp(1, 50) as usize;
            let rows = state.runtime.list_history_rows(mode);
            let mut matched = Vec::new();
            for row in rows {
                let title_ok = query.is_empty()
                    || row
                        .get("title")
                        .and_then(Value::as_str)
                        .is_some_and(|t| t.to_ascii_lowercase().contains(&query));
                let topic_ok = topic.is_empty()
                    || row
                        .get("topics")
                        .and_then(Value::as_array)
                        .is_some_and(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .any(|s| s.to_ascii_lowercase() == topic)
                        });
                if title_ok && topic_ok {
                    matched.push(row);
                }
            }
            let total = matched.len();
            let results: Vec<Value> = matched.into_iter().skip(offset).take(limit).collect();
            let has_more = offset + results.len() < total;
            json!({ "result": { "ok": true, "total": total, "results": results, "hasMore": has_more } })
        }
        "babeHistory:list" => json!({ "result": state.runtime.list_history_rows("babe") }),
        "babeHistory:get" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": state.runtime.get_history_doc("babe", id).unwrap_or(Value::Null) })
        }
        "babeHistory:save" => {
            let mut conv = args.first().cloned().unwrap_or_else(|| json!({}));
            let id = conv.get("id").and_then(Value::as_str).unwrap_or("").to_owned();
            if id.is_empty() {
                json!({ "result": { "ok": false, "error": "invalid conversation" } })
            } else {
                let now = chrono::Utc::now().to_rfc3339();
                conv["updatedAt"] = json!(now);
                if conv.get("createdAt").is_none() {
                    conv["createdAt"] = json!(now);
                }
                match cibyp_protocol::disk::save_history(&state.runtime.paths, "babe", &id, &conv) {
                    Ok(()) => json!({ "result": { "ok": true } }),
                    Err(e) => json!({ "result": { "ok": false, "error": e } }),
                }
            }
        }
        "babeHistory:delete" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            json!({ "result": { "ok": state.runtime.delete_history_doc("babe", id) } })
        }
        "babeHistory:rename" => {
            let id = args.first().and_then(Value::as_str).unwrap_or("");
            let title = args.get(1).and_then(Value::as_str).unwrap_or("");
            match state.runtime.rename_history_doc("babe", id, title).await {
                Ok(_) => json!({ "result": { "ok": true } }),
                Err(e) => json!({ "result": { "ok": false, "error": e } }),
            }
        }
        "code:listHistory" => {
            let ws = args.first().and_then(Value::as_str).unwrap_or("");
            let mut by_id: HashMap<String, Value> = HashMap::new();
            for r in state.runtime.list_history_rows("code") {
                let matches_ws = ws.is_empty()
                    || r.get("workspace")
                        .and_then(Value::as_str)
                        .map(|w| w.is_empty() || w.eq_ignore_ascii_case(ws))
                        .unwrap_or(true);
                if matches_ws
                    && let Some(id) = r.get("id").and_then(Value::as_str)
                {
                    by_id.insert(id.to_owned(), r);
                }
            }
            if !ws.is_empty() {
                let ws_dir = Path::new(ws).join(".cibyp-code-history");
                for r in cibyp_protocol::disk::list_history_in_dir(&ws_dir, "code") {
                    if let Some(id) = r.get("id").and_then(Value::as_str) {
                        by_id.insert(id.to_owned(), r);
                    }
                }
            }
            let mut rows: Vec<Value> = by_id.into_values().collect();
            rows.sort_by(|a, b| {
                b["updatedAt"]
                    .as_u64()
                    .unwrap_or(0)
                    .cmp(&a["updatedAt"].as_u64().unwrap_or(0))
            });
            json!({ "result": { "ok": true, "history": rows } })
        }
        "code:listHistoryRoots" => {
            let mut roots = std::collections::BTreeSet::new();
            for row in state.runtime.list_history_rows("code") {
                if let Some(w) = row.get("workspace").and_then(Value::as_str)
                    && !w.is_empty()
                {
                    roots.insert(w.to_owned());
                }
            }
            json!({ "result": { "ok": true, "roots": roots.into_iter().collect::<Vec<_>>() } })
        }
        "code:loadHistory" => {
            let ws = args.first().and_then(Value::as_str).unwrap_or("");
            let id = args.get(1).and_then(Value::as_str).unwrap_or("");
            let doc = if !ws.is_empty() {
                cibyp_protocol::disk::load_history_in_dir(
                    &Path::new(ws).join(".cibyp-code-history"),
                    id,
                )
            } else {
                None
            }
            .or_else(|| state.runtime.get_history_doc("code", id));
            match doc {
                Some(doc) => json!({ "result": { "ok": true, "data": doc } }),
                None => json!({ "result": { "ok": false, "error": "History not found" } }),
            }
        }
        "code:saveHistory" => {
            let ws = args.first().and_then(Value::as_str).unwrap_or("");
            let id = args.get(1).and_then(Value::as_str).unwrap_or("");
            let mut doc = args.get(2).cloned().unwrap_or_else(|| json!({}));
            if id.is_empty() {
                json!({ "result": { "ok": false, "error": "invalid id" } })
            } else {
                doc["id"] = json!(id);
                doc["mode"] = json!("code");
                if !ws.is_empty() {
                    doc["workspacePath"] = json!(ws);
                }
                let now = chrono::Utc::now().to_rfc3339();
                doc["updatedAt"] = json!(now);
                let save_res = if !ws.is_empty() && Path::new(ws).is_dir() {
                    cibyp_protocol::disk::save_history_in_dir(
                        &Path::new(ws).join(".cibyp-code-history"),
                        id,
                        &doc,
                    )
                } else {
                    cibyp_protocol::disk::save_history(&state.runtime.paths, "code", id, &doc)
                };
                match save_res {
                    Ok(()) => json!({ "result": { "ok": true } }),
                    Err(e) => json!({ "result": { "ok": false, "error": e } }),
                }
            }
        }
        "code:deleteHistory" => {
            let ws = args.first().and_then(Value::as_str).unwrap_or("");
            let id = args.get(1).and_then(Value::as_str).unwrap_or("");
            let mut ok = state.runtime.delete_history_doc("code", id);
            if !ws.is_empty() {
                ok = cibyp_protocol::disk::delete_history_in_dir(
                    &Path::new(ws).join(".cibyp-code-history"),
                    id,
                ) || ok;
            }
            json!({ "result": { "ok": ok } })
        }
        "logs:request" => {
            let op = args.first().and_then(Value::as_str).unwrap_or("status");
            let payload = args.get(1).cloned().unwrap_or_else(|| json!({}));
            json!({ "result": handle_logs_request(state, op, &payload).await })
        }
        "appdata:request" => {
            let op = args.first().and_then(Value::as_str).unwrap_or("inspect");
            let payload = args.get(1).cloned().unwrap_or_else(|| json!({}));
            json!({ "result": handle_appdata_request(state, op, &payload).await })
        }
        "proxy:test" => {
            let url = args
                .first()
                .and_then(|v| v.as_str().or_else(|| v.get("url").and_then(Value::as_str)))
                .unwrap_or("");
            let s = state.runtime.get_settings().await;
            let cfg = ProxyConfig::from_settings(&s);
            json!({ "result": cfg.test_connectivity(url).await })
        }
        "proxy:status" => {
            let s = state.runtime.get_settings().await;
            let cfg = ProxyConfig::from_settings(&s);
            let (h, https, bypass, src) = cfg.effective_summary();
            json!({
                "result": {
                    "ok": true,
                    "mode": cfg.mode,
                    "source": src,
                    "httpProxy": h.unwrap_or_default(),
                    "httpsProxy": https.unwrap_or_default(),
                    "bypass": bypass
                }
            })
        }
        "mcp:listTools" => json!({ "result": { "tools": state.runtime.mcp.tool_schemas().await } }),
        "webControl:status" => {
            let ctx = state.switch_ctx.lock().await;
            json!({
                "result": {
                    "ok": true,
                    "running": ctx.web_running,
                    "host": ctx.web_host,
                    "port": ctx.web_port,
                    "url": if ctx.web_running { format!("http://{}:{}", ctx.web_host, ctx.web_port) } else { String::new() },
                    "backendPid": std::process::id(),
                    "engine": "rust"
                }
            })
        }
        "remote:invoke" => {
            let rm = args.first().and_then(Value::as_str).unwrap_or("");
            let rp = args.get(1).cloned().unwrap_or_else(|| json!({}));
            let st_switch = Arc::clone(state);
            let sd_tx = state.shutdown_tx.clone();
            let reply = state
                .remote
                .handle_rpc(
                    &state.runtime,
                    &json!({"jsonrpc": "2.0", "id": "local", "method": rm, "params": rp}),
                    move |eng, force| {
                        let st = Arc::clone(&st_switch);
                        async move {
                            let ctx = st.switch_ctx.lock().await.clone();
                            let sessions = st.export_web_sessions().await;
                            let tx = st.shutdown_tx.clone();
                            perform_rust_to_node_switch(
                                &ctx,
                                &st.runtime,
                                &eng,
                                force,
                                sessions,
                                Arc::new(move |code| {
                                    let _ = tx.send(Some(code));
                                }),
                            )
                            .await
                        }
                    },
                    Arc::new(move || {
                        let _ = sd_tx.send(Some(0));
                    }),
                )
                .await;
            if let Some(err) = reply.get("error") {
                json!({
                    "result": {
                        "ok": false,
                        "error": err.get("message").and_then(Value::as_str).unwrap_or("Remote error"),
                        "reason": err.pointer("/data/reason").and_then(Value::as_str).unwrap_or("OPERATION_FAILED")
                    }
                })
            } else {
                json!({ "result": { "ok": true, "result": reply.get("result").cloned().unwrap_or(Value::Null) } })
            }
        }
        _ => {
            if let Some(feat) = feature_for_channel(channel) {
                json!({ "result": capability_unavailable_error(feat) })
            } else {
                json!({ "result": capability_unavailable_error(channel) })
            }
        }
    }
}

async fn serve_static_ui(
    state: &Arc<ServerState>,
    req: &Request<Incoming>,
    path: &str,
) -> Response<Full<Bytes>> {
    if path == "/" {
        return Response::builder()
            .status(StatusCode::FOUND)
            .header("Location", "/src/renderer/pages/index.html")
            .body(Full::new(Bytes::new()))
            .unwrap();
    }
    if path == "/login" {
        return serve_file(&state.repo_root.join("src/renderer/pages/webui-login.html"));
    }
    let clean = path.trim_start_matches('/');
    let allowed = clean.starts_with("src/") || clean.starts_with("assets/");
    if !allowed || clean.contains("..") || clean.contains('\\') {
        return json_resp(StatusCode::FORBIDDEN, json!({"error": "Forbidden path"}));
    }
    if !clean.ends_with("webui-login.html")
        && !clean.ends_with("motion.css")
        && !clean.ends_with("icon.png")
        && !state.is_authorized(req).await
    {
        return Response::builder()
            .status(StatusCode::FOUND)
            .header("Location", "/login")
            .body(Full::new(Bytes::new()))
            .unwrap();
    }
    serve_file(&state.repo_root.join(clean))
}

fn serve_file(path: &Path) -> Response<Full<Bytes>> {
    match std::fs::read(path) {
        Ok(bytes) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", mime.as_ref())
                .header("X-Content-Type-Options", "nosniff")
                .body(Full::new(Bytes::from(bytes)))
                .unwrap()
        }
        Err(_) => json_resp(StatusCode::NOT_FOUND, json!({"error": "File not found"})),
    }
}

async fn run_listener(listener: TcpListener, state: Arc<ServerState>, mut shutdown: watch::Receiver<Option<i32>>) {
    loop {
        tokio::select! {
            _ = shutdown.changed() => {
                if shutdown.borrow().is_some() {
                    break;
                }
            }
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else {
                    break;
                };
                let st = Arc::clone(&state);
                tokio::spawn(async move {
                    let io = TokioIo::new(stream);
                    let service = service_fn(move |req| handle_http(Arc::clone(&st), req));
                    let _ = http1::Builder::new()
                        .serve_connection(io, service)
                        .with_upgrades()
                        .await;
                });
            }
        }
    }
}

#[tokio::main]
async fn main() {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let cli = parse_args();

    if cli.probe {
        println!(
            "{}",
            json!({
                "ok": true,
                "engine": "rust",
                "version": env!("CARGO_PKG_VERSION"),
                "protocol": 1,
                "capabilitiesVersion": CAPABILITIES_VERSION,
                "sealed": cibyp_protocol::integrity::is_sealed_build()
            })
        );
        return;
    }

    if cli.verify_integrity {
        match cibyp_protocol::integrity::verify_source_tree(
            &cli.repo_root,
            cli.expected_root.as_deref(),
        ) {
            Ok(report) => {
                if let Some(ref node_path) = cli.verify_node {
                    let verified_managed = runtime_resources::resolve_verified_component_binary(
                        &cli.user_data,
                        &cli.repo_root,
                        "node",
                    );
                    let mut ok_node = false;
                    if let Ok(Some(managed)) = verified_managed {
                        let a = std::fs::canonicalize(&managed).unwrap_or(managed);
                        let b = std::fs::canonicalize(node_path).unwrap_or_else(|_| node_path.clone());
                        if a == b {
                            ok_node = true;
                        }
                    }
                    if !ok_node {
                        eprintln!(
                            "{}",
                            json!({"ok": false, "error": "RUNTIME_UNVERIFIED: Node binary is not a verified managed runtime"})
                        );
                        std::process::exit(3);
                    }
                }
                println!("{}", serde_json::to_string(&report).unwrap_or_default());
                return;
            }
            Err(err) => {
                eprintln!("{}", json!({"ok": false, "error": err}));
                std::process::exit(2);
            }
        }
    }

    if cli.v3_bridge {
        v3_bridge::run_v3_bridge(cli.user_data, cli.repo_root).await;
        return;
    }

    if cli.wait_pid > 0 {
        let _ = wait_for_pid_exit(cli.wait_pid, 15_000).await;
    }

    let lock_mode = if cli.mini { "mini" } else { "rust-backend" };
    let mut lock_guard = match acquire_instance_lock(&cli.user_data, lock_mode).await {
        Ok(LockAcquireResult::Acquired(g)) => g,
        Ok(LockAcquireResult::AlreadyOwned(owner)) => {
            eprintln!(
                "[cibyp-backend-rs] profile already owned by {} (pid {})",
                owner.mode, owner.pid
            );
            return;
        }
        Err(e) => {
            eprintln!("[cibyp-backend-rs] instance lock failed: {e}");
            std::process::exit(1);
        }
    };

    let (paths, bind_host, bind_port, token, web_password) = if cli.mini {
        let mini_cfg = read_json_or(&cli.user_data.join("mini.json"), json!({}));
        let ws_root = mini_cfg
            .get("workspaceRoot")
            .and_then(Value::as_str)
            .map(PathBuf::from);
        let host = if !cli.host.is_empty() && cli.host != "127.0.0.1" {
            cli.host.clone()
        } else {
            mini_cfg
                .get("host")
                .and_then(Value::as_str)
                .unwrap_or("127.0.0.1")
                .to_owned()
        };
        let port = if cli.port > 0 {
            cli.port
        } else {
            mini_cfg.get("port").and_then(Value::as_u64).unwrap_or(12000) as u16
        };
        let tok = if !cli.token.is_empty() {
            cli.token.clone()
        } else {
            mini_cfg
                .get("token")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned()
        };
        let tok = if tok.len() >= 32 { tok } else { random_hex_token() };
        (DataPaths::for_mini(cli.user_data.clone(), ws_root), host, port, tok, None)
    } else {
        let tok = if cli.token.len() == 64 {
            cli.token.clone()
        } else {
            random_hex_token()
        };
        let web_pw = std::env::var("CIBYP_WEB_PASSWORD").ok().filter(|s| !s.is_empty());
        (DataPaths::for_desktop(cli.user_data.clone()), cli.host.clone(), cli.port, tok, web_pw)
    };

    let runtime = match AgentRuntime::new(paths.clone()) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[cibyp-backend-rs] runtime init failed: {e}");
            std::process::exit(1);
        }
    };
    runtime.set_repo_root(cli.repo_root.clone()).await;
    // Warm models.dev automatic pricing catalog in background if missing or stale (>24h).
    {
        let p_bg = paths.clone();
        let s_bg = runtime.get_settings().await;
        if is_pricing_stale(&p_bg) {
            tokio::spawn(async move {
                let _ = refresh_models_dev_pricing(&p_bg, &s_bg).await;
            });
        }
    }
    logging::init(&cli.user_data, &runtime.get_settings().await);
    logging::info(
        "boot",
        format!(
            "cibyp-backend-rs v{} starting (mode={}, pid={}, userData={})",
            env!("CARGO_PKG_VERSION"),
            if cli.mini { "mini" } else { "desktop-owner" },
            std::process::id(),
            cli.user_data.display()
        ),
    );
    let remote = RemoteV2State::new(paths.remote_dir.clone());
    let aria2_mgr = aria2::Aria2Manager::new(
        cli.repo_root.clone(),
        paths.user_data.join("downloads"),
    );
    let terminals = terminal::TerminalManager::new();
    let updater_mgr = updater::UpdateManager::new(cli.user_data.clone(), cli.repo_root.clone());
    clear_switch_pending(&cli.user_data);
    let handoff = if cli.mini {
        None
    } else {
        consume_switch_session(&cli.user_data)
    };

    let mut initial_sessions = HashMap::new();
    let mut start_web = cli.web;
    let mut web_host = cli.web_host.clone();
    let mut web_port = cli.web_port;
    if let Some(h) = handoff {
        for s in h.sessions {
            initial_sessions.insert(s.token, s.expires);
        }
        if let Some(w) = h.web
            && w.running
        {
            start_web = true;
            web_host = w.host;
            web_port = w.port;
        }
        if !h.hot_sessions.is_empty() {
            let imported = runtime.import_hot_sessions(&h.hot_sessions).await;
            logging::info("boot", format!("imported {imported} hot-handoff session(s) preserving prompt cache"));
        }
    }

    let listener = match TcpListener::bind((bind_host.as_str(), bind_port)).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[cibyp-backend-rs] failed to bind {bind_host}:{bind_port}: {e}");
            std::process::exit(1);
        }
    };
    let local_addr: SocketAddr = listener.local_addr().unwrap();
    let url = format!("http://{}:{}", local_addr.ip(), local_addr.port());

    let (shutdown_tx, shutdown_rx) = watch::channel(None::<i32>);

    let state = Arc::new(ServerState {
        runtime: Arc::clone(&runtime),
        remote: Arc::clone(&remote),
        aria2: Arc::clone(&aria2_mgr),
        terminals: Arc::clone(&terminals),
        updater: Arc::clone(&updater_mgr),
        token: token.clone(),
        web_sessions: Mutex::new(initial_sessions),
        web_password,
        switch_ctx: Mutex::new(SwitchContext {
            is_mini: cli.mini,
            user_data: cli.user_data.clone(),
            repo_root: cli.repo_root.clone(),
            web_running: start_web && !cli.mini,
            web_host: web_host.clone(),
            web_port,
        }),
        shutdown_tx: shutdown_tx.clone(),
        serve_ui: false,
        repo_root: cli.repo_root.clone(),
    });

    // Wire universal Node-only tool auto-switch handler across ALL frontends (V3, V1/V2, WebUI, TUI, Mini)
    {
        let st_for_switch = Arc::clone(&state);
        runtime
            .set_node_switch_handler(Arc::new(move |_sess_key, _tool, _args| {
                let st = Arc::clone(&st_for_switch);
                Box::pin(async move {
                    let ctx = st.switch_ctx.lock().await.clone();
                    let sessions = st.export_web_sessions().await;
                    let tx = st.shutdown_tx.clone();
                    Ok(ensure_node_installed_and_switch(
                        &ctx,
                        &st.runtime,
                        sessions,
                        Arc::new(move |code| {
                            let _ = tx.send(Some(code));
                        }),
                    )
                    .await)
                })
            }))
            .await;
    }

    // Optional separate WebUI HTTP server on preserved port (e.g., 3456), falling back to an
    // ephemeral loopback port if the default port is busy so desktop WebUI never fails to open.
    let mut web_task = None;
    if start_web && !cli.mini {
        let bound = match TcpListener::bind((web_host.as_str(), web_port)).await {
            Ok(l) => Ok(l),
            Err(_) if web_port != 0 => TcpListener::bind((web_host.as_str(), 0)).await,
            Err(e) => Err(e),
        };
        if let Ok(web_listener) = bound {
            let actual_port = web_listener.local_addr().map(|a| a.port()).unwrap_or(web_port);
            state.switch_ctx.lock().await.web_port = actual_port;
            let web_url = format!("http://{web_host}:{actual_port}");
            let web_state = Arc::new(ServerState {
                runtime: Arc::clone(&runtime),
                remote: Arc::clone(&remote),
                aria2: Arc::clone(&aria2_mgr),
                terminals: Arc::clone(&terminals),
                updater: Arc::clone(&updater_mgr),
                token: token.clone(),
                web_sessions: Mutex::new(state.web_sessions.lock().await.clone()),
                web_password: state.web_password.clone(),
                switch_ctx: Mutex::new(state.switch_ctx.lock().await.clone()),
                shutdown_tx: shutdown_tx.clone(),
                serve_ui: true,
                repo_root: cli.repo_root.clone(),
            });
            let rx_web = shutdown_rx.clone();
            web_task = Some(tokio::spawn(async move {
                run_listener(web_listener, web_state, rx_web).await;
            }));
            logging::info("boot", format!("webui listening at {web_url}"));
            eprintln!("[cibyp-backend-rs] webui listening at {web_url}");
            if cli.open_browser {
                open_url_in_os_browser(&web_url);
            }
        }
    }

    let _discovery_guard = if cli.mini {
        let _ = atomic_write_json(
            &cli.user_data.join("endpoint.json"),
            &json!({
                "url": url,
                "host": local_addr.ip().to_string(),
                "port": local_addr.port(),
                "protocol": 2,
                "engine": "rust",
                "pid": std::process::id()
            }),
        );
        None
    } else {
        match publish_backend(
            &cli.user_data,
            &url,
            &local_addr.ip().to_string(),
            local_addr.port(),
            &token,
            "rust",
        ) {
            Ok(g) => Some(g),
            Err(e) => {
                eprintln!("[cibyp-backend-rs] failed to publish discovery: {e}");
                std::process::exit(1);
            }
        }
    };

    logging::info(
        "boot",
        format!(
            "listening at {url} (mode={}, pid={})",
            if cli.mini { "mini" } else { "desktop-owner" },
            std::process::id()
        ),
    );
    eprintln!(
        "[cibyp-backend-rs] listening at {url} (mode={}, pid={})",
        if cli.mini { "mini" } else { "desktop-owner" },
        std::process::id()
    );

    let sig_tx = shutdown_tx.clone();
    tokio::spawn(async move {
        let _ = tokio::signal::ctrl_c().await;
        let _ = sig_tx.send(Some(0));
    });

    run_listener(listener, state, shutdown_rx.clone()).await;
    if let Some(t) = web_task {
        t.abort();
    }
    lock_guard.release();
    let code = shutdown_rx.borrow().unwrap_or(0);
    if code != 0 {
        std::process::exit(code);
    }
}

fn random_hex_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn open_folder_in_os(path: &Path) -> Result<(), String> {
    let _ = std::fs::create_dir_all(path);
    if !path.is_dir() {
        return Err("Directory does not exist".into());
    }
    let program = if cfg!(windows) {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(program)
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

async fn handle_logs_request(state: &Arc<ServerState>, op: &str, payload: &Value) -> Value {
    match op {
        "status" => logging::status(),
        "getConfig" => logging::status()["config"].clone(),
        "tail" => {
            let file = payload.get("file").and_then(Value::as_str);
            let level = payload
                .get("level")
                .and_then(Value::as_str)
                .unwrap_or("all");
            let search = payload.get("search").and_then(Value::as_str).unwrap_or("");
            let lines = payload
                .get("lines")
                .and_then(Value::as_u64)
                .unwrap_or(100) as usize;
            logging::tail(file, level, search, lines)
        }
        "clear" => {
            let res = logging::clear();
            logging::info("logs", "log files cleared by user");
            res
        }
        "configure" | "setConfig" => {
            if let Err(e) = state
                .runtime
                .save_settings(&json!({ "logging": payload }))
                .await
            {
                return json!({ "ok": false, "error": e });
            }
            logging::status()
        }
        "openDir" => {
            let dir = logging::effective_dir()
                .unwrap_or_else(|| state.runtime.paths.user_data.join("logs"));
            match open_folder_in_os(&dir) {
                Ok(()) => json!({ "ok": true, "dir": dir }),
                Err(e) => json!({ "ok": false, "error": e }),
            }
        }
        "write" => {
            let lvl = payload
                .get("level")
                .and_then(Value::as_str)
                .unwrap_or("info");
            let src = payload
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("client");
            let msg = payload
                .get("message")
                .or_else(|| payload.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if !msg.is_empty() {
                logging::log(LogLevel::parse(lvl), src, msg);
            }
            json!({ "ok": true })
        }
        _ => json!({ "ok": false, "error": format!("Unsupported logs operation: {op}") }),
    }
}

fn dir_stats(dir: &Path) -> (u64, u64) {
    if !dir.exists() {
        return (0, 0);
    }
    let mut bytes = 0u64;
    let mut files = 0u64;
    let mut visited = 0usize;
    for entry in walkdir::WalkDir::new(dir).max_depth(5).into_iter().flatten() {
        visited += 1;
        if visited > 15_000 {
            break;
        }
        if entry.file_type().is_file()
            && let Ok(meta) = entry.metadata()
        {
            bytes = bytes.saturating_add(meta.len());
            files = files.saturating_add(1);
        }
    }
    (bytes, files)
}

async fn handle_appdata_request(state: &Arc<ServerState>, op: &str, payload: &Value) -> Value {
    let ud = state.runtime.paths.user_data.clone();
    let ws = state.runtime.workspace_base().await;
    let logs_dir = logging::effective_dir().unwrap_or_else(|| ud.join("logs"));
    let dl_dir = ud.join("downloads");
    let hist_dir = state.runtime.paths.history_dir.clone();
    let babe_hist = state.runtime.paths.babe_history_dir.clone();
    let skills_dir = state.runtime.paths.skills_dir.clone();
    let avatars_dir = state.runtime.paths.avatars_dir.clone();

    match op {
        "inspect" => {
            let ud_c = ud.clone();
            let ws_c = ws.clone();
            let stats = tokio::task::spawn_blocking(move || {
                (
                    dir_stats(&logs_dir),
                    dir_stats(&dl_dir),
                    dir_stats(&hist_dir),
                    dir_stats(&babe_hist),
                    dir_stats(&skills_dir),
                    dir_stats(&avatars_dir),
                    dir_stats(&ws_c),
                    dir_stats(&ud_c),
                )
            })
            .await
            .unwrap_or_default();
            let ((logs_b, logs_f), (dl_b, dl_f), (h1_b, h1_f), (h2_b, h2_f), (sk_b, sk_f), (av_b, av_f), (ws_b, ws_f), (ud_b, _)) = stats;
            let total = ud_b.saturating_add(ws_b);
            json!({
                "ok": true,
                "userDataDir": ud,
                "workspacesDir": ws,
                "canOpenDir": true,
                "userDataBytes": ud_b,
                "workspacesBytes": ws_b,
                "workspacesFiles": ws_f,
                "totalAgentBytes": total,
                "diskFreeBytes": 0,
                "categories": [
                    {"id": "workspaces", "label": "Workspaces", "detail": "Session workspaces", "bytes": ws_b, "files": ws_f, "cleanable": false, "safety": "protected", "color": "#4f8cff"},
                    {"id": "history", "label": "History", "detail": "Chat & Babe transcripts", "bytes": h1_b + h2_b, "files": h1_f + h2_f, "cleanable": false, "safety": "protected", "color": "#00b894"},
                    {"id": "logs", "label": "Logs", "detail": "Node & Rust log files", "bytes": logs_b, "files": logs_f, "cleanable": true, "safety": "safe", "color": "#f59e0b"},
                    {"id": "downloads", "label": "Downloads", "detail": "aria2 / HTTP downloads", "bytes": dl_b, "files": dl_f, "cleanable": true, "safety": "safe", "color": "#8b5cf6"},
                    {"id": "skills", "label": "Skills", "detail": "Installed custom skills", "bytes": sk_b, "files": sk_f, "cleanable": false, "safety": "protected", "color": "#ec4899"},
                    {"id": "avatars", "label": "Avatars", "detail": "Custom avatar images", "bytes": av_b, "files": av_f, "cleanable": false, "safety": "protected", "color": "#06b6d4"}
                ]
            })
        }
        "openDir" => {
            let cat = payload.get("category").and_then(Value::as_str).unwrap_or("");
            let target = match cat {
                "logs" => logs_dir,
                "downloads" => dl_dir,
                "history" => hist_dir.clone(),
                "skills" => skills_dir.clone(),
                "avatars" => avatars_dir.clone(),
                "workspaces" => ws,
                _ => ud.clone(),
            };
            match open_folder_in_os(&target) {
                Ok(()) => json!({ "ok": true, "dir": target }),
                Err(e) => json!({ "ok": false, "error": e }),
            }
        }
        "clean" => {
            let cats: Vec<String> = payload
                .get("categories")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
                .unwrap_or_default();
            let mut freed = 0u64;
            let mut removed = 0u64;
            for c in cats {
                match c.as_str() {
                    "logs" => {
                        let r = logging::clear();
                        freed += r["freedBytes"].as_u64().unwrap_or(0);
                        removed += r["removedFiles"].as_u64().unwrap_or(0);
                    }
                    "downloads" => {
                        if let Ok(entries) = std::fs::read_dir(&dl_dir) {
                            for e in entries.flatten() {
                                let p = e.path();
                                if p.is_file() {
                                    let sz = p.metadata().map(|m| m.len()).unwrap_or(0);
                                    if std::fs::remove_file(&p).is_ok() {
                                        freed += sz;
                                        removed += 1;
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            json!({ "ok": true, "freedBytes": freed, "removedFiles": removed })
        }
        _ => json!({ "ok": false, "error": format!("Unsupported appdata operation: {op}") }),
    }
}

fn sample_process_metrics() -> Value {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct ProcessMemoryCountersEx {
            cb: u32,
            page_fault_count: u32,
            peak_working_set_size: usize,
            working_set_size: usize,
            quota_peak_paged_pool_usage: usize,
            quota_paged_pool_usage: usize,
            quota_peak_non_paged_pool_usage: usize,
            quota_non_paged_pool_usage: usize,
            pagefile_usage: usize,
            peak_pagefile_usage: usize,
            private_usage: usize,
        }
        #[repr(C)]
        #[derive(Default)]
        struct FileTime {
            low: u32,
            high: u32,
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetCurrentProcess() -> isize;
            fn K32GetProcessMemoryInfo(
                process: isize,
                counters: *mut ProcessMemoryCountersEx,
                cb: u32,
            ) -> i32;
            fn GetProcessTimes(
                process: isize,
                creation: *mut FileTime,
                exit: *mut FileTime,
                kernel: *mut FileTime,
                user: *mut FileTime,
            ) -> i32;
        }
        static PREV_CPU: std::sync::OnceLock<std::sync::Mutex<(std::time::Instant, u64)>> =
            std::sync::OnceLock::new();

        let mut mem = ProcessMemoryCountersEx {
            cb: std::mem::size_of::<ProcessMemoryCountersEx>() as u32,
            page_fault_count: 0,
            peak_working_set_size: 0,
            working_set_size: 0,
            quota_peak_paged_pool_usage: 0,
            quota_paged_pool_usage: 0,
            quota_peak_non_paged_pool_usage: 0,
            quota_non_paged_pool_usage: 0,
            pagefile_usage: 0,
            peak_pagefile_usage: 0,
            private_usage: 0,
        };
        let (mut memory_kib, mut peak_kib) = (0u64, 0u64);
        let mut cpu_pct = 0.0f64;
        unsafe {
            let h = GetCurrentProcess();
            if K32GetProcessMemoryInfo(h, &mut mem, mem.cb) != 0 {
                let bytes = if mem.private_usage > 0 {
                    mem.private_usage
                } else {
                    mem.working_set_size
                };
                memory_kib = (bytes as u64) / 1024;
                peak_kib = (mem.peak_working_set_size as u64) / 1024;
                if peak_kib < memory_kib {
                    peak_kib = memory_kib;
                }
            }
            let (mut c, mut e, mut k, mut u) = (
                FileTime::default(),
                FileTime::default(),
                FileTime::default(),
                FileTime::default(),
            );
            if GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) != 0 {
                let k100 = ((k.high as u64) << 32) | (k.low as u64);
                let u100 = ((u.high as u64) << 32) | (u.low as u64);
                let total_100ns = k100.saturating_add(u100);
                let now = std::time::Instant::now();
                let cell = PREV_CPU.get_or_init(|| std::sync::Mutex::new((now, total_100ns)));
                if let Ok(mut prev) = cell.lock() {
                    let elapsed_100ns = now.duration_since(prev.0).as_nanos() as f64 / 100.0;
                    if elapsed_100ns >= 1000.0 {
                        let delta = total_100ns.saturating_sub(prev.1) as f64;
                        cpu_pct = ((delta / elapsed_100ns) * 100.0).max(0.0);
                        *prev = (now, total_100ns);
                    }
                }
            }
        }
        json!({
            "pid": std::process::id(),
            "type": "Backend",
            "name": "Rust Backend",
            "cpu": (cpu_pct * 100.0).round() / 100.0,
            "memory": memory_kib,
            "peak": peak_kib,
        })
    }
    #[cfg(not(windows))]
    {
        let rss_kib = std::fs::read_to_string("/proc/self/statm")
            .ok()
            .and_then(|s| s.split_whitespace().nth(1)?.parse::<u64>().ok())
            .map(|pages| pages.saturating_mul(4))
            .unwrap_or(0);
        json!({
            "pid": std::process::id(),
            "type": "Backend",
            "name": "Rust Backend",
            "cpu": 0.0,
            "memory": rss_kib,
            "peak": rss_kib,
        })
    }
}
