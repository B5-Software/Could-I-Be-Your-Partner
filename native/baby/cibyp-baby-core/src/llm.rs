// SPDX-License-Identifier: GPL-3.0-or-later
//! Streaming LLM client supporting OpenAI Chat Completions, OpenAI Responses,
//! and Anthropic Messages protocols with retries, proxies, and cancellation.
use crate::opencode;
use futures::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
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
        let proxy_url = settings.get("proxy").and_then(|p| {
            if p.get("enabled").and_then(Value::as_bool) == Some(true) {
                p.get("url")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.trim().to_owned())
            } else {
                None
            }
        });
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
    http_builder(timeout_ms, proxy_url)?
        .build()
        .map_err(|e| e.to_string())
}

fn http_builder(
    timeout_ms: u64,
    proxy_url: Option<&str>,
) -> Result<reqwest::ClientBuilder, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(timeout_ms))
        .user_agent("CIBYP-Rust-Baby/0.1");
    if let Some(proxy) = proxy_url {
        let p = reqwest::Proxy::all(proxy).map_err(|e| format!("Invalid proxy URL: {e}"))?;
        builder = builder.proxy(p);
    }
    Ok(builder)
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
    // Don't forward provider routing headers or conversation data to another origin.
    let client = http_builder(cfg.timeout_ms, cfg.proxy_url.as_deref())?
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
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
        }))
        .build()
        .map_err(|e| e.to_string())?;
    let is_anthropic = cfg.is_anthropic();

    let body = if is_anthropic {
        build_anthropic_body(cfg, messages, tools)
    } else if cfg.is_responses() {
        build_responses_body(cfg, messages, tools)
    } else {
        build_openai_body(cfg, messages, tools)
    };

    let mut last_err = String::new();
    let mut force_http1 = false;
    for attempt in 0..3u32 {
        if *cancel.borrow() {
            return Err("Aborted".into());
        }
        let active_client = if force_http1 {
            http_builder(cfg.timeout_ms, cfg.proxy_url.as_deref())?
                .http1_only()
                .redirect(reqwest::redirect::Policy::custom(|attempt| {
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
                }))
                .build()
                .map_err(|e| e.to_string())?
        } else {
            client.clone()
        };
        let req = cfg.request(&active_client, &body)?;

        let resp = tokio::select! {
            _ = cancel.changed() => return Err("Aborted".into()),
            r = active_client.execute(req) => r,
        };
        let resp = match resp {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("LLM request failed: {e}");
                force_http1 = true;
                if attempt < 2 {
                    tokio::time::sleep(std::time::Duration::from_millis(400 * (1 << attempt)))
                        .await;
                    continue;
                }
                return Err(last_err);
            }
        };

        let status = resp.status();
        if !status.is_success() {
            let err_text = resp.text().await.unwrap_or_default();
            last_err = format!(
                "LLM HTTP {}: {}",
                status.as_u16(),
                err_text.chars().take(400).collect::<String>()
            );
            if matches!(status.as_u16(), 429 | 500 | 502 | 503 | 504) && attempt < 2 {
                tokio::time::sleep(std::time::Duration::from_millis(500 * (1 << attempt))).await;
                continue;
            }
            return Err(last_err);
        }

        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();

        // Support both SSE streaming and plain JSON responses (useful for mock/non-streaming gateways).
        if content_type.contains("application/json") && !content_type.contains("event-stream") {
            let text = match resp.text().await {
                Ok(t) => t,
                Err(e) if attempt < 2 => {
                    last_err = e.to_string();
                    force_http1 = true;
                    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                    continue;
                }
                Err(e) => return Err(e.to_string()),
            };
            let val: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
            return parse_non_streaming_response(&val, is_anthropic, &mut on_delta);
        }

        let mut stream = resp.bytes_stream();
        let mut buf = String::new();
        let mut content = String::new();
        let mut reasoning = String::new();
        let mut usage = TokenUsage::default();
        let mut tool_acc: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
        let mut anthropic_block_to_idx: BTreeMap<usize, usize> = BTreeMap::new();
        let mut stream_decode_err: Option<String> = None;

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
                    // Many OpenAI-compatible proxies drop HTTP/2 or chunked EOF abruptly after [DONE]
                    // or final content chunk. Keep completed turns; retry HTTP/1.1 if empty.
                    if !content.is_empty() || !tool_acc.is_empty() {
                        break;
                    }
                    stream_decode_err = Some(e.to_string());
                    break;
                }
            };
            buf.push_str(&String::from_utf8_lossy(&chunk));

            while let Some(pos) = buf.find('\n') {
                let line = buf[..pos].trim_end_matches('\r').to_owned();
                buf.drain(..=pos);
                let Some(data) = line.strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data.is_empty() {
                    continue;
                }
                if data == "[DONE]" {
                    break 'sse;
                }
                let Ok(ev) = serde_json::from_str::<Value>(data) else {
                    continue;
                };
                if is_anthropic {
                    let done = ev.get("type").and_then(Value::as_str) == Some("message_stop");
                    consume_anthropic_event(
                        &ev,
                        &mut content,
                        &mut reasoning,
                        &mut usage,
                        &mut tool_acc,
                        &mut anthropic_block_to_idx,
                        &mut on_delta,
                    );
                    if done {
                        break 'sse;
                    }
                } else {
                    let done = ev.get("type").and_then(Value::as_str) == Some("response.completed");
                    consume_openai_event(
                        &ev,
                        &mut content,
                        &mut reasoning,
                        &mut usage,
                        &mut tool_acc,
                        &mut on_delta,
                    );
                    if done {
                        break 'sse;
                    }
                }
            }
        }
        if let Some(err) = stream_decode_err {
            last_err = err;
            force_http1 = true;
            if attempt < 2 {
                tokio::time::sleep(std::time::Duration::from_millis(350 * (1 << attempt))).await;
                continue;
            }
            return Err(last_err);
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
            .collect();

        if usage.total_tokens == 0 {
            usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
        }
        return Ok(LlmResponse {
            content,
            reasoning,
            tool_calls,
            usage,
        });
    }
    Err(last_err)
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
            conv.push(json!({"role": role, "content": text}));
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
        }
        return;
    }

    let Some(delta) = ev.pointer("/choices/0/delta") else {
        return;
    };
    if let Some(rc) = delta
        .get("reasoning_content")
        .or_else(|| delta.get("reasoning"))
        .and_then(Value::as_str)
        && !rc.is_empty()
    {
        reasoning.push_str(rc);
        on_delta(StreamDelta::Reasoning(rc.to_owned()));
    }
    if let Some(c) = delta.get("content").and_then(Value::as_str)
        && !c.is_empty()
    {
        content.push_str(c);
        on_delta(StreamDelta::Content(c.to_owned()));
    }
    if let Some(tcs) = delta.get("tool_calls").and_then(Value::as_array) {
        for tc in tcs {
            let idx = tc.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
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
            if let Some(args) = tc.pointer("/function/arguments").and_then(Value::as_str) {
                entry.2.push_str(args);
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
                usage.prompt_tokens = pt;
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
}
