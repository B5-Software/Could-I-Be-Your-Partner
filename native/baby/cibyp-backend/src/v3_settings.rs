// SPDX-License-Identifier: GPL-3.0-or-later
//! Complete V2/V3 Settings catalog, layouts, capability gating, rich sections
//! (Model Pool, Network Proxy, Logs Viewer, App-Data Storage, Resources, Runtime, MCP, Updates),
//! and forms shared by the Rust backend owner and native V3 bridge.
use crate::runtime_resources;
use crate::updater::app_version;
use cibyp_baby_core::budget::{budget_get_status, usage_get_range};
use cibyp_baby_core::context::TokenLimits;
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
        "runtime.autoDeclineUnsupportedTools" => json!(settings.pointer("/runtime/autoDeclineUnsupportedTools").and_then(Value::as_bool).unwrap_or(false)),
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
        "updates.autoCheckEnabled" => json!(settings.pointer("/updates/autoCheckEnabled").and_then(Value::as_bool).unwrap_or(true)),
        "updates.autoDownload" => json!(settings.pointer("/updates/autoDownload").and_then(Value::as_bool).unwrap_or(false)),
        "updates.intervalHours" => json!(settings.pointer("/updates/intervalHours").and_then(Value::as_u64).unwrap_or(24)),
        "updates.channel" => json!(settings.pointer("/updates/channel").and_then(Value::as_str).unwrap_or("stable")),
        "fonts.zh" => json!(settings.pointer("/fonts/zh").and_then(Value::as_str).unwrap_or("")),
        "fonts.en" => json!(settings.pointer("/fonts/en").and_then(Value::as_str).unwrap_or("")),
        "fonts.de" => json!(settings.pointer("/fonts/de").and_then(Value::as_str).unwrap_or("")),
        "budget.dailyLimitUSD" => json!(settings.pointer("/budget/dailyLimitUSD").and_then(Value::as_f64).unwrap_or(0.0)),
        "budget.weeklyLimitUSD" => json!(settings.pointer("/budget/weeklyLimitUSD").and_then(Value::as_f64).unwrap_or(0.0)),
        "budget.monthlyLimitUSD" => json!(settings.pointer("/budget/monthlyLimitUSD").and_then(Value::as_f64).unwrap_or(0.0)),
        "budget.dailyTokenLimit" => json!(settings.pointer("/budget/dailyTokenLimit").and_then(Value::as_u64).unwrap_or(0)),
        "budget.warningThreshold" => json!(settings.pointer("/budget/warningThreshold").and_then(Value::as_f64).unwrap_or(0.8)),
        "budget.overLimitAction" => json!(settings.pointer("/budget/overLimitAction").and_then(Value::as_str).unwrap_or("warn")),
        "budget.timezone" => json!(settings.pointer("/budget/timezone").and_then(Value::as_str).unwrap_or("Asia/Shanghai")),
        "budget.weekMode" => json!(settings.pointer("/budget/weekMode").and_then(Value::as_str).unwrap_or("natural")),
        "budget.monthMode" => json!(settings.pointer("/budget/monthMode").and_then(Value::as_str).unwrap_or("natural")),
        "budget.subscriptionDisplay" => json!(settings.pointer("/budget/subscriptionDisplay").and_then(Value::as_str).unwrap_or("quota")),
        "budget.peakHours.enabled" => json!(settings.pointer("/budget/peakHours/enabled").and_then(Value::as_bool).unwrap_or(false)),
        "budget.peakHours.start" => json!(settings.pointer("/budget/peakHours/start").and_then(Value::as_u64).unwrap_or(9)),
        "budget.peakHours.end" => json!(settings.pointer("/budget/peakHours/end").and_then(Value::as_u64).unwrap_or(18)),
        "budget.peakHours.inputMul" => json!(settings.pointer("/budget/peakHours/inputMul").and_then(Value::as_f64).unwrap_or(1.0)),
        "budget.peakHours.outputMul" => json!(settings.pointer("/budget/peakHours/outputMul").and_then(Value::as_f64).unwrap_or(1.0)),
        "budget.peakHours.cacheReadMul" => json!(settings.pointer("/budget/peakHours/cacheReadMul").and_then(Value::as_f64).unwrap_or(1.0)),
        "budget.peakHours.cacheWriteMul" => json!(settings.pointer("/budget/peakHours/cacheWriteMul").and_then(Value::as_f64).unwrap_or(1.0)),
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
    let order = if lang.starts_with("de") {
        ["de", "en"]
    } else {
        ["en", "de"]
    };
    let latin = order.iter().find_map(|&key| {
        let name = fonts[key].as_str().unwrap_or("");
        matches!(name, "Inter" | "Source Sans 3" | "Noto Sans").then_some(name)
    });
    let zh_font = match fonts["zh"].as_str().unwrap_or("") {
        f @ ("Noto Sans SC" | "LXGW WenKai" | "Noto Serif SC") => f,
        _ => "Microsoft YaHei",
    };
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
        "fontFace": zh_font,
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

    // Auto-decline unsupported backend tool calls (right under Backend Core Engine)
    out.push(json!({
        "path": "runtime.autoDeclineUnsupportedTools",
        "category": "runtime",
        "section": if zh { "后端核心引擎" } else { "Backend Core Engine" },
        "label": if zh { "自动拒绝当前后端不支持的工具请求" } else { "Auto-decline tools unsupported by current backend" },
        "help": if zh { "开启后，当 AI 在纯 Rust 轻量后端调用需要完整 Node 后端的工具时，将直接自动拒绝并继续纯 Rust 运行，不再弹窗询问是否切换后端。" } else { "When enabled, Node-only tool calls on the lightweight Rust backend are immediately declined without popping up a switch prompt." },
        "kind": "boolean",
        "value": val_str("runtime.autoDeclineUnsupportedTools")
    }));

    // Fonts selection matching src/gui-v3/settings.cjs fontOptions
    let font_sec = if zh { "界面字体" } else { "Interface Fonts" };
    let default_lbl = if zh { "系统默认" } else { "System Default" };
    out.push(json!({
        "path": "fonts.zh",
        "category": "fonts",
        "section": font_sec,
        "label": if zh { "中文字体" } else { "Chinese Font" },
        "help": if zh { "可在「资源下载」中一键安装思源黑体 / 霞鹜文楷 / 思源宋体 OFL 字体包。" } else { "Install the OFL CJK font pack from Resources to enable bundled Noto / LXGW fonts." },
        "kind": "select",
        "options": [
            {"value": "", "label": default_lbl},
            {"value": "Noto Sans SC", "label": if zh { "思源黑体 (Noto Sans SC)" } else { "Noto Sans SC" }},
            {"value": "LXGW WenKai", "label": if zh { "霞鹜文楷 (LXGW WenKai)" } else { "LXGW WenKai" }},
            {"value": "Noto Serif SC", "label": if zh { "思源宋体 (Noto Serif SC)" } else { "Noto Serif SC" }}
        ],
        "value": val_str("fonts.zh")
    }));
    for (script, zh_lbl, en_lbl) in [
        ("en", "英文字体", "English Font"),
        ("de", "德文字体", "German Font"),
    ] {
        let p = format!("fonts.{script}");
        out.push(json!({
            "path": p,
            "category": "fonts",
            "section": font_sec,
            "label": if zh { zh_lbl } else { en_lbl },
            "kind": "select",
            "options": [
                {"value": "", "label": default_lbl},
                {"value": "Inter", "label": "Inter"},
                {"value": "Source Sans 3", "label": "Source Sans 3"},
                {"value": "Noto Sans", "label": "Noto Sans"}
            ],
            "value": val_str(&format!("fonts.{script}"))
        }));
    }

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

fn format_timestamp_ms(ms: u64) -> String {
    if ms == 0 {
        return String::new();
    }
    let secs = (ms / 1000) as i64;
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let hour = sod / 3600;
    let min = (sod % 3600) / 60;
    // Howard Hinnant civil-from-days algorithm
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("{year:04}-{m:02}-{d:02} {hour:02}:{min:02} UTC")
}

pub fn updates_rich_section(
    settings: &Value,
    status: &Value,
    check_result: Option<&Value>,
    repo_root: &Path,
) -> Value {
    let zh = settings["language"].as_str().unwrap_or("zh-CN") == "zh-CN";
    let upd = &settings["updates"];
    let last = upd.get("lastResult").filter(|v| v.is_object());
    let phase = status["phase"].as_str().unwrap_or("idle");
    let source = status
        .pointer("/installation/source")
        .and_then(Value::as_str)
        .unwrap_or(if is_sealed_build() { "release" } else { "development" });
    let raw_err = check_result
        .and_then(|c| c["error"].as_str())
        .or_else(|| if phase == "error" { status["error"].as_str() } else { None })
        .unwrap_or("")
        .trim();
    let no_releases = raw_err.eq_ignore_ascii_case("no releases found");
    let latest_obj = check_result
        .filter(|c| c["ok"] == true)
        .and_then(|c| c.get("latest"))
        .or(last);
    let update_available = if let Some(c) = check_result.filter(|c| c["ok"] == true) {
        c["updateAvailable"] == true
    } else if phase == "available" || phase == "ready" || phase == "downloading" {
        true
    } else {
        last.and_then(|l| l["updateAvailable"].as_bool()).unwrap_or(false)
    };

    let cur_ver = check_result
        .and_then(|c| c["current"].as_str())
        .or_else(|| status["currentVersion"].as_str())
        .map(str::to_owned)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| app_version(repo_root));
    let cur_clean = cur_ver.trim_start_matches(['v', 'V']);
    let latest_ver = latest_obj
        .and_then(|o| o["version"].as_str())
        .or_else(|| status["version"].as_str())
        .unwrap_or("")
        .trim_start_matches(['v', 'V']);

    let checked_ms = upd["lastCheckedAt"].as_u64().unwrap_or(0);
    let checked_text = if checked_ms > 0 {
        format_timestamp_ms(checked_ms)
    } else if zh {
        "尚未检查".into()
    } else {
        "Never".into()
    };
    let channel = upd["channel"].as_str().unwrap_or("stable");
    let channel_label = if channel == "all" {
        if zh { "全部版本（含预发布）" } else { "All (incl. prereleases)" }
    } else if zh {
        "仅稳定版"
    } else {
        "Stable only"
    };
    let source_label = match source {
        "launcher" => if zh { "启动器托管安装" } else { "Launcher managed" },
        "release" => if zh { "官方发行版" } else { "Official release" },
        _ => if zh { "源码开发构建" } else { "Development build" },
    };

    let downloaded = status["downloaded"].as_u64().unwrap_or(0);
    let total = status["total"].as_u64().unwrap_or(0);
    let status_text: String = if no_releases {
        (if zh { "当前通道暂无已发布版本" } else { "No published releases on this channel" }).into()
    } else if phase == "checking" {
        (if zh { "正在检查更新..." } else { "Checking for updates..." }).into()
    } else if phase == "downloading" {
        if let Some(pct) = downloaded.saturating_mul(100).checked_div(total) {
            let pct = pct.min(100);
            format!(
                "{} {pct}% ({} / {})",
                if zh { "正在下载更新" } else { "Downloading update" },
                format_bytes(downloaded),
                format_bytes(total)
            )
        } else {
            format!(
                "{} ({})",
                if zh { "正在下载更新" } else { "Downloading update" },
                format_bytes(downloaded)
            )
        }
    } else if phase == "ready" {
        (if zh { "更新包已下载并校验完成，可立即安装" } else { "Update verified and ready to install" }).into()
    } else if phase == "installing" {
        (if zh { "正在启动更新安装程序..." } else { "Launching update installer..." }).into()
    } else if update_available {
        (if zh { "发现新版本" } else { "Update available" }).into()
    } else if check_result.is_some_and(|c| c["ok"] == true) || phase == "current" {
        (if zh { "当前已是最新版本" } else { "You are up to date" }).into()
    } else if phase == "error" {
        (if zh { "更新检查失败" } else { "Update error" }).into()
    } else if zh {
        "空闲".into()
    } else {
        "Idle".into()
    };

    let markdown: String = latest_obj
        .and_then(|o| o["body"].as_str())
        .or_else(|| status["releaseNotes"].as_str())
        .unwrap_or("")
        .chars()
        .take(8000)
        .collect();

    let mut toolbar = vec![json!({
        "action": "updates-check",
        "target": "",
        "label": if zh { "立即检查更新" } else { "Check Now" },
        "primary": phase != "ready"
    })];
    if phase != "ready" && (source != "development" || update_available) {
        toolbar.push(json!({
            "action": "updates-download",
            "target": "",
            "label": if zh { "下载更新" } else { "Download Update" },
            "disabled": phase == "downloading" || phase == "checking"
        }));
    }
    if phase == "ready" {
        toolbar.push(json!({
            "action": "updates-install",
            "target": "",
            "label": if zh { "立即安装更新" } else { "Install Update" },
            "primary": true
        }));
    }
    toolbar.push(json!({
        "action": "updates-open-release",
        "target": "",
        "label": if zh { "打开发布页面" } else { "Open Release Page" }
    }));

    let hint = if no_releases {
        if zh { "当前所选更新通道暂无已发布的 GitHub Release，可尝试切换为「全部版本」通道。" } else { "No releases published on the selected channel yet; try switching to All releases." }
    } else if source == "development" {
        if zh { "当前为源码开发构建，仍可检查 GitHub Releases、查看发行说明或下载安装包。" } else { "Running a local development build. You can check GitHub Releases, inspect notes, or download installers." }
    } else if zh {
        "通过 GitHub Releases（自动支持国内加速镜像与 SHA-256 校验）获取软件更新。"
    } else {
        "Fetches updates from GitHub Releases with CN mirror fallback and SHA-256 verification."
    };

    let rows = if markdown.is_empty() {
        vec![json!({
            "id": "updates-info",
            "label": source_label,
            "detail": hint,
            "badge": channel_label
        })]
    } else {
        vec![]
    };

    json!({
        "type": "rich_section",
        "section": {
            "category": "updates",
            "title": if zh { "软件更新" } else { "Software Updates" },
            "subtitle": "GitHub Releases · B5-Software/Could-I-Be-Your-Partner",
            "status": status_text,
            "error": if !raw_err.is_empty() && !no_releases { raw_err } else { "" },
            "kpis": [
                {
                    "label": if zh { "当前版本" } else { "Current Version" },
                    "value": if cur_clean.is_empty() { "—".into() } else { format!("v{cur_clean}") },
                    "sub": source_label
                },
                {
                    "label": if zh { "最新版本" } else { "Latest Version" },
                    "value": if latest_ver.is_empty() { "—".into() } else { format!("v{latest_ver}") },
                    "sub": status_text,
                    "tone": if update_available { "accent" } else { "" }
                },
                {
                    "label": if zh { "上次检查" } else { "Last Checked" },
                    "value": checked_text,
                    "sub": channel_label
                }
            ],
            "toolbar": toolbar,
            "rows": rows,
            "markdown": markdown
        }
    })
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

pub fn resources_rich_section(settings: &Value, rt_status: &Value) -> Value {
    let lang = settings["language"].as_str().unwrap_or("zh-CN");
    let zh = lang == "zh-CN";
    let comps = rt_status["components"].as_array().cloned().unwrap_or_default();
    let mut rows = Vec::new();
    for c in comps {
        let id = c["id"].as_str().unwrap_or("");
        let installed = c["installed"] == true;
        let downloading = c["downloading"] == true;
        let ver = c["version"].as_str().unwrap_or("");
        let label = match id {
            "node" => format!(
                "Node.js {ver} ({})",
                if zh {
                    "完整后端运行时与依赖"
                } else {
                    "Full Backend Runtime & Dependencies"
                }
            ),
            "electron" => format!(
                "Electron {ver} ({})",
                if zh {
                    "V1/V2 桌面界面运行时"
                } else {
                    "Full Desktop GUI Runtime"
                }
            ),
            "ui-fonts" => if zh {
                "中文字体扩展包（思源黑体 / 思源宋体 / 霞鹜文楷）"
            } else {
                "CJK UI Font Pack (Noto Sans/Serif SC, LXGW WenKai)"
            }
            .into(),
            other => other.to_owned(),
        };
        let prog_val = c.get("progress").and_then(Value::as_f64).map(|f| f as f32);
        let phase = c["phase"].as_str().unwrap_or("");
        let detail = if downloading {
            let pd = c["progressDetail"].as_str().unwrap_or("");
            match phase {
                "starting" => if zh {
                    "正在准备下载并连接镜像源..."
                } else {
                    "Preparing download..."
                }
                .to_owned(),
                "verifying" => if zh {
                    "正在校验文件 SHA-256 完整性..."
                } else {
                    "Verifying SHA-256 integrity..."
                }
                .to_owned(),
                "extracting" => if zh {
                    "正在解压运行环境..."
                } else {
                    "Extracting runtime archive..."
                }
                .to_owned(),
                "hydrating" => if zh {
                    if pd.is_empty() {
                        "正在安装并校验 Node 生产依赖（首次约 30 秒）...".to_owned()
                    } else {
                        format!("正在安装并校验 Node 生产依赖 · {pd}")
                    }
                } else if pd.is_empty() {
                    "Installing verified Node dependencies...".to_owned()
                } else {
                    format!("Installing Node dependencies · {pd}")
                },
                _ if !pd.is_empty() => format!("{} {pd}", if zh { "下载中" } else { "Downloading" }),
                _ => if zh { "正在连接下载源..." } else { "Connecting..." }.to_owned(),
            }
        } else if installed {
            c["path"].as_str().unwrap_or("Installed").to_owned()
        } else if !c["error"].as_str().unwrap_or("").is_empty() {
            c["error"].as_str().unwrap_or("").to_owned()
        } else if id == "node" && c["binaryInstalled"] == true && c["depsInstalled"] == false {
            if zh {
                "Node 主程序已安装，生产依赖尚未补齐，请点击「补齐安装」完成初始化"
            } else {
                "Node binary installed, production dependencies pending — click Install to complete setup"
            }
            .into()
        } else if zh {
            "按需下载并校验 SHA-256，支持国内加速镜像".into()
        } else {
            "SHA-256 verified on-demand download".into()
        };
        let badge = if downloading {
            let pct = (prog_val.unwrap_or(0.02) * 100.0).round().clamp(1.0, 99.0) as i32;
            match phase {
                "hydrating" => {
                    if zh {
                        format!("安装依赖 {pct}%")
                    } else {
                        format!("Deps {pct}%")
                    }
                }
                "extracting" => {
                    if zh {
                        format!("解压中 {pct}%")
                    } else {
                        format!("Extracting {pct}%")
                    }
                }
                "verifying" => {
                    if zh {
                        format!("校验中 {pct}%")
                    } else {
                        format!("Verifying {pct}%")
                    }
                }
                _ => format!("{pct}%"),
            }
        } else if installed {
            if zh { "已安装" } else { "INSTALLED" }.into()
        } else {
            if zh { "未安装" } else { "AVAILABLE" }.into()
        };
        let tone = if downloading {
            "accent"
        } else if installed {
            "green"
        } else {
            ""
        };
        let install_btn_label = if id == "node" && c["binaryInstalled"] == true && !installed {
            if zh { "补齐依赖" } else { "Complete Setup" }
        } else if zh {
            "下载安装"
        } else {
            "Install"
        };
        let mut row = json!({
            "id": id,
            "label": label,
            "detail": detail,
            "badge": badge,
            "tone": tone,
            "actions": [
                if downloading {
                    json!({
                        "action": "refresh",
                        "target": id,
                        "label": if phase == "hydrating" {
                            if zh { "安装依赖中..." } else { "Installing deps..." }
                        } else if zh {
                            "下载中..."
                        } else {
                            "Installing..."
                        },
                        "disabled": true
                    })
                } else if installed {
                    json!({"action": "rt-uninstall", "target": id, "label": if zh { "卸载" } else { "Remove" }, "danger": true})
                } else {
                    json!({"action": "rt-install", "target": id, "label": install_btn_label, "primary": true})
                }
            ]
        });
        if downloading {
            row["progress"] = json!(prog_val.unwrap_or(0.02).clamp(0.01, 1.0));
        }
        rows.push(row);
    }

    json!({
        "type": "rich_section",
        "section": {
            "category": "resources",
            "title": if zh { "运行时组件与资源下载" } else { "Runtime Resources & Downloads" },
            "subtitle": if zh { "支持 SHA-256 校验与国内高速镜像，下载进度实时自动刷新" } else { "SHA-256 verified on-demand downloads with live progress" },
            "toolbar": [
                {"action": "refresh", "target": "", "label": if zh { "刷新状态" } else { "Refresh" }, "icon": "refresh"}
            ],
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
            let rt_status = runtime_resources::component_status_json(user_data, repo_root);
            return resources_rich_section(settings, &rt_status);
        }
        "context" => {
            let limits = TokenLimits::resolve(settings, None, None);
            let source_lbl = match limits.source.as_str() {
                "pool" => if zh { "来源：模型池条目配置" } else { "Source: Model pool entry" },
                "session" => if zh { "来源：会话覆盖" } else { "Source: Session override" },
                _ => if zh { "来源：全局默认上限" } else { "Source: Global defaults" },
            };
            let tool_val = if settings.pointer("/toolExposure/mode").and_then(Value::as_str) == Some("all") {
                if zh { "不限" } else { "Unlimited" }.to_owned()
            } else {
                limits.tool_tokens.to_string()
            };
            return json!({
                "type": "rich_section",
                "section": {
                    "category": "context",
                    "title": if zh { "上下文窗口分配" } else { "Context Window Allocation" },
                    "status": source_lbl,
                    "kpis": [
                        {"label": if zh { "总上下文窗口" } else { "Context Window" }, "value": limits.context_tokens.to_string()},
                        {"label": if zh { "输出预留上限" } else { "Output Reserve" }, "value": limits.output_tokens.to_string(),
                         "sub": if limits.output_tokens < limits.requested_output { if zh { "已按窗口上限自动收紧" } else { "Clamped to window" } } else { "" }},
                        {"label": if zh { "可用输入预算" } else { "Input Budget" }, "value": limits.input_tokens.to_string()},
                        {"label": if zh { "工具 Schema 预算" } else { "Tool Budget" }, "value": tool_val}
                    ]
                }
            });
        }
        "usage" => {
            return usage_rich_section(settings, "daily");
        }
        "budget" => {
            return budget_rich_section(settings, user_data);
        }
        "runtime" => {
            title = if zh { "后端引擎状态" } else { "Backend Engine Status" }.into();
            subtitle = format!(
                "Rust (v{}) · {}",
                app_version(repo_root),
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
            return updates_rich_section(settings, &json!({"phase": "idle", "currentVersion": app_version(repo_root)}), None, repo_root);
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

pub fn usage_rich_section(settings: &Value, period: &str) -> Value {
    let zh = settings["language"].as_str().unwrap_or("zh-CN") == "zh-CN";
    let tab = match period {
        "weekly" | "monthly" => period,
        _ => "daily",
    };
    let data = usage_get_range(settings, tab);
    let tot = data["totalTokens"].as_u64().unwrap_or(0);
    let pt = data["promptTokens"].as_u64().unwrap_or(0);
    let ct = data["completionTokens"].as_u64().unwrap_or(0);
    let rc = data["requestCount"].as_u64().unwrap_or(0);
    let cost = data["costUSD"].as_f64().unwrap_or(0.0);
    let in_cost = data["inputCost"].as_f64().unwrap_or(0.0);
    let out_cost = data["outputCost"].as_f64().unwrap_or(0.0);
    let cr_cost = data["cacheReadCost"].as_f64().unwrap_or(0.0);
    let cw_cost = data["cacheWriteCost"].as_f64().unwrap_or(0.0);
    let mut kpis = vec![
        json!({"label": if zh { "总 Token" } else { "Total Tokens" }, "value": tot.to_string(), "tone": "accent"}),
        json!({"label": if zh { "输入 Token" } else { "Prompt Tokens" }, "value": pt.to_string()}),
        json!({"label": if zh { "输出 Token" } else { "Completion Tokens" }, "value": ct.to_string()}),
        json!({"label": if zh { "请求次数" } else { "Requests" }, "value": rc.to_string()}),
    ];
    if cost > 0.0 || in_cost > 0.0 || out_cost > 0.0 {
        kpis.push(json!({"label": if zh { "累计费用" } else { "Total Cost" }, "value": format!("${cost:.4}"), "tone": "green"}));
        kpis.push(json!({"label": if zh { "输入费用" } else { "Input Cost" }, "value": format!("${in_cost:.4}"), "tone": "cost"}));
        kpis.push(json!({"label": if zh { "输出费用" } else { "Output Cost" }, "value": format!("${out_cost:.4}"), "tone": "cost"}));
        if cr_cost > 0.0 {
            kpis.push(json!({"label": if zh { "缓存读消费" } else { "Cache Read Cost" }, "value": format!("${cr_cost:.4}"), "tone": "cost"}));
        }
        if cw_cost > 0.0 {
            kpis.push(json!({"label": if zh { "缓存写消费" } else { "Cache Write Cost" }, "value": format!("${cw_cost:.4}"), "tone": "cost"}));
        }
    }
    let is_hourly = data["isHourly"] == true;
    let pts = if is_hourly {
        data["hours"].as_array().cloned().unwrap_or_default()
    } else {
        data["days"].as_array().cloned().unwrap_or_default()
    };
    let labels: Vec<String> = pts
        .iter()
        .map(|d| {
            if is_hourly {
                format!("{}h", d["hour"].as_u64().unwrap_or(0))
            } else {
                d["date"].as_str().unwrap_or("").chars().skip(5).collect()
            }
        })
        .collect();
    let values: Vec<f64> = pts
        .iter()
        .map(|d| d["total"].as_u64().unwrap_or(0) as f64)
        .collect();
    let hints: Vec<String> = pts
        .iter()
        .map(|d| {
            let head = if is_hourly {
                format!("{}:00", d["hour"].as_u64().unwrap_or(0))
            } else {
                d["date"].as_str().unwrap_or("").to_owned()
            };
            let t = d["total"].as_u64().unwrap_or(0);
            let c = d["costUSD"].as_f64().unwrap_or(0.0);
            if c > 0.0 {
                format!("{head} · {t} tokens · ${c:.4}")
            } else {
                format!("{head} · {t} tokens")
            }
        })
        .collect();
    let mut rows: Vec<Value> = data["models"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, m)| {
            let mt = m["total"].as_u64().unwrap_or(0);
            let mc = m["count"].as_u64().unwrap_or(0);
            let mcost = m["costUSD"].as_f64().unwrap_or(0.0);
            json!({
                "id": name,
                "label": name,
                "value": mt.to_string(),
                "detail": mc.to_string(),
                "badge": if mcost > 0.0 { format!("${mcost:.4}") } else { String::new() }
            })
        })
        .collect();
    rows.sort_by(|a, b| {
        b["value"]
            .as_str()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
            .cmp(&a["value"].as_str().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0))
    });
    json!({
        "type": "rich_section",
        "section": {
            "category": "usage",
            "title": if zh { "用量统计" } else { "Token Usage" },
            "active_tab": tab,
            "tabs": [
                {"id": "daily", "label": if zh { "今日" } else { "Daily" }},
                {"id": "weekly", "label": if zh { "本周" } else { "Weekly" }},
                {"id": "monthly", "label": if zh { "本月" } else { "Monthly" }}
            ],
            "kpis": kpis,
            "chart": {
                "kind": "bars",
                "title": if is_hourly { if zh { "按小时分布" } else { "Hourly Usage" } } else { if zh { "按日分布" } else { "Daily Usage" } },
                "labels": labels,
                "values": values,
                "hints": hints
            },
            "rows": rows
        }
    })
}

pub fn budget_rich_section(settings: &Value, user_data: &Path) -> Value {
    let zh = settings["language"].as_str().unwrap_or("zh-CN") == "zh-CN";
    let paths = cibyp_protocol::disk::DataPaths::for_desktop(user_data.to_path_buf());
    let cache = cibyp_baby_core::budget::pricing_cache_status(&paths);
    let model_count = cache["modelCount"].as_u64().unwrap_or(0);
    let st = budget_get_status(settings);
    let d_cost = st.pointer("/daily/costUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let d_lim = st.pointer("/daily/limitUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let w_cost = st.pointer("/weekly/costUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let w_lim = st.pointer("/weekly/limitUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let m_cost = st.pointer("/monthly/costUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let m_lim = st.pointer("/monthly/limitUSD").and_then(Value::as_f64).unwrap_or(0.0);
    let t_used = st.pointer("/daily/tokensUsed").and_then(Value::as_u64).unwrap_or(0);
    let t_lim = st.pointer("/daily/tokenLimit").and_then(Value::as_u64).unwrap_or(0);
    let img_used = st.pointer("/daily/imagesUsed").and_then(Value::as_u64).unwrap_or(0);
    let img_lim = st.pointer("/daily/imageLimit").and_then(Value::as_u64).unwrap_or(0);
    let pct = |u: f64, l: f64| if l > 0.0 { (u / l).min(1.0) as f32 } else { 0.0 };
    let usage_str = |u: u64, l: u64| if l > 0 { format!("{u} / {l}") } else { u.to_string() };
    let spend_sub = |u: f64, l: f64| if l > 0.0 { format!("${u:.2} / ${l:.2}") } else { format!("${u:.4}") };

    let status = if model_count > 0 {
        if zh {
            format!("官方定价 (models.dev)：已加载 {model_count} 个模型")
        } else {
            format!("Auto pricing (models.dev): {model_count} models loaded")
        }
    } else if zh {
        "官方定价 (models.dev)：尚未同步，点击刷新获取".to_owned()
    } else {
        "Auto pricing (models.dev): not synced yet — click Refresh".to_owned()
    };

    let mut rows: Vec<Value> = Vec::new();
    let cfg = LlmConfig::from_settings(settings, None);
    let manual_map = settings.pointer("/budget/models").and_then(Value::as_object);
    if !cfg.model.is_empty() && !manual_map.is_some_and(|m| m.contains_key(&cfg.model)) {
        let auto_res = cibyp_baby_core::budget::resolve_model_pricing(
            Some(&paths),
            &cfg.model,
            &cfg.provider,
            None,
            None,
            Some(&cfg.api_url),
        );
        if auto_res["source"] == "models.dev" {
            let p = &auto_res["price"];
            let inp = p["inputPerM"].as_f64().unwrap_or(0.0);
            let outp = p["outputPerM"].as_f64().unwrap_or(0.0);
            let cr = p["cacheReadPerM"].as_f64().unwrap_or(inp);
            rows.push(json!({
                "id": cfg.model,
                "label": cfg.model,
                "detail": if zh {
                    format!("输入 ${inp:.3}/M · 输出 ${outp:.3}/M · 缓存读 ${cr:.3}/M")
                } else {
                    format!("In ${inp:.3}/M · Out ${outp:.3}/M · Cache ${cr:.3}/M")
                },
                "badge": "models.dev",
                "tone": "green",
                "actions": [
                    {"label": if zh { "自定义覆盖" } else { "Override" }, "action": "budget-price-edit", "target": cfg.model}
                ]
            }));
        }
    }
    if let Some(map) = manual_map {
        let mut keys: Vec<&String> = map.keys().collect();
        keys.sort();
        for model_name in keys {
            let p = &map[model_name];
            let inp = p["inputPerM"].as_f64().unwrap_or(0.0);
            let outp = p["outputPerM"].as_f64().unwrap_or(0.0);
            let cr = p["cacheReadPerM"].as_f64().unwrap_or(inp);
            let cw_part = if p["hasCacheWrite"] == true {
                let cw = p["cacheWritePerM"].as_f64().unwrap_or(inp * 1.25);
                if zh { format!(" · 缓存写 ${cw:.3}/M") } else { format!(" · CW ${cw:.3}/M") }
            } else {
                String::new()
            };
            rows.push(json!({
                "id": model_name,
                "label": model_name,
                "detail": if zh {
                    format!("输入 ${inp:.3}/M · 输出 ${outp:.3}/M · 缓存读 ${cr:.3}/M{cw_part}")
                } else {
                    format!("In ${inp:.3}/M · Out ${outp:.3}/M · Cache ${cr:.3}/M{cw_part}")
                },
                "badge": if zh { "自定义" } else { "Custom" },
                "tone": "accent",
                "actions": [
                    {"label": if zh { "编辑" } else { "Edit" }, "action": "budget-price-edit", "target": model_name},
                    {"label": if zh { "删除" } else { "Delete" }, "action": "budget-price-delete", "target": model_name, "danger": true}
                ]
            }));
        }
    }

    let kpis = vec![
        json!({
            "label": if zh { "今日费用" } else { "Daily Spend" },
            "value": format!("${d_cost:.4}"),
            "sub": spend_sub(d_cost, d_lim),
            "progress": if d_lim > 0.0 { Some(pct(d_cost, d_lim)) } else { None::<f32> },
            "tone": if d_lim > 0.0 && d_cost >= d_lim { "danger" } else { "accent" }
        }),
        json!({
            "label": if zh { "本周费用" } else { "Weekly Spend" },
            "value": format!("${w_cost:.4}"),
            "sub": spend_sub(w_cost, w_lim),
            "progress": if w_lim > 0.0 { Some(pct(w_cost, w_lim)) } else { None::<f32> },
            "tone": if w_lim > 0.0 && w_cost >= w_lim { "danger" } else { "warn" }
        }),
        json!({
            "label": if zh { "本月费用" } else { "Monthly Spend" },
            "value": format!("${m_cost:.4}"),
            "sub": spend_sub(m_cost, m_lim),
            "progress": if m_lim > 0.0 { Some(pct(m_cost, m_lim)) } else { None::<f32> },
            "tone": if m_lim > 0.0 && m_cost >= m_lim { "danger" } else { "green" }
        }),
        json!({
            "label": if zh { "今日 Token" } else { "Daily Tokens" },
            "value": t_used.to_string(),
            "sub": usage_str(t_used, t_lim),
            "progress": if t_lim > 0 { Some(pct(t_used as f64, t_lim as f64)) } else { None::<f32> },
            "tone": "green"
        }),
    ];

    json!({
        "type": "rich_section",
        "section": {
            "category": "budget",
            "title": if zh { "预算与模型计费" } else { "Budget & Model Pricing" },
            "status": status,
            "toolbar": [
                {"label": if zh { "刷新官方定价" } else { "Refresh Auto Pricing" }, "action": "budget-refresh-pricing", "target": "", "primary": true},
                {"label": if zh { "添加模型定价" } else { "Add Model Price" }, "action": "budget-price-add", "target": ""},
                {"label": if zh { "导入当前模型" } else { "Import Current" }, "action": "budget-import-current", "target": ""},
                {"label": if zh { "从用量导入" } else { "Import Usage" }, "action": "budget-import-usage", "target": ""},
                {"label": if zh { "重置今日用量" } else { "Reset Today" }, "action": "budget-reset-usage", "target": "", "danger": true}
            ],
            "kpis": kpis,
            "chart": {
                "kind": "rings",
                "rings": [
                    {"title": if zh { "今日费用" } else { "Daily USD" }, "sub": format!("${d_cost:.2}"), "pct": pct(d_cost, d_lim), "tone": "accent"},
                    {"title": "Token", "sub": usage_str(t_used, t_lim), "pct": pct(t_used as f64, t_lim as f64), "tone": "green"},
                    {"title": if zh { "生图" } else { "Images" }, "sub": usage_str(img_used, img_lim), "pct": pct(img_used as f64, img_lim as f64), "tone": "warn"},
                    {"title": "System One", "sub": "—", "pct": 0.0, "tone": "accent"}
                ]
            },
            "rows": rows
        }
    })
}

pub fn open_budget_price_form(zh: bool, model: &str, existing: Option<&Value>) -> Value {
    let edit = !model.is_empty();
    let inp = existing.and_then(|v| v["inputPerM"].as_f64()).unwrap_or(0.0);
    let outp = existing.and_then(|v| v["outputPerM"].as_f64()).unwrap_or(0.0);
    let cr = existing.and_then(|v| v["cacheReadPerM"].as_f64()).unwrap_or(0.0);
    let cw = existing.and_then(|v| v["cacheWritePerM"].as_f64()).unwrap_or(0.0);
    let has_cw = existing.and_then(|v| v["hasCacheWrite"].as_bool()).unwrap_or(cw > 0.0);
    json!({
        "type": "form_open",
        "form": {
            "category": "budget",
            "action": if edit { "budget-price-edit" } else { "budget-price-add" },
            "target": model,
            "title": if edit {
                if zh { "编辑模型定价" } else { "Edit Model Price" }
            } else {
                if zh { "添加模型定价" } else { "Add Model Price" }
            },
            "submit_label": if zh { "保存" } else { "Save" },
            "fields": [
                {"name": "model", "label": if zh { "模型 ID" } else { "Model ID" }, "kind": "text", "required": true, "value": model, "placeholder": "deepseek-chat"},
                {"name": "inputPerM", "label": if zh { "输入单价 ($/1M tokens)" } else { "Input ($/1M tokens)" }, "kind": "text", "required": true, "value": format!("{inp}")},
                {"name": "outputPerM", "label": if zh { "输出单价 ($/1M tokens)" } else { "Output ($/1M tokens)" }, "kind": "text", "required": true, "value": format!("{outp}")},
                {"name": "cacheReadPerM", "label": if zh { "缓存读取 ($/1M tokens)" } else { "Cache Read ($/1M tokens)" }, "kind": "text", "value": format!("{cr}")},
                {"name": "cacheWritePerM", "label": if zh { "缓存写入 ($/1M tokens)" } else { "Cache Write ($/1M tokens)" }, "kind": "text", "value": format!("{cw}")},
                {"name": "hasCacheWrite", "label": if zh { "单独计费缓存写入" } else { "Bill cache write separately" }, "kind": "bool", "value": if has_cw { "true" } else { "false" }}
            ]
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
        let allow_float = matches!(
            path,
            "llm.temperature"
                | "budget.dailyLimitUSD"
                | "budget.weeklyLimitUSD"
                | "budget.monthlyLimitUSD"
                | "budget.warningThreshold"
                | "budget.peakHours.inputMul"
                | "budget.peakHours.outputMul"
                | "budget.peakHours.cacheReadMul"
                | "budget.peakHours.cacheWriteMul"
                | "contextCompaction.thresholdRatio"
                | "contextCompaction.retainRatio"
        );
        if !allow_float {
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
