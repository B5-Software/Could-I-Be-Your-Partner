// SPDX-License-Identifier: GPL-3.0-or-later
//! 100% disk-compatible storage for settings.json, history/*.json, babe-history/*.json,
//! history-index.json, todos.json, memory.json, and skills/.
use crate::discovery::{now_ms, write_private_file};
use serde_json::{Map, Value, json};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct DataPaths {
    pub mini: bool,
    pub user_data: PathBuf,
    pub data_dir: PathBuf,
    pub settings_file: PathBuf,
    pub history_dir: PathBuf,
    pub babe_history_dir: PathBuf,
    pub workspaces_dir: PathBuf,
    pub todos_file: PathBuf,
    pub memory_file: PathBuf,
    pub skills_dir: PathBuf,
    pub remote_dir: PathBuf,
}

impl DataPaths {
    pub fn for_desktop(user_data: PathBuf) -> Self {
        let data_dir = user_data.join("data");
        let documents = std::env::var_os("CIBYP_DOCUMENTS")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::home_dir().map(|home| home.join("Documents")))
            .unwrap_or_else(|| user_data.join("Documents"));
        let workspaces_dir = documents.join("Could-I-Be-Your-Partner");
        let mut settings_file = data_dir.join("settings.json");
        if !settings_file.exists() && user_data.join("settings.json").is_file() {
            settings_file = user_data.join("settings.json");
        }
        Self {
            mini: false,
            settings_file,
            history_dir: data_dir.join("history"),
            babe_history_dir: data_dir.join("babe-history"),
            todos_file: data_dir.join("todos.json"),
            memory_file: data_dir.join("memory.json"),
            skills_dir: data_dir.join("skills"),
            remote_dir: user_data.join("remote"),
            data_dir,
            workspaces_dir,
            user_data,
        }
    }

    pub fn for_mini(data_dir: PathBuf, workspace_root: Option<PathBuf>) -> Self {
        let workspaces_dir = workspace_root.unwrap_or_else(|| data_dir.join("workspaces"));
        Self {
            mini: true,
            settings_file: data_dir.join("settings.json"),
            history_dir: data_dir.join("history"),
            babe_history_dir: data_dir.join("babe-history"),
            todos_file: data_dir.join("todos.json"),
            memory_file: data_dir.join("memory.json"),
            skills_dir: data_dir.join("skills"),
            remote_dir: data_dir.join("remote"),
            user_data: data_dir.clone(),
            data_dir,
            workspaces_dir,
        }
    }

    pub fn ensure_dirs(&self) -> Result<(), String> {
        for dir in [
            &self.user_data,
            &self.data_dir,
            &self.history_dir,
            &self.babe_history_dir,
            &self.skills_dir,
            &self.remote_dir,
        ] {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        if self.mini {
            fs::create_dir_all(&self.workspaces_dir).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

pub fn atomic_write_json(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!(
        "json.{}.{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    write_private_file(&tmp, &bytes)?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

pub fn read_json_or(path: &Path, fallback: Value) -> Value {
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(raw.trim_start_matches('\u{feff}')).unwrap_or(fallback),
        Err(_) => fallback,
    }
}

pub fn deep_merge(base: &mut Value, patch: &Value) {
    if let (Value::Object(b), Value::Object(p)) = (base, patch) {
        for (k, v) in p {
            if matches!(k.as_str(), "__proto__" | "prototype" | "constructor") {
                continue;
            }
            if v.is_object() && b.get(k).is_some_and(Value::is_object) {
                if let Some(target) = b.get_mut(k) {
                    deep_merge(target, v);
                }
            } else {
                b.insert(k.clone(), v.clone());
            }
        }
    }
}

pub fn default_settings() -> Value {
    json!({
        "language": "zh-CN",
        "onboardingCompleted": true,
        "animations": true,
        "modalAnimations": true,
        "closeToTray": "ask",
        "aiPersona": {"name":"Partner"},
        "runtime": {
            "location": "host",
            "backendEngine": "rust",
            "workspaceMode": "shared"
        },
        "theme": {
            "mode": "light",
            "frontend": "v3",
            "accentColor": "#4f8cff",
            "backgroundColor": "#f5f7fa",
            "contentWidth": 1280,
            "density": "compact",
            "focusOutlines": true
        },
        "llm": {
            "provider": "openai-compat",
            "apiUrl": "",
            "apiKey": "",
            "model": "",
            "maxTokens": 8192,
            "maxContextLength": 131072,
            "temperature": 0.7,
            "timeoutMs": 120000
        },
        "approval": {
            "defaultPolicy": "ask",
            "reviewer": "llm"
        },
        "sandbox": {
            "mode": "workspace-write"
        },
        "webControl": {
            "enabled": false,
            "host": "127.0.0.1",
            "port": 3456,
            "autoStartOnOpen": false
        },
        "mcp": {
            "servers": []
        },
        "babe": {
            "name": "Babe",
            "affection": 50
        }
    })
}

pub fn load_settings(paths: &DataPaths) -> Value {
    let mut base = default_settings();
    let disk = read_json_or(&paths.settings_file, Value::Object(Map::new()));
    deep_merge(&mut base, &disk);
    base
}

pub fn save_settings_patch(paths: &DataPaths, patch: &Value) -> Result<Value, String> {
    // Preserve ALL existing keys on disk (even Node-only sections!) via deep merge.
    let mut current = match fs::read_to_string(&paths.settings_file) {
        Ok(raw) => serde_json::from_str(raw.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("Invalid settings.json: {e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => default_settings(),
        Err(e) => return Err(e.to_string()),
    };
    if !current.is_object() || !patch.is_object() {
        return Err("Settings must be a JSON object".into());
    }
    deep_merge(&mut current, patch);
    atomic_write_json(&paths.settings_file, &current)?;
    let mut merged = default_settings();
    deep_merge(&mut merged, &current);
    Ok(merged)
}

pub fn redact_public_settings(settings: &Value) -> Value {
    fn walk(val: &Value) -> Value {
        match val {
            Value::Object(map) => {
                let mut out = Map::new();
                for (k, v) in map {
                    let lower = k.to_ascii_lowercase();
                    if lower.contains("apikey")
                        || lower.contains("api_key")
                        || lower.contains("password")
                        || lower.contains("secret")
                        || lower.contains("token")
                        || lower.contains("cookie")
                    {
                        if v.as_str().is_some_and(|s| !s.is_empty()) {
                            out.insert(k.clone(), Value::String("***".into()));
                        } else {
                            out.insert(k.clone(), Value::String(String::new()));
                        }
                    } else {
                        out.insert(k.clone(), walk(v));
                    }
                }
                Value::Object(out)
            }
            Value::Array(arr) => Value::Array(arr.iter().map(walk).collect()),
            other => other.clone(),
        }
    }
    walk(settings)
}

pub fn history_dir_for_mode<'a>(paths: &'a DataPaths, mode: &str) -> &'a Path {
    if mode == "babe" {
        &paths.babe_history_dir
    } else {
        &paths.history_dir
    }
}

pub fn sanitize_id(id: &str) -> Option<String> {
    let clean: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(96)
        .collect();
    if clean.is_empty() { None } else { Some(clean) }
}

pub fn timestamp_ms(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| {
        let timestamp = chrono::DateTime::parse_from_rfc3339(value.as_str()?).ok()?;
        timestamp.timestamp_millis().try_into().ok()
    })
}

pub fn list_history(paths: &DataPaths, mode: &str) -> Vec<Value> {
    let dir = history_dir_for_mode(paths, mode);
    let mut rows = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return rows;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if path
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n.starts_with("history-index"))
        {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(doc) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let doc_mode = doc
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or(if mode == "babe" { "babe" } else { "chat" });
        if !mode.is_empty() && mode != "all" && doc_mode != mode {
            continue;
        }
        let id = doc
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .or_else(|| path.file_stem().and_then(|s| s.to_str()).map(str::to_owned))
            .unwrap_or_default();
        let title = doc
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("New Chat")
            .to_owned();
        let updated_at = timestamp_ms(&doc["updatedAt"])
            .or_else(|| timestamp_ms(&doc["createdAt"]))
            .unwrap_or(0);
        let msg_count = doc
            .get("messages")
            .and_then(Value::as_array)
            .map(|a| a.len())
            .unwrap_or(0);
        rows.push(json!({
            "id": id,
            "title": title,
            "mode": doc_mode,
            "workspace": doc.get("workspacePath").or_else(||doc.get("workspace")).and_then(Value::as_str).unwrap_or(""),
            "updatedAt": updated_at,
            "createdAt": timestamp_ms(&doc["createdAt"]).unwrap_or(updated_at),
            "messageCount": msg_count,
            "topics": doc.get("topics").cloned().unwrap_or_else(|| json!([])),
        }));
    }
    rows.sort_by(|a, b| {
        b["updatedAt"]
            .as_u64()
            .unwrap_or(0)
            .cmp(&a["updatedAt"].as_u64().unwrap_or(0))
    });
    rows
}

pub fn load_history(paths: &DataPaths, mode: &str, id: &str) -> Option<Value> {
    let clean = sanitize_id(id)?;
    let path = history_dir_for_mode(paths, mode).join(format!("{clean}.json"));
    let raw = fs::read_to_string(&path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_history(paths: &DataPaths, mode: &str, id: &str, doc: &Value) -> Result<(), String> {
    let clean = sanitize_id(id).ok_or_else(|| "Invalid history id".to_owned())?;
    let path = history_dir_for_mode(paths, mode).join(format!("{clean}.json"));
    atomic_write_json(&path, doc)
}

pub fn delete_history(paths: &DataPaths, mode: &str, id: &str) -> bool {
    let Some(clean) = sanitize_id(id) else {
        return false;
    };
    let path = history_dir_for_mode(paths, mode).join(format!("{clean}.json"));
    fs::remove_file(path).is_ok()
}

pub fn load_todos(paths: &DataPaths) -> Vec<Value> {
    let v = read_json_or(&paths.todos_file, json!([]));
    if let Some(arr) = v.as_array() {
        arr.clone()
    } else if let Some(arr) = v.get("items").and_then(Value::as_array) {
        arr.clone()
    } else {
        Vec::new()
    }
}

pub fn save_todos(paths: &DataPaths, items: &[Value]) -> Result<(), String> {
    atomic_write_json(&paths.todos_file, &Value::Array(items.to_vec()))
}

pub fn load_memories(paths: &DataPaths) -> Vec<Value> {
    let v = read_json_or(&paths.memory_file, json!([]));
    if let Some(arr) = v.as_array() {
        arr.clone()
    } else if let Some(arr) = v.get("memories").and_then(Value::as_array) {
        arr.clone()
    } else {
        Vec::new()
    }
}

pub fn save_memories(paths: &DataPaths, items: &[Value]) -> Result<(), String> {
    atomic_write_json(&paths.memory_file, &Value::Array(items.to_vec()))
}

pub fn add_memory(paths: &DataPaths, content: &str, category: &str) -> Result<Value, String> {
    let mut items = load_memories(paths);
    let entry = json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "content": content,
        "category": if category.is_empty() { "general" } else { category },
        "createdAt": now_ms(),
    });
    items.push(entry.clone());
    save_memories(paths, &items)?;
    Ok(entry)
}

pub fn load_skills(paths: &DataPaths) -> Vec<Value> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(&paths.skills_dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) == Some("json")
            && let Ok(raw) = fs::read_to_string(&p)
            && let Ok(val) = serde_json::from_str::<Value>(&raw)
        {
            out.push(val);
        } else if p.extension().and_then(|s| s.to_str()) == Some("md")
            && let Ok(raw) = fs::read_to_string(&p)
        {
            let name = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("skill")
                .to_owned();
            out.push(json!({
                "id": name,
                "name": name,
                "content": raw,
                "enabled": true
            }));
        }
    }
    out
}
