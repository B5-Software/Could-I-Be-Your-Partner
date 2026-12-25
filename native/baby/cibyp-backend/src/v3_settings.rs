// SPDX-License-Identifier: GPL-3.0-or-later
//! Settings shared by the Rust owner and the native V3 bridge.
use cibyp_baby_core::llm::{LlmConfig, model_entries};
use cibyp_protocol::disk::read_json_or;
use serde_json::{Value, json};
use std::path::Path;

// The standalone backend may run without the generated desktop catalog.
const FIELDS: &[(&str, &str, &str)] = &[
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
    ("babe.name", "babe", "Babe name"),
    ("ime.enabled", "ime", "Input method"),
    ("ime.mode", "ime", "Mode"),
    ("ime.schema", "ime", "Schema"),
];

pub fn catalog(root: &Path) -> Value {
    let layout = read_json_or(
        &root.join("src/shared/generated/settings-catalog.json"),
        Value::Null,
    );
    let lookup = |section: &str, key: &str, id: &str| {
        layout[section]
            .as_array()?
            .iter()
            .find(|row| row[key] == id)
            .cloned()
    };
    let mut categories = Vec::new();
    for id in [
        "overview",
        "llm",
        "context",
        "runtime",
        "theme",
        "animations",
        "language",
        "security",
        "ai",
        "babe",
        "ime",
        "mcp",
    ] {
        categories
            .push(lookup("categories", "id", id).unwrap_or_else(|| json!({"id":id,"label":id})));
    }
    let fields: Vec<_> = FIELDS
        .iter()
        .map(|&(path, category, label)| {
            let mut f = lookup("fields", "path", path).unwrap_or_else(|| {
                json!({
                    "path":path,"category":category,"label":label,"type":"string"
                })
            });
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
    json!({"categories":categories,"fields":fields})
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
        "themeMode":theme["mode"].as_str().unwrap_or("system"),
        "dark":theme["mode"] == "dark",
        "accent":theme["accentColor"].as_str().unwrap_or("#4f8cff"),
        "accentColor":theme["accentColor"].as_str().unwrap_or("#4f8cff"),
        "bgColor":theme["backgroundColor"].as_str().unwrap_or("#f5f7fa"),
        "density":theme["density"].as_str().unwrap_or("compact"),
        "contentWidth":theme["contentWidth"].as_i64().unwrap_or(1280).clamp(720,1920),
        "focusOutlines":theme["focusOutlines"] != false,
        "animations":settings["animations"] != false,
        "modalAnimations":settings["modalAnimations"] != false,
        "fontFace":fonts["zh"].as_str().filter(|s| !s.is_empty()).unwrap_or("Microsoft YaHei"),
        "latinFont":latin.unwrap_or("Segoe UI"),
        "fontDir":user_data.join("components/ui-fonts"),
        "trayEnabled":settings["trayEnabled"] != false,
        "closeToTray":settings["closeToTray"].as_str().unwrap_or("ask"),
        "codeWorkspace":settings["codeMode"]["lastWorkspace"].as_str().unwrap_or_default(),
        "aiName":settings["aiPersona"]["name"].as_str().unwrap_or("Partner"),
        "runtime":"Host"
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
                _ => "",
            };
            json!({"id":row["id"],"label":localized(row,"label",lang),"summary":summary})
        })
        .collect();
    let fields: Vec<_> = catalog["fields"].as_array().into_iter().flatten().filter_map(|f| {
        let path = f["path"].as_str()?;
        let value = field_value(settings,&cfg,path);
        let kind = match value {
            Value::Bool(_) => "boolean",
            Value::Number(_) => "number",
            Value::String(_) => "string",
            _ => return None,
        };
        let options: Vec<_> = f["options"].as_array().into_iter().flatten().map(|opt|
            json!({"value":opt["value"].as_str().unwrap_or_default(),"label":localized(opt,"label",lang)})
        ).collect();
        let number = |v:&Value| v.as_f64().or_else(||v.as_str()?.parse::<f64>().ok());
        Some(json!({
            "path":path, "category":f["category"], "label":localized(f,"label",lang),
            "section":localized(f,"section",lang), "kind":kind, "options":options,
            "secret":f["secret"] == true,
            "value":value.as_str().map(str::to_owned).unwrap_or_else(||value.to_string()),
            "min":number(&f["min"]), "max":number(&f["max"]),
            "step":if f["type"] == "range" {number(&f["step"]).unwrap_or(0.)} else {0.}
        }))
    }).collect();
    let mut data = appearance(settings, user_data);
    data["type"] = json!("settings_data");
    data["fields"] = json!(fields);
    data["categories"] = json!(categories);
    data["location"] = json!("host");
    data
}

pub fn section_frame(category: &str, settings: &Value) -> Value {
    let cfg = LlmConfig::from_settings(settings, None);
    let mut items = Vec::new();
    match category {
        "llm" => {
            for entry in model_entries(&settings["llm"]) {
                let current = entry["id"] == cfg.entry_id;
                items.push(json!({
                    "label":entry["label"].as_str().filter(|s| !s.is_empty()).or_else(||entry["model"].as_str()),
                    "detail":format!("{} · {} {}",entry["provider"].as_str().unwrap_or(""),entry["model"].as_str().unwrap_or(""),if current {"✓"} else {""}),
                    "action":if current {""} else {"model-default"}, "target":entry["id"],
                    "button":if settings["language"] == "zh-CN" {"设为默认"} else {"Set default"}
                }));
            }
        }
        "runtime" => items.push(json!({"label":"Rust","detail":"Host"})),
        "mcp" => {
            for server in settings["mcp"]["servers"].as_array().into_iter().flatten() {
                if let Some(name) = server["name"].as_str() {
                    items.push(json!({"label":name}));
                }
            }
        }
        _ => {}
    }
    json!({"type":"settings_section_data","category":category,"items":items})
}

pub fn setting_patch(settings: &Value, path: &str, mut value: Value) -> Result<Value, String> {
    let cfg = LlmConfig::from_settings(settings, None);
    let previous = field_value(settings, &cfg, path);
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
        patch = json!({(part):patch});
    }
    if let Some(name) = path.strip_prefix("llm.") {
        if name == "activeEntryId" && !model_entries(&settings["llm"]).any(|e| e["id"] == value) {
            return Err("Model unavailable in the model pool".into());
        }
        if cfg.entry_id.is_empty()
            && name == "apiKey"
            && matches!(cfg.provider.as_str(), "opencode-zen" | "opencode-go")
        {
            patch = json!({"llm":{"zenApiKey":value}});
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
            // Keep credentials scoped to their pool entry.
            patch = json!({"llm":{"pool":pool}});
        }
    }
    Ok(patch)
}
