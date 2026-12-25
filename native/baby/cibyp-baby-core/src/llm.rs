// SPDX-License-Identifier: GPL-3.0-or-later
//! Streaming LLM client supporting OpenAI Chat Completions, OpenAI Responses,
//! and Anthropic Messages protocols with retries, proxies, and cancellation.
use crate::opencode;
use crate::proxy::ProxyConfig;
use cibyp_protocol::logging;
use futures::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::error::Error as StdError;
use std::time::{Duration, Instant};
use tokio::sync::watch;

#[derive(Clone, Debug)]
pub struct LlmConfig {
    pub provider: String,
    pub api_url: String,
    pub api_key: String,
    pub model: String,
    pub entry_id: String,
    pub context_length: u64,
    pub effort: String,
    pub max_tokens: u32,
    pub temperature: Option<f64>,
    pub timeout_ms: u64,
    pub proxy: ProxyConfig,
    pub proxy_url: Option<String>,
    auto_opencode_headers: bool,
    opencode_version: String,
    custom_headers: Value,
    session_id: Option<String>,
}

fn nonempty<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)?
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub fn reasoning_variants_for_model(provider: &str, model: &str) -> Vec<Value> {
    let m = model.to_ascii_lowercase();
    let p = provider.to_ascii_lowercase();
    let supports = m.starts_with("deepseek")
        || m.starts_with("o1")
        || m.starts_with("o3")
        || m.starts_with("o4")
        || m.starts_with("gpt-5")
        || m.contains("claude")
        || m.contains("gemini-2.5")
        || m.contains("gemini-3")
        || m.contains("qwen3")
        || m.contains("reason")
        || m.contains("thinking")
        || p.contains("anthropic")
        || p.contains("deepseek");
    if !supports {
        return Vec::new();
    }
    vec![
        json!({"id": "off", "label": "Off"}),
        json!({"id": "low", "label": "Low"}),
        json!({"id": "medium", "label": "Medium"}),
        json!({"id": "high", "label": "High"}),
        json!({"id": "xhigh", "label": "Max"}),
    ]
}

pub fn model_entries(llm: &Value) -> impl Iterator<Item = &Value> {
    llm.get("pool")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|entry| {
            entry.get("enabled") != Some(&Value::Bool(false))
                && nonempty(entry, "id").is_some()
                && nonempty(entry, "model").is_some()
        })
}

fn nonempty_limit(value: &Value, key: &str) -> Option<u64> {
    value.get(key)?.as_u64().filter(|&n| n > 0)
}

// Keep routing in sync with src/main/llm-providers.js.
fn opencode_endpoint(provider: &str, model: &str) -> &'static str {
    let model = model.to_ascii_lowercase();
    let go = provider == "opencode-go";
    let messages =
        model.starts_with("qwen3.") || model.starts_with(if go { "minimax-" } else { "claude-" });
    let responses = model.starts_with("gpt-5")
        || model.contains("muse-spark")
        || (go && (model.starts_with("grok-") || model.starts_with("codex")));
    match (go, messages, responses) {
        (true, true, _) => "https://opencode.ai/zen/go/v1/messages",
        (true, _, true) => "https://opencode.ai/zen/go/v1/responses",
        (true, _, _) => "https://opencode.ai/zen/go/v1/chat/completions",
        (false, true, _) => "https://opencode.ai/inference/anthropic/v1/messages",
        (false, _, true) => "https://opencode.ai/inference/openai/v1/responses",
        (false, _, _) => "https://opencode.ai/inference/openai/v1/chat/completions",
    }
}

// Mirror the desktop projection for clients still reading flat llm fields.
// The disk document and any provider-specific fields stay intact.
pub fn project_active_model(settings: &mut Value) {
    let Some(llm) = settings.get_mut("llm").filter(|v| v.is_object()) else {
        return;
    };
    let entry = model_entries(llm)
        .find(|e| e["id"] == llm["activeEntryId"])
        .or_else(|| model_entries(llm).next())
        .cloned();
    let Some(entry) = entry else { return };
    llm["activeEntryId"] = entry["id"].clone();
    llm["model"] = entry["model"].clone();
    if let Some(provider) = nonempty(&entry, "provider") {
        llm["provider"] = json!(provider);
    }
    llm["apiUrl"] = json!(nonempty(&entry, "apiUrl").unwrap_or_default());
    let key = if matches!(
        llm["provider"].as_str(),
        Some("opencode-zen" | "opencode-go")
    ) {
        "zenApiKey"
    } else {
        "apiKey"
    };
    if entry.get("apiKey").is_some() || key != "zenApiKey" {
        llm[key] = json!(entry["apiKey"].as_str().unwrap_or_default());
    }
    if let Some(n) = nonempty_limit(&entry, "contextLength") {
        llm["maxContextLength"] = json!(n);
    }
    if let Some(effort) = nonempty(&entry, "effort") {
        llm["reasoningEffort"] = json!(effort);
    }
}

impl LlmConfig {
    /// Resolve the model, credentials and limits together, including for session overrides.
    pub fn from_settings(settings: &Value, entry_id: Option<&str>) -> Self {
        Self::from_settings_with_effort(settings, entry_id, None)
    }

    pub fn from_settings_with_effort(
        settings: &Value,
        entry_id: Option<&str>,
        effort_override: Option<&str>,
    ) -> Self {
        let llm = settings.get("llm").unwrap_or(&Value::Null);
        let find = |id: &str| model_entries(llm).find(|e| e["id"] == id);
        let entry = entry_id
            .and_then(find)
            .or_else(|| nonempty(llm, "activeEntryId").and_then(find))
            .or_else(|| model_entries(llm).next());
        let source = entry.unwrap_or(llm);
        let provider = nonempty(source, "provider")
            .or_else(|| nonempty(llm, "provider"))
            .unwrap_or("openai-compat")
            .to_owned();
        let model = nonempty(source, "model").unwrap_or_default().to_owned();
        let entry_id = nonempty(source, "id").unwrap_or_default().to_owned();
        let effort = effort_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| nonempty(source, "effort"))
            .or_else(|| nonempty(llm, "reasoningEffort"))
            .unwrap_or("off")
            .to_owned();
        let context_length = nonempty_limit(source, "contextLength")
            .or_else(|| nonempty_limit(llm, "maxContextLength"))
            .unwrap_or(131072);
        let max_tokens = nonempty_limit(source, "maxResponseTokens")
            .or_else(|| nonempty_limit(llm, "maxResponseTokens"))
            .or_else(|| nonempty_limit(llm, "maxTokens"))
            .unwrap_or(8192)
            .clamp(256, 65536) as u32;
        // OpenCode uses a fixed gateway and Bearer auth even for Messages requests.
        // A pool entry must never inherit a different provider's URL or key.
        let (api_url, api_key) = if matches!(provider.as_str(), "opencode-go" | "opencode-zen") {
            let key = match entry {
                Some(e) => e
                    .get("apiKey")
                    .and_then(Value::as_str)
                    .or_else(|| nonempty(llm, "zenApiKey")),
                None => nonempty(llm, "zenApiKey").or_else(|| nonempty(llm, "apiKey")),
            };
            (
                opencode_endpoint(&provider, &model).to_owned(),
                key.unwrap_or_default().to_owned(),
            )
        } else {
            (
                nonempty(source, "apiUrl")
                    .unwrap_or_default()
                    .trim_end_matches('/')
                    .to_owned(),
                nonempty(source, "apiKey").unwrap_or_default().to_owned(),
            )
        };
        let temperature = llm.get("temperature").and_then(Value::as_f64);
        let timeout_ms = llm
            .get("timeoutMs")
            .and_then(Value::as_u64)
            .unwrap_or(120_000)
            .clamp(5_000, 600_000);
        let proxy = ProxyConfig::from_settings(settings);
        let proxy_url = proxy.effective_url();
        Self {
            entry_id,
            context_length,
            effort,
            provider,
            api_url,
            api_key,
            model,
            max_tokens,
            temperature,
            timeout_ms,
            proxy,
            proxy_url,
            auto_opencode_headers: source["autoOpencodeHeaders"]
                .as_bool()
                .or_else(|| llm["autoOpencodeHeaders"].as_bool())
                .unwrap_or(true),
            opencode_version: llm["opencodeVersion"]["version"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            custom_headers: source
                .get("customHeaders")
                .unwrap_or(&llm["customHeaders"])
                .clone(),
            session_id: None,
        }
    }

    pub(crate) fn bind_session(&mut self, sessions: &mut opencode::Sessions, key: &str) {
        if self.auto_opencode_headers
            && reqwest::Url::parse(&self.endpoint()).is_ok_and(|url| opencode::is_gateway(&url))
        {
            self.session_id = Some(sessions.resolve(key));
        }
    }

    fn request(&self, client: &reqwest::Client, body: &Value) -> Result<reqwest::Request, String> {
        let mut req = client
            .post(self.endpoint())
            .json(body)
            .build()
            .map_err(|e| e.to_string())?;
        let mut headers = HeaderMap::new();
        // Avoid gzip/brotli framing bugs on SSE streams from OpenAI-compatible proxies.
        headers.insert("accept-encoding", HeaderValue::from_static("identity"));
        headers.insert("accept", HeaderValue::from_static("text/event-stream, application/json"));
        if self.is_anthropic() {
            headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
        }
        if !self.api_key.is_empty() {
            let (name, value) = if self.is_anthropic() && !opencode::is_gateway(req.url()) {
                ("x-api-key", self.api_key.clone())
            } else {
                ("authorization", format!("Bearer {}", self.api_key))
            };
            let mut value = HeaderValue::from_str(&value).map_err(|_| "Invalid API key")?;
            value.set_sensitive(true);
            headers.insert(name, value);
        }
        if let Some(id) = &self.session_id
            && opencode::is_gateway(req.url())
        {
            opencode::add_headers(&mut headers, req.url(), &self.opencode_version, id);
        }
        // A user's explicit headers have the final say, including mixed-case names.
        let mut apply = |name: &str, value: &Value| {
            let Ok(name) = HeaderName::from_bytes(name.trim().as_bytes()) else {
                return;
            };
            let raw = match value {
                Value::String(s) => s.clone(),
                Value::Null => String::new(),
                v => v.to_string(),
            };
            if let Ok(mut value) = HeaderValue::from_str(&raw) {
                value.set_sensitive(true);
                headers.insert(name, value);
            }
        };
        match &self.custom_headers {
            Value::Array(list) => {
                for item in list {
                    if item["enabled"] != false
                        && let Some(name) = item["name"].as_str()
                    {
                        apply(name, &item["value"]);
                    }
                }
            }
            Value::Object(map) => {
                for (name, value) in map {
                    apply(name, value);
                }
            }
            _ => {}
        }
        req.headers_mut().extend(headers);
        Ok(req)
    }

    fn is_anthropic(&self) -> bool {
        let p = self.provider.to_ascii_lowercase();
        p.contains("anthropic")
            || self.api_url.contains("anthropic.com")
            || self.api_url.ends_with("/messages")
    }

    fn is_responses(&self) -> bool {
        let p = self.provider.to_ascii_lowercase();
        p.contains("responses") || self.api_url.ends_with("/responses")
    }

    fn endpoint(&self) -> String {
        if self.is_anthropic() {
            if self.api_url.ends_with("/messages") {
                self.api_url.clone()
            } else if self.api_url.is_empty() {
                "https://api.anthropic.com/v1/messages".into()
            } else if self.api_url.ends_with("/v1") {
                format!("{}/messages", self.api_url)
            } else {
                format!("{}/v1/messages", self.api_url)
            }
        } else if self.is_responses() {
            if self.api_url.ends_with("/responses") {
                self.api_url.clone()
            } else {
                format!("{}/responses", self.api_url)
            }
        } else if self.api_url.ends_with("/chat/completions") {
            self.api_url.clone()
        } else if self.api_url.is_empty() {
            "https://api.openai.com/v1/chat/completions".into()
        } else {
            format!("{}/chat/completions", self.api_url)
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TokenUsage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
    #[serde(default)]
    pub cached_tokens: u64,
    #[serde(default)]
    pub cache_creation_tokens: u64,
}

#[derive(Clone, Debug)]
pub struct LlmResponse {
    pub content: String,
    pub reasoning: String,
    pub tool_calls: Vec<ToolCall>,
    pub usage: TokenUsage,
}

#[derive(Clone, Debug)]
pub enum StreamDelta {
    Content(String),
    Reasoning(String),
}

pub fn build_http_client(
    timeout_ms: u64,
    proxy_url: Option<&str>,
) -> Result<reqwest::Client, String> {
    let proxy = ProxyConfig::from_single_url(proxy_url);
    build_http_client_with_proxy(timeout_ms, &proxy)
}

pub fn build_http_client_with_proxy(
    timeout_ms: u64,
    proxy: &ProxyConfig,
) -> Result<reqwest::Client, String> {
    http_builder(timeout_ms, proxy, false)?
        .build()
        .map_err(|e| e.to_string())
}

fn http_builder(
    timeout_ms: u64,
    proxy: &ProxyConfig,
    streaming: bool,
) -> Result<reqwest::ClientBuilder, String> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .user_agent("CIBYP-Rust-Baby/0.1");
    if streaming {
        // Use per-chunk read idle timeout so long reasoning / streaming turns are never killed
        // mid-response by a total body lifetime timeout.
        builder = builder.read_timeout(Duration::from_millis(timeout_ms));
    } else {
        builder = builder.timeout(Duration::from_millis(timeout_ms));
    }
    proxy.apply_to_builder(builder)
}

fn format_error_chain(err: &(dyn StdError + 'static)) -> String {
    let mut parts = vec![err.to_string()];
    let mut cur = err.source();
    while let Some(src) = cur {
        let s = src.to_string();
        if !parts.iter().any(|p| p == &s) {
            parts.push(s);
        }
        cur = src.source();
    }
    parts.join(" -> ")
}

fn extract_upstream_error(val: &Value) -> Option<String> {
    if let Some(err) = val.get("error") {
        if let Some(msg) = err.as_str().filter(|s| !s.trim().is_empty()) {
            return Some(msg.to_owned());
        }
        if let Some(msg) = err
            .get("message")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            let kind = err.get("type").or_else(|| err.get("code")).and_then(Value::as_str);
            return Some(match kind {
                Some(k) if !k.is_empty() => format!("[{k}] {msg}"),
                _ => msg.to_owned(),
            });
        }
        if !err.is_null() {
            return Some(err.to_string());
        }
    }
    if val.get("type").and_then(Value::as_str) == Some("response.failed") {
        if let Some(msg) = val
            .pointer("/response/error/message")
            .and_then(Value::as_str)
        {
            return Some(msg.to_owned());
        }
        return Some("Upstream response failed".into());
    }
    None
}

fn same_origin_redirect() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() < 10
            && attempt
                .previous()
                .first()
                .is_some_and(|url| url.origin() == attempt.url().origin())
        {
            attempt.follow()
        } else {
            attempt.stop()
        }
    })
}

pub async fn stream_completion<F>(
    cfg: &LlmConfig,
    messages: &[Value],
    tools: &[Value],
    mut cancel: watch::Receiver<bool>,
    mut on_delta: F,
) -> Result<LlmResponse, String>
where
    F: FnMut(StreamDelta) + Send,
{
    if *cancel.borrow() {
        return Err("Aborted".into());
    }
    let is_anthropic = cfg.is_anthropic();
    let endpoint = cfg.endpoint();
    let started = Instant::now();
    logging::info(
        "llm",
        format!(
            "request provider={} model={} endpoint={} effort={} proxyMode={} msgs={} tools={}",
            cfg.provider,
            cfg.model,
            endpoint,
            cfg.effort,
            cfg.proxy.mode,
            messages.len(),
            tools.len()
        ),
    );

    let base_body = if is_anthropic {
        build_anthropic_body(cfg, messages, tools)
    } else if cfg.is_responses() {
        build_responses_body(cfg, messages, tools)
    } else {
        build_openai_body(cfg, messages, tools)
    };

    let mut last_err = String::new();
    let mut raw_http1 = false;
    let mut disable_stream = false;

    for attempt in 0..3u32 {
        if *cancel.borrow() {
            return Err("Aborted".into());
        }
        let mut body = base_body.clone();
        if disable_stream {
            body["stream"] = json!(false);
            if let Some(obj) = body.as_object_mut() {
                obj.remove("stream_options");
            }
        }
        let mut builder = http_builder(cfg.timeout_ms, &cfg.proxy, !disable_stream)?
            .redirect(same_origin_redirect());
        if raw_http1 {
            builder = builder
                .http1_only()
                .no_gzip()
                .no_deflate()
                .no_brotli();
        }
        let active_client = builder.build().map_err(|e| e.to_string())?;
        let req = cfg.request(&active_client, &body)?;

        let resp = tokio::select! {
            _ = cancel.changed() => return Err("Aborted".into()),
            r = active_client.execute(req) => r,
        };
        let resp = match resp {
            Ok(r) => r,
            Err(e) => {
                let chain = format_error_chain(&e);
                logging::warn(
                    "llm",
                    format!("attempt {} transport error: {chain}", attempt + 1),
                );
                last_err = format!("LLM request failed: {chain}");
                raw_http1 = true;
                if attempt < 2 {
                    tokio::time::sleep(Duration::from_millis(400 * (1 << attempt))).await;
                    continue;
                }
                return Err(last_err);
            }
        };

        let status = resp.status();
        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let content_encoding = resp
            .headers()
            .get("content-encoding")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("identity")
            .to_owned();
        logging::debug(
            "llm",
            format!(
                "attempt {} response status={} ct='{}' ce='{}' stream={}",
                attempt + 1,
                status.as_u16(),
                content_type,
                content_encoding,
                !disable_stream
            ),
        );

        if !status.is_success() {
            let err_text = resp.text().await.unwrap_or_default();
            let parsed_msg = serde_json::from_str::<Value>(&err_text)
                .ok()
                .and_then(|v| extract_upstream_error(&v));
            let detail = parsed_msg
                .unwrap_or_else(|| err_text.chars().take(400).collect::<String>());
            last_err = format!("LLM HTTP {}: {detail}", status.as_u16());
            logging::warn("llm", format!("attempt {} {last_err}", attempt + 1));
            if matches!(status.as_u16(), 429 | 500 | 502 | 503 | 504) && attempt < 2 {
                tokio::time::sleep(Duration::from_millis(500 * (1 << attempt))).await;
                continue;
            }
            return Err(last_err);
        }

        // Plain JSON response (non-streaming gateway, error payload, or stream:false fallback).
        if disable_stream
            || (content_type.contains("application/json")
                && !content_type.contains("event-stream"))
        {
            let bytes = match resp.bytes().await {
                Ok(b) => b,
                Err(e) if attempt < 2 => {
                    let chain = format_error_chain(&e);
                    logging::warn(
                        "llm",
                        format!("attempt {} JSON body read error: {chain}", attempt + 1),
                    );
                    last_err = format!("Failed reading JSON response: {chain}");
                    raw_http1 = true;
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    continue;
                }
                Err(e) => return Err(format_error_chain(&e)),
            };
            let text = String::from_utf8_lossy(&bytes);
            let trimmed = text.trim_start_matches('\u{feff}').trim();
            let val: Value = serde_json::from_str(trimmed).map_err(|e| {
                let preview: String = trimmed.chars().take(240).collect();
                logging::error(
                    "llm",
                    format!("JSON parse failed: {e}; preview={preview:?}"),
                );
                format!("Invalid JSON response from LLM: {e}")
            })?;
            if let Some(up_err) = extract_upstream_error(&val) {
                logging::error("llm", format!("upstream JSON error: {up_err}"));
                return Err(format!("LLM error: {up_err}"));
            }
            let out = parse_non_streaming_response(&val, is_anthropic, &mut on_delta)?;
            logging::info(
                "llm",
                format!(
                    "completed (json) elapsed={}ms content={} reasoning={} tools={} tokens={}",
                    started.elapsed().as_millis(),
                    out.content.len(),
                    out.reasoning.len(),
                    out.tool_calls.len(),
                    out.usage.total_tokens
                ),
            );
            return Ok(out);
        }

        let mut stream = resp.bytes_stream();
        let mut raw_buf: Vec<u8> = Vec::with_capacity(8192);
        let mut raw_non_sse = String::new();
        let mut sse_data_lines: Vec<String> = Vec::new();
        let mut sse_event_name = String::new();
        let mut sse_events_parsed = 0usize;
        let mut malformed_events = 0usize;
        let mut total_bytes = 0usize;
        let mut content = String::new();
        let mut reasoning = String::new();
        let mut usage = TokenUsage::default();
        let mut tool_acc: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
        let mut anthropic_block_to_idx: BTreeMap<usize, usize> = BTreeMap::new();
        let mut stream_decode_err: Option<String> = None;
        let mut upstream_sse_err: Option<String> = None;

        'sse: loop {
            let next_chunk = tokio::select! {
                _ = cancel.changed() => {
                    if *cancel.borrow() {
                        return Err("Aborted".into());
                    }
                    continue;
                }
                c = stream.next() => c,
            };
            let Some(chunk_res) = next_chunk else {
                break;
            };
            let chunk = match chunk_res {
                Ok(c) => c,
                Err(e) => {
                    let chain = format_error_chain(&e);
                    if !content.is_empty() || !reasoning.is_empty() || !tool_acc.is_empty() {
                        logging::warn(
                            "llm",
                            format!(
                                "stream closed early after partial/complete output (bytes={total_bytes}, events={sse_events_parsed}): {chain}"
                            ),
                        );
                        break;
                    }
                    logging::warn(
                        "llm",
                        format!(
                            "attempt {} stream decode error (bytes={total_bytes}, ct='{content_type}', ce='{content_encoding}'): {chain}",
                            attempt + 1
                        ),
                    );
                    stream_decode_err = Some(chain);
                    break;
                }
            };
            total_bytes += chunk.len();
            raw_buf.extend_from_slice(&chunk);

            while let Some(pos) = raw_buf.iter().position(|&b| b == b'\n') {
                let mut line_bytes: Vec<u8> = raw_buf.drain(..=pos).collect();
                line_bytes.pop(); // '\n'
                if line_bytes.last() == Some(&b'\r') {
                    line_bytes.pop();
                }
                let line_owned = String::from_utf8_lossy(&line_bytes).into_owned();
                let line = line_owned.trim_start_matches('\u{feff}');
                match process_sse_line(
                    line,
                    is_anthropic,
                    &mut sse_event_name,
                    &mut sse_data_lines,
                    &mut raw_non_sse,
                    &mut sse_events_parsed,
                    &mut malformed_events,
                    &mut content,
                    &mut reasoning,
                    &mut usage,
                    &mut tool_acc,
                    &mut anthropic_block_to_idx,
                    &mut on_delta,
                ) {
                    SseAction::Continue => {}
                    SseAction::Done => break 'sse,
                    SseAction::Error(err) => {
                        upstream_sse_err = Some(err);
                        break 'sse;
                    }
                }
            }
        }

        // Flush any remaining trailing bytes (no final '\n') and buffered multi-line SSE payload.
        if upstream_sse_err.is_none() && !raw_buf.is_empty() {
            let tail = String::from_utf8_lossy(&raw_buf).into_owned();
            let tail_clean = tail.trim_start_matches('\u{feff}').trim_end_matches('\r');
            match process_sse_line(
                tail_clean,
                is_anthropic,
                &mut sse_event_name,
                &mut sse_data_lines,
                &mut raw_non_sse,
                &mut sse_events_parsed,
                &mut malformed_events,
                &mut content,
                &mut reasoning,
                &mut usage,
                &mut tool_acc,
                &mut anthropic_block_to_idx,
                &mut on_delta,
            ) {
                SseAction::Error(err) => upstream_sse_err = Some(err),
                _ => {}
            }
        }
        if upstream_sse_err.is_none() && !sse_data_lines.is_empty() {
            match flush_sse_event(
                is_anthropic,
                &mut sse_event_name,
                &mut sse_data_lines,
                &mut sse_events_parsed,
                &mut malformed_events,
                &mut content,
                &mut reasoning,
                &mut usage,
                &mut tool_acc,
                &mut anthropic_block_to_idx,
                &mut on_delta,
            ) {
                SseAction::Error(err) => upstream_sse_err = Some(err),
                _ => {}
            }
        }

        if let Some(err) = upstream_sse_err {
            logging::error("llm", format!("upstream SSE error: {err}"));
            return Err(format!("LLM error: {err}"));
        }

        // If gateway sent a plain JSON body with text/event-stream or text/plain (no `data:` lines).
        if sse_events_parsed == 0 && !raw_non_sse.trim().is_empty() {
            let trimmed = raw_non_sse.trim();
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                if let Some(up_err) = extract_upstream_error(&val) {
                    logging::error("llm", format!("upstream non-SSE error: {up_err}"));
                    return Err(format!("LLM error: {up_err}"));
                }
                let out = parse_non_streaming_response(&val, is_anthropic, &mut on_delta)?;
                logging::info(
                    "llm",
                    format!(
                        "completed (non-sse fallback) elapsed={}ms content={} tools={}",
                        started.elapsed().as_millis(),
                        out.content.len(),
                        out.tool_calls.len()
                    ),
                );
                return Ok(out);
            }
        }

        if let Some(err) = stream_decode_err {
            last_err = format!("Stream decode failed: {err}");
            if attempt == 0 {
                raw_http1 = true;
                logging::warn("llm", "retrying with HTTP/1.1 + disabled compression");
                tokio::time::sleep(Duration::from_millis(350)).await;
                continue;
            }
            if attempt == 1 {
                raw_http1 = true;
                disable_stream = true;
                logging::warn(
                    "llm",
                    "SSE stream still failing; falling back to non-streaming JSON request",
                );
                tokio::time::sleep(Duration::from_millis(450)).await;
                continue;
            }
            return Err(last_err);
        }

        if content.is_empty()
            && reasoning.is_empty()
            && tool_acc.is_empty()
            && malformed_events > 0
            && attempt < 2
        {
            raw_http1 = true;
            disable_stream = true;
            logging::warn(
                "llm",
                format!(
                    "SSE produced 0 content with {malformed_events} malformed chunks; retrying with stream=false"
                ),
            );
            continue;
        }

        let tool_calls = tool_acc
            .into_values()
            .filter(|(_, name, _)| !name.is_empty())
            .map(|(id, name, arguments)| ToolCall {
                id: if id.is_empty() {
                    format!("call_{}", uuid::Uuid::new_v4().simple())
                } else {
                    id
                },
                name,
                arguments: if arguments.is_empty() {
                    "{}".into()
                } else {
                    arguments
                },
            })
            .collect::<Vec<_>>();

        if usage.total_tokens == 0 {
            usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
        }
        logging::info(
            "llm",
            format!(
                "completed (sse) elapsed={}ms bytes={total_bytes} events={sse_events_parsed} malformed={malformed_events} content={} reasoning={} tools={} tokens={}",
                started.elapsed().as_millis(),
                content.len(),
                reasoning.len(),
                tool_calls.len(),
                usage.total_tokens
            ),
        );
        return Ok(LlmResponse {
            content,
            reasoning,
            tool_calls,
            usage,
        });
    }
    Err(last_err)
}

enum SseAction {
    Continue,
    Done,
    Error(String),
}

#[allow(clippy::too_many_arguments)]
fn process_sse_line<F: FnMut(StreamDelta)>(
    line: &str,
    is_anthropic: bool,
    sse_event_name: &mut String,
    sse_data_lines: &mut Vec<String>,
    raw_non_sse: &mut String,
    sse_events_parsed: &mut usize,
    malformed_events: &mut usize,
    content: &mut String,
    reasoning: &mut String,
    usage: &mut TokenUsage,
    tool_acc: &mut BTreeMap<usize, (String, String, String)>,
    anthropic_block_to_idx: &mut BTreeMap<usize, usize>,
    on_delta: &mut F,
) -> SseAction {
    if line.is_empty() {
        if !sse_data_lines.is_empty() {
            return flush_sse_event(
                is_anthropic,
                sse_event_name,
                sse_data_lines,
                sse_events_parsed,
                malformed_events,
                content,
                reasoning,
                usage,
                tool_acc,
                anthropic_block_to_idx,
                on_delta,
            );
        }
        sse_event_name.clear();
        return SseAction::Continue;
    }
    if line.starts_with(':') {
        return SseAction::Continue;
    }
    if let Some(ev_name) = line.strip_prefix("event:") {
        *sse_event_name = ev_name.trim().to_owned();
        return SseAction::Continue;
    }
    if line.starts_with("id:") || line.starts_with("retry:") {
        return SseAction::Continue;
    }
    if let Some(raw_data) = line.strip_prefix("data:") {
        let data = raw_data.strip_prefix(' ').unwrap_or(raw_data).trim();
        if data.is_empty() {
            return SseAction::Continue;
        }
        if data == "[DONE]" {
            sse_data_lines.clear();
            return SseAction::Done;
        }
        sse_data_lines.push(data.to_owned());
        // Fast path: flush immediately when single-line JSON is already complete so streaming
        // tokens arrive with zero buffering delay (also supports servers that omit blank lines).
        if sse_data_lines.len() == 1 && serde_json::from_str::<Value>(data).is_ok() {
            return flush_sse_event(
                is_anthropic,
                sse_event_name,
                sse_data_lines,
                sse_events_parsed,
                malformed_events,
                content,
                reasoning,
                usage,
                tool_acc,
                anthropic_block_to_idx,
                on_delta,
            );
        }
        return SseAction::Continue;
    }
    // Not a standard SSE field — collect up to 512 KiB in case the server sent plain JSON.
    if raw_non_sse.len() < 512 * 1024 {
        raw_non_sse.push_str(line);
        raw_non_sse.push('\n');
    }
    SseAction::Continue
}

#[allow(clippy::too_many_arguments)]
fn flush_sse_event<F: FnMut(StreamDelta)>(
    is_anthropic: bool,
    sse_event_name: &mut String,
    sse_data_lines: &mut Vec<String>,
    sse_events_parsed: &mut usize,
    malformed_events: &mut usize,
    content: &mut String,
    reasoning: &mut String,
    usage: &mut TokenUsage,
    tool_acc: &mut BTreeMap<usize, (String, String, String)>,
    anthropic_block_to_idx: &mut BTreeMap<usize, usize>,
    on_delta: &mut F,
) -> SseAction {
    let payload = sse_data_lines.join("\n");
    sse_data_lines.clear();
    let ev_name = std::mem::take(sse_event_name);
    let trimmed = payload.trim();
    if trimmed.is_empty() {
        return SseAction::Continue;
    }
    if trimmed == "[DONE]" {
        return SseAction::Done;
    }
    let ev = match serde_json::from_str::<Value>(trimmed) {
        Ok(v) => v,
        Err(e) => {
            *malformed_events += 1;
            if *malformed_events <= 3 {
                let preview: String = trimmed.chars().take(160).collect();
                logging::debug(
                    "llm",
                    format!("skipping malformed SSE JSON ({e}): {preview:?}"),
                );
            }
            return SseAction::Continue;
        }
    };
    *sse_events_parsed += 1;
    if ev_name == "error"
        || ev.get("type").and_then(Value::as_str) == Some("error")
        || ev.get("type").and_then(Value::as_str) == Some("response.failed")
        || ev.get("error").is_some_and(|e| !e.is_null())
    {
        if let Some(msg) = extract_upstream_error(&ev) {
            return SseAction::Error(msg);
        }
    }
    if is_anthropic {
        let done = ev.get("type").and_then(Value::as_str) == Some("message_stop");
        consume_anthropic_event(
            &ev,
            content,
            reasoning,
            usage,
            tool_acc,
            anthropic_block_to_idx,
            on_delta,
        );
        if done {
            return SseAction::Done;
        }
    } else {
        let done = ev.get("type").and_then(Value::as_str) == Some("response.completed");
        consume_openai_event(&ev, content, reasoning, usage, tool_acc, on_delta);
        if done {
            return SseAction::Done;
        }
    }
    SseAction::Continue
}

fn build_openai_body(cfg: &LlmConfig, messages: &[Value], tools: &[Value]) -> Value {
    let model = cfg.model.to_ascii_lowercase();
    let mut wire_messages = messages.to_vec();
    for message in &mut wire_messages {
        let Some(fields) = message.as_object_mut() else {
            continue;
        };
        fields.remove("id");
        fields.remove("timestamp");
        let reasoning = fields.remove("reasoning");
        let summary = fields
            .remove("reasoningKind")
            .as_ref()
            .and_then(Value::as_str)
            == Some("summary");
        if model.starts_with("deepseek")
            && !summary
            && fields.get("role").and_then(Value::as_str) == Some("assistant")
            && let Some(Value::String(text)) = reasoning
        {
            fields
                .entry("reasoning_content")
                .or_insert(Value::String(text));
        }
    }
    let mut body = json!({
        "model": cfg.model,
        "messages": wire_messages,
        "max_tokens": cfg.max_tokens,
        "stream": true,
        "stream_options": { "include_usage": true }
    });
    if model.starts_with("deepseek") {
        match cfg.effort.as_str() {
            "off" => body["thinking"] = json!({"type": "disabled"}),
            "low" | "medium" | "high" | "xhigh" | "max" => {
                body["reasoning_effort"] = json!(cfg.effort);
                if !model.contains("reasoner") && !model.contains("-r1") {
                    body["thinking"] = json!({"type": "enabled"});
                }
            }
            _ => {}
        }
    } else if matches!(cfg.effort.as_str(), "low" | "medium" | "high" | "xhigh" | "max")
        && (model.starts_with("o1")
            || model.starts_with("o3")
            || model.starts_with("o4")
            || model.starts_with("gpt-5")
            || model.contains("thinking")
            || model.contains("reason")
            || model.contains("qwen3")
            || model.contains("gemini-2.5")
            || model.contains("gemini-3"))
    {
        body["reasoning_effort"] = json!(if cfg.effort == "max" { "high" } else { cfg.effort.as_str() });
    }
    if let Some(temp) = cfg.temperature {
        body["temperature"] = json!(temp);
    }
    if !tools.is_empty() {
        body["tools"] = Value::Array(tools.to_vec());
        body["tool_choice"] = json!("auto");
    }
    body
}

fn build_responses_body(cfg: &LlmConfig, messages: &[Value], tools: &[Value]) -> Value {
    let mut body = json!({
        "model": cfg.model,
        "input": messages,
        "max_output_tokens": cfg.max_tokens,
        "stream": true
    });
    if matches!(cfg.effort.as_str(), "low" | "medium" | "high" | "xhigh" | "max") {
        body["reasoning"] = json!({
            "effort": if cfg.effort == "max" { "high" } else { cfg.effort.as_str() },
            "summary": "auto"
        });
    }
    if !tools.is_empty() {
        let converted: Vec<Value> = tools
            .iter()
            .filter_map(|t| {
                let f = t.get("function")?;
                Some(json!({
                    "type": "function",
                    "name": f.get("name")?,
                    "description": f.get("description").cloned().unwrap_or(json!("")),
                    "parameters": f.get("parameters").cloned().unwrap_or(json!({"type":"object","properties":{}}))
                }))
            })
            .collect();
        body["tools"] = Value::Array(converted);
    }
    body
}

fn build_anthropic_body(cfg: &LlmConfig, messages: &[Value], tools: &[Value]) -> Value {
    let mut system_parts = Vec::new();
    let mut conv = Vec::new();
    let convert_content = |c: &Value| -> Value {
        if let Some(s) = c.as_str() {
            return json!(s);
        }
        if let Some(parts) = c.as_array() {
            let mut blocks = Vec::new();
            for p in parts {
                match p.get("type").and_then(Value::as_str).unwrap_or("") {
                    "text" => {
                        if let Some(t) = p.get("text").and_then(Value::as_str) {
                            blocks.push(json!({"type": "text", "text": t}));
                        }
                    }
                    "image_url" => {
                        if let Some(url) = p
                            .pointer("/image_url/url")
                            .or_else(|| p.get("image_url"))
                            .and_then(Value::as_str)
                            && let Some(rest) = url.strip_prefix("data:")
                            && let Some((mime, b64)) = rest.split_once(";base64,")
                        {
                            blocks.push(json!({
                                "type": "image",
                                "source": {
                                    "type": "base64",
                                    "media_type": mime,
                                    "data": b64
                                }
                            }));
                        }
                    }
                    _ => {}
                }
            }
            if !blocks.is_empty() {
                return Value::Array(blocks);
            }
        }
        json!("")
    };
    for m in messages {
        let role = m.get("role").and_then(Value::as_str).unwrap_or("user");
        let text = m.get("content").and_then(Value::as_str).unwrap_or("");
        if role == "system" {
            if !text.is_empty() {
                system_parts.push(text.to_owned());
            }
        } else if role == "tool" {
            let call_id = m
                .get("tool_call_id")
                .and_then(Value::as_str)
                .unwrap_or("call_0");
            conv.push(json!({
                "role": "user",
                "content": [{
                    "type": "tool_result",
                    "tool_use_id": call_id,
                    "content": text
                }]
            }));
        } else if role == "assistant" && m.get("tool_calls").and_then(Value::as_array).is_some() {
            let mut blocks = Vec::new();
            if !text.is_empty() {
                blocks.push(json!({"type": "text", "text": text}));
            }
            if let Some(tcs) = m.get("tool_calls").and_then(Value::as_array) {
                for tc in tcs {
                    let id = tc.get("id").and_then(Value::as_str).unwrap_or("call_0");
                    let name = tc
                        .pointer("/function/name")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let args_str = tc
                        .pointer("/function/arguments")
                        .and_then(Value::as_str)
                        .unwrap_or("{}");
                    let input: Value = serde_json::from_str(args_str).unwrap_or_else(|_| json!({}));
                    blocks.push(json!({
                        "type": "tool_use",
                        "id": id,
                        "name": name,
                        "input": input
                    }));
                }
            }
            conv.push(json!({"role": "assistant", "content": blocks}));
        } else {
            conv.push(json!({"role": role, "content": convert_content(&m["content"])}));
        }
    }
    let mut body = json!({
        "model": cfg.model,
        "max_tokens": cfg.max_tokens,
        "stream": true,
        "messages": conv,
    });
    if matches!(cfg.effort.as_str(), "low" | "medium" | "high" | "xhigh" | "max") {
        let budget: u32 = match cfg.effort.as_str() {
            "low" => 2048,
            "medium" => 6144,
            "high" => 12288,
            _ => 24576,
        };
        body["thinking"] = json!({"type": "enabled", "budget_tokens": budget});
        if cfg.max_tokens <= budget {
            body["max_tokens"] = json!(budget + 4096);
        }
    }
    if !system_parts.is_empty() {
        body["system"] = json!(system_parts.join("\n\n"));
    }
    if !tools.is_empty() {
        let converted: Vec<Value> = tools
            .iter()
            .filter_map(|t| {
                let f = t.get("function")?;
                Some(json!({
                    "name": f.get("name")?,
                    "description": f.get("description").cloned().unwrap_or(json!("")),
                    "input_schema": f.get("parameters").cloned().unwrap_or(json!({"type":"object","properties":{}}))
                }))
            })
            .collect();
        body["tools"] = Value::Array(converted);
    }
    body
}

fn consume_openai_event<F: FnMut(StreamDelta)>(
    ev: &Value,
    content: &mut String,
    reasoning: &mut String,
    usage: &mut TokenUsage,
    tool_acc: &mut BTreeMap<usize, (String, String, String)>,
    on_delta: &mut F,
) {
    if let Some(u) = ev.get("usage") {
        if let Some(pt) = u.get("prompt_tokens").and_then(Value::as_u64) {
            usage.prompt_tokens = pt;
        }
        if let Some(ct) = u.get("completion_tokens").and_then(Value::as_u64) {
            usage.completion_tokens = ct;
        }
        if let Some(tt) = u.get("total_tokens").and_then(Value::as_u64) {
            usage.total_tokens = tt;
        }
        if let Some(cached) = u
            .pointer("/prompt_tokens_details/cached_tokens")
            .or_else(|| u.get("prompt_cache_hit_tokens"))
            .or_else(|| u.get("cache_read_input_tokens"))
            .and_then(Value::as_u64)
        {
            usage.cached_tokens = cached;
        }
        if let Some(cc) = u.get("cache_creation_input_tokens").and_then(Value::as_u64) {
            usage.cache_creation_tokens = cc;
        }
    }
    // OpenAI Responses API events
    if let Some(kind) = ev.get("type").and_then(Value::as_str) {
        if kind == "response.output_text.delta"
            && let Some(d) = ev.get("delta").and_then(Value::as_str)
            && !d.is_empty()
        {
            content.push_str(d);
            on_delta(StreamDelta::Content(d.to_owned()));
        } else if matches!(
            kind,
            "response.reasoning_summary_text.delta" | "response.reasoning_text.delta"
        ) && let Some(d) = ev.get("delta").and_then(Value::as_str)
            && !d.is_empty()
        {
            reasoning.push_str(d);
            on_delta(StreamDelta::Reasoning(d.to_owned()));
        } else if kind == "response.function_call_arguments.delta" {
            let idx = ev.get("output_index").and_then(Value::as_u64).unwrap_or(0) as usize;
            let entry = tool_acc.entry(idx).or_default();
            if let Some(d) = ev.get("delta").and_then(Value::as_str) {
                entry.2.push_str(d);
            }
        } else if kind == "response.output_item.added"
            && ev.pointer("/item/type").and_then(Value::as_str) == Some("function_call")
        {
            let idx = ev.get("output_index").and_then(Value::as_u64).unwrap_or(0) as usize;
            let entry = tool_acc.entry(idx).or_default();
            if let Some(id) = ev.pointer("/item/call_id").and_then(Value::as_str) {
                entry.0 = id.to_owned();
            }
            if let Some(name) = ev.pointer("/item/name").and_then(Value::as_str) {
                entry.1 = name.to_owned();
            }
        } else if kind == "response.completed" {
            if let Some(u) = ev.pointer("/response/usage") {
                if let Some(pt) = u.get("input_tokens").and_then(Value::as_u64) {
                    usage.prompt_tokens = pt;
                }
                if let Some(ct) = u.get("output_tokens").and_then(Value::as_u64) {
                    usage.completion_tokens = ct;
                }
                if let Some(tt) = u.get("total_tokens").and_then(Value::as_u64) {
                    usage.total_tokens = tt;
                }
                if let Some(cached) = u
                    .pointer("/input_tokens_details/cached_tokens")
                    .and_then(Value::as_u64)
                {
                    usage.cached_tokens = cached;
                }
            }
        }
        return;
    }

    let Some(delta) = ev
        .pointer("/choices/0/delta")
        .or_else(|| ev.pointer("/choices/0/message"))
    else {
        return;
    };
    if let Some(rc) = delta
        .get("reasoning_content")
        .or_else(|| delta.get("reasoning"))
        .or_else(|| delta.get("thinking"))
        .and_then(Value::as_str)
        && !rc.is_empty()
    {
        reasoning.push_str(rc);
        on_delta(StreamDelta::Reasoning(rc.to_owned()));
    }
    if let Some(c) = delta.get("content").and_then(Value::as_str) {
        if !c.is_empty() {
            content.push_str(c);
            on_delta(StreamDelta::Content(c.to_owned()));
        }
    } else if let Some(parts) = delta.get("content").and_then(Value::as_array) {
        for part in parts {
            if let Some(t) = part
                .get("text")
                .or_else(|| part.get("content"))
                .and_then(Value::as_str)
                && !t.is_empty()
            {
                content.push_str(t);
                on_delta(StreamDelta::Content(t.to_owned()));
            }
        }
    }
    if let Some(tcs) = delta.get("tool_calls").and_then(Value::as_array) {
        for (pos, tc) in tcs.iter().enumerate() {
            let idx = tc.get("index").and_then(Value::as_u64).unwrap_or(pos as u64) as usize;
            let entry = tool_acc.entry(idx).or_default();
            if let Some(id) = tc.get("id").and_then(Value::as_str)
                && !id.is_empty()
            {
                entry.0 = id.to_owned();
            }
            if let Some(name) = tc.pointer("/function/name").and_then(Value::as_str)
                && !name.is_empty()
            {
                entry.1.push_str(name);
            }
            if let Some(args_val) = tc.pointer("/function/arguments") {
                if let Some(s) = args_val.as_str() {
                    entry.2.push_str(s);
                } else if args_val.is_object() {
                    entry.2 = args_val.to_string();
                }
            }
        }
    }
}

fn consume_anthropic_event<F: FnMut(StreamDelta)>(
    ev: &Value,
    content: &mut String,
    reasoning: &mut String,
    usage: &mut TokenUsage,
    tool_acc: &mut BTreeMap<usize, (String, String, String)>,
    block_to_idx: &mut BTreeMap<usize, usize>,
    on_delta: &mut F,
) {
    match ev.get("type").and_then(Value::as_str).unwrap_or("") {
        "message_start" => {
            if let Some(pt) = ev
                .pointer("/message/usage/input_tokens")
                .and_then(Value::as_u64)
            {
                let cr = ev
                    .pointer("/message/usage/cache_read_input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let cc = ev
                    .pointer("/message/usage/cache_creation_input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                usage.prompt_tokens = pt.saturating_add(cr).saturating_add(cc);
                usage.cached_tokens = cr;
                usage.cache_creation_tokens = cc;
            }
        }
        "message_delta" => {
            if let Some(ct) = ev.pointer("/usage/output_tokens").and_then(Value::as_u64) {
                usage.completion_tokens = ct;
            }
        }
        "content_block_start" => {
            let block_idx = ev.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
            if ev.pointer("/content_block/type").and_then(Value::as_str) == Some("tool_use") {
                let id = ev
                    .pointer("/content_block/id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let name = ev
                    .pointer("/content_block/name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let next_idx = tool_acc.len();
                block_to_idx.insert(block_idx, next_idx);
                tool_acc.insert(next_idx, (id, name, String::new()));
            }
        }
        "content_block_delta" => {
            let block_idx = ev.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
            let delta = ev.get("delta").unwrap_or(&Value::Null);
            match delta.get("type").and_then(Value::as_str).unwrap_or("") {
                "text_delta" => {
                    if let Some(t) = delta.get("text").and_then(Value::as_str)
                        && !t.is_empty()
                    {
                        content.push_str(t);
                        on_delta(StreamDelta::Content(t.to_owned()));
                    }
                }
                "thinking_delta" => {
                    if let Some(t) = delta.get("thinking").and_then(Value::as_str)
                        && !t.is_empty()
                    {
                        reasoning.push_str(t);
                        on_delta(StreamDelta::Reasoning(t.to_owned()));
                    }
                }
                "input_json_delta" => {
                    if let Some(&ti) = block_to_idx.get(&block_idx)
                        && let Some(entry) = tool_acc.get_mut(&ti)
                        && let Some(pj) = delta.get("partial_json").and_then(Value::as_str)
                    {
                        entry.2.push_str(pj);
                    }
                }
                _ => {}
            }
        }
        _ => {}
    }
}

fn parse_non_streaming_response<F: FnMut(StreamDelta)>(
    val: &Value,
    is_anthropic: bool,
    on_delta: &mut F,
) -> Result<LlmResponse, String> {
    let mut content = String::new();
    let mut reasoning = String::new();
    let mut tool_calls = Vec::new();
    let mut usage = TokenUsage::default();

    if is_anthropic {
        if let Some(blocks) = val.get("content").and_then(Value::as_array) {
            for b in blocks {
                match b.get("type").and_then(Value::as_str).unwrap_or("") {
                    "text" => {
                        if let Some(t) = b.get("text").and_then(Value::as_str) {
                            content.push_str(t);
                        }
                    }
                    "thinking" => {
                        if let Some(t) = b.get("thinking").and_then(Value::as_str) {
                            reasoning.push_str(t);
                        }
                    }
                    "tool_use" => {
                        let id = b.get("id").and_then(Value::as_str).unwrap_or("").to_owned();
                        let name = b
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned();
                        let arguments = b
                            .get("input")
                            .map(|v| v.to_string())
                            .unwrap_or_else(|| "{}".into());
                        if !name.is_empty() {
                            tool_calls.push(ToolCall {
                                id,
                                name,
                                arguments,
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
        usage.prompt_tokens = val
            .pointer("/usage/input_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        usage.completion_tokens = val
            .pointer("/usage/output_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
    } else if let Some(msg) = val.pointer("/choices/0/message") {
        if let Some(c) = msg.get("content").and_then(Value::as_str) {
            content.push_str(c);
        }
        if let Some(r) = msg
            .get("reasoning_content")
            .or_else(|| msg.get("reasoning"))
            .and_then(Value::as_str)
        {
            reasoning.push_str(r);
        }
        if let Some(tcs) = msg.get("tool_calls").and_then(Value::as_array) {
            for tc in tcs {
                let id = tc
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let name = tc
                    .pointer("/function/name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let arguments = tc
                    .pointer("/function/arguments")
                    .and_then(Value::as_str)
                    .unwrap_or("{}")
                    .to_owned();
                if !name.is_empty() {
                    tool_calls.push(ToolCall {
                        id,
                        name,
                        arguments,
                    });
                }
            }
        }
        usage.prompt_tokens = val
            .pointer("/usage/prompt_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        usage.completion_tokens = val
            .pointer("/usage/completion_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
    }
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
    if !reasoning.is_empty() {
        on_delta(StreamDelta::Reasoning(reasoning.clone()));
    }
    if !content.is_empty() {
        on_delta(StreamDelta::Content(content.clone()));
    }
    Ok(LlmResponse {
        content,
        reasoning,
        tool_calls,
        usage,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deepseek_tool_followup_uses_provider_fields_without_changing_history() {
        let mut cfg = LlmConfig::from_settings(
            &json!({"llm":{"provider":"opencode-go","model":"deepseek-v4.1-flash","reasoningEffort":"high"}}),
            None,
        );
        let messages = [
            json!({"role":"assistant","id":"local","timestamp":123,"reasoning":"fixture","tool_calls":[{"id":"call_1"}]}),
        ];
        let body = build_openai_body(&cfg, &messages, &[]);
        assert_eq!(body["reasoning_effort"], "high");
        let m = &body["messages"][0];
        assert_eq!(m["reasoning_content"], "fixture");
        assert!(
            m.get("reasoning").is_none() && m.get("id").is_none() && m.get("timestamp").is_none()
        );
        assert_eq!(m["tool_calls"][0]["id"], "call_1");
        assert_eq!(messages[0]["id"], "local");
        cfg.effort = "off".into();
        assert_eq!(
            build_openai_body(&cfg, &messages, &[])["thinking"]["type"],
            "disabled"
        );
    }

    #[allow(deprecated)]
    fn install_tls() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }

    #[tokio::test]
    async fn opencode_routes_each_turn_and_retry_on_the_wire() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        install_tls();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local = format!("http://{}/test", server.local_addr().unwrap());
        let file = std::env::temp_dir().join(format!("cibyp-{}.json", uuid::Uuid::new_v4()));
        let mut sessions = opencode::Sessions::load(file.clone());
        let settings = json!({"llm":{
            "provider":"opencode-go","model":"deepseek-v4","zenApiKey":"test",
            "opencodeVersion":{"version":"2.6.7"},
            "customHeaders":[{"name":"X-Test","value":"fixture"},{"name":"X-OpenCode-Session","value":"off","enabled":false}]
        }});
        let mut cfg = LlmConfig::from_settings(&settings, None);
        cfg.bind_session(&mut sessions, "chat-a");
        let id = sessions.resolve("chat-a");
        assert!(
            regex::Regex::new("^ses_[a-f0-9]{12}[A-Za-z0-9]{14}$")
                .unwrap()
                .is_match(&id)
        );
        assert_ne!(sessions.resolve("chat-b"), id);
        let mut attempts = std::collections::HashSet::new();
        for _ in 0..2 {
            let mut request = cfg.request(&client, &json!({})).unwrap();
            assert_eq!(
                request.url().as_str(),
                "https://opencode.ai/zen/go/v1/chat/completions"
            );
            // Divert the fully constructed request to loopback before any network I/O.
            *request.url_mut() = local.parse().unwrap();
            let receive = async {
                let (socket, _) = server.accept().await.unwrap();
                let mut reader = BufReader::new(socket);
                let mut headers = std::collections::HashMap::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).await.unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    if let Some((k, v)) = line.split_once(':') {
                        assert!(
                            headers
                                .insert(k.to_lowercase(), v.trim().to_owned())
                                .is_none()
                        );
                    }
                }
                reader
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .await
                    .unwrap();
                headers
            };
            let (resp, headers) = tokio::join!(client.execute(request), receive);
            assert!(resp.unwrap().status().is_success());
            assert_eq!(headers["user-agent"], "opencode/latest/2.6.7/cli");
            assert_eq!(headers["authorization"], "Bearer test");
            assert_eq!(headers["x-test"], "fixture");
            assert_eq!(headers["x-opencode-client"], "cli");
            assert_eq!(headers["x-opencode-project"], "global");
            for key in [
                "x-opencode-session",
                "x-opencode-session-id",
                "x-session-id",
                "x-session-affinity",
            ] {
                assert_eq!(headers[key], id);
            }
            assert!(headers["x-opencode-request"].starts_with("msg_"));
            assert!(attempts.insert(headers["x-opencode-request"].clone()));
        }
        let mut restored = opencode::Sessions::load(file.clone());
        assert_eq!(restored.resolve("chat-a"), id);
        assert_eq!(restored.resolve(&id), id);
        let disk = std::fs::read_to_string(&file).unwrap();
        assert!(!disk.contains("chat-a"));
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn opencode_headers_respect_origin_auth_and_overrides() {
        install_tls();
        let client = build_http_client(5000, None).unwrap();
        let mut sessions =
            opencode::Sessions::load(std::env::temp_dir().join("cibyp-unused-routing.json"));
        let mut request = |llm: Value| {
            let mut cfg = LlmConfig::from_settings(&json!({"llm":llm}), None);
            cfg.bind_session(&mut sessions, "ses_012345abcdef0123456789ABCD");
            cfg.request(&client, &json!({})).unwrap()
        };
        for url in [
            "http://opencode.ai/v1",
            "https://notopencode.ai",
            "https://opencode.ai.example.com",
            "http://127.0.0.1:8080",
        ] {
            assert!(
                !request(json!({"apiUrl":url}))
                    .headers()
                    .contains_key("x-opencode-session")
            );
        }
        let off = request(
            json!({"pool":[{"id":"go","provider":"opencode-go","model":"deepseek","autoOpencodeHeaders":false}]}),
        );
        assert!(!off.headers().contains_key("x-opencode-session"));
        let zen = request(
            json!({"provider":"opencode-zen","model":"claude-x","customHeaders":{"uSER-agent":"override"}}),
        );
        assert_eq!(zen.headers()["user-agent"], "override");
        assert_eq!(
            zen.headers()["x-opencode-session"],
            "ses_012345abcdef0123456789ABCD"
        );
        assert!(!zen.headers().contains_key("authorization"));
        assert!(!zen.headers().contains_key("x-api-key"));
        let go = request(json!({"provider":"opencode-go","model":"gpt-5"}));
        assert_eq!(go.headers()["authorization"], "Bearer public");
        assert!(go.url().path().ends_with("/responses"));
        assert_eq!(
            go.headers()["x-opencode-session"],
            zen.headers()["x-opencode-session"]
        );
    }

    #[test]
    fn resolves_opencode_pool_and_legacy_credentials_without_crossing_providers() {
        let mut settings = json!({"llm":{
            "provider":"openai-compat","apiKey":"old","apiUrl":"http://local.invalid",
            "model":"stale","activeEntryId":"go","pool":[
                {"id":"custom","provider":"openai-compat","model":"local","apiUrl":"http://localhost/v1"},
                {"id":"go","provider":"opencode-go","model":"deepseek-v4","apiKey":"pool-key","contextLength":1000000}
            ]
        }});
        project_active_model(&mut settings);
        assert_eq!(settings["llm"]["model"], "deepseek-v4");
        let cfg = LlmConfig::from_settings(&settings, None);
        assert_eq!(cfg.context_length, 1000000);
        assert_eq!(
            cfg.endpoint(),
            "https://opencode.ai/zen/go/v1/chat/completions"
        );
        assert_eq!(cfg.api_key, "pool-key");
        let local = LlmConfig::from_settings(&settings, Some("custom"));
        assert_eq!(local.endpoint(), "http://localhost/v1/chat/completions");
        assert!(local.api_key.is_empty());
        let legacy = json!({"llm":{"provider":"opencode-zen","model":"claude-demo","zenApiKey":"zen-key","apiKey":"old"}});
        let cfg = LlmConfig::from_settings(&legacy, None);
        assert!(cfg.is_anthropic());
        assert_eq!(cfg.api_key, "zen-key");
        assert_eq!(
            cfg.endpoint(),
            "https://opencode.ai/inference/anthropic/v1/messages"
        );
    }

    #[tokio::test]
    async fn sse_handles_split_utf8_chinese_trailing_eof_and_plain_json_fallback() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        install_tls();

        // Case 1: Split 3-byte UTF-8 Chinese character ("你好世界") across two TCP chunks
        // plus final data line without trailing '\n'.
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = server.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let (mut sock, _) = server.accept().await.unwrap();
            let mut req_buf = [0u8; 4096];
            let _ = sock.read(&mut req_buf).await;
            let payload1 = "data: {\"choices\":[{\"delta\":{\"content\":\"你好";
            let payload2 = "世界\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"！\"}}]}";
            let mut full = Vec::new();
            full.extend_from_slice(payload1.as_bytes());
            full.extend_from_slice(payload2.as_bytes());
            // Split right in the middle of a multi-byte Chinese UTF-8 sequence!
            let cut = "data: {\"choices\":[{\"delta\":{\"content\":\"".len() + 2;
            let head = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
            sock.write_all(head).await.unwrap();
            sock.write_all(&full[..cut]).await.unwrap();
            sock.flush().await.unwrap();
            tokio::time::sleep(Duration::from_millis(20)).await;
            sock.write_all(&full[cut..]).await.unwrap();
            let _ = sock.shutdown().await;
        });

        let cfg = LlmConfig::from_settings(
            &json!({
                "proxy": { "mode": "none" },
                "llm": { "provider": "openai-compat", "apiUrl": format!("http://{addr}/v1"), "model": "test-model" }
            }),
            None,
        );
        let (_tx, rx) = watch::channel(false);
        let mut streamed = String::new();
        let resp = stream_completion(&cfg, &[json!({"role":"user","content":"hi"})], &[], rx, |d| {
            if let StreamDelta::Content(s) = d {
                streamed.push_str(&s);
            }
        })
        .await
        .unwrap();
        srv.await.unwrap();
        assert_eq!(resp.content, "你好世界！");
        assert_eq!(streamed, "你好世界！");
        assert!(!resp.content.contains('\u{FFFD}'));

        // Case 2: Non-SSE plain JSON returned under text/event-stream with upstream error
        let server2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr2 = server2.local_addr().unwrap();
        let srv2 = tokio::spawn(async move {
            let (mut sock, _) = server2.accept().await.unwrap();
            let mut req_buf = [0u8; 4096];
            let _ = sock.read(&mut req_buf).await;
            let body = r#"{"error":{"message":"Quota exceeded","type":"rate_limit"}}"#;
            let raw = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(raw.as_bytes()).await.unwrap();
        });
        let cfg2 = LlmConfig::from_settings(
            &json!({
                "proxy": { "mode": "none" },
                "llm": { "provider": "openai-compat", "apiUrl": format!("http://{addr2}/v1"), "model": "test-model" }
            }),
            None,
        );
        let (_tx2, rx2) = watch::channel(false);
        let err = stream_completion(&cfg2, &[json!({"role":"user","content":"hi"})], &[], rx2, |_| {})
            .await
            .unwrap_err();
        srv2.await.unwrap();
        assert!(err.contains("Quota exceeded"), "got: {err}");
    }

    #[test]
    fn openai_delta_parses_content_arrays_reasoning_and_object_tool_args() {
        let mut content = String::new();
        let mut reasoning = String::new();
        let mut usage = TokenUsage::default();
        let mut tools = BTreeMap::new();
        let ev = json!({
            "choices": [{
                "delta": {
                    "reasoning": "step1",
                    "content": [{"type": "text", "text": "hello "}, {"type": "text", "text": "world"}],
                    "tool_calls": [{
                        "id": "call_abc",
                        "function": { "name": "readFile", "arguments": { "path": "a.txt" } }
                    }]
                }
            }]
        });
        consume_openai_event(&ev, &mut content, &mut reasoning, &mut usage, &mut tools, &mut |_| {});
        assert_eq!(reasoning, "step1");
        assert_eq!(content, "hello world");
        assert_eq!(tools[&0].1, "readFile");
        assert!(tools[&0].2.contains("a.txt"));
    }
}
