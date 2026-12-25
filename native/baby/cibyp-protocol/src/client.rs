// SPDX-License-Identifier: GPL-3.0-or-later
//! Shared async HTTP + WebSocket client for /api/rpc and /api/events.
//! Used by both cibyp-tui and GUI V3 direct Rust mode (works with BOTH Node and Rust backends).
use crate::discovery::{BackendDiscovery, read_backend};
use crate::ws::{WsMessage, read_ws_frame, write_ws_frame, write_ws_text};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::{Method, Request};
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;

pub struct BackendClient {
    pub url: String,
    pub host_port: String,
    pub token: String,
    client_id: String,
    req_seq: AtomicU64,
}

impl BackendClient {
    pub fn new(url: &str, token: &str) -> Result<Self, String> {
        let parsed = url::Url::parse(url).map_err(|e| e.to_string())?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err("Invalid backend URL scheme".into());
        }
        let host = parsed.host_str().ok_or("Missing host")?;
        let port = parsed.port_or_known_default().ok_or("Missing port")?;
        Ok(Self {
            url: parsed.origin().ascii_serialization(),
            host_port: format!("{host}:{port}"),
            token: token.to_owned(),
            client_id: uuid::Uuid::new_v4().to_string(),
            req_seq: AtomicU64::new(0),
        })
    }

    pub fn from_discovery(user_data: &Path) -> Option<(Self, BackendDiscovery)> {
        let disc = read_backend(user_data)?;
        let client = Self::new(&disc.url, &disc.token).ok()?;
        Some((client, disc))
    }

    pub async fn get_json(&self, route: &str) -> Result<Value, String> {
        self.http_json(Method::GET, route, None).await
    }

    pub async fn post_json(&self, route: &str, body: Value) -> Result<Value, String> {
        self.http_json(Method::POST, route, Some(body)).await
    }

    async fn http_json(
        &self,
        method: Method,
        route: &str,
        body: Option<Value>,
    ) -> Result<Value, String> {
        let stream = TcpStream::connect(&self.host_port)
            .await
            .map_err(|e| format!("connect {}: {e}", self.host_port))?;
        let io = TokioIo::new(stream);
        let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
            .await
            .map_err(|e| e.to_string())?;
        tokio::spawn(async move {
            let _ = conn.await;
        });

        let payload_bytes = match body {
            Some(v) => Bytes::from(serde_json::to_vec(&v).map_err(|e| e.to_string())?),
            None => Bytes::new(),
        };
        let mut req_builder = Request::builder()
            .method(method)
            .uri(route)
            .header("Host", &self.host_port)
            .header("X-CIBYP-Client", "1");
        if !payload_bytes.is_empty() {
            req_builder = req_builder.header("Content-Type", "application/json");
        }
        if !self.token.is_empty() {
            req_builder = req_builder.header("Authorization", format!("Bearer {}", self.token));
        }
        let req = req_builder
            .body(Full::new(payload_bytes))
            .map_err(|e| e.to_string())?;

        let resp = sender
            .send_request(req)
            .await
            .map_err(|e| e.to_string())?;
        let status = resp.status();
        let collected = resp
            .into_body()
            .collect()
            .await
            .map_err(|e| e.to_string())?
            .to_bytes();
        let parsed: Value = serde_json::from_slice(&collected)
            .unwrap_or_else(|_| json!({"error": String::from_utf8_lossy(&collected).into_owned()}));
        if !status.is_success() {
            let msg = parsed
                .get("error")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
            return Err(msg);
        }
        Ok(parsed)
    }

    pub async fn rpc(&self, method: &str, args: Vec<Value>) -> Result<Value, String> {
        let seq = self.req_seq.fetch_add(1, Ordering::Relaxed) + 1;
        let id = format!("{}:{seq}", self.client_id);
        let reply = self
            .post_json("/api/rpc", json!({"id": id, "method": method, "args": args}))
            .await?;
        if let Some(err) = reply.get("error").and_then(Value::as_str) {
            return Err(err.to_owned());
        }
        Ok(reply.get("result").cloned().unwrap_or(Value::Null))
    }

    pub async fn snapshot(&self, metadata_only: bool) -> Result<Value, String> {
        let args = if metadata_only {
            vec![json!({"metadataOnly": true})]
        } else {
            vec![]
        };
        self.rpc("snapshot", args).await
    }

    pub async fn switch_engine(&self, engine: &str, force: bool) -> Result<Value, String> {
        self.rpc(
            "backend:switchEngine",
            vec![json!({"engine": engine, "force": force})],
        )
        .await
    }

    /// Subscribes to `/api/events?after=<sequence>` over RFC 6455 WebSocket.
    pub async fn subscribe_events(
        &self,
        after_sequence: u64,
    ) -> Result<mpsc::UnboundedReceiver<Value>, String> {
        let mut stream = TcpStream::connect(&self.host_port)
            .await
            .map_err(|e| format!("ws connect {}: {e}", self.host_port))?;
        let key_bytes: [u8; 16] = rand::random();
        let key = B64.encode(key_bytes);
        let auth_hdr = if !self.token.is_empty() {
            format!("Authorization: Bearer {}\r\n", self.token)
        } else {
            String::new()
        };
        let req = format!(
            "GET /api/events?after={after_sequence} HTTP/1.1\r\n\
             Host: {}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: {key}\r\n\
             Sec-WebSocket-Version: 13\r\n\
             {auth_hdr}\r\n",
            self.host_port
        );
        stream
            .write_all(req.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        let mut resp_buf = Vec::with_capacity(512);
        let mut byte = [0u8; 1];
        while !resp_buf.ends_with(b"\r\n\r\n") && resp_buf.len() < 8192 {
            let n = stream.read(&mut byte).await.map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("WebSocket handshake closed unexpectedly".into());
            }
            resp_buf.push(byte[0]);
        }
        let header_str = String::from_utf8_lossy(&resp_buf);
        if !header_str.starts_with("HTTP/1.1 101") {
            return Err(format!(
                "WebSocket upgrade rejected: {}",
                header_str.lines().next().unwrap_or("")
            ));
        }

        let (tx, rx) = mpsc::unbounded_channel();
        let token = self.token.clone();
        tokio::spawn(async move {
            let (mut reader, mut writer) = stream.into_split();
            if !token.is_empty() {
                let _ = write_ws_text(
                    &mut writer,
                    &json!({"type": "auth", "token": token}).to_string(),
                    true,
                )
                .await;
            }
            loop {
                match read_ws_frame(&mut reader).await {
                    Ok(Some(WsMessage::Text(txt))) => {
                        if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                            if tx.send(val).is_err() {
                                break;
                            }
                        }
                    }
                    Ok(Some(WsMessage::Ping(p))) => {
                        let _ = write_ws_frame(&mut writer, 0xA, &p, true).await;
                    }
                    Ok(Some(WsMessage::Close(_, _))) | Ok(None) | Err(_) => {
                        let _ = tx.send(json!({"type": "connection", "connected": false}));
                        break;
                    }
                    _ => {}
                }
            }
        });
        Ok(rx)
    }
}
