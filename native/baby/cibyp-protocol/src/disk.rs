// SPDX-License-Identifier: GPL-3.0-or-later
//! 100% disk-compatible storage for settings.json, history/*.json, babe-history/*.json,
//! history-index.json, todos.json, memory.json, and skills/.
use crate::discovery::{now_ms, write_private_file};
use serde_json::{Map, Value, json};
use std::fs;
use std::path::{Path, PathBuf};

/// Canonical per-platform userData directory shared by Electron, Node, and all Rust binaries.
/// Honors `CIBYP_USER_DATA`, `.cibyp-data-dir.json` relocation pointer, and legacy product name fallback:
/// - Windows: `%APPDATA%\could-i-be-your-partner`
/// - macOS:   `~/Library/Application Support/could-i-be-your-partner`
/// - Linux:   `$XDG_CONFIG_HOME/could-i-be-your-partner` (or `~/.config/could-i-be-your-partner`)
pub fn default_user_data_dir() -> PathBuf {
    if let Ok(ud) = std::env::var("CIBYP_USER_DATA")
        && !ud.trim().is_empty()
    {
        return PathBuf::from(ud);
    }

    let base: Option<PathBuf> = {
        #[cfg(windows)]
        {
            std::env::var("APPDATA")
                .ok()
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
        }
        #[cfg(target_os = "macos")]
        {
            std::env::var("HOME")
                .ok()
                .filter(|s| !s.is_empty())
                .map(|h| PathBuf::from(h).join("Library").join("Application Support"))
        }
        #[cfg(all(not(windows), not(target_os = "macos")))]
        {
            std::env::var("XDG_CONFIG_HOME")
                .ok()
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .or_else(|| {
                    std::env::var("HOME")
                        .ok()
                        .filter(|s| !s.is_empty())
                        .map(|h| PathBuf::from(h).join(".config"))
                })
        }
    };

    if let Some(root) = base {
        let primary = root.join("could-i-be-your-partner");
        let ptr_file = primary.join(".cibyp-data-dir.json");
        if let Ok(raw) = fs::read_to_string(&ptr_file)
            && let Ok(v) = serde_json::from_str::<Value>(&raw)
            && let Some(dir) = v
                .get("dir")
                .or_else(|| v.get("userDataDir"))
                .and_then(Value::as_str)
            && !dir.is_empty()
        {
            return PathBuf::from(dir);
        }
        let alt = root.join("Could I Be Your Partner");
        for cand in [&primary, &alt] {
            if cand.join("data").join("settings.json").is_file()
                || cand.join("settings.json").is_file()
            {
                return cand.clone();
            }
        }
        if primary.exists() {
            return primary;
        }
        if alt.exists() {
            return alt;
        }
        return primary;
    }

    #[cfg(windows)]
    {
        PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into())).join("CIBYP")
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(".").join("could-i-be-your-partner")
    }
}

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
    pub auto_memory_file: PathBuf,
    pub knowledge_file: PathBuf,
    pub babe_file: PathBuf,
    pub avatars_dir: PathBuf,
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
            auto_memory_file: data_dir.join("automatic-memory.json"),
            knowledge_file: data_dir.join("knowledge.json"),
            babe_file: data_dir.join("babe-relationship.json"),
            avatars_dir: user_data.join("avatars"),
            skills_dir: user_data.join("skills"),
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
            auto_memory_file: data_dir.join("automatic-memory.json"),
            knowledge_file: data_dir.join("knowledge.json"),
            babe_file: data_dir.join("babe-relationship.json"),
            avatars_dir: data_dir.join("avatars"),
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
            &self.avatars_dir,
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
            "autoDeclineUnsupportedTools": false,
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
        "proxy": {
            "mode": "system",
            "http": "",
            "https": "",
            "bypass": "localhost,127.0.0.1,::1"
        },
        "logging": {
            "enabled": true,
            "level": "info",
            "dir": "",
            "maxFileSizeMB": 10,
            "maxTotalSizeMB": 100,
            "maxFiles": 20,
            "autoOverwrite": true,
            "captureRenderer": true
        },
        "resources": {
            "mirror": "cn"
        },
        "updates": {
            "autoCheckEnabled": true,
            "autoDownload": false,
            "channel": "stable"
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

fn hydrate_context_ref(file_path: &Path, doc: &mut Value) {
    let Some(obj) = doc.as_object_mut() else {
        return;
    };
    if obj.get("workingContext").is_some_and(Value::is_object) {
        return;
    }
    let Some(ctx_ref) = obj
        .get("contextRef")
        .and_then(Value::as_str)
        .map(str::to_owned)
    else {
        return;
    };
    let clean_ref = ctx_ref.trim();
    if clean_ref.is_empty()
        || !clean_ref
            .chars()
            .all(|c| c.is_ascii_hexdigit() || c == '-')
    {
        return;
    }
    let Some(parent) = file_path.parent() else {
        return;
    };
    let Some(stem) = file_path.file_stem().and_then(|s| s.to_str()) else {
        return;
    };
    let ctx_path = parent
        .join(".contexts")
        .join(stem)
        .join(format!("{clean_ref}.ctx"));
    if let Ok(raw) = fs::read_to_string(&ctx_path)
        && let Ok(state) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}'))
        && state.is_object()
    {
        obj.remove("contextRef");
        obj.insert("workingContext".into(), state);
    }
}

pub fn list_history_in_dir(dir: &Path, mode: &str) -> Vec<Value> {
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
        let Ok(doc) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
            continue;
        };
        let doc_mode = doc
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or(if mode == "babe" {
                "babe"
            } else if mode == "code" {
                "code"
            } else {
                "chat"
            });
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
            .or_else(|| doc.get("ts").and_then(Value::as_u64))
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
            "workspace": doc.get("workspacePath").or_else(|| doc.get("workspace")).and_then(Value::as_str).unwrap_or(""),
            "ts": updated_at,
            "updatedAt": updated_at,
            "createdAt": timestamp_ms(&doc["createdAt"]).unwrap_or(updated_at),
            "messageCount": msg_count,
            "workingMs": doc.get("workingMs").and_then(Value::as_u64).unwrap_or(0),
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

pub fn list_history(paths: &DataPaths, mode: &str) -> Vec<Value> {
    list_history_in_dir(history_dir_for_mode(paths, mode), mode)
}

pub fn load_history_in_dir(dir: &Path, id: &str) -> Option<Value> {
    let clean = sanitize_id(id)?;
    let path = dir.join(format!("{clean}.json"));
    let raw = fs::read_to_string(&path).ok()?;
    let mut doc = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')).ok()?;
    hydrate_context_ref(&path, &mut doc);
    Some(doc)
}

pub fn load_history(paths: &DataPaths, mode: &str, id: &str) -> Option<Value> {
    load_history_in_dir(history_dir_for_mode(paths, mode), id)
}

pub fn save_history_in_dir(dir: &Path, id: &str, doc: &Value) -> Result<(), String> {
    let clean = sanitize_id(id).ok_or_else(|| "Invalid history id".to_owned())?;
    let path = dir.join(format!("{clean}.json"));
    atomic_write_json(&path, doc)
}

pub fn save_history(paths: &DataPaths, mode: &str, id: &str, doc: &Value) -> Result<(), String> {
    save_history_in_dir(history_dir_for_mode(paths, mode), id, doc)
}

pub fn delete_history_in_dir(dir: &Path, id: &str) -> bool {
    let Some(clean) = sanitize_id(id) else {
        return false;
    };
    let path = dir.join(format!("{clean}.json"));
    let removed = fs::remove_file(&path).is_ok();
    let _ = fs::remove_dir_all(dir.join(".contexts").join(&clean));
    removed
}

pub fn delete_history(paths: &DataPaths, mode: &str, id: &str) -> bool {
    delete_history_in_dir(history_dir_for_mode(paths, mode), id)
}

/// Loads `todos.json` in exact `TodoService` v1 schema:
/// `{ schemaVersion: 1, revision: u64, counter: u64, items: [{ id: u64, text: String, done: bool }] }`.
/// Automatically normalizes legacy array files or non-integer IDs to monotonic integer IDs
/// so Node's strict `TodoService` validation always succeeds across dual-backend switches.
pub fn load_todo_state(paths: &DataPaths) -> Value {
    let raw = read_json_or(
        &paths.todos_file,
        json!({"schemaVersion": 1, "revision": 0, "counter": 0, "items": []}),
    );
    let mut revision = raw.get("revision").and_then(Value::as_u64).unwrap_or(0);
    let mut counter = raw.get("counter").and_then(Value::as_u64).unwrap_or(0);
    let raw_items: Vec<Value> = if let Some(arr) = raw.as_array() {
        arr.clone()
    } else if let Some(arr) = raw.get("items").and_then(Value::as_array) {
        arr.clone()
    } else {
        Vec::new()
    };

    // First pass: find highest valid positive integer ID so counter never collides.
    for it in &raw_items {
        if let Some(id) = parse_positive_u64(it.get("id")) {
            counter = counter.max(id);
        }
    }
    let mut seen_ids = std::collections::HashSet::new();
    let mut items = Vec::new();
    let mut migrated = !raw.is_object() || raw.get("schemaVersion").and_then(Value::as_u64) != Some(1);
    for it in raw_items {
        let text = it
            .get("text")
            .or_else(|| it.get("title"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        if text.is_empty() {
            migrated = true;
            continue;
        }
        let done = it
            .get("done")
            .or_else(|| it.get("completed"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let id = match parse_positive_u64(it.get("id")) {
            Some(n) if seen_ids.insert(n) => {
                if it.get("id").and_then(Value::as_u64).is_none() {
                    migrated = true;
                }
                n
            }
            _ => {
                counter += 1;
                seen_ids.insert(counter);
                migrated = true;
                counter
            }
        };
        items.push(json!({ "id": id, "text": text, "done": done }));
    }
    if migrated && paths.todos_file.exists() {
        revision += 1;
        let state = json!({
            "schemaVersion": 1,
            "revision": revision,
            "counter": counter,
            "items": items
        });
        let _ = atomic_write_json(&paths.todos_file, &state);
        return state;
    }
    json!({
        "schemaVersion": 1,
        "revision": revision,
        "counter": counter,
        "items": items
    })
}

fn parse_positive_u64(v: Option<&Value>) -> Option<u64> {
    let v = v?;
    let n = v
        .as_u64()
        .or_else(|| v.as_str()?.trim().parse::<u64>().ok())?;
    (n >= 1).then_some(n)
}

pub fn load_todos(paths: &DataPaths) -> Vec<Value> {
    load_todo_state(paths)["items"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

pub fn save_todos(paths: &DataPaths, items: &[Value]) -> Result<(), String> {
    let prev = load_todo_state(paths);
    let revision = prev["revision"].as_u64().unwrap_or(0) + 1;
    let mut counter = prev["counter"].as_u64().unwrap_or(0);
    for it in items {
        if let Some(id) = parse_positive_u64(it.get("id")) {
            counter = counter.max(id);
        }
    }
    let mut seen = std::collections::HashSet::new();
    let mut clean = Vec::new();
    for it in items {
        let text = it
            .get("text")
            .or_else(|| it.get("title"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if text.is_empty() {
            continue;
        }
        let done = it
            .get("done")
            .or_else(|| it.get("completed"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let id = match parse_positive_u64(it.get("id")) {
            Some(n) if seen.insert(n) => n,
            _ => {
                counter += 1;
                seen.insert(counter);
                counter
            }
        };
        clean.push(json!({ "id": id, "text": text, "done": done }));
    }
    atomic_write_json(
        &paths.todos_file,
        &json!({
            "schemaVersion": 1,
            "revision": revision,
            "counter": counter,
            "items": clean
        }),
    )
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

fn read_skills_from_dir(dir: &Path, seen: &mut std::collections::HashSet<String>, out: &mut Vec<Value>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) == Some("json")
            && let Ok(raw) = fs::read_to_string(&p)
            && let Ok(mut val) = serde_json::from_str::<Value>(&raw)
        {
            if val.get("id").and_then(Value::as_str).unwrap_or("").is_empty()
                && let Some(stem) = p.file_stem().and_then(|s| s.to_str())
            {
                val["id"] = json!(stem);
            }
            let id = val.get("id").and_then(Value::as_str).unwrap_or("").to_owned();
            if !id.is_empty() && seen.insert(id) {
                out.push(val);
            }
        } else if p.extension().and_then(|s| s.to_str()) == Some("md")
            && let Ok(raw) = fs::read_to_string(&p)
        {
            let name = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("skill")
                .to_owned();
            if seen.insert(name.clone()) {
                out.push(json!({
                    "id": name,
                    "name": name,
                    "description": raw.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim(),
                    "prompt": raw,
                    "content": raw,
                    "enabled": true
                }));
            }
        } else if p.is_dir() && p.join("SKILL.md").is_file()
            && let Ok(raw) = fs::read_to_string(p.join("SKILL.md"))
        {
            let name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("skill")
                .to_owned();
            if seen.insert(name.clone()) {
                out.push(json!({
                    "id": name,
                    "name": name,
                    "description": raw.lines().find(|l| !l.trim().is_empty() && !l.starts_with("---")).unwrap_or("").trim(),
                    "prompt": raw,
                    "content": raw,
                    "enabled": true,
                    "type": "standard"
                }));
            }
        }
    }
}

pub fn load_skills(paths: &DataPaths) -> Vec<Value> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    // Primary desktop path (<userData>/skills, matching src/main/main.js)
    read_skills_from_dir(&paths.skills_dir, &mut seen, &mut out);
    // Legacy fallback (<userData>/data/skills) if distinct from primary
    let legacy_dir = paths.data_dir.join("skills");
    if legacy_dir != paths.skills_dir {
        read_skills_from_dir(&legacy_dir, &mut seen, &mut out);
    }
    out
}

pub fn load_bundled_skills(repo_root: &Path) -> Vec<Value> {
    let val = read_json_or(
        &repo_root.join("src/shared/generated/bundled-skills.json"),
        json!([]),
    );
    val.as_array().cloned().unwrap_or_default()
}

pub fn save_skill(paths: &DataPaths, mut skill: Value) -> Result<Value, String> {
    let id = skill
        .get("id")
        .and_then(Value::as_str)
        .and_then(sanitize_id)
        .or_else(|| {
            skill
                .get("name")
                .and_then(Value::as_str)
                .and_then(sanitize_id)
        })
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    skill["id"] = json!(id);
    if skill.get("name").and_then(Value::as_str).unwrap_or("").is_empty() {
        skill["name"] = json!(id);
    }
    if skill.get("enabled").is_none() {
        skill["enabled"] = json!(true);
    }
    skill["updatedAt"] = json!(now_ms());
    let file = paths.skills_dir.join(format!("{id}.json"));
    atomic_write_json(&file, &skill)?;
    Ok(skill)
}

pub fn delete_skill(paths: &DataPaths, id: &str) -> bool {
    let Some(clean) = sanitize_id(id) else {
        return false;
    };
    let mut removed = false;
    let dirs = [paths.skills_dir.clone(), paths.data_dir.join("skills")];
    for base in dirs {
        for ext in ["json", "md"] {
            let f = base.join(format!("{clean}.{ext}"));
            if f.exists() && fs::remove_file(f).is_ok() {
                removed = true;
            }
        }
        let dir = base.join(&clean);
        if dir.is_dir() && fs::remove_dir_all(dir).is_ok() {
            removed = true;
        }
    }
    removed
}

pub fn mutate_todos(paths: &DataPaths, req: &Value) -> Result<Value, String> {
    let mut state = load_todo_state(paths);
    if req.get("action").and_then(Value::as_str) == Some("list") && req.get("operations").is_none() {
        return Ok(json!({
            "ok": true,
            "items": state["items"],
            "state": state
        }));
    }
    let mut revision = state["revision"].as_u64().unwrap_or(0);
    let mut counter = state["counter"].as_u64().unwrap_or(0);
    let mut items = state["items"].as_array().cloned().unwrap_or_default();

    let mut results: Vec<Value> = Vec::new();
    let mut any_changed = false;

    let mut apply_one = |op: &Value| {
        let action = op.get("action").and_then(Value::as_str).unwrap_or("");
        match action {
            "add" | "create" => {
                let text = op
                    .get("text")
                    .or_else(|| op.get("title"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if text.is_empty() || text.chars().count() > 4000 {
                    results.push(json!({"ok": false, "action": "add", "error": "Todo text must contain 1 to 4000 characters."}));
                    return;
                }
                counter += 1;
                let item = json!({ "id": counter, "text": text, "done": false });
                items.push(item.clone());
                any_changed = true;
                results.push(json!({"ok": true, "action": "add", "id": counter, "text": text, "done": false}));
            }
            "update" | "edit" => {
                let Some(id) = parse_positive_u64(op.get("id")) else {
                    results.push(json!({"ok": false, "action": "update", "error": "Invalid todo id"}));
                    return;
                };
                let text = op
                    .get("text")
                    .or_else(|| op.get("title"))
                    .and_then(Value::as_str)
                    .map(str::trim);
                if let Some(it) = items.iter_mut().find(|it| it["id"].as_u64() == Some(id)) {
                    if let Some(t) = text
                        && !t.is_empty()
                    {
                        it["text"] = json!(t);
                    }
                    if let Some(done) = op.get("done").and_then(Value::as_bool) {
                        it["done"] = json!(done);
                    }
                    any_changed = true;
                    results.push(json!({"ok": true, "action": "update", "id": id, "text": it["text"], "done": it["done"]}));
                } else {
                    results.push(json!({"ok": false, "action": "update", "id": id, "error": "Todo not found. Refresh the list and use its current ID."}));
                }
            }
            "toggle" => {
                let Some(id) = parse_positive_u64(op.get("id")) else {
                    results.push(json!({"ok": false, "action": "toggle", "error": "Invalid todo id"}));
                    return;
                };
                if let Some(it) = items.iter_mut().find(|it| it["id"].as_u64() == Some(id)) {
                    let next = !it["done"].as_bool().unwrap_or(false);
                    it["done"] = json!(next);
                    any_changed = true;
                    results.push(json!({"ok": true, "action": "toggle", "id": id, "text": it["text"], "done": next}));
                } else {
                    results.push(json!({"ok": false, "action": "toggle", "id": id, "error": "Todo not found. Refresh the list and use its current ID."}));
                }
            }
            "remove" | "delete" => {
                let Some(id) = parse_positive_u64(op.get("id")) else {
                    results.push(json!({"ok": false, "action": "remove", "error": "Invalid todo id"}));
                    return;
                };
                let before = items.len();
                let removed = items.iter().find(|it| it["id"].as_u64() == Some(id)).cloned();
                items.retain(|it| it["id"].as_u64() != Some(id));
                if items.len() != before {
                    any_changed = true;
                    let r = removed.unwrap_or_else(|| json!({"id": id}));
                    results.push(json!({"ok": true, "action": "remove", "id": id, "text": r["text"], "done": r["done"]}));
                } else {
                    results.push(json!({"ok": false, "action": "remove", "id": id, "error": "Todo not found. Refresh the list and use its current ID."}));
                }
            }
            "clearDone" => {
                let before = items.len();
                items.retain(|it| !it["done"].as_bool().unwrap_or(false));
                if items.len() != before {
                    any_changed = true;
                }
                results.push(json!({"ok": true, "action": "clearDone", "removed": before - items.len()}));
            }
            _ => {
                results.push(json!({"ok": false, "action": action, "error": "Unknown todo action."}));
            }
        }
    };

    if let Some(ops) = req.get("operations").and_then(Value::as_array) {
        if ops.is_empty() || ops.len() > 200 {
            return Ok(json!({"ok": false, "error": "Provide between 1 and 200 todo operations.", "items": items, "state": state}));
        }
        for op in ops {
            apply_one(op);
        }
    } else {
        apply_one(req);
    }

    if any_changed {
        revision += 1;
        state = json!({
            "schemaVersion": 1,
            "revision": revision,
            "counter": counter,
            "items": items
        });
        atomic_write_json(&paths.todos_file, &state)?;
    }

    if results.len() == 1 {
        let mut out = results.into_iter().next().unwrap();
        out["items"] = state["items"].clone();
        out["state"] = state;
        Ok(out)
    } else {
        let ok = results.iter().all(|r| r["ok"] == true);
        let succeeded = results.iter().filter(|r| r["ok"] == true).count();
        let added: Vec<Value> = results
            .iter()
            .filter(|r| r["ok"] == true && r["action"] == "add")
            .map(|r| r["id"].clone())
            .collect();
        Ok(json!({
            "ok": ok,
            "count": results.len(),
            "succeeded": succeeded,
            "results": results,
            "added": added,
            "items": state["items"],
            "state": state
        }))
    }
}

pub fn update_memory(paths: &DataPaths, id: &str, data: &Value) -> Result<Value, String> {
    let mut items = load_memories(paths);
    let mut found = None;
    for it in &mut items {
        if it.get("id").and_then(Value::as_str) == Some(id) {
            if let Some(c) = data.get("content").and_then(Value::as_str) {
                it["content"] = json!(c);
            }
            if let Some(tags) = data.get("tags") {
                it["tags"] = tags.clone();
            }
            if let Some(cat) = data.get("category").and_then(Value::as_str) {
                it["category"] = json!(cat);
            }
            it["updatedAt"] = json!(now_ms());
            found = Some(it.clone());
            break;
        }
    }
    let updated = found.ok_or_else(|| "Memory not found".to_owned())?;
    save_memories(paths, &items)?;
    Ok(updated)
}

pub fn delete_memory(paths: &DataPaths, id: &str) -> Result<bool, String> {
    let mut items = load_memories(paths);
    let before = items.len();
    items.retain(|it| it.get("id").and_then(Value::as_str) != Some(id));
    if items.len() != before {
        save_memories(paths, &items)?;
        return Ok(true);
    }
    Ok(false)
}

pub fn load_auto_memories(paths: &DataPaths) -> Value {
    let raw = read_json_or(&paths.auto_memory_file, json!({"revision": 1, "items": []}));
    if let Some(arr) = raw.as_array() {
        json!({"revision": 1, "items": arr})
    } else {
        let items = raw
            .get("items")
            .or_else(|| raw.get("memories"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let rev = raw.get("revision").and_then(Value::as_u64).unwrap_or(1);
        json!({"revision": rev, "items": items})
    }
}

pub fn add_auto_memory(paths: &DataPaths, content: &str, kind: &str) -> Result<Value, String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Ok(load_auto_memories(paths));
    }
    let mut doc = load_auto_memories(paths);
    let items = doc["items"].as_array_mut().unwrap();
    if items.iter().any(|it| {
        it.get("content")
            .and_then(Value::as_str)
            .is_some_and(|c| c.eq_ignore_ascii_case(trimmed))
    }) {
        return Ok(doc);
    }
    items.push(json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "content": trimmed,
        "category": if kind.is_empty() { "fact" } else { kind },
        "kind": if kind.is_empty() { "fact" } else { kind },
        "createdAt": now_ms(),
        "updatedAt": now_ms(),
    }));
    if items.len() > 200 {
        let drain_n = items.len() - 200;
        items.drain(0..drain_n);
    }
    let next_rev = doc["revision"].as_u64().unwrap_or(1) + 1;
    doc["revision"] = json!(next_rev);
    atomic_write_json(&paths.auto_memory_file, &doc)?;
    Ok(doc)
}

pub fn edit_auto_memory(paths: &DataPaths, id: &str, content: &str) -> Result<Value, String> {
    let mut doc = load_auto_memories(paths);
    let mut found = false;
    if let Some(items) = doc["items"].as_array_mut() {
        for it in items.iter_mut() {
            if it.get("id").and_then(Value::as_str) == Some(id) {
                it["content"] = json!(content);
                it["updatedAt"] = json!(now_ms());
                found = true;
                break;
            }
        }
    }
    if !found {
        return Ok(json!({"ok": false, "error": "Auto memory not found"}));
    }
    let rev = doc["revision"].as_u64().unwrap_or(1) + 1;
    doc["revision"] = json!(rev);
    atomic_write_json(&paths.auto_memory_file, &doc)?;
    Ok(json!({"ok": true, "revision": rev}))
}

pub fn remove_auto_memory(paths: &DataPaths, id: &str) -> Result<Value, String> {
    let mut doc = load_auto_memories(paths);
    let before = doc["items"].as_array().map(|a| a.len()).unwrap_or(0);
    if let Some(items) = doc["items"].as_array_mut() {
        items.retain(|it| it.get("id").and_then(Value::as_str) != Some(id));
    }
    let after = doc["items"].as_array().map(|a| a.len()).unwrap_or(0);
    let rev = doc["revision"].as_u64().unwrap_or(1) + 1;
    doc["revision"] = json!(rev);
    if after != before {
        atomic_write_json(&paths.auto_memory_file, &doc)?;
    }
    Ok(json!({"ok": after != before, "revision": rev}))
}

pub fn clear_auto_memories(paths: &DataPaths) -> Result<Value, String> {
    let mut doc = load_auto_memories(paths);
    let removed = doc["items"].as_array().map(|a| a.len()).unwrap_or(0);
    let rev = doc["revision"].as_u64().unwrap_or(1) + 1;
    doc["items"] = json!([]);
    doc["revision"] = json!(rev);
    atomic_write_json(&paths.auto_memory_file, &doc)?;
    Ok(json!({"ok": true, "removed": removed, "revision": rev}))
}

pub fn load_knowledge(paths: &DataPaths) -> Vec<Value> {
    let v = read_json_or(&paths.knowledge_file, json!([]));
    if let Some(arr) = v.as_array() {
        arr.clone()
    } else if let Some(arr) = v.get("items").and_then(Value::as_array) {
        arr.clone()
    } else {
        Vec::new()
    }
}

pub fn save_knowledge(paths: &DataPaths, items: &[Value]) -> Result<(), String> {
    atomic_write_json(&paths.knowledge_file, &Value::Array(items.to_vec()))
}

pub fn add_knowledge(paths: &DataPaths, title: &str, content: &str) -> Result<Value, String> {
    let mut items = load_knowledge(paths);
    let entry = json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "title": if title.trim().is_empty() { "Untitled" } else { title.trim() },
        "content": content,
        "createdAt": now_ms(),
        "updatedAt": now_ms(),
    });
    items.push(entry.clone());
    save_knowledge(paths, &items)?;
    Ok(entry)
}

pub fn update_knowledge(paths: &DataPaths, id: &str, title: Option<&str>, content: Option<&str>) -> Result<Value, String> {
    let mut items = load_knowledge(paths);
    let mut updated = None;
    for it in &mut items {
        if it.get("id").and_then(Value::as_str) == Some(id) {
            if let Some(t) = title {
                it["title"] = json!(t);
            }
            if let Some(c) = content {
                it["content"] = json!(c);
            }
            it["updatedAt"] = json!(now_ms());
            updated = Some(it.clone());
            break;
        }
    }
    let res = updated.ok_or_else(|| "Knowledge entry not found".to_owned())?;
    save_knowledge(paths, &items)?;
    Ok(res)
}

pub fn delete_knowledge(paths: &DataPaths, id: &str) -> Result<bool, String> {
    let mut items = load_knowledge(paths);
    let before = items.len();
    items.retain(|it| it.get("id").and_then(Value::as_str) != Some(id));
    if items.len() != before {
        save_knowledge(paths, &items)?;
        return Ok(true);
    }
    Ok(false)
}

pub fn default_babe_relationship() -> Value {
    let now = now_ms();
    json!({
        "ok": true,
        "enabled": true,
        "stage": "acquaintance",
        "mood": "warm",
        "revision": 1,
        "createdAt": now,
        "lastInteractionAt": now,
        "daysTogether": 1,
        "metrics": {
            "affection": 35,
            "trust": 25,
            "familiarity": 15
        },
        "milestones": [],
        "memories": []
    })
}

pub fn load_babe_relationship(paths: &DataPaths) -> Value {
    let mut base = default_babe_relationship();
    let disk = read_json_or(&paths.babe_file, Value::Null);
    if disk.is_object() {
        deep_merge(&mut base, &disk);
    }
    if let Some(created) = base.get("createdAt").and_then(Value::as_u64) {
        let days = ((now_ms().saturating_sub(created)) / 86_400_000).max(1);
        base["daysTogether"] = json!(days);
    }
    base["ok"] = json!(true);
    base
}

pub fn save_babe_relationship(paths: &DataPaths, mut rel: Value) -> Result<Value, String> {
    let rev = rel.get("revision").and_then(Value::as_u64).unwrap_or(1) + 1;
    rel["revision"] = json!(rev);
    rel["ok"] = json!(true);
    atomic_write_json(&paths.babe_file, &rel)?;
    Ok(rel)
}

pub fn babe_record_interaction(paths: &DataPaths) -> Result<Value, String> {
    let mut rel = load_babe_relationship(paths);
    if rel.get("enabled") == Some(&Value::Bool(false)) {
        return Ok(rel);
    }
    let aff = (rel.pointer("/metrics/affection").and_then(Value::as_f64).unwrap_or(35.0) + 0.5).min(100.0);
    let trust = (rel.pointer("/metrics/trust").and_then(Value::as_f64).unwrap_or(25.0) + 0.3).min(100.0);
    let fam = (rel.pointer("/metrics/familiarity").and_then(Value::as_f64).unwrap_or(15.0) + 0.4).min(100.0);
    rel["metrics"]["affection"] = json!((aff * 10.0).round() / 10.0);
    rel["metrics"]["trust"] = json!((trust * 10.0).round() / 10.0);
    rel["metrics"]["familiarity"] = json!((fam * 10.0).round() / 10.0);
    rel["lastInteractionAt"] = json!(now_ms());
    let next_stage = if aff >= 85.0 {
        "soulmate"
    } else if aff >= 65.0 {
        "intimate"
    } else if aff >= 45.0 {
        "close_friend"
    } else if aff >= 25.0 {
        "acquaintance"
    } else {
        "strangers"
    };
    if rel.get("stage").and_then(Value::as_str) != Some(next_stage) {
        rel["stage"] = json!(next_stage);
        if let Some(ms) = rel["milestones"].as_array_mut() {
            ms.push(json!({"stage": next_stage, "kind": next_stage, "at": now_ms()}));
        }
    }
    save_babe_relationship(paths, rel)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disk_crud_for_todos_memories_knowledge_skills_and_babe() {
        let dir = std::env::temp_dir().join(format!("cibyp-disk-test-{}", uuid::Uuid::new_v4()));
        let paths = DataPaths::for_desktop(dir.clone());
        paths.ensure_dirs().unwrap();

        // Todos
        let added = mutate_todos(&paths, &json!({"action": "add", "text": "Ship Rust parity"})).unwrap();
        assert_eq!(added["items"].as_array().unwrap().len(), 1);
        let id = added["items"][0]["id"].clone();
        let toggled = mutate_todos(&paths, &json!({"action": "toggle", "id": id})).unwrap();
        assert_eq!(toggled["items"][0]["done"], true);
        let cleared = mutate_todos(&paths, &json!({"action": "clearDone"})).unwrap();
        assert!(cleared["items"].as_array().unwrap().is_empty());

        // Manual + Auto memory
        let mem = add_memory(&paths, "User prefers Rust", "pref").unwrap();
        let mid = mem["id"].as_str().unwrap().to_owned();
        let updated = update_memory(&paths, &mid, &json!({"content": "User loves Rust", "tags": ["rust"]})).unwrap();
        assert_eq!(updated["content"], "User loves Rust");
        assert!(delete_memory(&paths, &mid).unwrap());
        assert!(load_memories(&paths).is_empty());

        let auto = add_auto_memory(&paths, "Works on Windows", "fact").unwrap();
        let aid = auto["items"][0]["id"].as_str().unwrap().to_owned();
        assert_eq!(edit_auto_memory(&paths, &aid, "Works on Windows 11").unwrap()["ok"], true);
        assert_eq!(remove_auto_memory(&paths, &aid).unwrap()["ok"], true);
        add_auto_memory(&paths, "Temp fact", "fact").unwrap();
        assert_eq!(clear_auto_memories(&paths).unwrap()["removed"], 1);

        // Knowledge
        let k = add_knowledge(&paths, "Arch", "Dual backend").unwrap();
        let kid = k["id"].as_str().unwrap().to_owned();
        let ku = update_knowledge(&paths, &kid, Some("Architecture"), Some("Rust + Node")).unwrap();
        assert_eq!(ku["title"], "Architecture");
        assert!(delete_knowledge(&paths, &kid).unwrap());
        assert!(load_knowledge(&paths).is_empty());

        // Skills
        let sk = save_skill(&paths, json!({"name": "code-review", "description": "Review code", "content": "# Review"})).unwrap();
        assert_eq!(load_skills(&paths).len(), 1);
        assert!(delete_skill(&paths, sk["id"].as_str().unwrap()));
        assert!(load_skills(&paths).is_empty());

        // Babe relationship progression
        let rel1 = babe_record_interaction(&paths).unwrap();
        assert!(rel1["metrics"]["affection"].as_f64().unwrap() > 35.0);
        assert_eq!(rel1["revision"].as_u64().unwrap(), 2);

        let _ = fs::remove_dir_all(&dir);
    }
}
