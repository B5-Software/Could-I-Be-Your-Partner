// SPDX-License-Identifier: GPL-3.0-or-later
//! Remote v2 JSON-RPC 2.0 + CIBYP-Micro hardware device gateway + resource leases.
use cibyp_baby_core::agent::{AgentRuntime, ExternalToolSpec};
use cibyp_protocol::capabilities::{features_json, normalize_engine};
use cibyp_protocol::discovery::now_ms;
use cibyp_protocol::disk::{atomic_write_json, read_json_or, redact_public_settings};
use cibyp_protocol::ws::{WsMessage, read_ws_frame, write_ws_frame, write_ws_text};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{Mutex, mpsc, oneshot};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DeviceRecord {
    pub id: String,
    pub token: String,
    pub policy: Value,
    #[serde(default)]
    pub revoked: bool,
    #[serde(rename = "createdAt", default)]
    pub created_at: u64,
}

#[derive(Clone, Debug)]
struct LiveDevice {
    tx: mpsc::UnboundedSender<String>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>,
    tools: Vec<ExternalToolSpec>,
}

#[derive(Clone, Debug)]
struct ResourceLease {
    lease_id: String,
    expires_at: u64,
}

pub struct RemoteV2State {
    devices_file: PathBuf,
    devices: Mutex<HashMap<String, DeviceRecord>>,
    live: Mutex<HashMap<String, LiveDevice>>,
    leases: Mutex<HashMap<String, ResourceLease>>,
    idempotency: Mutex<HashMap<String, Value>>,
    pub boot_id: String,
    pub instance_id: String,
}

impl RemoteV2State {
    pub fn new(remote_dir: PathBuf) -> Arc<Self> {
        let devices_file = remote_dir.join("devices.json");
        let raw = read_json_or(&devices_file, json!({}));
        let mut devices = HashMap::new();
        if let Some(obj) = raw.as_object() {
            for (k, v) in obj {
                if let Ok(rec) = serde_json::from_value::<DeviceRecord>(v.clone()) {
                    devices.insert(k.clone(), rec);
                }
            }
        }
        Arc::new(Self {
            devices_file,
            devices: Mutex::new(devices),
            live: Mutex::new(HashMap::new()),
            leases: Mutex::new(HashMap::new()),
            idempotency: Mutex::new(HashMap::new()),
            boot_id: uuid::Uuid::new_v4().to_string(),
            instance_id: uuid::Uuid::new_v4().to_string(),
        })
    }

    pub async fn authenticate_device_token(&self, token: &str) -> Option<DeviceRecord> {
        let map = self.devices.lock().await;
        map.values()
            .find(|d| !d.revoked && d.token == token)
            .cloned()
    }

    async fn persist_devices(&self) {
        let map = self.devices.lock().await;
        if let Ok(val) = serde_json::to_value(&*map) {
            let _ = atomic_write_json(&self.devices_file, &val);
        }
    }

    pub async fn list_tools(&self) -> Vec<ExternalToolSpec> {
        let live = self.live.lock().await;
        let mut out = Vec::new();
        for dev in live.values() {
            out.extend(dev.tools.clone());
        }
        out
    }

    pub async fn sync_external_tools(self: &Arc<Self>, runtime: &Arc<AgentRuntime>) {
        let specs = self.list_tools().await;
        let state = Arc::clone(self);
        let invoker = Arc::new(move |name: String, input: Value| {
            let st = Arc::clone(&state);
            Box::pin(async move {
                st.invoke_tool(&name, input, None, None).await
            }) as std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send>>
        });
        runtime.set_external_tools(specs, invoker).await;
    }

    pub async fn handle_device_ws<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
        self: Arc<Self>,
        runtime: Arc<AgentRuntime>,
        device: DeviceRecord,
        stream: S,
    ) {
        let (mut reader, mut writer) = tokio::io::split(stream);
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
        let pending: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));

        let write_task = tokio::spawn(async move {
            while let Some(txt) = out_rx.recv().await {
                if write_ws_text(&mut writer, &txt, false).await.is_err() {
                    break;
                }
            }
        });

        let mut registered = false;
        while let Ok(Some(msg)) = read_ws_frame(&mut reader).await {
            match msg {
                WsMessage::Text(txt) => {
                    let Ok(frame) = serde_json::from_str::<Value>(&txt) else {
                        continue;
                    };
                    let ftype = frame.get("type").and_then(Value::as_str).unwrap_or("");
                    if !registered && (ftype == "hello" || frame.get("tools").is_some()) {
                        let tools = build_device_tools(&device, &frame);
                        let live_dev = LiveDevice {
                            tx: out_tx.clone(),
                            pending: Arc::clone(&pending),
                            tools,
                        };
                        self.live.lock().await.insert(device.id.clone(), live_dev);
                        registered = true;
                        self.sync_external_tools(&runtime).await;
                        let _ = out_tx.send(
                            json!({
                                "type": "welcome",
                                "deviceId": device.id,
                                "bootId": self.boot_id,
                                "instanceId": self.instance_id,
                                "serverTimeMs": now_ms()
                            })
                            .to_string(),
                        );
                    } else if let Some(call_id) = frame
                        .get("callId")
                        .or_else(|| frame.get("id"))
                        .and_then(Value::as_str)
                    {
                        if let Some(tx) = pending.lock().await.remove(call_id) {
                            let _ = tx.send(frame);
                        }
                    }
                }
                WsMessage::Ping(p) => {
                    let _ = p;
                }
                WsMessage::Close(_, _) => break,
                _ => {}
            }
        }

        if registered {
            self.live.lock().await.remove(&device.id);
            self.sync_external_tools(&runtime).await;
        }
        write_task.abort();
    }

    pub async fn invoke_tool(
        &self,
        full_name: &str,
        input: Value,
        lease_id: Option<&str>,
        operation_id: Option<&str>,
    ) -> Result<Value, String> {
        if let Some(op) = operation_id
            && let Some(cached) = self.idempotency.lock().await.get(op).cloned()
        {
            return Ok(cached);
        }
        let rest = full_name
            .strip_prefix("micro__")
            .ok_or_else(|| format!("Unknown hardware tool: {full_name}"))?;
        let (dev_id, raw_tool) = rest
            .split_once("__")
            .ok_or_else(|| format!("Malformed hardware tool name: {full_name}"))?;
        let (tx, pending, is_write) = {
            let live = self.live.lock().await;
            let dev = live
                .get(dev_id)
                .ok_or_else(|| format!("Device '{dev_id}' is offline"))?;
            let spec = dev
                .tools
                .iter()
                .find(|t| t.name == full_name)
                .ok_or_else(|| format!("Tool '{full_name}' not authorized"))?;
            (dev.tx.clone(), Arc::clone(&dev.pending), spec.write)
        };

        if is_write {
            let res_name = input
                .get("resource")
                .and_then(Value::as_str)
                .unwrap_or("");
            if let Some(lid) = lease_id {
                let leases = self.leases.lock().await;
                let ok = leases.get(res_name).is_some_and(|l| {
                    l.lease_id == lid && l.expires_at > now_ms()
                });
                if !ok {
                    return Err("Invalid or expired resource lease".into());
                }
            }
        }

        let call_id = operation_id
            .map(str::to_owned)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let (resp_tx, resp_rx) = oneshot::channel();
        pending.lock().await.insert(call_id.clone(), resp_tx);
        let req = json!({
            "type": "invoke",
            "id": call_id,
            "callId": call_id,
            "operationId": call_id,
            "tool": raw_tool,
            "input": input,
        });
        tx.send(req.to_string())
            .map_err(|_| "Device socket closed".to_owned())?;
        let reply = tokio::time::timeout(std::time::Duration::from_secs(15), resp_rx)
            .await
            .map_err(|_| "Hardware tool timed out".to_owned())?
            .map_err(|_| "Hardware tool disconnected".to_owned())?;
        let out = reply
            .get("result")
            .cloned()
            .unwrap_or(reply);
        if let Some(op) = operation_id {
            self.idempotency.lock().await.insert(op.to_owned(), out.clone());
        }
        Ok(out)
    }

    pub async fn handle_rpc<F, Fut>(
        self: &Arc<Self>,
        runtime: &Arc<AgentRuntime>,
        req: &Value,
        on_switch: F,
        on_stop: Arc<dyn Fn() + Send + Sync>,
    ) -> Value
    where
        F: Fn(String, bool) -> Fut,
        Fut: std::future::Future<Output = Value>,
    {
        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let method = req.get("method").and_then(Value::as_str).unwrap_or("");
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        let res: Result<Value, (i64, String, &'static str)> = match method {
            "system.health" => Ok(json!({
                "boot": { "ready": true },
                "pid": std::process::id(),
                "platform": std::env::consts::OS,
                "engine": "rust",
                "availableEngines": { "node": true, "rust": true },
                "features": features_json("rust")
            })),
            "system.stop" => {
                if runtime.has_busy_sessions().await > 0 {
                    Err((1008, "Active tasks are running".into(), "RESOURCE_BUSY"))
                } else {
                    on_stop();
                    Ok(json!({"ok": true}))
                }
            }
            "system.switchEngine" => {
                let target = params
                    .get("engine")
                    .or_else(|| params.get("targetEngine"))
                    .and_then(Value::as_str)
                    .and_then(normalize_engine);
                match target {
                    Some(eng) => {
                        let force = params.get("force").and_then(Value::as_bool).unwrap_or(false);
                        let reply = on_switch(eng.to_owned(), force).await;
                        if reply.get("ok").and_then(Value::as_bool) == Some(false) {
                            let reason = if reply.get("code").and_then(Value::as_str) == Some("RESOURCE_BUSY") {
                                "RESOURCE_BUSY"
                            } else {
                                "OPERATION_FAILED"
                            };
                            Err((
                                1005,
                                reply
                                    .get("error")
                                    .and_then(Value::as_str)
                                    .unwrap_or("Switch failed")
                                    .to_owned(),
                                reason,
                            ))
                        } else {
                            Ok(reply)
                        }
                    }
                    None => Err((1002, "Invalid engine".into(), "INVALID_PARAMS")),
                }
            }
            "session.list" => Ok(json!({
                "items": runtime.list_sessions().await,
                "total": runtime.list_sessions().await.len(),
                "cursor": runtime.current_sequence().await
            })),
            "session.create" => runtime.create_session(&params).await
                .map_err(|e| (1002, e, "INVALID_PARAMS")),
            "session.get" => {
                let key = params
                    .get("sessionId")
                    .or_else(|| params.get("key"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                match runtime.get_view(key).await {
                    Some(v) => Ok(v),
                    None => Err((1002, "Unknown session".into(), "INVALID_PARAMS")),
                }
            }
            "session.send" => {
                let key = params
                    .get("sessionId")
                    .or_else(|| params.get("key"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let text = params
                    .get("text")
                    .or_else(|| params.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                runtime
                    .send_message(key, text)
                    .await
                    .map_err(|e| (1005, e, "OPERATION_FAILED"))
            }
            "session.stop" => {
                let key = params
                    .get("sessionId")
                    .or_else(|| params.get("key"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                Ok(json!({"ok": runtime.stop_session(key).await}))
            }
            "settings.get" => {
                let s = runtime.get_settings().await;
                Ok(json!({ "settings": redact_public_settings(&s) }))
            }
            "device.provision" => {
                let dev_id = params
                    .get("deviceId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_owned();
                if dev_id.is_empty() {
                    Err((1002, "deviceId is required".into(), "INVALID_PARAMS"))
                } else {
                    let mut raw_tok = [0u8; 32];
                    rand::thread_rng().fill_bytes(&mut raw_tok);
                    let token = hex::encode(raw_tok);
                    let rec = DeviceRecord {
                        id: dev_id.clone(),
                        token: token.clone(),
                        policy: params.get("policy").cloned().unwrap_or_else(|| json!({})),
                        revoked: false,
                        created_at: now_ms(),
                    };
                    self.devices.lock().await.insert(dev_id.clone(), rec);
                    self.persist_devices().await;
                    Ok(json!({
                        "deviceId": dev_id,
                        "deviceToken": token,
                        "createdAt": now_ms()
                    }))
                }
            }
            "device.list" => {
                let devs = self.devices.lock().await;
                let live = self.live.lock().await;
                let items: Vec<Value> = devs
                    .values()
                    .map(|d| {
                        json!({
                            "deviceId": d.id,
                            "online": live.contains_key(&d.id),
                            "revoked": d.revoked,
                            "policy": d.policy,
                            "createdAt": d.created_at
                        })
                    })
                    .collect();
                Ok(json!({"items": items, "total": items.len()}))
            }
            "device.revoke" => {
                let dev_id = params.get("deviceId").and_then(Value::as_str).unwrap_or("");
                let mut devs = self.devices.lock().await;
                if let Some(d) = devs.get_mut(dev_id) {
                    d.revoked = true;
                }
                drop(devs);
                self.live.lock().await.remove(dev_id);
                self.persist_devices().await;
                Ok(json!({"ok": true, "deviceId": dev_id}))
            }
            "tool.list" => {
                let tools = self.list_tools().await;
                let items: Vec<Value> = tools
                    .iter()
                    .map(|t| {
                        json!({
                            "name": t.name,
                            "description": t.description,
                            "write": t.write,
                            "parameters": t.parameters
                        })
                    })
                    .collect();
                Ok(json!({"items": items, "total": items.len()}))
            }
            "tool.lease" => {
                let resource = params
                    .get("resource")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let duration = params
                    .get("durationMs")
                    .and_then(Value::as_u64)
                    .unwrap_or(30_000)
                    .clamp(1_000, 300_000);
                if resource.is_empty() {
                    Err((1002, "resource is required".into(), "INVALID_PARAMS"))
                } else {
                    let lease_id = uuid::Uuid::new_v4().to_string();
                    let expires_at = now_ms() + duration;
                    self.leases.lock().await.insert(
                        resource.clone(),
                        ResourceLease {
                            lease_id: lease_id.clone(),
                            expires_at,
                        },
                    );
                    Ok(json!({
                        "leaseId": lease_id,
                        "resource": resource,
                        "expiresAt": expires_at
                    }))
                }
            }
            "tool.release" => {
                let resource = params.get("resource").and_then(Value::as_str).unwrap_or("");
                self.leases.lock().await.remove(resource);
                Ok(json!({"ok": true}))
            }
            "tool.invoke" => {
                let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                let input = params.get("input").cloned().unwrap_or_else(|| json!({}));
                let lease_id = params.get("leaseId").and_then(Value::as_str);
                let op_id = params.get("operationId").and_then(Value::as_str);
                self.invoke_tool(name, input, lease_id, op_id)
                    .await
                    .map_err(|e| (1005, e, "OPERATION_FAILED"))
            }
            _ => Err((
                -32601,
                format!("Method '{method}' is unavailable on the Rust backend"),
                "CAPABILITY_UNAVAILABLE",
            )),
        };

        match res {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err((code, message, reason)) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {
                    "code": code,
                    "message": message,
                    "data": { "reason": reason, "retryable": false }
                }
            }),
        }
    }
}

fn build_device_tools(device: &DeviceRecord, hello: &Value) -> Vec<ExternalToolSpec> {
    let mut out = Vec::new();
    let policy_tools = device.policy.get("tools").and_then(Value::as_object);
    if let Some(announced) = hello.get("tools").and_then(Value::as_array) {
        for t in announced {
            let Some(raw_name) = t.get("name").and_then(Value::as_str) else {
                continue;
            };
            let allowed = policy_tools.is_none_or(|pt| pt.contains_key(raw_name));
            if !allowed {
                continue;
            }
            let write = policy_tools
                .and_then(|pt| pt.get(raw_name))
                .and_then(|v| v.get("write"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            out.push(ExternalToolSpec {
                name: format!("micro__{}__{}", device.id, raw_name),
                description: t
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("Hardware device tool")
                    .to_owned(),
                parameters: t
                    .get("parameters")
                    .cloned()
                    .unwrap_or_else(|| json!({"type": "object", "properties": {}})),
                write,
            });
        }
    }
    out
}

#[allow(dead_code)]
pub async fn send_ws_pong<W: AsyncWrite + Unpin>(writer: &mut W, payload: &[u8]) {
    let _ = write_ws_frame(writer, 0xA, payload, false).await;
}
