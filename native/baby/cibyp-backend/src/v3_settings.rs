// SPDX-License-Identifier: GPL-3.0-or-later
//! Complete V2/V3 Settings catalog, layouts, rich sections, and Model Pool / Resources forms
//! shared by the Rust backend owner and native V3 bridge.
use crate::runtime_resources;
use cibyp_baby_core::llm::{LlmConfig, model_entries};
use cibyp_protocol::disk::read_json_or;
use cibyp_protocol::integrity::is_sealed_build;
use serde_json::{Value, json};
use std::path::Path;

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
    ("proxy.enabled", "network", "Proxy"),
    ("proxy.url", "network", "Proxy URL"),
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
        "network",
        "about",
    ]
    .iter()
    .map(|&id| json!({"id": id, "label": id}))
    .collect();
    let fields: Vec<_> = FALLBACK_FIELDS
        .iter()
        .map(|&(path, category, label)| {
            let mut f = json!({"path": path, "category": category, "label": label, "type": "string"});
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

pub fn settings_frame(catalog: &Value, settings: &Value, user_data: &Path) -> Value {
    let lang = settings["language"].as_str().unwrap_or("zh-CN");
    let cfg = LlmConfig::from_settings(settings, None);
    let categories: Vec<_> = catalog["categories"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|row| {
            let summary = match row["id"].as_str() {
                Some("llm") => cfg.model.as_str(),
                Some("runtime") => "Rust",
                Some("theme") => settings["theme"]["mode"].as_str().unwrap_or_default(),
                Some("language") => lang,
                Some("security") => settings["approval"]["defaultPolicy"]
                    .as_str()
                    .unwrap_or("ask"),
                _ => "",
            };
            json!({
                "id": row["id"],
                "label": localized(row, "label", lang),
                "help": localized(row, "help", lang),
                "summary": summary
            })
        })
        .collect();
    let fields: Vec<_> = catalog["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| {
            let path = f["path"].as_str()?;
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
            } else if raw_val.is_boolean() || ftype == "boolean" {
                "boolean"
            } else if raw_val.is_number() || ftype == "number" || ftype == "range" {
                "number"
            } else if raw_val.is_string() || ftype == "string" || ftype == "textarea" {
                "string"
            } else {
                return None;
            };
            let val_str = match &raw_val {
                Value::String(s) => s.clone(),
                Value::Bool(b) => b.to_string(),
                Value::Number(n) => n.to_string(),
                Value::Null => String::new(),
                other => other.to_string(),
            };
            let number = |v: &Value| v.as_f64().or_else(|| v.as_str()?.parse::<f64>().ok());
            Some(json!({
                "path": path,
                "category": f["category"],
                "label": localized(f, "label", lang),
                "section": localized(f, "section", lang),
                "help": localized(f, "help", lang),
                "intro": localized(f, "intro", lang),
                "kind": kind,
                "options": options,
                "multiline": ftype == "textarea" || f["multiline"] == true,
                "secret": f["secret"] == true,
                "value": val_str,
                "min": number(&f["min"]),
                "max": number(&f["max"]),
                "step": if ftype == "range" { number(&f["step"]).unwrap_or(0.) } else { 0. }
            }))
        })
        .collect();
    let mut data = appearance(settings, user_data);
    data["type"] = json!("settings_data");
    data["fields"] = json!(fields);
    data["categories"] = json!(categories);
    data["location"] = json!("host");
    data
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
        "resources" | "voice-models" => {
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
