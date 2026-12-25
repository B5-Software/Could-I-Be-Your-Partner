// SPDX-License-Identifier: GPL-3.0-or-later
//! Lightweight MCP client (stdio NDJSON + Streamable HTTP) for Rust baby backend.
use crate::llm::build_http_client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{Mutex, oneshot};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    #[serde(default = "default_transport")]
    pub transport: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(rename = "autoConnect", default)]
    pub auto_connect: bool,
}

fn default_transport() -> String {
    "stdio".into()
}

struct StdioConn {
    _child: Child,
    stdin: Mutex<ChildStdin>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    seq: Mutex<u64>,
}

#[allow(clippy::large_enum_variant)]
enum TransportConn {
    Stdio(StdioConn),
    Http { url: String, client: reqwest::Client, seq: Mutex<u64> },
}

pub struct McpManager {
    servers: Mutex<HashMap<String, Arc<TransportConn>>>,
    tools: Mutex<Vec<Value>>,
}

impl Default for McpManager {
    fn default() -> Self {
        Self::new()
    }
}

impl McpManager {
    pub fn new() -> Self {
        Self {
            servers: Mutex::new(HashMap::new()),
            tools: Mutex::new(Vec::new()),
        }
    }

    pub async fn connect_server(&self, cfg: &McpServerConfig) -> Result<usize, String> {
        let conn = if cfg.transport == "http" || !cfg.url.is_empty() {
            let client = build_http_client(30_000, None)?;
            Arc::new(TransportConn::Http {
                url: cfg.url.clone(),
                client,
                seq: Mutex::new(0),
            })
        } else {
            if cfg.command.trim().is_empty() {
                return Err("MCP stdio command is empty".into());
            }
            let mut cmd = Command::new(&cfg.command);
            cmd.args(&cfg.args)
                .envs(&cfg.env)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            #[cfg(windows)]
            {
                cmd.creation_flags(0x08000000);
            }
            let mut child = cmd.spawn().map_err(|e| format!("MCP spawn failed: {e}"))?;
            let stdin = child.stdin.take().ok_or("Missing MCP stdin")?;
            let stdout = child.stdout.take().ok_or("Missing MCP stdout")?;
            let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>> =
                Arc::new(Mutex::new(HashMap::new()));
            let pending_reader = Arc::clone(&pending);
            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(msg) = serde_json::from_str::<Value>(trimmed)
                        && let Some(id) = msg.get("id").and_then(Value::as_u64)
                        && let Some(tx) = pending_reader.lock().await.remove(&id)
                    {
                        let _ = tx.send(msg);
                    }
                }
            });
            Arc::new(TransportConn::Stdio(StdioConn {
                _child: child,
                stdin: Mutex::new(stdin),
                pending,
                seq: Mutex::new(0),
            }))
        };

        let _ = Self::rpc_call(
            &conn,
            "initialize",
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "cibyp-rust", "version": "0.1.0" }
            }),
        )
        .await?;

        let list_res = Self::rpc_call(&conn, "tools/list", json!({})).await?;
        let raw_tools = list_res
            .pointer("/result/tools")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let safe_server = sanitize_mcp_name(&cfg.name);
        let mut added = 0usize;
        {
            let mut lock = self.tools.lock().await;
            lock.retain(|t| t.get("_server").and_then(Value::as_str) != Some(safe_server.as_str()));
            for t in raw_tools {
                let raw_name = t.get("name").and_then(Value::as_str).unwrap_or("");
                if raw_name.is_empty() {
                    continue;
                }
                let full_name = format!("mcp__{safe_server}__{}", sanitize_mcp_name(raw_name));
                lock.push(json!({
                    "_server": safe_server,
                    "_rawName": raw_name,
                    "type": "function",
                    "function": {
                        "name": full_name,
                        "description": t.get("description").cloned().unwrap_or_else(|| json!("")),
                        "parameters": t.get("inputSchema").cloned().unwrap_or_else(|| json!({"type":"object","properties":{}}))
                    }
                }));
                added += 1;
            }
        }
        self.servers.lock().await.insert(safe_server, conn);
        Ok(added)
    }

    pub async fn tool_schemas(&self) -> Vec<Value> {
        self.tools
            .lock()
            .await
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "function": t["function"]
                })
            })
            .collect()
    }

    pub async fn call_tool(&self, prefixed_name: &str, args: &Value) -> Result<Value, String> {
        let entry = {
            let tools = self.tools.lock().await;
            tools
                .iter()
                .find(|t| t.pointer("/function/name").and_then(Value::as_str) == Some(prefixed_name))
                .cloned()
        }
        .ok_or_else(|| format!("Unknown MCP tool: {prefixed_name}"))?;
        let server_key = entry["_server"].as_str().unwrap_or("").to_owned();
        let raw_name = entry["_rawName"].as_str().unwrap_or("").to_owned();
        let conn = self
            .servers
            .lock()
            .await
            .get(&server_key)
            .cloned()
            .ok_or_else(|| format!("MCP server '{server_key}' not connected"))?;
        let res = Self::rpc_call(
            &conn,
            "tools/call",
            json!({ "name": raw_name, "arguments": args }),
        )
        .await?;
        if let Some(err) = res.get("error") {
            return Err(err.to_string());
        }
        Ok(res.get("result").cloned().unwrap_or(Value::Null))
    }

    async fn rpc_call(conn: &TransportConn, method: &str, params: Value) -> Result<Value, String> {
        match conn {
            TransportConn::Stdio(s) => {
                let id = {
                    let mut guard = s.seq.lock().await;
                    *guard += 1;
                    *guard
                };
                let (tx, rx) = oneshot::channel();
                s.pending.lock().await.insert(id, tx);
                let line = format!(
                    "{}\n",
                    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
                );
                {
                    let mut stdin = s.stdin.lock().await;
                    stdin
                        .write_all(line.as_bytes())
                        .await
                        .map_err(|e| e.to_string())?;
                    stdin.flush().await.map_err(|e| e.to_string())?;
                }
                tokio::time::timeout(std::time::Duration::from_secs(30), rx)
                    .await
                    .map_err(|_| "MCP call timed out".to_owned())?
                    .map_err(|_| "MCP server disconnected".to_owned())
            }
            TransportConn::Http { url, client, seq } => {
                let id = {
                    let mut guard = seq.lock().await;
                    *guard += 1;
                    *guard
                };
                let resp = client
                    .post(url)
                    .header("Accept", "application/json, text/event-stream")
                    .json(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;
                resp.json::<Value>().await.map_err(|e| e.to_string())
            }
        }
    }
}

fn sanitize_mcp_name(raw: &str) -> String {
    raw.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}
