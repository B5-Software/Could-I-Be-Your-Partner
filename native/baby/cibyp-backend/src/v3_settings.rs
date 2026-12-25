// SPDX-License-Identifier: GPL-3.0-or-later
//! Complete V2/V3 Settings catalog, layouts, capability gating, rich sections
//! (Model Pool, Network Proxy, Logs Viewer, App-Data Storage, Resources, Runtime, MCP, Updates),
//! and forms shared by the Rust backend owner and native V3 bridge.
use crate::runtime_resources;
use cibyp_baby_core::llm::{LlmConfig, model_entries};
use cibyp_baby_core::proxy::ProxyConfig;
use cibyp_protocol::disk::read_json_or;
use cibyp_protocol::integrity::is_sealed_build;
use serde_json::{Value, json};
use std::path::Path;

pub fn is_node_only_category(category: &str) -> bool {
    matches!(
        category,
        "decision"
            | "artifacts"
            | "image"
            | "usage"
            | "budget"
            | "wallet"
            | "voice"
            | "notifications"
            | "email"
            | "fedikitten"
            | "cibypim"
            | "playwright"
            | "automation"
            | "plugins"
            | "network-privacy"
            | "entropy"
            | "firmware"
            | "environment"
    )
}

pub fn is_node_only_setting_path(path: &str) -> bool {
    let prefixes = [
        "decision.",
        "artifacts.",
        "imageGen.",
        "budget.",
        "wallet.",
        "voice.",
        "notifications.",
        "email.",
        "fedikitten.",
        "cibypIm.",
        "playwright.",
        "automation.",
        "plugins.",
        "networkPrivacy.",
        "entropy.",
        "firmware.",
        "runtime.vm.",
        "lean4.",
    ];
    prefixes.iter().any(|p| path.starts_with(p))
}

// Fallback fields used only when running standalone without generated desktop settings-catalog.json.
const FALLBACK_FIELDS: &[(&str, &str, &str)] = &[
    ("runtime.backendEngine", "runtime", "Backend Core Engine"),
    ("llm.provider", "llm", "Provider"),
    ("llm.apiUrl", "llm", "API URL"),
    ("llm.apiKey", "llm", "API Key"),
    ("llm.model", "llm", "Model"),
    ("llm.temperature", "llm", "Temperature"),
    ("llm.timeoutMs", "llm", "Timeout (seconds)"),
    ("llm.maxContextLength", "context", "Context length"),
    ("llm.maxResponseTokens", "context", "Response tokens"),
    ("theme.mode", "theme", "Theme"),
    ("theme.accentColor", "theme", "Accent"),
    ("theme.backgroundColor", "theme", "Background"),
    ("theme.contentWidth", "theme", "Content width"),
    ("theme.density", "theme", "Density"),
    ("theme.focusOutlines", "theme", "Focus outlines"),
    ("animations", "animations", "Animations"),
    ("modalAnimations", "animations", "Modal animations"),
    ("language", "language", "Language"),
    ("closeToTray", "security", "Close to tray"),
    ("approval.defaultPolicy", "security", "Approval Policy"),
    ("approval.reviewer", "security", "Reviewer"),
    ("aiPersona.name", "ai", "Assistant name"),
    ("aiPersona.personality", "ai", "Persona"),
    ("userProfile.name", "user", "Your name"),
    ("babe.name", "babe", "Babe name"),
    ("babe.personality", "babe", "Babe persona"),
    ("automaticMemory.enabled", "automatic-memory", "Automatic memory"),
    ("automaticMemory.capture", "automatic-memory", "Auto capture"),
    ("ime.enabled", "ime", "Input method"),
    ("ime.mode", "ime", "Mode"),
    ("ime.schema", "ime", "Schema"),
    ("proxy.http", "network", "HTTP Proxy"),
    ("proxy.https", "network", "HTTPS Proxy"),
    ("proxy.bypass", "network", "Bypass List"),
];

pub fn catalog(root: &Path) -> Value {
    let layout = read_json_or(
        &root.join("src/shared/generated/settings-catalog.json"),
        Value::Null,
    );
    if layout["categories"].is_array() && layout["fields"].is_array() {
        let mut categories = layout["categories"].as_array().cloned().unwrap_or_default();
        categories.retain(|c| c["id"].as_str() != Some("general"));
        let mut fields = layout["fields"].as_array().cloned().unwrap_or_default();
        for f in &mut fields {
            if f["path"] == "runtime.backendEngine" {
                f["options"] =
                    json!([{"value":"node","label":"Node"},{"value":"rust","label":"Rust"}]);
            }
        }
        return json!({"categories": categories, "fields": fields});
    }
    let categories: Vec<Value> = [
        "overview",
        "ai",
        "babe",
        "user",
        "automatic-memory",
        "llm",
        "context",
        "runtime",
        "theme",
        "animations",
        "language",
        "ime",
        "mcp",
        "resources",
        "security",
        "terminal",
        "network",
        "logs",
        "app-data",
        "updates",
        "about",
    ]
    .iter()
    .map(|&id| json!({"id": id, "label": id}))
    .collect();
    let fields: Vec<_> = FALLBACK_FIELDS
        .iter()
        .map(|&(path, category, label)| {
            let mut f =
                json!({"path": path, "category": category, "label": label, "type": "string"});
            if path == "llm.apiKey" {
                f["secret"] = json!(true);
            }
            if path == "runtime.backendEngine" {
                f["options"] =
                    json!([{"value":"node","label":"Node"},{"value":"rust","label":"Rust"}]);
            }
            f
        })
        .collect();
    json!({"categories": categories, "fields": fields})
}

fn localized(row: &Value, name: &str, lang: &str) -> String {
    let labels = if name == "label" {
        "labels".into()
    } else {
        format!("{name}Labels")
    };
    row[labels][lang]
        .as_str()
        .or_else(|| row[name].as_str())
        .unwrap_or_default()
        .to_owned()
}

fn field_value(settings: &Value, cfg: &LlmConfig, path: &str) -> Value {
    match path {
        "runtime.backendEngine" => json!("rust"),
        "runtime.location" => json!("host"),
        "llm.provider" => json!(cfg.provider),
        "llm.model" => json!(cfg.model),
        "llm.apiUrl" if matches!(cfg.provider.as_str(), "opencode-go" | "opencode-zen") => {
            Value::Null
        }
        "llm.apiUrl" => json!(cfg.api_url),
        "llm.apiKey" => json!(if cfg.api_key.is_empty() {
            ""
        } else {
            "••••••"
        }),
        "llm.maxContextLength" => json!(cfg.context_length),
        "llm.maxResponseTokens" => json!(cfg.max_tokens),
        "llm.timeoutMs" => json!(cfg.timeout_ms / 1000),
        "proxy.mode" => json!(ProxyConfig::from_settings(settings).mode),
        "proxy.http" => json!(ProxyConfig::from_settings(settings).http),
        "proxy.https" => json!(ProxyConfig::from_settings(settings).https),
        "proxy.bypass" => json!(ProxyConfig::from_settings(settings).bypass),
        "logging.enabled" => json!(settings.pointer("/logging/enabled").and_then(Value::as_bool).unwrap_or(true)),
        "logging.level" => json!(settings.pointer("/logging/level").and_then(Value::as_str).unwrap_or("info")),
        "logging.dir" => json!(settings.pointer("/logging/dir").and_then(Value::as_str).unwrap_or("")),
        "logging.captureRenderer" => json!(settings.pointer("/logging/captureRenderer").and_then(Value::as_bool).unwrap_or(true)),
        "logging.maxFileSizeMB" => json!(settings.pointer("/logging/maxFileSizeMB").and_then(Value::as_u64).unwrap_or(10)),
        "logging.maxTotalSizeMB" => json!(settings.pointer("/logging/maxTotalSizeMB").and_then(Value::as_u64).unwrap_or(100)),
        "logging.maxFiles" => json!(settings.pointer("/logging/maxFiles").and_then(Value::as_u64).unwrap_or(20)),
        "logging.autoOverwrite" => json!(settings.pointer("/logging/autoOverwrite").and_then(Value::as_bool).unwrap_or(true)),
        "resources.mirror" => json!(settings.pointer("/resources/mirror").and_then(Value::as_str).unwrap_or("cn")),
        "trayEnabled" => json!(settings.get("trayEnabled").and_then(Value::as_bool).unwrap_or(true)),
        _ => settings
            .pointer(&format!("/{}", path.replace('.', "/")))
            .cloned()
            .unwrap_or_default(),
    }
}

pub fn appearance(settings: &Value, user_data: &Path) -> Value {
    let theme = &settings["theme"];
    let lang = settings["language"].as_str().unwrap_or("zh-CN");
    let fonts = &settings["fonts"];
    let latin = if lang == "de" {
        ["de", "en"]
    } else {
        ["en", "de"]
    };
    let latin = latin
        .iter()
        .find_map(|&key| fonts[key].as_str().filter(|s| !s.is_empty()));
    json!({
        "themeMode": theme["mode"].as_str().unwrap_or("system"),
        "dark": theme["mode"] == "dark",
        "accent": theme["accentColor"].as_str().unwrap_or("#4f8cff"),
        "accentColor": theme["accentColor"].as_str().unwrap_or("#4f8cff"),
        "bgColor": theme["backgroundColor"].as_str().unwrap_or("#f5f7fa"),
        "density": theme["density"].as_str().unwrap_or("compact"),
        "contentWidth": theme["contentWidth"].as_i64().unwrap_or(1280).clamp(720, 1920),
        "focusOutlines": theme["focusOutlines"] != false,
        "animations": settings["animations"] != false,
        "modalAnimations": settings["modalAnimations"] != false,
        "fontFace": fonts["zh"].as_str().filter(|s| !s.is_empty()).unwrap_or("Microsoft YaHei"),
        "latinFont": latin.unwrap_or("Segoe UI"),
        "fontDir": user_data.join("components/ui-fonts"),
        "trayEnabled": settings["trayEnabled"] != false,
        "closeToTray": settings["closeToTray"].as_str().unwrap_or("ask"),
        "codeWorkspace": settings["codeMode"]["lastWorkspace"].as_str().unwrap_or_default(),
        "aiName": settings["aiPersona"]["name"].as_str().unwrap_or("Partner"),
        "babeName": settings["babe"]["name"].as_str().unwrap_or("Babe"),
        "runtime": "Host"
    })
}

fn synthetic_fields(settings: &Value, cfg: &LlmConfig, lang: &str) -> Vec<Value> {
    let zh = lang == "zh-CN";
    let mut out = Vec::new();
    let val_str = |path: &str| match field_value(settings, cfg, path) {
        Value::String(s) => s,
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    };

    // Network proxy mode (segmented buttons in V3 UI)
    let proxy_sec = if zh { "网络代理" } else { "Network Proxy" };
    out.push(json!({
        "path": "proxy.mode",
        "category": "network",
        "section": proxy_sec,
        "label": if zh { "代理模式" } else { "Proxy Mode" },
        "help": if zh { "控制 LLM、网页工具、下载器与终端子进程的网络代理。" } else { "Controls network proxy for LLM requests, web tools, downloads, and terminals." },
        "kind": "select",
        "options": [
            {"value": "none", "label": if zh { "不使用代理" } else { "Direct (None)" }},
            {"value": "system", "label": if zh { "跟随系统" } else { "System Proxy" }},
            {"value": "manual", "label": if zh { "手动配置" } else { "Manual" }}
        ],
        "value": val_str("proxy.mode")
    }));

    // Logging configuration fields (matching src/gui-v3/settings.cjs)
    let log_basic = if zh { "日志采集" } else { "Logging" };
    let log_ret = if zh { "日志保留与轮转" } else { "Retention & Rotation" };
    out.push(json!({
        "path": "logging.enabled",
        "category": "logs",
        "section": log_basic,
        "label": if zh { "启用持久化日志" } else { "Enable file logging" },
        "help": if zh { "将 Rust 后端运行、流式解析、工具调用与错误日志写入本地文件。" } else { "Write Rust backend runtime, streaming diagnostics, tool calls, and errors to disk." },
        "kind": "boolean",
        "value": val_str("logging.enabled")
    }));
    out.push(json!({
        "path": "logging.level",
        "category": "logs",
        "section": log_basic,
        "label": if zh { "日志级别" } else { "Log Level" },
        "kind": "select",
        "options": [
            {"value": "debug", "label": "Debug"},
            {"value": "info", "label": "Info"},
            {"value": "warn", "label": "Warn"},
            {"value": "error", "label": "Error"}
        ],
        "value": val_str("logging.level")
    }));
    out.push(json!({
        "path": "logging.dir",
        "category": "logs",
        "section": log_basic,
        "label": if zh { "日志目录" } else { "Log Directory" },
        "help": if zh { "留空则使用默认应用数据目录下的 logs 文件夹。" } else { "Leave empty to use default <userData>/logs directory." },
        "placeholder": "<userData>/logs",
        "kind": "string",
        "value": val_str("logging.dir")
    }));
    out.push(json!({
        "path": "logging.maxFileSizeMB",
        "category": "logs",
        "section": log_ret,
        "label": if zh { "单文件大小上限 (MB)" } else { "Max File Size (MB)" },
        "kind": "number",
        "min": 1,
        "max": 200,
        "value": val_str("logging.maxFileSizeMB")
    }));
    out.push(json!({
        "path": "logging.maxTotalSizeMB",
        "category": "logs",
        "section": log_ret,
        "label": if zh { "总体积上限 (MB)" } else { "Max Total Size (MB)" },
        "kind": "number",
        "min": 10,
        "max": 2048,
        "value": val_str("logging.maxTotalSizeMB")
    }));
    out.push(json!({
        "path": "logging.maxFiles",
        "category": "logs",
        "section": log_ret,
        "label": if zh { "最大保留文件数" } else { "Max Log Files" },
        "kind": "number",
        "min": 1,
        "max": 200,
        "value": val_str("logging.maxFiles")
    }));
    out.push(json!({
        "path": "logging.autoOverwrite",
        "category": "logs",
        "section": log_ret,
        "label": if zh { "超限时自动轮转覆盖旧日志" } else { "Auto-rotate old logs when limit reached" },
        "kind": "boolean",
        "value": val_str("logging.autoOverwrite")
    }));

    // Resources download mirror
    out.push(json!({
        "path": "resources.mirror",
        "category": "resources",
        "section": if zh { "下载镜像" } else { "Download Mirror" },
        "label": if zh { "运行时组件下载源" } else { "Runtime Component Mirror" },
        "kind": "select",
        "options": [
            {"value": "cn", "label": if zh { "国内镜像优先 (CN)" } else { "China Mirror (CN)" }},
            {"value": "official", "label": if zh { "官方源 (Official)" } else { "Official Upstream" }}
        ],
        "value": val_str("resources.mirror")
    }));

    // System tray toggle in security
    out.push(json!({
        "path": "trayEnabled",
        "category": "security",
        "section": if zh { "托盘与窗口行为" } else { "Tray & Window" },
        "label": if zh { "启用系统托盘" } else { "Enable System Tray" },
        "kind": "boolean",
        "value": val_str("trayEnabled")
    }));

    out
}

pub fn settings_frame(catalog: &Value, settings: &Value, user_data: &Path) -> Value {
    let lang = settings["language"].as_str().unwrap_or("zh-CN");
    let zh = lang == "zh-CN";
    let cfg = LlmConfig::from_settings(settings, None);
    let proxy = ProxyConfig::from_settings(settings);
    let proxy_summary = match proxy.mode.as_str() {
        "none" => if zh { "直连" } else { "Direct" }.to_owned(),
        "manual" => proxy
            .effective_url()
            .unwrap_or_else(|| if zh { "手动" } else { "Manual" }.into()),
        _ => proxy
            .effective_url()
            .map(|u| format!("System ({u})"))
            .unwrap_or_else(|| if zh { "跟随系统" } else { "System" }.into()),
    };
    let log_level = settings
        .pointer("/logging/level")
        .and_then(Value::as_str)
        .unwrap_or("info");

    let categories: Vec<_> = catalog["categories"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|row| {
            let id = row["id"].as_str().unwrap_or("");
            let summary = if is_node_only_category(id) {
                if zh { "需要完整 Node 后端" } else { "Node Backend Only" }.to_owned()
            } else {
                match id {
                    "llm" => cfg.model.clone(),
                    "context" => format!("{}K / {}", cfg.context_length / 1024, cfg.max_tokens),
                    "runtime" => "Rust (Host)".into(),
                    "theme" => settings["theme"]["mode"]
                        .as_str()
                        .unwrap_or("system")
                        .to_owned(),
                    "language" => lang.to_owned(),
                    "network" => proxy_summary.clone(),
                    "logs" => format!("Level: {}", log_level.to_ascii_uppercase()),
                    "security" => settings["approval"]["defaultPolicy"]
                        .as_str()
                        .unwrap_or("ask")
                        .to_owned(),
                    _ => String::new(),
                }
            };
            json!({
                "id": row["id"],
                "label": localized(row, "label", lang),
                "help": localized(row, "help", lang),
                "summary": summary
            })
        })
        .collect();

    let mut fields: Vec<Value> = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();
    // Prepend synthetic fields (proxy.mode, logging.*, resources.mirror, trayEnabled) so proxy.mode
    // appears cleanly at the top of the Network section above proxy.http/https/bypass.
    for sf in synthetic_fields(settings, &cfg, lang) {
        if let Some(p) = sf["path"].as_str() {
            seen_paths.insert(p.to_owned());
        }
        fields.push(sf);
    }

    for f in catalog["fields"].as_array().into_iter().flatten() {
        let Some(path) = f["path"].as_str() else {
            continue;
        };
        let cat = f["category"].as_str().unwrap_or("");
        if is_node_only_category(cat)
            || is_node_only_setting_path(path)
            || seen_paths.contains(path)
        {
            continue;
        }
        let raw_val = field_value(settings, &cfg, path);
        let ftype = f["type"].as_str().unwrap_or("");
        let options: Vec<_> = f["options"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|opt| {
                json!({
                    "value": opt["value"].as_str().unwrap_or_default(),
                    "label": localized(opt, "label", lang)
                })
            })
            .collect();
        let kind = if !options.is_empty() {
            "select"
        } else if raw_val.is_boolean() || ftype == "boolean" || ftype == "checkbox" {
            "boolean"
        } else if raw_val.is_number() || ftype == "number" || ftype == "range" {
            "number"
        } else if raw_val.is_string()
            || matches!(ftype, "string" | "text" | "password" | "textarea")
        {
            "string"
        } else {
            continue;
        };
        let val_str = match &raw_val {
            Value::String(s) => s.clone(),
            Value::Bool(b) => b.to_string(),
            Value::Number(n) => n.to_string(),
            Value::Null => String::new(),
            other => other.to_string(),
        };
        let number = |v: &Value| v.as_f64().or_else(|| v.as_str()?.parse::<f64>().ok());
        // Group proxy.* under the exact same section heading as proxy.mode!
        let section = if path.starts_with("proxy.") {
            if zh { "网络代理" } else { "Network Proxy" }.to_owned()
        } else {
            localized(f, "section", lang)
        };
        seen_paths.insert(path.to_owned());
        fields.push(json!({
            "path": path,
            "category": cat,
            "label": localized(f, "label", lang),
            "section": section,
            "help": localized(f, "help", lang),
            "intro": localized(f, "intro", lang),
            "kind": kind,
            "options": options,
            "multiline": ftype == "textarea" || f["multiline"] == true,
            "secret": f["secret"] == true || ftype == "password",
            "value": val_str,
            "min": number(&f["min"]),
            "max": number(&f["max"]),
            "step": if ftype == "range" { number(&f["step"]).unwrap_or(0.) } else { 0. }
        }));
    }

    let mut data = appearance(settings, user_data);
    data["type"] = json!("settings_data");
    data["fields"] = json!(fields);
    data["categories"] = json!(categories);
    data["location"] = json!("host");
    data
}

pub fn format_bytes(n: u64) -> String {
    if n < 1024 {
        format!("{n} B")
    } else if n < 1024 * 1024 {
        format!("{:.1} KB", n as f64 / 1024.0)
    } else if n < 1024 * 1024 * 1024 {
        format!("{:.2} MB", n as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.2} GB", n as f64 / (1024.0 * 1024.0 * 1024.0))
    }
}

pub fn logs_rich_section(
    settings: &Value,
    status: &Value,
    tail: &Value,
    selected_file: &str,
    level: &str,
    search: &str,
) -> Value {
    let zh = settings["language"].as_str().unwrap_or("zh-CN") == "zh-CN";
    let dir = status["effectiveDir"].as_str().unwrap_or("");
    let total = status["totalBytes"].as_u64().unwrap_or(0);
    let count = status["fileCount"].as_u64().unwrap_or(0);
    let mut files = vec![String::new()];
    for f in status["files"].as_array().into_iter().flatten() {
        if let Some(name) = f["name"].as_str()
            && !name.is_empty()
        {
            files.push(name.to_owned());
        }
    }
    let lines = tail["lines"].as_array().cloned().unwrap_or_default();
    json!({
        "type": "rich_section",
        "section": {
            "category": "logs",
            "title": if zh { "Rust 后端日志查看器" } else { "Rust Backend Logs" },
            "subtitle": if zh { "与 Node 共享 logs 目录，自动脱敏凭据并按容量轮转" } else { "Shared logs directory with automatic secret redaction and rotation" },
            "status": format!("{dir} · {} · {} {}", format_bytes(total), count, if zh { "个日志文件" } else { "files" }),
            "toolbar": [
                {"action": "refresh", "target": "", "label": if zh { "刷新" } else { "Refresh" }, "icon": "refresh"},
                {"action": "logs-open-dir", "target": "", "label": if zh { "打开目录" } else { "Open Folder" }, "icon": "folder-open"},
                {"action": "logs-clear", "target": "", "label": if zh { "清空日志" } else { "Clear Logs" }, "danger": true}
            ],
            "viewer": {
                "files": files,
                "selected_file": selected_file,
                "level": if level.is_empty() { "all" } else { level },
                "search": search,
                "lines": lines
            }
        }
    })
}

pub fn network_rich_section(settings: &Value, last_test: Option<&Value>) -> Value {
    let zh = settings["language"].as_str().unwrap_or("zh-CN") == "zh-CN";
    let proxy = ProxyConfig::from_settings(settings);
    let (h, s, bypass, src) = proxy.effective_summary();
    let eff = match (&h, &s) {
        (None, None) => if zh { "直连（未启用代理）" } else { "Direct (no proxy)" }.to_owned(),
        (Some(a), Some(b)) if a == b => a.clone(),
        (a, b) => format!(
            "HTTP: {}  |  HTTPS: {}",
            a.as_deref().unwrap_or("—"),
            b.as_deref().unwrap_or("—")
        ),
    };
    let status = match last_test {
        Some(t) if t["ok"] == true => format!(
            "{} HTTP {} · {} ms",
            if zh { "代理连通正常：" } else { "Proxy OK: " },
            t["status"].as_u64().unwrap_or(200),
            t["latencyMs"].as_u64().unwrap_or(0)
        ),
        Some(t) => format!(
            "{}{}",
            if zh { "连通性测试失败：" } else { "Proxy test failed: " },
            t["error"].as_str().unwrap_or("error")
        ),
        None => format!(
            "{}: {} ({})",
            if zh { "当前生效策略" } else { "Effective" },
            eff,
            src
        ),
    };
    json!({
        "type": "rich_section",
        "section": {
            "category": "network",
            "title": if zh { "网络代理状态与检测" } else { "Network Proxy Status" },
            "subtitle": if zh { "实时同步至 LLM 流式请求、网页工具、下载器与终端环境" } else { "Applied across LLM streaming, web tools, downloads, and terminals" },
            "status": status,
            "toolbar": [
                {"action": "proxy-test", "target": "", "label": if zh { "测试代理连通性" } else { "Test Proxy" }, "primary": true},
                {"action": "refresh", "target": "", "label": if zh { "刷新状态" } else { "Refresh" }, "icon": "refresh"}
            ],
            "rows": [
                {
                    "id": "effective",
                    "label": if zh { "生效代理地址" } else { "Effective Proxy" },
                    "sub": format!("mode={} · source={src}", proxy.mode),
                    "value": eff,
                    "badge": src.to_ascii_uppercase(),
                    "tone": if h.is_some() || s.is_some() { "green" } else { "" }
                },
                {
                    "id": "bypass",
                    "label": if zh { "不代理列表 (NO_PROXY)" } else { "Bypass Rules (NO_PROXY)" },
                    "sub": if bypass.is_empty() { "—" } else { &bypass },
                    "value": ""
                }
            ]
        }
    })
}

pub fn appdata_rich_section(settings: &Value, inspect: &Value) -> Value {
    let zh = settings["language"].as_str().unwrap_or("zh-CN") == "zh-CN";
    let user_dir = inspect["userDataDir"].as_str().unwrap_or("");
    let ws_dir = inspect["workspacesDir"].as_str().unwrap_or("");
    let total = inspect["totalAgentBytes"].as_u64().unwrap_or(0);
    let user_bytes = inspect["userDataBytes"].as_u64().unwrap_or(0);
    let cats = inspect["categories"].as_array().cloned().unwrap_or_default();
    let segments: Vec<Value> = cats
        .iter()
        .filter(|c| c["bytes"].as_u64().unwrap_or(0) > 0)
        .map(|c| {
            let lbl = c["label"].as_str().or_else(|| c["id"].as_str()).unwrap_or("");
            let b = c["bytes"].as_u64().unwrap_or(0);
            json!({
                "label": format!("{lbl}  {}", format_bytes(b)),
                "value": b as f32,
                "color": c["color"].as_str().unwrap_or("#4f8cff")
            })
        })
        .collect();
    let rows: Vec<Value> = cats
        .iter()
        .map(|c| {
            let id = c["id"].as_str().unwrap_or("");
            let b = c["bytes"].as_u64().unwrap_or(0);
            let files = c["files"].as_u64().unwrap_or(0);
            let cleanable = c["cleanable"] == true;
            let mut actions = vec![json!({
                "action": "data-open",
                "target": id,
                "label": if zh { "打开" } else { "Open" },
                "icon": "folder-open"
            })];
            if cleanable {
                actions.push(json!({
                    "action": "data-clean",
                    "target": id,
                    "label": if zh { "清理" } else { "Clean" },
                    "disabled": b == 0,
                    "danger": true
                }));
            }
            json!({
                "id": id,
                "label": c["label"].as_str().unwrap_or(id),
                "detail": c["detail"].as_str().unwrap_or(""),
                "value": format_bytes(b),
                "sub": format!("{files} {}", if zh { "个文件" } else { "files" }),
                "badge": if cleanable { if zh { "可清理" } else { "SAFE" } } else { if zh { "受保护" } else { "PROTECTED" } },
                "tone": if cleanable { "safe" } else { "" },
                "color": c["color"].as_str().unwrap_or("#4f8cff"),
                "actions": actions
            })
        })
        .collect();

    json!({
        "type": "rich_section",
        "section": {
            "category": "app-data",
            "title": if zh { "应用数据与存储" } else { "Application Data & Storage" },
            "subtitle": if zh { "Rust 后端与 Node 后端共享同一份用户数据目录" } else { "Shared user data directory between Rust and Node backends" },
            "toolbar": [
                {"action": "refresh", "target": "", "label": if zh { "刷新" } else { "Refresh" }, "icon": "refresh"},
                {"action": "data-open", "target": "", "label": if zh { "打开数据目录" } else { "Open Data Folder" }, "icon": "folder-open"}
            ],
            "locations": [
                {
                    "id": "data",
                    "label": if zh { "应用数据目录" } else { "User Data Directory" },
                    "value": user_dir,
                    "badge": if zh { "共享" } else { "SHARED" },
                    "actions": [{"action": "data-open", "target": "", "label": if zh { "打开目录" } else { "Open" }, "icon": "folder-open"}]
                },
                {
                    "id": "workspaces",
                    "label": if zh { "默认工作区目录" } else { "Workspaces Directory" },
                    "value": ws_dir,
                    "badge": "HOST",
                    "actions": [{"action": "data-open", "target": "workspaces", "label": if zh { "打开目录" } else { "Open" }, "icon": "folder-open"}]
                }
            ],
            "kpis": [
                {"label": if zh { "总占用" } else { "Total Used" }, "value": format_bytes(total)},
                {"label": if zh { "数据目录" } else { "User Data" }, "value": format_bytes(user_bytes)}
            ],
            "chart": {
                "title": if zh { "存储分布" } else { "Storage Breakdown" },
                "kind": "stacked",
                "segments": segments
            },
            "rows": rows
        }
    })
}

pub fn rich_section_frame(
    category: &str,
    settings: &Value,
    user_data: &Path,
    repo_root: &Path,
) -> Value {
    let lang = settings["language"].as_str().unwrap_or("zh-CN");
    let zh = lang == "zh-CN";
    let cfg = LlmConfig::from_settings(settings, None);
    let mut rows = Vec::new();
    let mut toolbar = Vec::new();
    let mut title = category.to_owned();
    let mut subtitle = String::new();

    match category {
        "llm" => {
            title = if zh { "模型池管理" } else { "Model Pool" }.into();
            subtitle = format!("{} · {}", cfg.provider, cfg.model);
            toolbar.push(json!({
                "action": "pool-add",
                "target": "",
                "label": if zh { "添加模型" } else { "Add Model" },
                "primary": true
            }));
            for entry in model_entries(&settings["llm"]) {
                let id = entry["id"].as_str().unwrap_or("");
                let current = id == cfg.entry_id;
                let label = entry["label"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or_else(|| entry["model"].as_str())
                    .unwrap_or(id);
                let mut row_actions = Vec::new();
                if !current {
                    row_actions.push(json!({
                        "action": "model-default",
                        "target": id,
                        "label": if zh { "设为默认" } else { "Set Default" }
                    }));
                }
                row_actions.push(json!({
                    "action": "pool-delete",
                    "target": id,
                    "label": if zh { "删除" } else { "Delete" },
                    "danger": true
                }));
                rows.push(json!({
                    "id": id,
                    "label": label,
                    "sub": format!(
                        "{} · {} · {}K",
                        entry["provider"].as_str().unwrap_or("openai-compat"),
                        entry["model"].as_str().unwrap_or(""),
                        entry["contextLength"].as_u64().unwrap_or(131072) / 1024
                    ),
                    "badge": if current { if zh { "默认" } else { "DEFAULT" } } else { "" },
                    "tone": if current { "accent" } else { "" },
                    "actions": row_actions
                }));
            }
        }
        "resources" => {
            title = if zh { "运行时组件与资源下载" } else { "Runtime Resources & Downloads" }.into();
            let rt_status = runtime_resources::component_status_json(user_data, repo_root);
            let comps = rt_status["components"].as_array().cloned().unwrap_or_default();
            for c in comps {
                let id = c["id"].as_str().unwrap_or("");
                let installed = c["installed"] == true;
                let ver = c["version"].as_str().unwrap_or("");
                let label = match id {
                    "node" => format!("Node.js {ver} (Full Backend Runtime)"),
                    "electron" => format!("Electron {ver} (Full Desktop GUI Runtime)"),
                    other => other.to_owned(),
                };
                rows.push(json!({
                    "id": id,
                    "label": label,
                    "sub": if installed {
                        c["path"].as_str().unwrap_or("Installed")
                    } else if !c["error"].as_str().unwrap_or("").is_empty() {
                        c["error"].as_str().unwrap_or("")
                    } else {
                        "SHA-256 verified on-demand download"
                    },
                    "badge": if installed { "INSTALLED" } else { "AVAILABLE" },
                    "tone": if installed { "green" } else { "accent" },
                    "actions": [
                        if installed {
                            json!({"action": "rt-uninstall", "target": id, "label": if zh { "卸载" } else { "Remove" }, "danger": true})
                        } else {
                            json!({"action": "rt-install", "target": id, "label": if zh { "下载安装" } else { "Install" }, "primary": true})
                        }
                    ]
                }));
            }
        }
        "runtime" => {
            title = if zh { "后端引擎状态" } else { "Backend Engine Status" }.into();
            subtitle = format!(
                "Rust ({}) · {}",
                env!("CARGO_PKG_VERSION"),
                if is_sealed_build() { "Sealed" } else { "Dev" }
            );
            rows.push(json!({
                "id": "engine",
                "label": "cibyp-backend-rs",
                "sub": format!("PID {} · Integrity seal: {}", std::process::id(), is_sealed_build()),
                "badge": "RUST",
                "tone": "green",
                "actions": []
            }));
        }
        "mcp" => {
            title = "MCP Servers".into();
            toolbar.push(json!({
                "action": "mcp-add",
                "target": "",
                "label": if zh { "添加 MCP 服务" } else { "Add MCP Server" },
                "primary": true
            }));
            for server in settings["mcp"]["servers"].as_array().into_iter().flatten() {
                if let Some(name) = server["name"].as_str() {
                    rows.push(json!({
                        "id": name,
                        "label": name,
                        "sub": server["command"].as_str().or_else(|| server["url"].as_str()).unwrap_or(""),
                        "actions": [{
                            "action": "mcp-delete",
                            "target": name,
                            "label": if zh { "删除" } else { "Delete" },
                            "danger": true
                        }]
                    }));
                }
            }
        }
        "updates" => {
            title = if zh { "版本与更新" } else { "Version & Updates" }.into();
            subtitle = format!("cibyp-backend-rs v{}", env!("CARGO_PKG_VERSION"));
            rows.push(json!({
                "id": "current",
                "label": if zh { "当前运行版本" } else { "Current Version" },
                "sub": if is_sealed_build() { "Sealed Slim Release" } else { "Local Development Build" },
                "value": format!("v{}", env!("CARGO_PKG_VERSION")),
                "badge": "RUST",
                "tone": "green"
            }));
        }
        "webcontrol" => {
            title = if zh { "WebUI 控制服务" } else { "WebUI Control Server" }.into();
            let host = settings.pointer("/webControl/host").and_then(Value::as_str).unwrap_or("127.0.0.1");
            let port = settings.pointer("/webControl/port").and_then(Value::as_u64).unwrap_or(3456);
            rows.push(json!({
                "id": "webui",
                "label": format!("http://{host}:{port}"),
                "sub": if zh { "可在 Rust / Node 双后端切换时保持会话登录态" } else { "Web sessions persist seamlessly across Rust/Node backend switches" },
                "badge": if settings.pointer("/webControl/enabled").and_then(Value::as_bool) == Some(true) { "ENABLED" } else { "STANDBY" }
            }));
        }
        "devices" => {
            title = if zh { "Remote v2 与硬件设备" } else { "Remote v2 & Micro Devices" }.into();
            subtitle = if zh { "纯 Rust 后端原生支持 Remote v2 协议与 Micro 设备网关" } else { "Native Rust support for Remote v2 and Micro hardware gateway" }.into();
        }
        _ => {}
    }

    json!({
        "type": "rich_section",
        "section": {
            "category": category,
            "title": title,
            "subtitle": subtitle,
            "toolbar": toolbar,
            "rows": rows
        }
    })
}

pub fn section_frame(category: &str, settings: &Value) -> Value {
    let cfg = LlmConfig::from_settings(settings, None);
    let mut items = Vec::new();
    match category {
        "llm" => {
            for entry in model_entries(&settings["llm"]) {
                let current = entry["id"] == cfg.entry_id;
                items.push(json!({
                    "label": entry["label"].as_str().filter(|s| !s.is_empty()).or_else(|| entry["model"].as_str()),
                    "detail": format!(
                        "{} · {} {}",
                        entry["provider"].as_str().unwrap_or(""),
                        entry["model"].as_str().unwrap_or(""),
                        if current { "✓" } else { "" }
                    ),
                    "action": if current { "" } else { "model-default" },
                    "target": entry["id"],
                    "button": if settings["language"] == "zh-CN" { "设为默认" } else { "Set default" }
                }));
            }
        }
        "runtime" => items.push(json!({"label": "Rust", "detail": "Host"})),
        "mcp" => {
            for server in settings["mcp"]["servers"].as_array().into_iter().flatten() {
                if let Some(name) = server["name"].as_str() {
                    items.push(json!({"label": name}));
                }
            }
        }
        _ => {}
    }
    json!({"type": "settings_section_data", "category": category, "items": items})
}

pub fn open_pool_add_form(zh: bool) -> Value {
    json!({
        "type": "form_open",
        "form": {
            "id": "pool-add",
            "category": "llm",
            "action": "pool-add",
            "title": if zh { "添加模型池条目" } else { "Add Model Pool Entry" },
            "submit_label": if zh { "保存" } else { "Save" },
            "fields": [
                {"name": "label", "kind": "text", "label": if zh { "显示名称" } else { "Label" }, "value": "", "placeholder": "DeepSeek V3"},
                {"name": "provider", "kind": "select", "label": "Provider", "value": "openai-compat", "options": [
                    {"value": "openai-compat", "label": "OpenAI Compatible"},
                    {"value": "deepseek", "label": "DeepSeek"},
                    {"value": "anthropic", "label": "Anthropic"},
                    {"value": "openai", "label": "OpenAI"},
                    {"value": "opencode-go", "label": "OpenCode Go"},
                    {"value": "opencode-zen", "label": "OpenCode Zen"}
                ]},
                {"name": "apiUrl", "kind": "text", "label": "API URL", "value": "", "placeholder": "https://api.deepseek.com/v1"},
                {"name": "apiKey", "kind": "password", "label": "API Key", "value": "", "secret": true},
                {"name": "model", "kind": "text", "label": "Model", "value": "", "placeholder": "deepseek-chat", "required": true},
                {"name": "contextLength", "kind": "number", "label": "Context Length", "value": "131072"}
            ]
        }
    })
}

pub fn open_mcp_add_form(zh: bool) -> Value {
    json!({
        "type": "form_open",
        "form": {
            "id": "mcp-add",
            "category": "mcp",
            "action": "mcp-add",
            "title": if zh { "添加 MCP 服务" } else { "Add MCP Server" },
            "submit_label": if zh { "保存" } else { "Save" },
            "fields": [
                {"name": "name", "kind": "text", "label": "Name", "value": "", "placeholder": "filesystem", "required": true},
                {"name": "command", "kind": "text", "label": "Command", "value": "", "placeholder": "npx", "required": true},
                {"name": "args", "kind": "text", "label": "Args (space separated)", "value": "", "placeholder": "-y @modelcontextprotocol/server-filesystem ."}
            ]
        }
    })
}

pub fn open_knowledge_form(zh: bool, existing: Option<&Value>) -> Value {
    let id = existing.and_then(|v| v["id"].as_str()).unwrap_or("");
    let title = existing.and_then(|v| v["title"].as_str()).unwrap_or("");
    let content = existing.and_then(|v| v["content"].as_str()).unwrap_or("");
    json!({
        "type": "form_open",
        "form": {
            "id": if id.is_empty() { "knowledge-new" } else { id },
            "category": "knowledge",
            "action": if id.is_empty() { "new" } else { "edit" },
            "target": id,
            "title": if id.is_empty() {
                if zh { "新建知识库条目" } else { "New Knowledge Entry" }
            } else {
                if zh { "编辑知识库条目" } else { "Edit Knowledge Entry" }
            },
            "submit_label": if zh { "保存" } else { "Save" },
            "fields": [
                {"name": "title", "kind": "text", "label": if zh { "标题" } else { "Title" }, "value": title, "required": true},
                {"name": "content", "kind": "textarea", "label": if zh { "内容" } else { "Content" }, "value": content, "required": true}
            ]
        }
    })
}

pub fn open_code_create_form(zh: bool, action: &str, dir: &str) -> Value {
    let is_folder = action == "new-folder";
    json!({
        "type": "form_open",
        "form": {
            "id": action,
            "category": "code",
            "action": action,
            "target": dir,
            "title": if is_folder {
                if zh { "新建文件夹" } else { "New Folder" }
            } else {
                if zh { "新建文件" } else { "New File" }
            },
            "submit_label": if zh { "创建" } else { "Create" },
            "fields": [
                {"name": "name", "kind": "text", "label": if zh { "名称" } else { "Name" }, "value": "", "required": true}
            ]
        }
    })
}

pub fn setting_patch(settings: &Value, path: &str, mut value: Value) -> Result<Value, String> {
    if is_node_only_setting_path(path) {
        return Err(format!(
            "Setting '{path}' requires the full Node backend."
        ));
    }
    let cfg = LlmConfig::from_settings(settings, None);
    let previous = field_value(settings, &cfg, path);
    if previous.is_boolean()
        && let Some(raw) = value.as_str()
    {
        value = json!(raw == "true" || raw == "1");
    }
    if previous.is_number() {
        if let Some(raw) = value.as_str() {
            value = serde_json::from_str(raw.trim())
                .map_err(|_| format!("Invalid number for {path}"))?;
        }
        if !value.is_number() {
            return Err(format!("Invalid number for {path}"));
        }
        if path != "llm.temperature" {
            let number = value
                .as_f64()
                .filter(|n| *n >= 0. && n.fract() == 0.)
                .ok_or("Expected an integer")?;
            value = json!(number as u64);
        }
        if path == "llm.timeoutMs" {
            value = json!(value.as_u64().unwrap_or_default().saturating_mul(1000));
        }
    }
    let mut patch = value.clone();
    for part in path.split('.').rev() {
        if matches!(part, "" | "__proto__" | "constructor" | "prototype") {
            return Err("Invalid setting path".into());
        }
        patch = json!({ (part): patch });
    }
    if let Some(name) = path.strip_prefix("llm.") {
        if name == "activeEntryId" && !model_entries(&settings["llm"]).any(|e| e["id"] == value) {
            return Err("Model unavailable in the model pool".into());
        }
        if cfg.entry_id.is_empty()
            && name == "apiKey"
            && matches!(cfg.provider.as_str(), "opencode-zen" | "opencode-go")
        {
            patch = json!({"llm": {"zenApiKey": value}});
        } else if !cfg.entry_id.is_empty()
            && matches!(
                name,
                "provider" | "model" | "apiUrl" | "apiKey" | "maxContextLength"
            )
        {
            let mut pool = settings["llm"]["pool"].clone();
            let entry = pool
                .as_array_mut()
                .and_then(|rows| rows.iter_mut().find(|e| e["id"] == cfg.entry_id))
                .ok_or("Selected model no longer exists")?;
            let key = if name == "maxContextLength" {
                "contextLength"
            } else {
                name
            };
            entry[key] = value;
            patch = json!({"llm": {"pool": pool}});
        }
    }
    Ok(patch)
}
