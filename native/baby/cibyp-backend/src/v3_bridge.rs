// SPDX-License-Identifier: GPL-3.0-or-later
//! Native pure-Rust GUI V3 JSONL bridge (`cibyp-backend-rs --v3-bridge`).
//! Speaks the exact stdin/stdout JSONL frame contract of `src/gui-v3/bridge.cjs`
//! directly against the shared `cibyp-backend-rs --desktop-owner` HTTP+WS server,
//! eliminating `node.exe` completely when running on the Rust backend!
use crate::{avatars, runtime_resources, updater, v3_settings};
use base64::Engine as _;
use cibyp_baby_core::tools::confine_path;
use cibyp_protocol::capabilities::features_json;
use cibyp_protocol::client::BackendClient;
use cibyp_protocol::discovery::read_backend;
use cibyp_protocol::integrity::{
    apply_verified_node_deps_env, is_sealed_build, resolve_verified_node_deps,
    sanitize_command_env, verify_source_tree,
};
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

fn id_str(v: &Value) -> String {
    v.as_str()
        .map(str::to_owned)
        .or_else(|| v.as_u64().map(|n| n.to_string()))
        .unwrap_or_default()
}

fn normalize_todos(raw: &Value) -> Vec<Value> {
    raw.as_array()
        .into_iter()
        .flatten()
        .map(|it| {
            json!({
                "id": id_str(&it["id"]),
                "text": it["text"].as_str().or_else(|| it["title"].as_str()).unwrap_or(""),
                "done": it["done"].as_bool().or_else(|| it["completed"].as_bool()).unwrap_or(false)
            })
        })
        .collect()
}

#[derive(Clone, Debug)]
struct LiveTool {
    id: String,
    name: String,
    args: Value,
    status: String,
    result: String,
}

fn summarize_tool_args(args: &Value) -> String {
    let Some(map) = args.as_object() else {
        return String::new();
    };
    let mut parts = Vec::new();
    for (k, v) in map {
        if k.starts_with("__") {
            continue;
        }
        let val = match v {
            Value::String(s) => s.replace(['\r', '\n'], " "),
            Value::Bool(b) => b.to_string(),
            Value::Number(n) => n.to_string(),
            _ => continue,
        };
        let short: String = val.chars().take(60).collect();
        parts.push(format!("{k}: {short}"));
        if parts.len() >= 3 {
            break;
        }
    }
    parts.join(" · ")
}

fn format_tool_detail(name: &str, args: &Value, status: &str, result: &str) -> String {
    let mut out = format!("Tool: {name}\nStatus: {status}");
    if !args.is_null()
        && args != &json!({})
        && let Ok(pretty) = serde_json::to_string_pretty(args)
    {
        out.push_str("\n\nArguments:\n");
        out.push_str(&pretty);
    }
    if !result.trim().is_empty() {
        out.push_str("\n\nResult:\n");
        let capped: String = result.chars().take(65_536).collect();
        out.push_str(&capped);
    }
    out
}

fn format_hhmm(ts_ms: u64) -> String {
    if ts_ms == 0 {
        return String::new();
    }
    let secs = (ts_ms / 1000) as i64;
    if let Some(dt) = chrono::DateTime::from_timestamp(secs, 0) {
        let local: chrono::DateTime<chrono::Local> = dt.with_timezone(&chrono::Local);
        return local.format("%H:%M").to_string();
    }
    String::new()
}

fn is_local_image_path(p: &str) -> bool {
    let lower = p.to_ascii_lowercase();
    Path::new(p).is_absolute()
        && !p.starts_with("\\\\")
        && [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"]
            .iter()
            .any(|ext| lower.ends_with(ext))
}

fn load_file_attachment(file_path: &str) -> Result<Value, String> {
    let p = Path::new(file_path);
    if !p.is_file() {
        return Err(format!("Attachment file not found: {file_path}"));
    }
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    let size = meta.len();
    if size > 100 * 1024 * 1024 {
        return Err(format!("Attachment exceeds 100 MiB limit: {file_path}"));
    }
    let name = p
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file")
        .to_owned();
    let lower = name.to_ascii_lowercase();
    let img_mime = if lower.ends_with(".png") {
        Some("image/png")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        Some("image/jpeg")
    } else if lower.ends_with(".webp") {
        Some("image/webp")
    } else if lower.ends_with(".gif") {
        Some("image/gif")
    } else if lower.ends_with(".bmp") {
        Some("image/bmp")
    } else {
        None
    };

    if let Some(mime) = img_mime {
        let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
        // If huge image (>4 MiB), downscale cleanly to 1600px JPEG/PNG so vision APIs accept it reliably
        let (final_mime, final_bytes) = if bytes.len() > 4 * 1024 * 1024
            && let Ok(img) = image::load_from_memory(&bytes)
        {
            let resized = img.thumbnail(1600, 1600);
            let mut out = std::io::Cursor::new(Vec::new());
            if resized.write_to(&mut out, image::ImageFormat::Png).is_ok() {
                ("image/png", out.into_inner())
            } else {
                (mime, bytes)
            }
        } else {
            (mime, bytes)
        };
        let b64 = base64::engine::general_purpose::STANDARD.encode(final_bytes);
        return Ok(json!({
            "name": name,
            "path": file_path,
            "hostPath": file_path,
            "size": size,
            "mime": final_mime,
            "isImage": true,
            "dataUrl": format!("data:{final_mime};base64,{b64}")
        }));
    }

    // Text/code files: extract up to 64 KiB UTF-8 excerpt cleanly for LLM context
    let mut extracted = String::new();
    if size <= 2 * 1024 * 1024
        && let Ok(bytes) = std::fs::read(p)
    {
        let sample_len = bytes.len().min(8192);
        let looks_binary = bytes[..sample_len].contains(&0);
        if !looks_binary {
            let text = String::from_utf8_lossy(&bytes);
            extracted = text.chars().take(65_536).collect();
        }
    }
    let mime = mime_guess::from_path(p)
        .first_raw()
        .unwrap_or("application/octet-stream");
    Ok(json!({
        "name": name,
        "path": file_path,
        "hostPath": file_path,
        "size": size,
        "mime": mime,
        "isImage": false,
        "extractedText": extracted
    }))
}

fn format_compact_tokens(n: u64) -> String {
    let mut v = n as f64;
    let mut unit = 0usize;
    while v >= 1000.0 && unit < 5 {
        v /= 1000.0;
        unit += 1;
    }
    let suffix = ["", "K", "M", "G", "T", "P"][unit];
    if unit == 0 {
        format!("{n}")
    } else {
        format!("{v:.prec$}{suffix}", prec = unit.min(2))
    }
}

fn stats_frame(view: &Value) -> Value {
    let st = &view["stats"];
    let ctx = &st["context"];
    let detail = &ctx["detail"];
    let usage = &st["usage"];
    let mut rows: Vec<(String, String)> = Vec::new();
    let total_tok = usage["totalTokens"].as_u64().unwrap_or(0);
    let cached_tok = usage["cachedTokens"].as_u64().unwrap_or(0);
    let cache_write_tok = usage["cacheCreationTokens"].as_u64().unwrap_or(0);
    let prompt_tok = usage["promptTokens"].as_u64().unwrap_or(0);
    let comp_tok = usage["completionTokens"].as_u64().unwrap_or(0);
    let cache_str = if prompt_tok > 0 && cached_tok > 0 {
        let rate = ((cached_tok as f64 / prompt_tok as f64) * 100.0).min(100.0);
        format!("{} ({rate:.1}%)", format_compact_tokens(cached_tok))
    } else if total_tok > 0 {
        "v3.bridge.fbc808f3".into()
    } else {
        "v3.bridge.0a2af203".into()
    };
    if total_tok > 0 || prompt_tok > 0 || comp_tok > 0 {
        rows.push(("v3.bridge.b31cb339".into(), String::new()));
        rows.push(("v3.bridge.e8850440".into(), format_compact_tokens(prompt_tok)));
        rows.push(("v3.bridge.ded698ae".into(), format_compact_tokens(comp_tok)));
        rows.push(("v3.bridge.3af1ac5b".into(), format_compact_tokens(total_tok)));
        rows.push(("v3.ui.b3c96328".into(), cache_str.clone()));
        if cache_write_tok > 0 {
            rows.push(("v3.bridge.3dba5527".into(), format_compact_tokens(cache_write_tok)));
        }
    }
    let mut models: Vec<(String, String)> = Vec::new();
    if let Some(map) = st["usageByModel"].as_object() {
        for (m, u) in map {
            let t = u["totalTokens"].as_u64().unwrap_or(0);
            if t > 0 {
                models.push((m.clone(), format_compact_tokens(t)));
            }
        }
    }
    let cost_usd = st["costUSD"].as_f64().unwrap_or(0.0);
    let cost_str = if cost_usd.is_finite() && cost_usd > 0.0 {
        if cost_usd >= 0.01 {
            format!("${cost_usd:.4}")
        } else {
            format!("${cost_usd:.6}")
        }
    } else {
        String::new()
    };
    let status_key = match text(view, "status") {
        "running" => "ui.tui.running",
        "queued" => "panel.superAgent.queued",
        "waiting_approval" => "v3.bridge.db942675",
        "waiting_tool_auth" => "panel.walletStatus.approval-required",
        "waiting_question" => "v3.bridge.ac699526",
        "interrupted" => "panel.quantEvent.qeInterrupted",
        "error" => "ui.tools.failed",
        "done" => "panel.quantEvent.qeComplete",
        "stopped" => "panel.superAgent.stopped",
        "crashed" => "v3.bridge.eab388d1",
        _ => {
            if view["busy"] == true {
                "ui.tui.running"
            } else {
                "v3.bridge.837e7a10"
            }
        }
    };
    let ws_name = view
        .get("workspaceName")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .or_else(|| {
            Path::new(text(view, "workspace"))
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "v3.ui.53e2db70".into());
    json!({
        "id": view["key"],
        "status": status_key,
        "workspace": ws_name,
        "cost": cost_str,
        "cache": cache_str,
        "used": ctx["used"].as_u64().unwrap_or(0),
        "max": ctx["max"].as_u64().unwrap_or(0),
        "reserve": ctx["reserve"].as_u64().unwrap_or(0),
        "exact": ctx["exact"].as_bool().unwrap_or(false),
        "system": detail["system"].as_u64().unwrap_or(0),
        "tools": detail["tools"].as_u64().unwrap_or(0),
        "chat": detail["chat"].as_u64().unwrap_or(0),
        "tool": detail["tool"].as_u64().unwrap_or(0),
        "summaries": detail["summaries"].as_u64().unwrap_or(0),
        "session_cost": cost_usd,
        "working_ms": st["workingMs"].as_u64().unwrap_or(0),
        "run_ms": st["lastRunMs"].as_u64().unwrap_or(0),
        "ticking": view["busy"] == true,
        "rows": rows,
        "models": models
    })
}

fn extract_msg_text(m: &Value) -> String {
    if let Some(disp) = m.pointer("/metadata/displayContent").and_then(Value::as_str)
        && m["role"] == "user"
    {
        return disp.to_owned();
    }
    m["content"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| {
            m["content"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|part| part["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        })
}

fn view_frame(view: &Value, live_tools: &[LiveTool]) -> Value {
    let mut msgs = Vec::new();
    let mut calls: std::collections::HashMap<String, (String, Value)> =
        std::collections::HashMap::new();
    let mut seen_tool_ids: std::collections::HashSet<String> = std::collections::HashSet::new();

    for m in view["messages"].as_array().into_iter().flatten() {
        if m.pointer("/metadata/kind").and_then(Value::as_str) == Some("context-update") {
            continue;
        }
        if let Some(tcs) = m.get("tool_calls").and_then(Value::as_array) {
            for tc in tcs {
                if let Some(id) = tc.get("id").and_then(Value::as_str) {
                    let name = tc
                        .pointer("/function/name")
                        .or_else(|| tc.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_owned();
                    let args_val = tc
                        .pointer("/function/arguments")
                        .or_else(|| tc.get("args"))
                        .map(|v| {
                            v.as_str()
                                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                                .unwrap_or_else(|| v.clone())
                        })
                        .unwrap_or_else(|| json!({}));
                    calls.insert(id.to_owned(), (name, args_val));
                }
            }
        }
        let role = text(m, "role");
        let content = extract_msg_text(m);
        let time = format_hhmm(
            m["timestamp"]
                .as_u64()
                .or_else(|| m["createdAt"].as_u64())
                .unwrap_or(0),
        );
        if role == "tool" {
            let tcid = text(m, "tool_call_id");
            if !tcid.is_empty() {
                seen_tool_ids.insert(tcid.to_owned());
            }
            let call_meta = calls.get(tcid);
            let tool_name = m
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| call_meta.map(|(n, _)| n.as_str()))
                .unwrap_or("tool");
            let mut tool_status = "done";
            if let Ok(parsed) = serde_json::from_str::<Value>(&content)
                && (parsed["ok"] == false
                    || (parsed.get("error").is_some_and(|e| !e.is_null()) && parsed["ok"] != true))
            {
                tool_status = if parsed["declined"] == true { "denied" } else { "error" };
            }
            let single_line: String = content
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(180)
                .collect();
            let args_ref = call_meta.map(|(_, a)| a).unwrap_or(&Value::Null);
            let preview = if single_line.is_empty() {
                summarize_tool_args(args_ref)
            } else {
                single_line
            };
            let display_text = if preview.is_empty() {
                tool_name.to_owned()
            } else {
                format!("{tool_name}   {preview}")
            };
            let detail = format_tool_detail(tool_name, args_ref, tool_status, &content);
            let inline_detail = if detail.len() <= 512 { detail.as_str() } else { "" };
            msgs.push(json!({
                "id": if !tcid.is_empty() { tcid } else { text(m, "id") },
                "role": "tool",
                "toolName": tool_name,
                "toolStatus": tool_status,
                "text": display_text,
                "detail": inline_detail,
                "hasDetail": !detail.is_empty(),
                "editable": false
            }));
        } else if role == "assistant"
            && content.is_empty()
            && text(m, "reasoning").is_empty()
            && m["tool_calls"].as_array().is_some_and(|a| !a.is_empty())
        {
            continue;
        } else {
            let raw_atts = m
                .pointer("/metadata/attachments")
                .or_else(|| m.get("attachments"))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut attachments = Vec::new();
            let mut images = Vec::new();
            for a in raw_atts {
                let path_s = a
                    .get("hostPath")
                    .or_else(|| a.get("path"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let is_img = a.get("isImage").and_then(Value::as_bool).unwrap_or(false)
                    || is_local_image_path(path_s);
                if is_img && is_local_image_path(path_s) {
                    images.push(path_s.to_owned());
                }
                attachments.push(json!({
                    "name": a.get("name").and_then(Value::as_str).unwrap_or("file"),
                    "path": path_s,
                    "size": a.get("size").and_then(Value::as_u64).unwrap_or(0),
                    "isImage": is_img
                }));
            }
            let mut row = json!({
                "id": m.pointer("/metadata/messageId").and_then(Value::as_str).unwrap_or_else(|| text(m, "id")),
                "role": role,
                "text": content,
                "reasoning": text(m, "reasoning"),
                "excluded": m["contextExcluded"] == true || m.pointer("/metadata/contextExcluded") == Some(&Value::Bool(true)),
                "editable": role == "user" || role == "assistant"
            });
            if !time.is_empty() {
                row["time"] = json!(time);
            }
            if !attachments.is_empty() {
                row["attachments"] = Value::Array(attachments);
            }
            if !images.is_empty() {
                row["images"] = json!(images);
            }
            msgs.push(row);
        }
    }

    // Append active live running tool pills so users see real-time tool names & args while executing!
    for lt in live_tools {
        if lt.name.is_empty() || (!lt.id.is_empty() && seen_tool_ids.contains(&lt.id)) {
            continue;
        }
        let args_sum = summarize_tool_args(&lt.args);
        let res_sum: String = lt
            .result
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(140)
            .collect();
        let preview = if lt.status == "running" {
            args_sum
        } else if !res_sum.is_empty() {
            res_sum
        } else {
            args_sum
        };
        let display_text = if preview.is_empty() {
            lt.name.clone()
        } else {
            format!("{}   {}", lt.name, preview)
        };
        let detail = format_tool_detail(&lt.name, &lt.args, &lt.status, &lt.result);
        msgs.push(json!({
            "id": lt.id,
            "role": "tool",
            "toolName": lt.name,
            "toolStatus": lt.status,
            "text": display_text,
            "detail": detail,
            "editable": false
        }));
    }

    let stats = stats_frame(view);
    let pending = &view["pendingInteraction"];
    let prompt = pending.is_object().then(|| {
        let tool_name = pending["toolName"].as_str().unwrap_or("");
        let detail = if let Some(msg) = pending.pointer("/args/message").and_then(Value::as_str) {
            format!(
                "{msg}\n\nTool: {}\nArgs: {}",
                pending.pointer("/args/tool").and_then(Value::as_str).unwrap_or(tool_name),
                serde_json::to_string_pretty(&pending["args"]["arguments"]).unwrap_or_default()
            )
        } else {
            format!(
                "Tool: {tool_name}\nArgs: {}",
                serde_json::to_string_pretty(&pending["args"]).unwrap_or_default()
            )
        };
        json!({
            "id": pending["id"],
            "kind": pending["kind"],
            "title": if pending.pointer("/args/__nodeToolSwitch") == Some(&Value::Bool(true)) {
                tool_name
            } else {
                ""
            },
            "detail": detail
        })
    });
    json!({
        "type": "view",
        "key": view["key"],
        "mode": view["mode"],
        "title": view["title"],
        "busy": view["busy"],
        "temp": view["temporary"],
        "minimal": view["minimalMode"] == true,
        "workspace": view["workspace"],
        "model": view["model"],
        "effort": view["reasoningEffort"],
        "approvalDefault": view["approvalDefault"],
        "approvalOverride": view["approvalOverride"],
        "contextUsed": stats["used"].as_u64().unwrap_or_default().saturating_add(stats["reserve"].as_u64().unwrap_or_default()),
        "contextMax": stats["max"].as_u64().unwrap_or_default(),
        "stats": stats,
        "messages": msgs,
        "prompt": prompt,
        "online": true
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

fn component_display_name(id: &str, zh: bool) -> &'static str {
    match id {
        "node" => {
            if zh {
                "Node.js 完整后端运行时"
            } else {
                "Node.js Full Backend Runtime"
            }
        }
        "electron" => {
            if zh {
                "Electron V1/V2 桌面界面"
            } else {
                "Electron V1/V2 Desktop Runtime"
            }
        }
        "ui-fonts" => {
            if zh {
                "中文字体扩展包"
            } else {
                "CJK UI Font Pack"
            }
        }
        _ => "Runtime Component",
    }
}

fn humanize_switch_error(code: &str, raw_err: &str, zh: bool) -> String {
    if code == "NODE_DEPS_NOT_INSTALLED" || raw_err.contains("NODE_DEPS_NOT_INSTALLED") {
        return if zh {
            "Node.js 生产依赖尚未安装完成。请前往「设置 → 资源下载」点击 Node.js 旁的「补齐依赖」，等待初始化完成后再切换至完整 Node 后端。".into()
        } else {
            "Node.js runtime dependencies are not set up yet. Open Settings -> Resources and click Complete Setup next to Node.js, then switch again.".into()
        };
    }
    if code == "NODE_RUNTIME_NOT_INSTALLED"
        || code == "RUNTIME_NOT_INSTALLED"
        || raw_err.contains("NODE_RUNTIME_NOT_INSTALLED")
    {
        return if zh {
            "尚未安装完整 Node.js 运行环境。请先前往「设置 → 资源下载」下载并安装 Node.js，再切换至完整 Node 后端。".into()
        } else {
            "The Node.js runtime is not installed yet. Open Settings -> Resources to install Node.js, then switch to the full Node backend.".into()
        };
    }
    if code == "INTEGRITY_VIOLATION"
        || raw_err.contains("INTEGRITY_VIOLATION")
        || raw_err.contains("RUNTIME_TAMPERED")
    {
        return if zh {
            "检测到程序文件或运行时校验未通过，为保护系统安全已阻止切换。请重新安装应用或在「设置 → 资源下载」重新下载对应组件。".into()
        } else {
            "Program or runtime integrity verification failed, so switching was blocked for safety. Reinstall the app or re-download the runtime in Settings -> Resources.".into()
        };
    }
    if code == "RUNTIME_DOWNLOAD_FAILED" {
        if !raw_err.trim().is_empty() && (!zh || !raw_err.is_ascii()) {
            return raw_err.to_owned();
        }
        return if zh {
            "下载或初始化 Node.js 运行环境失败，请检查网络连接或切换下载镜像后重试。".into()
        } else {
            "Failed to download or initialize the Node.js runtime. Please check your network or try another mirror.".into()
        };
    }
    if !raw_err.trim().is_empty() {
        return raw_err.to_owned();
    }
    if zh {
        "切换后端失败，请检查运行环境配置后重试。".into()
    } else {
        "Failed to switch backend engine. Please check your runtime setup and try again.".into()
    }
}

fn launch_electron_frontend(
    user_data: &Path,
    repo_root: &Path,
    frontend: &str,
    zh: bool,
) -> Result<(), String> {
    if is_sealed_build() {
        verify_source_tree(repo_root, None).map_err(|_| {
            if zh {
                "程序文件完整性校验未通过，无法启动 V1/V2 桌面界面。请重新安装应用。".to_owned()
            } else {
                "Program source integrity verification failed; cannot launch Electron frontend.".to_owned()
            }
        })?;
    }
    let managed =
        runtime_resources::resolve_verified_component_binary(user_data, repo_root, "electron")
            .map_err(|_| {
                if zh {
                    "已安装的 Electron 组件校验未通过，请前往「设置 → 资源下载」重新下载安装。".to_owned()
                } else {
                    "The installed Electron component failed verification. Reinstall it from Settings -> Resources.".to_owned()
                }
            })?;
    let mut packaged_exe = false;
    let electron_bin = if let Some(bin) = managed {
        bin
    } else if !is_sealed_build() {
        let dev_name = if cfg!(windows) {
            "electron.exe"
        } else if cfg!(target_os = "macos") {
            "Electron.app/Contents/MacOS/Electron"
        } else {
            "electron"
        };
        let dev_cand = repo_root
            .join("node_modules")
            .join("electron")
            .join("dist")
            .join(dev_name);
        if dev_cand.is_file() {
            dev_cand
        } else {
            let pkg_cand = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent()?.parent()?.parent().map(|d| d.join("Could I Be Your Partner.exe")));
            if let Some(p) = pkg_cand.filter(|p| p.is_file()) {
                packaged_exe = true;
                p
            } else {
                return Err(if zh {
                    "尚未安装 Electron 桌面界面组件。请先前往「设置 → 资源下载」安装 Electron 后再切换至 V1/V2 界面。".into()
                } else {
                    "Electron frontend runtime is not installed yet. Install Electron from Settings -> Resources first.".into()
                });
            }
        }
    } else {
        return Err(if zh {
            "尚未安装 Electron 桌面界面组件。请先前往「设置 → 资源下载」安装 Electron 后再切换至 V1/V2 界面。".into()
        } else {
            "Electron frontend runtime is not installed yet. Install Electron from Settings -> Resources first.".into()
        });
    };

    let node_deps = if packaged_exe {
        None
    } else {
        match resolve_verified_node_deps(user_data, repo_root) {
            Ok(Some(dir)) => Some(dir),
            Ok(None) => {
                return Err(if zh {
                    "Node.js 运行依赖尚未安装完成。请先在「设置 → 资源下载」点击 Node.js 旁的「补齐依赖」后再切换至 V1/V2 界面。".into()
                } else {
                    "Node.js runtime dependencies are not set up yet. Complete Node.js setup in Settings -> Resources before switching to V1/V2.".into()
                });
            }
            Err(_) => {
                return Err(if zh {
                    "Node.js 运行依赖校验未通过，请前往「设置 → 资源下载」重新安装 Node.js 后再试。".into()
                } else {
                    "Node.js runtime dependencies failed verification. Reinstall Node.js from Settings -> Resources.".into()
                });
            }
        }
    };

    let mut cmd = Command::new(&electron_bin);
    sanitize_command_env(&mut cmd, is_sealed_build());
    if let Some(ref deps) = node_deps {
        apply_verified_node_deps_env(&mut cmd, repo_root, deps);
    }
    if let Some(parent) = repo_root.parent()
        && repo_root.file_name().and_then(|s| s.to_str()) == Some("app")
        && (parent.file_name().and_then(|s| s.to_str()) == Some("resources")
            || parent.join("aria2").is_dir()
            || parent.join("cibyp-backend-rs.exe").is_file()
            || parent.join("cibyp-backend-rs").is_file())
    {
        cmd.env("CIBYP_PACKAGED_RESOURCES", parent);
    }
    if !packaged_exe {
        cmd.arg(repo_root);
    }
    cmd.arg("--frontend-only")
        .arg(format!("--frontend={frontend}"))
        .env("CIBYP_USER_DATA", user_data)
        .env("CIBYP_FRONTEND", frontend)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x00000008); // DETACHED_PROCESS so Electron GUI runs independently
    }
    cmd.spawn().map_err(|e| {
        if zh {
            format!("启动 {} 桌面界面失败：{e}", frontend.to_ascii_uppercase())
        } else {
            format!("Failed to launch {frontend} Electron frontend: {e}")
        }
    })?;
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
    repo_root: PathBuf,
    key: String,
    mode: String,
    settings: Value,
    catalog: Value,
    history: Vec<Value>,
    code_root: String,
    log_file: String,
    log_level: String,
    log_search: String,
    last_proxy_test: Option<Value>,
    last_update_check: Option<Value>,
    live_tools: Vec<LiveTool>,
    usage_tab: String,
    switching_to: Option<String>,
    last_tool_view_at: Option<std::time::Instant>,
    component_progress: std::collections::HashMap<String, Value>,
}

impl Bridge {
    async fn ipc(&self, channel: &str, mut args: Vec<Value>) -> Result<Value, String> {
        args.insert(0, json!(channel));
        self.client.rpc("ipc:invoke", args).await
    }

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
        emit(v3_settings::rich_section_frame(
            "llm",
            s,
            &self.user_data,
            &self.repo_root,
        ));
        emit(v3_settings::network_rich_section(
            s,
            self.last_proxy_test.as_ref(),
        ));
        emit(avatars::avatar_data_frame(s, &self.user_data, &self.repo_root));
        emit(json!({
            "type": "tray_prefs",
            "trayEnabled": s["trayEnabled"] != false,
            "closeToTray": s["closeToTray"].as_str().unwrap_or("ask"),
            "ownerTray": false
        }));
        emit(json!({"type": "onboarding_status", "completed": true}));
        emit(json!({
            "type": "about_data",
            "version": updater::app_version(&self.repo_root),
            "builtinsCount": cibyp_baby_core::tools::NATIVE_TOOL_NAMES.len()
        }));
        if let Ok(upd_status) = self.ipc("updates:status", vec![]).await {
            emit(json!({
                "type": "updates_state",
                "phase": upd_status["phase"],
                "version": upd_status["version"],
                "currentVersion": upd_status["currentVersion"],
                "downloaded": upd_status["downloaded"],
                "total": upd_status["total"],
                "error": upd_status["error"]
            }));
        }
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
        let view = self
            .client
            .rpc("getView", vec![json!(key), json!({"includeWorking": false})])
            .await?;
        if key.is_empty() || view["key"] != key {
            return Err("Session not found".into());
        }
        Ok(view)
    }

    fn show_view(&mut self, view: &Value) {
        emit(view_frame(view, &self.live_tools));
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

    async fn emit_logs(&self) -> Result<(), String> {
        let st = self
            .client
            .rpc("logs:request", vec![json!("status"), json!({})])
            .await?;
        let tail = self
            .client
            .rpc(
                "logs:request",
                vec![
                    json!("tail"),
                    json!({
                        "file": self.log_file,
                        "level": self.log_level,
                        "search": self.log_search,
                        "lines": 100
                    }),
                ],
            )
            .await?;
        emit(v3_settings::logs_rich_section(
            &self.settings,
            &st,
            &tail,
            &self.log_file,
            &self.log_level,
            &self.log_search,
        ));
        Ok(())
    }

    async fn emit_network(&self) -> Result<(), String> {
        emit(v3_settings::network_rich_section(
            &self.settings,
            self.last_proxy_test.as_ref(),
        ));
        Ok(())
    }

    async fn emit_appdata(&self) -> Result<(), String> {
        let data = self
            .client
            .rpc("appdata:request", vec![json!("inspect"), json!({})])
            .await?;
        emit(v3_settings::appdata_rich_section(&self.settings, &data));
        Ok(())
    }

    async fn emit_updates(&self) -> Result<(), String> {
        let st = self
            .ipc("updates:status", vec![])
            .await
            .unwrap_or_else(|_| json!({"phase": "idle"}));
        emit(v3_settings::updates_rich_section(
            &self.settings,
            &st,
            self.last_update_check.as_ref(),
            &self.repo_root,
        ));
        emit(json!({
            "type": "updates_state",
            "phase": st["phase"],
            "version": st["version"],
            "currentVersion": st["currentVersion"],
            "downloaded": st["downloaded"],
            "total": st["total"],
            "error": st["error"]
        }));
        Ok(())
    }

    async fn emit_avatar_library(&self) {
        let settings = self.settings.clone();
        let ud = self.user_data.clone();
        let rr = self.repo_root.clone();
        if let Ok(frame) =
            tokio::task::spawn_blocking(move || avatars::avatar_library_frame(&settings, &ud, &rr))
                .await
        {
            emit(frame);
        }
    }

    async fn emit_babe(&self) -> Result<(), String> {
        let rel = self.ipc("babe-relationship:get", vec![]).await?;
        let s = &self.settings;
        let name = s
            .pointer("/babe/name")
            .and_then(Value::as_str)
            .filter(|n| !n.is_empty())
            .unwrap_or("Babe");
        let persona = s
            .pointer("/babe/personality")
            .and_then(Value::as_str)
            .unwrap_or("");
        let aff = rel.pointer("/metrics/affection").and_then(Value::as_f64).unwrap_or(35.0);
        let trust = rel.pointer("/metrics/trust").and_then(Value::as_f64).unwrap_or(25.0);
        let fam = rel.pointer("/metrics/familiarity").and_then(Value::as_f64).unwrap_or(15.0);
        let stage = rel.get("stage").and_then(Value::as_str).unwrap_or("acquaintance");
        let next_hint = match stage {
            "strangers" => "Affection >= 25 for Acquaintance",
            "acquaintance" => "Affection >= 45 for Close Friend",
            "close_friend" => "Affection >= 65 for Intimate",
            "intimate" => "Affection >= 85 for Soulmate",
            _ => "Deepest bond reached",
        };
        emit(json!({
            "type": "babe_data",
            "name": name,
            "persona": persona,
            "stage": stage,
            "mood": rel.get("mood").and_then(Value::as_str).unwrap_or("warm"),
            "unavailable": false,
            "paused": rel.get("enabled") == Some(&Value::Bool(false)),
            "hideMetrics": s.pointer("/babe/hideMetrics").and_then(Value::as_bool).unwrap_or(false),
            "affection": aff,
            "trust": trust,
            "familiarity": fam,
            "revision": rel.get("revision").and_then(Value::as_u64).unwrap_or(1),
            "daysTogether": rel.get("daysTogether").and_then(Value::as_u64).unwrap_or(1),
            "nextStageHint": next_hint,
            "milestones": rel.get("milestones").cloned().unwrap_or_else(|| json!([])),
            "memories": rel.get("memories").cloned().unwrap_or_else(|| json!([]))
        }));
        Ok(())
    }

    async fn emit_memory(&self, query: &str) -> Result<(), String> {
        let manual_raw = self.ipc("memory:search", vec![json!(query)]).await?;
        let auto_raw = self.ipc("automatic-memory:list", vec![]).await?;
        let q = query.to_ascii_lowercase();
        let manual: Vec<Value> = manual_raw
            .as_array()
            .into_iter()
            .flatten()
            .map(|m| {
                let tags = m
                    .get("tags")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join(", ")
                    })
                    .or_else(|| m.get("category").and_then(Value::as_str).map(str::to_owned))
                    .unwrap_or_default();
                json!({
                    "id": text(m, "id"),
                    "content": text(m, "content"),
                    "tags": tags,
                    "kind": "manual",
                    "truncated": false
                })
            })
            .collect();
        let auto: Vec<Value> = auto_raw["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| {
                q.is_empty()
                    || text(m, "content").to_ascii_lowercase().contains(&q)
            })
            .map(|m| {
                json!({
                    "id": text(m, "id"),
                    "content": text(m, "content"),
                    "kind": m.get("kind").or_else(|| m.get("category")).and_then(Value::as_str).unwrap_or("fact"),
                    "tags": "",
                    "truncated": false
                })
            })
            .collect();
        emit(json!({
            "type": "memory_data",
            "revision": auto_raw.get("revision").and_then(Value::as_u64).unwrap_or(1),
            "manual": manual,
            "auto": auto
        }));
        Ok(())
    }

    async fn emit_knowledge(&self, query: &str) -> Result<(), String> {
        let raw = self.ipc("knowledge:search", vec![json!(query)]).await?;
        let items: Vec<Value> = raw
            .as_array()
            .into_iter()
            .flatten()
            .map(|k| {
                json!({
                    "id": text(k, "id"),
                    "title": text(k, "title"),
                    "content": text(k, "content")
                })
            })
            .collect();
        emit(json!({"type": "knowledge_data", "items": items}));
        Ok(())
    }

    async fn emit_skills(&self) -> Result<(), String> {
        let user_raw = self
            .ipc("skills:list", vec![])
            .await
            .unwrap_or_else(|_| json!([]));
        let bundled_raw = self
            .ipc("skills:bundled", vec![])
            .await
            .unwrap_or_else(|_| json!([]));
        let user_list = user_raw.as_array().cloned().unwrap_or_default();
        let bundled_list = bundled_raw.as_array().cloned().unwrap_or_default();

        let user_names: std::collections::HashSet<String> = user_list
            .iter()
            .filter_map(|s| s["name"].as_str().map(str::to_owned))
            .collect();
        let bundled_names: std::collections::HashSet<String> = bundled_list
            .iter()
            .filter_map(|s| s["name"].as_str().map(str::to_owned))
            .collect();

        let mut merged: Vec<Value> = bundled_list
            .into_iter()
            .filter(|b| {
                b["name"]
                    .as_str()
                    .is_none_or(|n| !user_names.contains(n))
            })
            .collect();
        merged.extend(user_list);

        let is_script_file = |name: &str| {
            let lower = name.to_ascii_lowercase();
            [".js", ".mjs", ".cjs", ".py", ".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd"]
                .iter()
                .any(|ext| lower.ends_with(ext))
        };

        let items: Vec<Value> = merged
            .iter()
            .map(|sk| {
                let id = sk["id"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or_else(|| sk["name"].as_str())
                    .unwrap_or("");
                let name = sk["name"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or(id);
                let desc: String = sk["description"]
                    .as_str()
                    .or_else(|| sk["desc"].as_str())
                    .unwrap_or("")
                    .chars()
                    .take(200)
                    .collect();
                let bundled = sk["bundled"] == true;
                let overrides_bundled = sk["overridesBundled"] == true
                    || (!bundled && !name.is_empty() && bundled_names.contains(name));
                let scripts_count = if let Some(arr) = sk["scripts"].as_array() {
                    arr.iter()
                        .filter(|f| {
                            let fname = f
                                .as_str()
                                .or_else(|| f.get("name").and_then(Value::as_str))
                                .unwrap_or("");
                            is_script_file(fname)
                        })
                        .count()
                } else {
                    sk["scriptsCount"].as_u64().unwrap_or(0) as usize
                };
                json!({
                    "id": id,
                    "name": name,
                    "desc": desc,
                    "enabled": sk["enabled"] != false,
                    "bundled": bundled,
                    "overrides_bundled": overrides_bundled,
                    "scripts_count": scripts_count,
                    "kind": sk["type"].as_str().unwrap_or("")
                })
            })
            .collect();
        emit(json!({"type": "skills_data", "items": items}));
        Ok(())
    }

    async fn emit_tools(&self) -> Result<(), String> {
        let raw = self.ipc("tools:list", vec![]).await?;
        let items = raw.get("items").cloned().unwrap_or_else(|| json!([]));
        let schema_tokens = items.to_string().len() / 4;
        emit(json!({
            "type": "tools_data",
            "autoOptimize": raw["autoOptimize"] != false,
            "permissions": {"ready": true, "accessibility": "host", "screen": "host"},
            "auth": [false, false],
            "toolCategories": raw.get("toolCategories").cloned().unwrap_or_else(|| json!([])),
            "mcpCount": raw.get("mcpCount").and_then(Value::as_u64).unwrap_or(0),
            "schemaTokens": schema_tokens,
            "optimizationSummary": "Rust native tool registry",
            "items": items
        }));
        Ok(())
    }

    async fn emit_terminals(&self) -> Result<(), String> {
        let raw = self.ipc("terminal:list", vec![]).await?;
        let items: Vec<Value> = raw["terminals"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|t| {
                json!({
                    "id": id_str(&t["id"]),
                    "title": t["lastCommand"].as_str().or_else(|| t["shellName"].as_str()).unwrap_or("Shell"),
                    "cwd": text(t, "cwd"),
                    "shell": text(t, "shellName")
                })
            })
            .collect();
        emit(json!({"type": "terminal_data", "items": items}));
        Ok(())
    }

    async fn emit_downloads(&self, start_first: bool) -> Result<(), String> {
        if start_first {
            let _ = self.ipc("aria2:start", vec![]).await;
        }
        let st = self.ipc("aria2:status", vec![]).await?;
        let list = self.ipc("aria2:list-all", vec![]).await?;
        let mut items = Vec::new();
        let mut global_speed = 0u64;
        for bucket in ["active", "waiting", "stopped"] {
            for t in list[bucket].as_array().into_iter().flatten() {
                let total = t["totalLength"]
                    .as_str()
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
                let completed = t["completedLength"]
                    .as_str()
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
                let speed = t["downloadSpeed"]
                    .as_str()
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
                global_speed = global_speed.saturating_add(speed);
                let path = t
                    .pointer("/files/0/path")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let name = Path::new(path)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .filter(|s| !s.is_empty())
                    .or_else(|| t.pointer("/files/0/uris/0/uri").and_then(Value::as_str))
                    .unwrap_or_else(|| text(t, "gid"));
                let progress = if total > 0 {
                    (completed as f32 / total as f32).clamp(0.0, 1.0)
                } else if t["status"] == "complete" {
                    1.0
                } else {
                    0.0
                };
                items.push(json!({
                    "id": text(t, "gid"),
                    "name": name,
                    "status": text(t, "status"),
                    "progress": progress,
                    "completed": completed,
                    "total": total,
                    "speed": speed,
                    "error": text(t, "errorMessage")
                }));
            }
        }
        emit(json!({
            "type": "downloads_data",
            "aria2Ready": st["ready"] == true,
            "aria2Port": st["port"].as_u64().unwrap_or(0),
            "globalSpeed": global_speed,
            "items": items
        }));
        Ok(())
    }

    async fn emit_resources(&self) -> Result<(), String> {
        let mut status = self
            .ipc("runtime-components:list", vec![])
            .await
            .unwrap_or_else(|_| {
                runtime_resources::component_status_json(&self.user_data, &self.repo_root)
            });
        if let Some(arr) = status.get_mut("components").and_then(Value::as_array_mut) {
            for c in arr.iter_mut() {
                let id = c["id"].as_str().unwrap_or("");
                if let Some(live) = self.component_progress.get(id) {
                    c["downloading"] = json!(true);
                    if let Some(phase) = live.get("phase").and_then(Value::as_str) {
                        c["phase"] = json!(phase);
                    }
                    if let Some(prog) = live.get("progress").and_then(Value::as_f64) {
                        c["progress"] = json!(prog);
                    }
                    if let Some(detail) = live.get("detail").and_then(Value::as_str)
                        && !detail.is_empty()
                    {
                        c["progressDetail"] = json!(detail);
                    }
                    if let Some(dl) = live.get("downloaded").and_then(Value::as_u64) {
                        c["downloaded"] = json!(dl);
                    }
                    if let Some(tot) = live.get("total").and_then(Value::as_u64) {
                        c["total"] = json!(tot);
                    }
                    if let Some(spd) = live.get("speedBps").and_then(Value::as_u64) {
                        c["speedBps"] = json!(spd);
                    }
                }
            }
        }
        emit(v3_settings::resources_rich_section(&self.settings, &status));
        Ok(())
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
        if self.key != text(&view, "key") {
            self.live_tools.clear();
        }
        self.key = text(&view, "key").to_owned();
        self.mode = text(&view, "mode").to_owned();
        self.show_view(&view);
        self.models().await?;
        if self.mode == "babe" {
            let _ = self.emit_babe().await;
        }
        self.sidebar(reload).await
    }

    async fn refresh(&mut self) -> Result<(), String> {
        self.load_settings().await?;
        emit(view_frame(&self.view(&self.key).await?, &self.live_tools));
        self.models().await
    }

    async fn event(&mut self, frame: &Value) -> Result<(), String> {
        let p = &frame["payload"];
        match text(frame, "channel") {
            "settings:changed" => self.refresh().await?,
            "backend:switching" => {
                let target = text(p, "to").to_owned();
                if !target.is_empty() {
                    self.switching_to = Some(target.clone());
                }
                let zh = self.settings["language"].as_str().unwrap_or("zh-CN") == "zh-CN";
                let msg_text = if zh {
                    if target == "node" {
                        "正在切换至完整 Node 后端并保持会话连接，请稍候...".to_owned()
                    } else if target == "rust" {
                        "正在切换至 Rust 轻量后端，请稍候...".to_owned()
                    } else {
                        "正在切换后端核心引擎，请稍候...".to_owned()
                    }
                } else {
                    format!("Switching to {} backend...", target.to_uppercase())
                };
                emit(json!({"type":"note","text":msg_text}));
            }
            "todo:state" => {
                emit(json!({"type": "todo_data", "items": normalize_todos(&p["items"])}));
            }
            "babe-relationship:changed" => {
                let _ = self.emit_babe().await;
            }
            "skills:changed" => {
                let _ = self.emit_skills().await;
            }
            "runtime-components:progress" => {
                let comp_id = text(p, "componentId");
                let comp_id = if comp_id.is_empty() { text(p, "id") } else { comp_id };
                let phase = text(p, "phase");
                if !comp_id.is_empty() {
                    if matches!(phase, "done" | "error") {
                        self.component_progress.remove(comp_id);
                    } else {
                        self.component_progress.insert(comp_id.to_owned(), p.clone());
                    }
                }
                let _ = self.emit_resources().await;
                let zh = self.settings["language"].as_str().unwrap_or("zh-CN") == "zh-CN";
                if phase == "done" && !comp_id.is_empty() {
                    let name = component_display_name(comp_id, zh);
                    let note = if zh {
                        format!("{name} 已下载并安装完成")
                    } else {
                        format!("{name} installed successfully")
                    };
                    emit(json!({"type":"note","text":note}));
                } else if phase == "error" && !comp_id.is_empty() {
                    let name = component_display_name(comp_id, zh);
                    let detail = text(p, "detail");
                    let err_msg = if zh {
                        if detail.is_empty() {
                            format!("{name} 下载或安装失败，请检查网络或切换镜像源后重试")
                        } else {
                            format!("{name} 安装失败：{detail}")
                        }
                    } else if detail.is_empty() {
                        format!("Failed to install {name}")
                    } else {
                        format!("Failed to install {name}: {detail}")
                    };
                    emit(json!({"type":"error","text":err_msg}));
                }
                if comp_id == "ui-fonts" && phase == "done" {
                    let mut fc = v3_settings::appearance(&self.settings, &self.user_data);
                    fc["type"] = json!("fonts_changed");
                    emit(fc);
                }
            }
            "resources:components:progress" => {}
            "updates:state" => {
                emit(json!({
                    "type": "updates_state",
                    "phase": p["phase"],
                    "version": p["version"],
                    "currentVersion": p["currentVersion"],
                    "downloaded": p["downloaded"],
                    "total": p["total"],
                    "error": p["error"]
                }));
                emit(v3_settings::updates_rich_section(
                    &self.settings,
                    p,
                    self.last_update_check.as_ref(),
                    &self.repo_root,
                ));
            }
            "terminal:created" => {
                emit(json!({"type": "terminal_created", "id": id_str(&p["id"])}));
                let _ = self.emit_terminals().await;
            }
            "terminal:data" => {
                emit(json!({
                    "type": "terminal_chunk",
                    "id": id_str(&p["id"]),
                    "data": text(p, "data"),
                    "endOffset": p["endOffset"].as_u64().unwrap_or(0)
                }));
            }
            "terminal:exit" => {
                emit(json!({
                    "type": "terminal_exit",
                    "id": id_str(&p["id"]),
                    "exitCode": p["exitCode"].as_i64().unwrap_or(0)
                }));
            }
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
                            self.live_tools.clear();
                            return self.activate(&json!({"op":"switch_mode"})).await;
                        }
                        "tool-call" => {
                            let id = text(p, "id").to_owned();
                            let name = text(p, "name").to_owned();
                            let raw_status = text(p, "status");
                            let status = match raw_status {
                                "completed" => "done",
                                "denied" => "denied",
                                "error" => "error",
                                _ => "running",
                            }
                            .to_owned();
                            let result_str = p
                                .get("result")
                                .map(|r| {
                                    r.as_str()
                                        .map(str::to_owned)
                                        .unwrap_or_else(|| r.to_string())
                                })
                                .unwrap_or_default();
                            if let Some(existing) = self.live_tools.iter_mut().find(|t| t.id == id && !id.is_empty()) {
                                existing.status = status;
                                if !result_str.is_empty() {
                                    existing.result = result_str;
                                }
                            } else if !name.is_empty() {
                                self.live_tools.push(LiveTool {
                                    id,
                                    name,
                                    args: p.get("args").cloned().unwrap_or_else(|| json!({})),
                                    status,
                                    result: result_str,
                                });
                            }
                            let now_inst = std::time::Instant::now();
                            let should_refresh = self
                                .last_tool_view_at
                                .is_none_or(|prev| now_inst.duration_since(prev).as_millis() >= 50)
                                || matches!(raw_status, "completed" | "denied" | "error");
                            if should_refresh {
                                self.last_tool_view_at = Some(now_inst);
                                let view = self.view(&self.key).await?;
                                self.show_view(&view);
                            }
                        }
                        "message" | "status" | "stream-end" | "interaction" | "view-changed"
                        | "tool-result" | "title" => {
                            if kind == "stream-end" {
                                self.live_tools.clear();
                            }
                            let now_inst = std::time::Instant::now();
                            let should_refresh = self
                                .last_tool_view_at
                                .is_none_or(|prev| now_inst.duration_since(prev).as_millis() >= 45)
                                || !matches!(kind, "tool-result" | "view-changed");
                            if should_refresh {
                                self.last_tool_view_at = Some(now_inst);
                                let view = self.view(&self.key).await?;
                                self.show_view(&view);
                            }
                            if kind == "view-changed" {
                                self.models().await?;
                            }
                        }
                        _ => {}
                    }
                }
                if kind == "session-closed"
                    || kind == "status"
                    || kind == "title"
                    || (kind == "session-created" && p["key"] != self.key)
                {
                    self.sidebar(kind == "session-closed" || kind == "title")
                        .await?;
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
        let zh = text(&self.settings, "language") == "zh-CN";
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
            "code_read" => {
                let view = self.view(&self.key).await?;
                let target = confine_path(Path::new(text(&view, "workspace")), text(msg, "path"), false)?;
                match std::fs::read(&target) {
                    Ok(bytes) => {
                        let truncated = bytes.len() > 512 * 1024;
                        let slice = if truncated { &bytes[..512 * 1024] } else { &bytes };
                        let content = String::from_utf8_lossy(slice).into_owned();
                        emit(json!({"type":"code_file","path":target,"content":content,"truncated":truncated}));
                    }
                    Err(e) => emit(json!({"type":"code_file","path":target,"error":e.to_string()})),
                }
            }
            "code_write" => {
                let view = self.view(&self.key).await?;
                let target = confine_path(Path::new(text(&view, "workspace")), text(msg, "path"), true)?;
                if let Some(p) = target.parent() {
                    let _ = std::fs::create_dir_all(p);
                }
                std::fs::write(&target, text(msg, "content")).map_err(|e| e.to_string())?;
                emit(json!({"type":"record_saved","id":text(msg,"path")}));
                emit(json!({"type":"code_file","path":target,"content":text(msg,"content")}));
            }
            "code_search" => {
                let view = self.view(&self.key).await?;
                let ws = Path::new(text(&view, "workspace"));
                let q = text(msg, "query").to_ascii_lowercase();
                let mut hits = Vec::new();
                if !q.is_empty() && ws.is_dir() {
                    for entry in walkdir::WalkDir::new(ws).max_depth(8).into_iter().flatten() {
                        if hits.len() >= 100 || !entry.file_type().is_file() {
                            continue;
                        }
                        let p = entry.path();
                        if p.components().any(|c| matches!(c.as_os_str().to_str(), Some(".git" | "node_modules" | "target"))) {
                            continue;
                        }
                        if let Ok(raw) = std::fs::read_to_string(p) {
                            for (idx, line) in raw.lines().enumerate() {
                                if line.to_ascii_lowercase().contains(&q) {
                                    hits.push(json!({
                                        "path": p.to_string_lossy(),
                                        "line": idx + 1,
                                        "text": line.trim().chars().take(160).collect::<String>()
                                    }));
                                    if hits.len() >= 100 {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
                emit(json!({"type":"code_search_results","items":hits}));
            }
            "code_quick_search" => {
                let view = self.view(&self.key).await?;
                let ws = Path::new(text(&view, "workspace"));
                let q = text(msg, "query").to_ascii_lowercase();
                let mut results = Vec::new();
                if ws.is_dir() {
                    for entry in walkdir::WalkDir::new(ws).max_depth(8).into_iter().flatten() {
                        if results.len() >= 80 || !entry.file_type().is_file() {
                            continue;
                        }
                        let p = entry.path();
                        if p.components().any(|c| matches!(c.as_os_str().to_str(), Some(".git" | "node_modules" | "target"))) {
                            continue;
                        }
                        let s = p.to_string_lossy().into_owned();
                        if q.is_empty() || s.to_ascii_lowercase().contains(&q) {
                            results.push(s);
                        }
                    }
                }
                emit(json!({"type":"code_quick_results","items":results}));
            }
            "code_run" => {
                let cmd_str = text(msg, "command");
                let cwd = text(msg, "cwd");
                if !cmd_str.is_empty() {
                    let mut c = if cfg!(windows) {
                        let mut x = Command::new("cmd.exe");
                        x.args(["/C", cmd_str]);
                        #[cfg(windows)]
                        {
                            use std::os::windows::process::CommandExt;
                            x.creation_flags(0x08000000);
                        }
                        x
                    } else {
                        let mut x = Command::new("sh");
                        x.args(["-lc", cmd_str]);
                        x
                    };
                    c.stdin(Stdio::null());
                    if !cwd.is_empty() && Path::new(cwd).is_dir() {
                        c.current_dir(cwd);
                    }
                    let out = c.output().map_err(|e| e.to_string())?;
                    let combined = format!(
                        "{}{}",
                        String::from_utf8_lossy(&out.stdout),
                        String::from_utf8_lossy(&out.stderr)
                    );
                    emit(json!({"type":"code_output","output":combined}));
                }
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
            "effort" => {
                let effort = msg["effort"].as_str().unwrap_or("");
                self.client
                    .rpc("setSessionReasoning", vec![key, json!(effort)])
                    .await?;
                self.models().await?;
            }
            "approval" => {
                let policy = msg.get("policy").cloned().unwrap_or(Value::Null);
                self.client
                    .rpc("setSessionApproval", vec![key, policy])
                    .await?;
            }
            "session_title" => {
                let id = if text(msg, "id").is_empty() {
                    self.key.clone()
                } else {
                    text(msg, "id").to_owned()
                };
                self.client
                    .rpc("renameSessionTitle", vec![json!(id), msg["title"].clone()])
                    .await?;
                self.sidebar(true).await?;
            }
            "clear_chat" => {
                let res = self.client.rpc("clearSession", vec![key]).await?;
                if res["ok"] == false {
                    return Err(text(&res, "error").to_owned());
                }
            }
            "compact" => {
                let focus = text(msg, "text");
                let res = self
                    .client
                    .rpc("compactSession", vec![key, json!(focus)])
                    .await?;
                if res["ok"] == false {
                    return Err(text(&res, "error").to_owned());
                }
                if let Some(note) = res["message"].as_str() {
                    emit(json!({"type":"note","text":note}));
                }
            }
            "minimal" => {
                let enabled = msg["enabled"] == true;
                let res = self
                    .client
                    .rpc("setMinimalMode", vec![key, json!(enabled)])
                    .await?;
                if res["ok"] == false {
                    return Err(text(&res, "error").to_owned());
                }
                let view = self.view(&self.key).await?;
                self.show_view(&view);
            }
            "undo" => {
                let res = self.client.rpc("undo", vec![key]).await?;
                if res["ok"] == false {
                    return Err(text(&res, "error").to_owned());
                }
                emit(json!({"type":"draft","key":self.key,"text":text(&res,"text")}));
                let view = self.view(&self.key).await?;
                self.show_view(&view);
            }
            "send" => {
                let mut paths: Vec<String> = Vec::new();
                if let Some(arr) = msg["files"].as_array() {
                    for v in arr {
                        if let Some(s) = v.as_str().filter(|s| !s.is_empty()) {
                            paths.push(s.to_owned());
                        }
                    }
                } else if let Some(s) = msg["file"].as_str().filter(|s| !s.is_empty()) {
                    paths.push(s.to_owned());
                }
                let mut attachments = Vec::new();
                for fp in paths {
                    attachments.push(load_file_attachment(&fp)?);
                }
                self.live_tools.clear();
                self.client
                    .rpc("sendMessage", vec![key.clone(), msg["text"].clone(), Value::Array(attachments)])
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
                emit(view_frame(&self.view(&self.key).await?, &self.live_tools));
            }
            "msg_manager_load" => {
                let rev = msg["revision"].as_u64().unwrap_or(0);
                let view = self.view(&self.key).await?;
                let items: Vec<Value> = view["messages"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|m| matches!(m["role"].as_str(), Some("user" | "assistant" | "tool")))
                    .map(|m| {
                        json!({
                            "id": text(m, "id"),
                            "role": text(m, "role"),
                            "content": extract_msg_text(m).chars().take(240).collect::<String>(),
                            "excluded": m["contextExcluded"] == true
                        })
                    })
                    .collect();
                emit(json!({
                    "type": "msg_manager_data",
                    "key": self.key,
                    "revision": rev,
                    "items": items
                }));
            }
            "msg_manager_preview" => {
                let rev = msg["revision"].as_u64().unwrap_or(0);
                let mut ids: Vec<String> = msg["ids"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect();
                if msg["fromHere"] == true
                    && let Some(first_id) = ids.first().cloned()
                {
                    let view = self.view(&self.key).await?;
                    let all_ids: Vec<String> = view["messages"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|m| m["id"].as_str().map(str::to_owned))
                        .collect();
                    if let Some(pos) = all_ids.iter().position(|x| x == &first_id) {
                        ids = all_ids[pos..].to_vec();
                    }
                }
                let scope = text(msg, "scope");
                let plan = self
                    .client
                    .rpc(
                        "getMessageEditPlan",
                        vec![key, json!({"ids": ids, "scope": scope})],
                    )
                    .await?;
                let cnt = plan["affectedCount"].as_u64().unwrap_or(ids.len() as u64);
                emit(json!({
                    "type": "msg_manager_preview",
                    "key": self.key,
                    "revision": rev,
                    "ids": ids,
                    "text": format!("Will update {cnt} message(s) (scope: {})", if scope.is_empty() { "both" } else { scope }),
                    "warning": ""
                }));
            }
            "msg_manager_apply" => {
                let rev = msg["revision"].as_u64().unwrap_or(0);
                let res = self
                    .client
                    .rpc(
                        "editMessages",
                        vec![key, json!({"ids": msg["ids"], "scope": msg["scope"]})],
                    )
                    .await?;
                if res["ok"] == false {
                    emit(json!({
                        "type": "msg_manager_error",
                        "key": self.key,
                        "revision": rev,
                        "text": text(&res, "error")
                    }));
                } else {
                    emit(json!({"type": "msg_manager_saved", "key": self.key, "revision": rev}));
                    let view = self.view(&self.key).await?;
                    self.show_view(&view);
                }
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
                    if res["code"] == "RESOURCE_BUSY" {
                        let count = res["busyCount"].as_u64().unwrap_or(1);
                        emit(json!({
                            "type": "backend_switch_busy",
                            "target": target,
                            "busyCount": count
                        }));
                        return Ok(());
                    }
                    return Err(humanize_switch_error(
                        text(&res, "code"),
                        text(&res, "error"),
                        zh,
                    ));
                }
                if res["switched"] == true {
                    self.switching_to = Some(target.to_owned());
                }
            }
            "settings_load" => self.refresh().await?,
            "settings_section" => {
                let cat = text(msg, "category");
                if v3_settings::is_node_only_category(cat) {
                    return Ok(());
                }
                if cat == "logs" {
                    self.emit_logs().await?;
                } else if cat == "network" {
                    self.emit_network().await?;
                } else if cat == "app-data" {
                    self.emit_appdata().await?;
                } else if cat == "resources" {
                    emit(v3_settings::section_frame("resources", &self.settings));
                    self.emit_resources().await?;
                } else if cat == "updates" {
                    self.emit_updates().await?;
                } else if cat == "usage" {
                    let tab = text(msg, "tab");
                    if !tab.is_empty() {
                        self.usage_tab = tab.to_owned();
                    }
                    emit(v3_settings::usage_rich_section(&self.settings, &self.usage_tab));
                } else if cat == "budget" {
                    emit(v3_settings::budget_rich_section(&self.settings, &self.user_data));
                } else {
                    emit(v3_settings::section_frame(cat, &self.settings));
                    emit(v3_settings::rich_section_frame(
                        cat,
                        &self.settings,
                        &self.user_data,
                        &self.repo_root,
                    ));
                    if matches!(cat, "ai" | "user" | "babe") {
                        emit(avatars::avatar_data_frame(
                            &self.settings,
                            &self.user_data,
                            &self.repo_root,
                        ));
                        self.emit_avatar_library().await;
                    }
                    if cat == "babe" {
                        let _ = self.emit_babe().await;
                    }
                }
            }
            "settings_set" => {
                let path = text(msg, "path");
                let current = self.client.rpc("getSettings", vec![]).await?;
                let patch = v3_settings::setting_patch(&current, path, msg["value"].clone())?;
                self.client.rpc("saveSettings", vec![patch]).await?;
                if msg["editor"] == true {
                    emit(json!({"type":"record_saved","id":path}));
                }
                if path == "theme.frontend"
                    && let Some(fe) = msg["value"].as_str()
                    && matches!(fe, "v1" | "v2")
                {
                    let launch_note = if zh {
                        format!("正在启动 {} 桌面界面，请稍候...", fe.to_ascii_uppercase())
                    } else {
                        format!("Launching {} frontend...", fe.to_ascii_uppercase())
                    };
                    emit(json!({"type":"note","key":self.key,"text":launch_note}));
                    launch_electron_frontend(&self.user_data, &self.repo_root, fe, zh)?;
                    emit(json!({"type":"frontend_switched","frontend":fe}));
                }
                if path.starts_with("fonts.") || path == "language" {
                    if let Ok(fresh) = self.client.rpc("getSettings", vec![]).await
                        && fresh.is_object()
                    {
                        self.settings = fresh;
                    }
                    let mut fc = v3_settings::appearance(&self.settings, &self.user_data);
                    fc["type"] = json!("fonts_changed");
                    emit(fc);
                }
                if path.starts_with("logging.") {
                    let _ = self.emit_logs().await;
                } else if path.starts_with("proxy.") {
                    self.last_proxy_test = None;
                    let _ = self.emit_network().await;
                } else if path.starts_with("updates.") {
                    if let Ok(fresh) = self.client.rpc("getSettings", vec![]).await
                        && fresh.is_object()
                    {
                        self.settings = fresh;
                    }
                    let _ = self.emit_updates().await;
                } else if path.starts_with("budget.") {
                    if let Ok(fresh) = self.client.rpc("getSettings", vec![]).await
                        && fresh.is_object()
                    {
                        self.settings = fresh;
                    }
                    emit(v3_settings::budget_rich_section(&self.settings, &self.user_data));
                }
            }
            "settings_section_action" => {
                let cat = text(msg, "category");
                let act = text(msg, "action");
                let target = text(msg, "target");
                if v3_settings::is_node_only_category(cat) {
                    return Err(format!("Category '{cat}' requires the full Node backend."));
                }
                match (cat, act) {
                    ("logs", "log-file") => {
                        self.log_file = target.to_owned();
                        self.emit_logs().await?;
                    }
                    ("logs", "log-level") => {
                        self.log_level = if target.is_empty() { "all" } else { target }.to_owned();
                        self.emit_logs().await?;
                    }
                    ("logs", "log-search") => {
                        self.log_search = target.to_owned();
                        self.emit_logs().await?;
                    }
                    ("logs", "logs-clear") => {
                        self.client
                            .rpc("logs:request", vec![json!("clear"), json!({})])
                            .await?;
                        self.emit_logs().await?;
                    }
                    ("logs", "logs-open-dir") => {
                        self.client
                            .rpc("logs:request", vec![json!("openDir"), json!({})])
                            .await?;
                    }
                    ("logs", "refresh") => self.emit_logs().await?,
                    ("network", "proxy-test") => {
                        let res = self.client.rpc("proxy:test", vec![json!(target)]).await?;
                        self.last_proxy_test = Some(res);
                        self.emit_network().await?;
                    }
                    ("network", "refresh") => self.emit_network().await?,
                    ("app-data", "data-open") => {
                        self.client
                            .rpc(
                                "appdata:request",
                                vec![json!("openDir"), json!({"category": target})],
                            )
                            .await?;
                    }
                    ("app-data", "data-clean" | "data-clean-safe") => {
                        let cats = if act == "data-clean-safe" {
                            json!(["logs", "downloads"])
                        } else {
                            json!([target])
                        };
                        self.client
                            .rpc(
                                "appdata:request",
                                vec![json!("clean"), json!({"categories": cats})],
                            )
                            .await?;
                        self.emit_appdata().await?;
                    }
                    ("app-data", "refresh") => self.emit_appdata().await?,
                    ("updates", "updates-check") => {
                        let res = self.ipc("updates:check", vec![]).await?;
                        self.last_update_check = Some(res);
                        if let Ok(fresh) = self.client.rpc("getSettings", vec![]).await
                            && fresh.is_object()
                        {
                            self.settings = fresh;
                        }
                        self.emit_updates().await?;
                    }
                    ("updates", "updates-download") => {
                        let _ = self.ipc("updates:start", vec![]).await?;
                        self.emit_updates().await?;
                    }
                    ("updates", "updates-install") => {
                        let res = self.ipc("updates:install", vec![]).await?;
                        if res["ok"] == false {
                            return Err(text(&res, "error").to_owned());
                        }
                        self.emit_updates().await?;
                    }
                    ("updates", "updates-open-release") => {
                        let res = self.ipc("updates:open-release", vec![]).await?;
                        if res["ok"] == false {
                            return Err(text(&res, "error").to_owned());
                        }
                    }
                    ("updates", "refresh") => self.emit_updates().await?,
                    ("llm", "model-default") => {
                        let current = self.client.rpc("getSettings", vec![]).await?;
                        let patch = v3_settings::setting_patch(
                            &current,
                            "llm.activeEntryId",
                            json!(target),
                        )?;
                        self.client.rpc("saveSettings", vec![patch]).await?;
                    }
                    ("llm", "pool-add") => {
                        emit(v3_settings::open_pool_add_form(zh));
                    }
                    ("llm", "pool-delete") => {
                        let current = self.client.rpc("getSettings", vec![]).await?;
                        let mut pool = current["llm"]["pool"]
                            .as_array()
                            .cloned()
                            .unwrap_or_default();
                        pool.retain(|e| e["id"].as_str() != Some(target));
                        self.client
                            .rpc("saveSettings", vec![json!({"llm": {"pool": pool}})])
                            .await?;
                    }
                    ("mcp", "mcp-add") => {
                        emit(v3_settings::open_mcp_add_form(zh));
                    }
                    ("mcp", "mcp-delete") => {
                        let current = self.client.rpc("getSettings", vec![]).await?;
                        let mut servers = current["mcp"]["servers"]
                            .as_array()
                            .cloned()
                            .unwrap_or_default();
                        servers.retain(|s| s["name"].as_str() != Some(target));
                        self.client
                            .rpc("saveSettings", vec![json!({"mcp": {"servers": servers}})])
                            .await?;
                    }
                    ("resources" | "voice-models", "refresh") => {
                        self.emit_resources().await?;
                    }
                    ("resources" | "voice-models", "rt-install") => {
                        let name = component_display_name(target, zh);
                        let start_note = if zh {
                            format!("正在开始下载并安装 {name}，请稍候...")
                        } else {
                            format!("Starting download for {name}...")
                        };
                        emit(json!({"type":"note","text":start_note}));
                        self.component_progress.insert(
                            target.to_owned(),
                            json!({
                                "id": target,
                                "componentId": target,
                                "phase": "starting",
                                "progress": 0.02,
                                "detail": ""
                            }),
                        );
                        let _ = self.emit_resources().await;
                        let res = self
                            .ipc("runtime-components:install", vec![json!({"id": target, "background": true})])
                            .await;
                        match res {
                            Ok(val) if val["ok"] != false => {}
                            Ok(val) => {
                                self.component_progress.remove(target);
                                let _ = self.emit_resources().await;
                                return Err(humanize_switch_error(
                                    text(&val, "code"),
                                    text(&val, "error"),
                                    zh,
                                ));
                            }
                            Err(e) => {
                                self.component_progress.remove(target);
                                let _ = self.emit_resources().await;
                                return Err(e);
                            }
                        }
                    }
                    ("usage", "tab") => {
                        self.usage_tab = target.to_owned();
                        emit(v3_settings::usage_rich_section(&self.settings, &self.usage_tab));
                    }
                    ("usage", "refresh") => {
                        emit(v3_settings::usage_rich_section(&self.settings, &self.usage_tab));
                    }
                    ("budget", "refresh") => {
                        emit(v3_settings::budget_rich_section(&self.settings, &self.user_data));
                    }
                    ("budget", "budget-refresh-pricing") => {
                        let res = self.ipc("llm:pricing", vec![json!(""), json!(""), json!(true)]).await?;
                        if res["ok"] == false {
                            return Err(text(&res, "error").to_owned());
                        }
                        emit(v3_settings::budget_rich_section(&self.settings, &self.user_data));
                    }
                    ("budget", "budget-price-add") => {
                        emit(v3_settings::open_budget_price_form(zh, "", None));
                    }
                    ("budget", "budget-price-edit") => {
                        let existing = self
                            .settings
                            .pointer("/budget/models")
                            .and_then(Value::as_object)
                            .and_then(|m| m.get(target))
                            .cloned();
                        let resolved = if existing.is_none() {
                            self.ipc("llm:pricing", vec![json!(target), json!(""), json!(false)])
                                .await
                                .ok()
                                .and_then(|r| r.get("price").cloned())
                        } else {
                            None
                        };
                        emit(v3_settings::open_budget_price_form(
                            zh,
                            target,
                            existing.as_ref().or(resolved.as_ref()),
                        ));
                    }
                    ("budget", "budget-price-delete") => {
                        let current = self.client.rpc("getSettings", vec![]).await?;
                        let mut models = current
                            .pointer("/budget/models")
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        models.remove(target);
                        self.client
                            .rpc("saveSettings", vec![json!({"budget": {"models": Value::Object(models)}})])
                            .await?;
                        if let Ok(fresh) = self.client.rpc("getSettings", vec![]).await {
                            self.settings = fresh;
                        }
                        emit(v3_settings::budget_rich_section(&self.settings, &self.user_data));
                    }
                    ("budget", "budget-import-current") => {
                        let current = self.client.rpc("getSettings", vec![]).await?;
                        let cfg = cibyp_baby_core::llm::LlmConfig::from_settings(&current, None);
                        if !cfg.model.is_empty() {
                            let resolved = self
                                .ipc("llm:pricing", vec![json!(&cfg.model), json!(&cfg.provider), json!(false)])
                                .await
                                .unwrap_or_else(|_| json!({}));
                            let p = &resolved["price"];
                            let mut models = current
                                .pointer("/budget/models")
                                .and_then(Value::as_object)
                                .cloned()
                                .unwrap_or_default();
                            models.insert(
                                cfg.model.clone(),
                                json!({
                                    "inputPerM": p["inputPerM"].as_f64().unwrap_or(0.0),
                                    "outputPerM": p["outputPerM"].as_f64().unwrap_or(0.0),
                                    "cacheReadPerM": p["cacheReadPerM"].as_f64().unwrap_or(p["inputPerM"].as_f64().unwrap_or(0.0)),
                                    "cacheWritePerM": p["cacheWritePerM"].as_f64().unwrap_or(0.0),
                                    "hasCacheWrite": p["hasCacheWrite"] == true,
                                }),
                            );
                            self.client
                                .rpc("saveSettings", vec![json!({"budget": {"models": Value::Object(models)}})])
                                .await?;
                            if let Ok(fresh) = self.client.rpc("getSettings", vec![]).await {
                                self.settings = fresh;
                            }
                        }
                        emit(v3_settings::budget_rich_section(&self.settings, &self.user_data));
                    }
                    ("budget", "budget-import-usage") => {
                        let current = self.client.rpc("getSettings", vec![]).await?;
                        let mut models = current
                            .pointer("/budget/models")
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        let mut seen = std::collections::BTreeSet::new();
                        if let Some(hist) = current.pointer("/llm/usageHistory").and_then(Value::as_object) {
                            for day in hist.values() {
                                if let Some(ms) = day.get("models").and_then(Value::as_object) {
                                    for mk in ms.keys() {
                                        if !mk.is_empty() && mk != "unknown" {
                                            seen.insert(mk.clone());
                                        }
                                    }
                                }
                            }
                        }
                        for mk in seen {
                            if models.contains_key(&mk) {
                                continue;
                            }
                            let resolved = self
                                .ipc("llm:pricing", vec![json!(&mk), json!(""), json!(false)])
                                .await
                                .unwrap_or_else(|_| json!({}));
                            let p = &resolved["price"];
                            models.insert(
                                mk,
                                json!({
                                    "inputPerM": p["inputPerM"].as_f64().unwrap_or(0.0),
                                    "outputPerM": p["outputPerM"].as_f64().unwrap_or(0.0),
                                    "cacheReadPerM": p["cacheReadPerM"].as_f64().unwrap_or(p["inputPerM"].as_f64().unwrap_or(0.0)),
                                    "cacheWritePerM": p["cacheWritePerM"].as_f64().unwrap_or(0.0),
                                    "hasCacheWrite": p["hasCacheWrite"] == true,
                                }),
                            );
                        }
                        self.client
                            .rpc("saveSettings", vec![json!({"budget": {"models": Value::Object(models)}})])
                            .await?;
                        if let Ok(fresh) = self.client.rpc("getSettings", vec![]).await {
                            self.settings = fresh;
                        }
                        emit(v3_settings::budget_rich_section(&self.settings, &self.user_data));
                    }
                    ("budget", "budget-reset-usage") => {
                        let _ = self.ipc("budget:resetUsage", vec![]).await?;
                        if let Ok(fresh) = self.client.rpc("getSettings", vec![]).await {
                            self.settings = fresh;
                        }
                        emit(v3_settings::budget_rich_section(&self.settings, &self.user_data));
                    }
                    ("resources" | "voice-models", "rt-uninstall") => {
                        self.component_progress.remove(target);
                        let res = self
                            .ipc("runtime-components:uninstall", vec![json!(target)])
                            .await?;
                        if res["ok"] == false {
                            return Err(text(&res, "error").to_owned());
                        }
                        self.emit_resources().await?;
                    }
                    _ => return Err(format!("Unsupported settings action: {cat}/{act}")),
                }
            }
            "form_request" => {
                let cat = text(msg, "category");
                let act = text(msg, "action");
                let target = text(msg, "target");
                match (cat, act) {
                    ("knowledge", "new") => emit(v3_settings::open_knowledge_form(zh, None)),
                    ("knowledge", "edit") => {
                        let list = self.ipc("knowledge:search", vec![json!("")]) .await?;
                        let found = list
                            .as_array()
                            .and_then(|a| a.iter().find(|k| k["id"].as_str() == Some(target)));
                        emit(v3_settings::open_knowledge_form(zh, found));
                    }
                    ("code", "new-file" | "new-folder") => {
                        emit(v3_settings::open_code_create_form(zh, act, target));
                    }
                    _ => {}
                }
            }
            "form_submit" => {
                let cat = text(msg, "category");
                let act = text(msg, "action");
                let target = text(msg, "target");
                let vals = &msg["values"];
                match (cat, act) {
                    ("budget", "budget-price-add" | "budget-price-edit") => {
                        let model = text(vals, "model").trim();
                        if model.is_empty() {
                            emit(json!({"type":"form_result","error":"Model ID is required"}));
                            return Ok(());
                        }
                        let parse_f = |k: &str| -> f64 {
                            text(vals, k)
                                .trim()
                                .parse::<f64>()
                                .ok()
                                .filter(|v| v.is_finite() && *v >= 0.0)
                                .unwrap_or(0.0)
                        };
                        let inp = parse_f("inputPerM");
                        let outp = parse_f("outputPerM");
                        let cr = parse_f("cacheReadPerM");
                        let cw = parse_f("cacheWritePerM");
                        let has_cw = text(vals, "hasCacheWrite") == "true" || vals["hasCacheWrite"] == true;
                        let current = self.client.rpc("getSettings", vec![]).await?;
                        let mut models = current
                            .pointer("/budget/models")
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        if act == "budget-price-edit" && !target.is_empty() && target != model {
                            models.remove(target);
                        }
                        models.insert(
                            model.to_owned(),
                            json!({
                                "inputPerM": inp,
                                "outputPerM": outp,
                                "cacheReadPerM": cr,
                                "cacheWritePerM": cw,
                                "hasCacheWrite": has_cw,
                            }),
                        );
                        self.client
                            .rpc("saveSettings", vec![json!({"budget": {"models": Value::Object(models)}})])
                            .await?;
                        if let Ok(fresh) = self.client.rpc("getSettings", vec![]).await {
                            self.settings = fresh;
                        }
                        emit(json!({"type":"form_result","close":true,"status":"Saved"}));
                        emit(v3_settings::budget_rich_section(&self.settings, &self.user_data));
                    }
                    ("llm", "pool-add") => {
                        let model = text(vals, "model").trim();
                        if model.is_empty() {
                            emit(json!({"type":"form_result","error":"Model name is required"}));
                            return Ok(());
                        }
                        let current = self.client.rpc("getSettings", vec![]).await?;
                        let mut pool = current["llm"]["pool"]
                            .as_array()
                            .cloned()
                            .unwrap_or_default();
                        let id = format!("rs-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
                        let ctx_len = text(vals, "contextLength")
                            .parse::<u64>()
                            .unwrap_or(131072);
                        pool.push(json!({
                            "id": id,
                            "label": if text(vals, "label").trim().is_empty() { model } else { text(vals, "label").trim() },
                            "provider": if text(vals, "provider").trim().is_empty() { "openai-compat" } else { text(vals, "provider").trim() },
                            "apiUrl": text(vals, "apiUrl").trim(),
                            "apiKey": text(vals, "apiKey").trim(),
                            "model": model,
                            "contextLength": ctx_len
                        }));
                        self.client
                            .rpc("saveSettings", vec![json!({"llm": {"pool": pool, "activeEntryId": id}})])
                            .await?;
                        emit(json!({"type":"form_result","close":true,"status":"Saved"}));
                    }
                    ("mcp", "mcp-add") => {
                        let name = text(vals, "name").trim();
                        let command = text(vals, "command").trim();
                        if name.is_empty() || command.is_empty() {
                            emit(json!({"type":"form_result","error":"Name and command are required"}));
                            return Ok(());
                        }
                        let args_vec: Vec<&str> = text(vals, "args").split_whitespace().collect();
                        let current = self.client.rpc("getSettings", vec![]).await?;
                        let mut servers = current["mcp"]["servers"]
                            .as_array()
                            .cloned()
                            .unwrap_or_default();
                        servers.push(json!({"name": name, "command": command, "args": args_vec, "enabled": true}));
                        self.client
                            .rpc("saveSettings", vec![json!({"mcp": {"servers": servers}})])
                            .await?;
                        emit(json!({"type":"form_result","close":true,"status":"Saved"}));
                    }
                    ("knowledge", "new") => {
                        self.ipc(
                            "knowledge:add",
                            vec![json!({"title": text(vals, "title"), "content": text(vals, "content")})],
                        )
                        .await?;
                        emit(json!({"type":"form_result","close":true,"status":"Saved"}));
                        self.emit_knowledge("").await?;
                    }
                    ("knowledge", "edit") => {
                        self.ipc(
                            "knowledge:update",
                            vec![json!({"id": target, "title": text(vals, "title"), "content": text(vals, "content")})],
                        )
                        .await?;
                        emit(json!({"type":"form_result","close":true,"status":"Saved"}));
                        self.emit_knowledge("").await?;
                    }
                    ("code", "new-file" | "new-folder") => {
                        let view = self.view(&self.key).await?;
                        let ws = Path::new(text(&view, "workspace"));
                        let name = text(vals, "name").trim();
                        if name.is_empty() {
                            emit(json!({"type":"form_result","error":"Name is required"}));
                            return Ok(());
                        }
                        let base = if target.is_empty() {
                            ws.to_path_buf()
                        } else {
                            PathBuf::from(target)
                        };
                        let full = confine_path(ws, &base.join(name).to_string_lossy(), true)?;
                        if act == "new-folder" {
                            std::fs::create_dir_all(&full).map_err(|e| e.to_string())?;
                        } else {
                            if let Some(p) = full.parent() {
                                let _ = std::fs::create_dir_all(p);
                            }
                            std::fs::write(&full, "").map_err(|e| e.to_string())?;
                        }
                        emit(json!({"type":"form_result","close":true,"status":"Created"}));
                        let _ = code_tree(&view, &base.to_string_lossy(), false);
                    }
                    _ => emit(json!({"type":"form_result","close":true})),
                }
            }
            "avatar_action" => {
                let token = msg["token"].as_u64().unwrap_or(0);
                let action = text(msg, "action");
                match avatars::handle_avatar_action(msg, &self.settings, &self.user_data) {
                    Ok(avatars::AvatarActionOutcome::SettingsPatch(patch)) => {
                        if patch.as_object().is_some_and(|m| !m.is_empty()) {
                            let updated = self.client.rpc("saveSettings", vec![patch]).await?;
                            if updated.is_object() {
                                self.settings = updated;
                            }
                        }
                        emit(avatars::avatar_data_frame(
                            &self.settings,
                            &self.user_data,
                            &self.repo_root,
                        ));
                        emit(json!({"type":"avatar_result","token":token,"action":action,"error":""}));
                    }
                    Ok(avatars::AvatarActionOutcome::RefreshLibrary) => {
                        self.emit_avatar_library().await;
                        emit(avatars::avatar_data_frame(
                            &self.settings,
                            &self.user_data,
                            &self.repo_root,
                        ));
                        emit(json!({"type":"avatar_result","token":token,"action":action,"error":""}));
                    }
                    Ok(avatars::AvatarActionOutcome::Noop) => {
                        emit(json!({"type":"avatar_result","token":token,"action":action,"error":""}));
                    }
                    Err(e) => {
                        emit(json!({"type":"avatar_result","token":token,"action":action,"error":e}));
                    }
                }
            }
            "babe_load" => self.emit_babe().await?,
            "babe_proactive" => {
                self.client
                    .rpc("agentAction", vec![key, json!("proactiveSend")])
                    .await?;
            }
            "babe_memory_add" => {
                self.ipc(
                    "babe-relationship:edit",
                    vec![json!({"action": "add_memory", "content": msg["content"]})],
                )
                .await?;
                self.emit_babe().await?;
            }
            "babe_memory_edit" => {
                self.ipc(
                    "babe-relationship:edit",
                    vec![json!({"action": "edit_memory", "id": msg["id"], "content": msg["content"]})],
                )
                .await?;
                self.emit_babe().await?;
            }
            "babe_memory_delete" => {
                self.ipc(
                    "babe-relationship:edit",
                    vec![json!({"action": "delete_memory", "id": msg["id"]})],
                )
                .await?;
                self.emit_babe().await?;
            }
            "babe_toggle_pause" => {
                self.ipc(
                    "babe-relationship:edit",
                    vec![json!({"action": "toggle_pause"})],
                )
                .await?;
                self.emit_babe().await?;
            }
            "babe_reset" => {
                self.ipc("babe-relationship:edit", vec![json!({"action": "reset"})])
                    .await?;
                self.emit_babe().await?;
            }
            "history_load" => {
                let mode = msg["mode"].as_str().unwrap_or(&self.mode);
                let rows = self.client.rpc("listHistory", vec![json!(mode)]).await?;
                let query = text(msg, "query").to_lowercase();
                let items: Vec<_> = rows
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|row| text(row, "title").to_lowercase().contains(&query))
                    .map(|row| {
                        json!({
                            "id": row["id"],
                            "title": row["title"],
                            "count": row["messageCount"],
                            "updatedAt": row["updatedAt"].to_string(),
                            "workspace": row["workspace"],
                            "topics": row["topics"]
                        })
                    })
                    .collect();
                emit(
                    json!({"type":"history_data","mode":mode,"total":items.len(),"items":items,"hasMore":false}),
                );
            }
            "history_rename" => {
                let mode = msg["mode"].as_str().unwrap_or(&self.mode);
                self.client
                    .rpc(
                        "renameHistory",
                        vec![json!(mode), msg["id"].clone(), msg["title"].clone()],
                    )
                    .await?;
                self.sidebar(true).await?;
            }
            "delete_history" => {
                let mode = msg["mode"].as_str().unwrap_or(&self.mode);
                self.client
                    .rpc("deleteHistory", vec![json!(mode), msg["id"].clone()])
                    .await?;
                self.sidebar(true).await?;
            }
            "todo_load" => {
                let items = self.client.rpc("getTodos", vec![]).await?;
                emit(json!({"type":"todo_data","items":normalize_todos(&items)}));
            }
            "todo_add" => {
                let res = self
                    .ipc("todo:mutate", vec![json!({"action":"add","text":msg["text"]})])
                    .await?;
                emit(json!({"type":"todo_data","items":normalize_todos(&res["items"])}));
            }
            "todo_update" => {
                let res = self
                    .ipc("todo:mutate", vec![json!({"action":"update","id":msg["id"],"text":msg["text"]})])
                    .await?;
                emit(json!({"type":"todo_data","items":normalize_todos(&res["items"])}));
            }
            "todo_toggle" => {
                let res = self
                    .ipc("todo:mutate", vec![json!({"action":"toggle","id":msg["id"]})])
                    .await?;
                emit(json!({"type":"todo_data","items":normalize_todos(&res["items"])}));
            }
            "todo_delete" => {
                let res = self
                    .ipc("todo:mutate", vec![json!({"action":"delete","id":msg["id"]})])
                    .await?;
                emit(json!({"type":"todo_data","items":normalize_todos(&res["items"])}));
            }
            "todo_clear_done" => {
                let res = self
                    .ipc("todo:mutate", vec![json!({"action":"clearDone"})])
                    .await?;
                emit(json!({"type":"todo_data","items":normalize_todos(&res["items"])}));
            }
            "memory_load" => self.emit_memory(text(msg, "query")).await?,
            "memory_add" => {
                self.ipc(
                    "memory:add",
                    vec![json!({"content": msg["content"], "tags": msg["tags"]})],
                )
                .await?;
                emit(json!({"type":"record_saved","id":text(msg,"id")}));
                self.emit_memory(text(msg, "query")).await?;
            }
            "memory_edit" => {
                if msg["auto"] == true {
                    self.ipc(
                        "automatic-memory:edit",
                        vec![json!({"id": msg["id"], "content": msg["content"]})],
                    )
                    .await?;
                } else {
                    self.ipc(
                        "memory:update",
                        vec![json!({"id": msg["id"], "content": msg["content"], "tags": msg["tags"]})],
                    )
                    .await?;
                }
                emit(json!({"type":"record_saved","id":text(msg,"id")}));
                self.emit_memory(text(msg, "query")).await?;
            }
            "memory_delete" => {
                if msg["auto"] == true {
                    self.ipc("automatic-memory:remove", vec![json!({"id": msg["id"]})])
                        .await?;
                } else {
                    self.ipc("memory:delete", vec![msg["id"].clone()]).await?;
                }
                self.emit_memory(text(msg, "query")).await?;
            }
            "memory_clear_auto" => {
                self.ipc("automatic-memory:clear", vec![]).await?;
                self.emit_memory(text(msg, "query")).await?;
            }
            "knowledge_load" => self.emit_knowledge(text(msg, "query")).await?,
            "knowledge_detail" => {
                let id = text(msg, "id");
                let list = self.ipc("knowledge:search", vec![json!("")]) .await?;
                if let Some(found) = list
                    .as_array()
                    .and_then(|a| a.iter().find(|k| k["id"].as_str() == Some(id)))
                {
                    emit(json!({
                        "type": "knowledge_detail",
                        "id": id,
                        "title": text(found, "title"),
                        "text": text(found, "content")
                    }));
                }
            }
            "knowledge_add" => {
                self.ipc(
                    "knowledge:add",
                    vec![json!({"title": msg["title"], "content": msg["content"]})],
                )
                .await?;
                self.emit_knowledge(text(msg, "query")).await?;
            }
            "knowledge_delete" => {
                self.ipc("knowledge:delete", vec![msg["id"].clone()]).await?;
                self.emit_knowledge(text(msg, "query")).await?;
            }
            "knowledge_import" => {
                for p in msg["paths"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                    if let Ok(content) = std::fs::read_to_string(p) {
                        let title = Path::new(p)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("Imported");
                        let _ = self
                            .ipc("knowledge:add", vec![json!({"title": title, "content": content})])
                            .await;
                    }
                }
                self.emit_knowledge(text(msg, "query")).await?;
            }
            "skills_load" => self.emit_skills().await?,
            "skills_delete" => {
                self.ipc("skills:delete", vec![msg["id"].clone()]).await?;
                self.emit_skills().await?;
            }
            "skills_import" => {
                for p in msg["paths"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                    if let Ok(content) = std::fs::read_to_string(p) {
                        let name = Path::new(p)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("skill");
                        let _ = self
                            .ipc(
                                "skills:create",
                                vec![json!({"name": name, "description": name, "content": content, "enabled": true})],
                            )
                            .await;
                    }
                }
                self.emit_skills().await?;
            }
            "skill_save" => {
                self.ipc("skills:update", vec![msg.clone()]).await?;
                emit(json!({"type":"record_saved","id":text(msg,"id")}));
                self.emit_skills().await?;
            }
            "tools_load" | "reoptimize_tools" => self.emit_tools().await?,
            "tools_toggle" => {
                let enabled = msg["enabled"] != false;
                let mut map = serde_json::Map::new();
                if let Some(name) = msg["name"].as_str() {
                    map.insert(name.to_owned(), json!(enabled));
                }
                for name in msg["names"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                    map.insert(name.to_owned(), json!(enabled));
                }
                if !map.is_empty() {
                    self.client
                        .rpc("saveSettings", vec![json!({"tools": Value::Object(map)})])
                        .await?;
                }
                self.emit_tools().await?;
            }
            "tools_auto_optimize" => {
                let enabled = msg["enabled"] != false;
                self.client
                    .rpc("saveSettings", vec![json!({"tools": {"autoOptimize": enabled}})])
                    .await?;
                self.emit_tools().await?;
            }
            "terminal_load" => self.emit_terminals().await?,
            "terminal_make" => {
                let res = self
                    .ipc("terminal:make", vec![json!({"cwd": text(msg, "cwd")})])
                    .await?;
                if res["ok"] == false {
                    return Err(text(&res, "error").to_owned());
                }
            }
            "terminal_history" => {
                let res = self
                    .ipc("terminal:getHistory", vec![msg["id"].clone()])
                    .await?;
                emit(json!({
                    "type": "terminal_history",
                    "id": id_str(&msg["id"]),
                    "history": text(&res, "history"),
                    "endOffset": res["endOffset"].as_u64().unwrap_or(0)
                }));
            }
            "terminal_write" => {
                self.ipc("terminal:write", vec![msg["id"].clone(), msg["data"].clone()])
                    .await?;
            }
            "terminal_resize" => {
                let _ = self
                    .ipc("terminal:resize", vec![msg["id"].clone(), msg["cols"].clone(), msg["rows"].clone()])
                    .await;
            }
            "terminal_run" => {
                let res = self
                    .ipc("terminal:run", vec![msg["id"].clone(), msg["command"].clone()])
                    .await?;
                emit(json!({"type":"terminal_data","output":text(&res,"output")}));
            }
            "terminal_kill" => {
                self.ipc("terminal:kill", vec![msg["id"].clone()]).await?;
                self.emit_terminals().await?;
            }
            "terminal_shell_check" => {
                emit(json!({
                    "type": "terminal_shell",
                    "location": "host",
                    "text": if cfg!(windows) { "PowerShell (Host)" } else { "POSIX Shell (Host)" }
                }));
            }
            "downloads_load" => self.emit_downloads(msg["start"] == true).await?,
            "downloads_add" => {
                let opts = json!({
                    "out": text(msg, "filename"),
                    "dir": text(msg, "dir")
                });
                let res = self
                    .ipc("aria2:add-uri", vec![msg["url"].clone(), opts])
                    .await?;
                if res["ok"] == false {
                    return Err(text(&res, "error").to_owned());
                }
                self.emit_downloads(false).await?;
            }
            "downloads_action" => {
                let act = text(msg, "action");
                let gid = text(msg, "id");
                match act {
                    "pause" => { let _ = self.ipc("aria2:pause", vec![json!(gid)]).await; }
                    "resume" | "unpause" => { let _ = self.ipc("aria2:unpause", vec![json!(gid)]).await; }
                    "cancel" => { let _ = self.ipc("aria2:cancel", vec![json!(gid)]).await; }
                    "remove" => { let _ = self.ipc("aria2:remove-result", vec![json!(gid)]).await; }
                    "clear_done" => {
                        let list = self.ipc("aria2:list-all", vec![]).await?;
                        for t in list["stopped"].as_array().into_iter().flatten() {
                            if let Some(g) = t["gid"].as_str() {
                                let _ = self.ipc("aria2:remove-result", vec![json!(g)]).await;
                            }
                        }
                    }
                    _ => {}
                }
                self.emit_downloads(false).await?;
            }
            "chat_meta_load" => {
                let budget_summary = self
                    .ipc("budget:summary", vec![])
                    .await
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_owned))
                    .unwrap_or_default();
                emit(json!({
                    "type": "chat_meta",
                    "budgetSummary": budget_summary,
                    "noTarotBuild": false,
                    "tarotVisible": false,
                    "autoOptimizeTools": false,
                    "compactionStatus": ""
                }));
            }
            "mentions_search" => {
                let kind = text(msg, "kind");
                let q = text(msg, "query").to_ascii_lowercase();
                let mut items = Vec::new();
                match kind {
                    "skill" => {
                        let user_list = self.ipc("skills:list", vec![]).await.unwrap_or_else(|_| json!([]));
                        let bundled_list = self.ipc("skills:bundled", vec![]).await.unwrap_or_else(|_| json!([]));
                        let mut seen = std::collections::HashSet::new();
                        for s in user_list
                            .as_array()
                            .into_iter()
                            .flatten()
                            .chain(bundled_list.as_array().into_iter().flatten())
                        {
                            let name = s["name"].as_str().unwrap_or("");
                            if !seen.insert(name.to_owned()) {
                                continue;
                            }
                            if q.is_empty() || name.to_ascii_lowercase().contains(&q) {
                                items.push(json!({"kind":"skill","id":s["id"],"label":name,"detail":s["description"]}));
                            }
                        }
                    }
                    "knowledge" => {
                        let list = self.ipc("knowledge:search", vec![json!(q)]).await?;
                        for k in list.as_array().into_iter().flatten() {
                            items.push(json!({"kind":"knowledge","id":k["id"],"label":k["title"],"detail":""}));
                        }
                    }
                    "tool" => {
                        let raw = self.ipc("tools:list", vec![]).await?;
                        for t in raw["items"].as_array().into_iter().flatten() {
                            let name = t["name"].as_str().unwrap_or("");
                            if q.is_empty() || name.to_ascii_lowercase().contains(&q) {
                                items.push(json!({"kind":"tool","id":name,"label":name,"detail":t["desc"]}));
                            }
                        }
                    }
                    _ => {
                        let ws = Path::new(text(msg, "workspace"));
                        if ws.is_dir() {
                            for entry in walkdir::WalkDir::new(ws).max_depth(4).into_iter().flatten() {
                                if items.len() >= 30 || !entry.file_type().is_file() {
                                    continue;
                                }
                                let rel = entry.path().strip_prefix(ws).unwrap_or(entry.path());
                                let label = rel.to_string_lossy().into_owned();
                                if q.is_empty() || label.to_ascii_lowercase().contains(&q) {
                                    items.push(json!({"kind":"file","id":entry.path().to_string_lossy(),"label":label,"detail":""}));
                                }
                            }
                        }
                    }
                }
                emit(json!({"type":"mentions_data","items":items}));
            }
            "tool_detail" => {
                let req_id = text(msg, "id");
                let mut detail_text = String::new();
                if let Some(lt) = self.live_tools.iter().find(|t| !req_id.is_empty() && t.id == req_id) {
                    detail_text = format_tool_detail(&lt.name, &lt.args, &lt.status, &lt.result);
                } else if let Ok(view) = self.view(&self.key).await {
                    let mut calls: std::collections::HashMap<String, (String, Value)> =
                        std::collections::HashMap::new();
                    for m in view["messages"].as_array().into_iter().flatten() {
                        if let Some(tcs) = m.get("tool_calls").and_then(Value::as_array) {
                            for tc in tcs {
                                if let Some(id) = tc.get("id").and_then(Value::as_str) {
                                    let name = tc
                                        .pointer("/function/name")
                                        .or_else(|| tc.get("name"))
                                        .and_then(Value::as_str)
                                        .unwrap_or("tool")
                                        .to_owned();
                                    let args_val = tc
                                        .pointer("/function/arguments")
                                        .or_else(|| tc.get("args"))
                                        .map(|v| {
                                            v.as_str()
                                                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                                                .unwrap_or_else(|| v.clone())
                                        })
                                        .unwrap_or_else(|| json!({}));
                                    calls.insert(id.to_owned(), (name, args_val));
                                }
                            }
                        }
                        if text(m, "role") == "tool" {
                            let tcid = text(m, "tool_call_id");
                            let mid = if !tcid.is_empty() { tcid } else { text(m, "id") };
                            if mid == req_id {
                                let content = extract_msg_text(m);
                                let call_meta = calls.get(tcid);
                                let tool_name = m
                                    .get("name")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.is_empty())
                                    .or_else(|| call_meta.map(|(n, _)| n.as_str()))
                                    .unwrap_or("tool");
                                let mut tool_status = "done";
                                if let Ok(parsed) = serde_json::from_str::<Value>(&content)
                                    && (parsed["ok"] == false
                                        || (parsed.get("error").is_some_and(|e| !e.is_null())
                                            && parsed["ok"] != true))
                                {
                                    tool_status = if parsed["declined"] == true {
                                        "denied"
                                    } else {
                                        "error"
                                    };
                                }
                                let args_ref = call_meta.map(|(_, a)| a).unwrap_or(&Value::Null);
                                detail_text = format_tool_detail(tool_name, args_ref, tool_status, &content);
                                break;
                            }
                        }
                    }
                }
                emit(json!({
                    "type": "tool_detail_data",
                    "key": self.key,
                    "id": req_id,
                    "text": detail_text
                }));
            }
            "about_load" => {
                emit(json!({
                    "type": "about_data",
                    "version": updater::app_version(&self.repo_root),
                    "builtinsCount": cibyp_baby_core::tools::NATIVE_TOOL_NAMES.len()
                }));
            }
            "tray_prefs_save" => {
                let patch = json!({
                    "trayEnabled": msg["trayEnabled"] != false,
                    "closeToTray": msg["closeToTray"].as_str().unwrap_or("ask")
                });
                self.client.rpc("saveSettings", vec![patch]).await?;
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
        repo_root,
        mode: "chat".into(),
        key: std::env::var("CIBYP_V3_SESSION").unwrap_or_default(),
        settings: Value::Null,
        catalog: Value::Null,
        history: vec![],
        code_root: String::new(),
        log_file: String::new(),
        log_level: "all".into(),
        log_search: String::new(),
        last_proxy_test: None,
        last_update_check: None,
        live_tools: Vec::new(),
        usage_tab: "daily".into(),
        switching_to: None,
        last_tool_view_at: None,
        component_progress: std::collections::HashMap::new(),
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
        let is_conn_dropped = |err: &str| {
            err.contains("10061")
                || err.contains("ECONNREFUSED")
                || err.contains("Connection refused")
                || err.contains("connection closed")
                || err.contains("broken pipe")
        };
        loop {
            tokio::select! {
                ev = events.recv() => {
                    let Some(frame) = ev else {break};
                    if let Err(error) = bridge.event(&frame).await {
                        if bridge.switching_to.is_some() || is_conn_dropped(&error) {
                            break;
                        }
                        emit(json!({"type":"error","text":error}));
                    }
                    if bridge.switching_to.is_some() {
                        break;
                    }
                }
                line = stdin_lines.next_line() => {
                    let Some(raw) = line.map_err(|e|e.to_string())? else {return Ok(())};
                    let Ok(msg) = serde_json::from_str::<Value>(&raw) else {continue};
                    let op = text(&msg,"op");
                    if op == "quit" {
                        if msg["shutdownOwner"] == true {
                            let _ = bridge.client.rpc("backend:shutdown",vec![]).await;
                        }
                        return Ok(());
                    }
                    if let Err(error) = bridge.command(&msg).await {
                        if bridge.switching_to.is_some() || is_conn_dropped(&error) {
                            break;
                        }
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
                    if bridge.switching_to.is_some() {
                        break;
                    }
                }
            }
        }
        // Re-establish the subscription and session together after an owner restart or engine switch.
        let expected_engine = bridge.switching_to.take();
        if expected_engine.is_none() {
            emit(json!({"type":"connection","online":false}));
        }
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(25);
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            if let Some((client, disc)) = BackendClient::from_discovery(&bridge.user_data)
                && expected_engine
                    .as_deref()
                    .is_none_or(|exp| disc.engine == exp)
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
