// SPDX-License-Identifier: GPL-3.0-or-later
//! Native sandboxed core tools (~15 tools) for the lightweight Rust backend.
use crate::llm::build_http_client_with_proxy;
use crate::proxy::ProxyConfig;
use cibyp_protocol::logging;
use cibyp_protocol::disk::{
    DataPaths, add_knowledge, add_memory, delete_knowledge, load_knowledge, load_memories,
    load_skills, mutate_todos, save_memories,
};
use regex::Regex;
use serde_json::{Value, json};
use std::fs;
use std::path::{Component, Path, PathBuf};
use walkdir::WalkDir;

pub const NATIVE_TOOL_NAMES: &[&str] = &[
    "readFile",
    "writeFile",
    "editFile",
    "str_replace_editor",
    "createFile",
    "deleteFile",
    "listDirectory",
    "makeDirectory",
    "moveFile",
    "copyFile",
    "localSearch",
    "searchInFiles",
    "runTerminalCommand",
    "webFetch",
    "webSearch",
    "todoList",
    "memory",
    "knowledge",
    "skills",
    "toolSearch",
];

pub fn is_native_tool(name: &str) -> bool {
    NATIVE_TOOL_NAMES.contains(&name)
}

pub fn is_read_only_tool(name: &str, args: &Value) -> bool {
    match name {
        "readFile" | "listDirectory" | "localSearch" | "searchInFiles" | "webFetch"
        | "webSearch" | "skills" | "toolSearch" => true,
        "str_replace_editor" => args.get("command").and_then(Value::as_str) == Some("view"),
        "todoList" => args.get("action").and_then(Value::as_str) == Some("list"),
        "memory" | "knowledge" => matches!(
            args.get("action").and_then(Value::as_str),
            Some("search" | "list")
        ),
        _ => false,
    }
}

pub fn tool_catalog_items(settings: &Value, mcp_tools: &[Value]) -> (Vec<Value>, Vec<Value>) {
    let cats = vec![
        json!({"id": "file", "label": "Files"}),
        json!({"id": "search", "label": "Search"}),
        json!({"id": "terminal", "label": "Terminal"}),
        json!({"id": "web", "label": "Web"}),
        json!({"id": "memory", "label": "Memory & Knowledge"}),
        json!({"id": "mcp", "label": "MCP"}),
    ];
    let disabled_map = settings.get("tools");
    let is_enabled = |name: &str| {
        disabled_map
            .and_then(|m| m.get(name))
            .and_then(Value::as_bool)
            .unwrap_or(true)
    };
    let mut items = Vec::new();
    for t in tool_schemas("chat") {
        let name = t.pointer("/function/name").and_then(Value::as_str).unwrap_or("");
        let desc = t.pointer("/function/description").and_then(Value::as_str).unwrap_or("");
        let (category, sensitive) = match name {
            "readFile" | "writeFile" | "editFile" | "createFile" | "deleteFile" | "listDirectory"
            | "makeDirectory" | "moveFile" | "copyFile" => ("file", name == "deleteFile"),
            "localSearch" | "searchInFiles" => ("search", false),
            "runTerminalCommand" => ("terminal", true),
            "webFetch" | "webSearch" => ("web", false),
            _ => ("memory", false),
        };
        items.push(json!({
            "name": name,
            "desc": desc,
            "category": category,
            "pluginName": "",
            "sensitive": sensitive,
            "enabled": is_enabled(name),
            "locked": false,
            "compatTier": "rust-native",
            "optimized": false
        }));
    }
    for mt in mcp_tools {
        let name = mt.pointer("/function/name").and_then(Value::as_str).unwrap_or("");
        let desc = mt.pointer("/function/description").and_then(Value::as_str).unwrap_or("");
        if !name.is_empty() {
            items.push(json!({
                "name": name,
                "desc": desc,
                "category": "mcp",
                "pluginName": "MCP",
                "sensitive": true,
                "enabled": is_enabled(name),
                "locked": false,
                "compatTier": "mcp",
                "optimized": false
            }));
        }
    }
    (cats, items)
}

pub fn is_dangerous_command(cmd: &str) -> bool {
    let lower = cmd.to_ascii_lowercase();
    let patterns = [
        "rm -rf",
        "rm -fr",
        "del /s",
        "rd /s",
        "rmdir /s",
        "remove-item -recurse",
        "format ",
        "mkfs",
        "dd if=",
        "shutdown",
        "reboot",
        "reg delete",
        "chmod -r 777",
        "git reset --hard",
        "git push --force",
        "git push -f",
        "curl ",
        "wget ",
        "invoke-webrequest",
        "iwr ",
    ];
    patterns.iter().any(|p| lower.contains(p))
}

pub fn needs_approval(name: &str, args: &Value, policy: &str) -> bool {
    if policy == "full" || policy == "auto" {
        return false;
    }
    match name {
        "runTerminalCommand" => {
            let cmd = args.get("command").and_then(Value::as_str).unwrap_or("");
            policy == "strict" || is_dangerous_command(cmd)
        }
        "deleteFile" => true,
        _ if name.starts_with("mcp__") || name.starts_with("micro__") => true,
        _ => false,
    }
}

pub fn redact_secrets(text: &str) -> String {
    let patterns = [
        r"(?i)(sk-[a-z0-9_-]{16,})",
        r"(?i)(ghp_[a-z0-9]{20,})",
        r"(?i)(AIza[0-9A-Za-z_-]{30,})",
        r"-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----",
    ];
    let mut out = text.to_owned();
    for pat in patterns {
        if let Ok(re) = Regex::new(pat) {
            out = re.replace_all(&out, "[REDACTED]").into_owned();
        }
    }
    out
}

/// Ensures `target` resolves strictly inside `workspace` (matching Node `confinePath`).
pub fn confine_path(workspace: &Path, raw: &str, allow_outside: bool) -> Result<PathBuf, String> {
    let p = Path::new(raw);
    let candidate = if p.is_absolute() {
        p.to_path_buf()
    } else {
        workspace.join(p)
    };
    let norm_ws = normalize_existing(workspace)?;
    let norm_target = normalize_existing(&candidate)?;
    if allow_outside {
        return Ok(norm_target);
    }
    let ws_cmp = cmp_path_str(&norm_ws);
    let tg_cmp = cmp_path_str(&norm_target);
    if tg_cmp == ws_cmp
        || tg_cmp.starts_with(&format!("{ws_cmp}{}", std::path::MAIN_SEPARATOR))
    {
        Ok(norm_target)
    } else {
        Err(format!(
            "Path '{}' is outside the session workspace",
            raw
        ))
    }
}

fn cmp_path_str(p: &Path) -> String {
    let s = p.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        s.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        s
    }
}

fn normalize_existing(path: &Path) -> Result<PathBuf, String> {
    let mut existing = path.to_path_buf();
    let mut suffix = Vec::new();
    while !existing.exists() {
        let Some(name) = existing.file_name() else {
            break;
        };
        suffix.push(name.to_os_string());
        let Some(parent) = existing.parent() else {
            break;
        };
        if parent == existing {
            break;
        }
        existing = parent.to_path_buf();
    }
    let mut base = fs::canonicalize(&existing).unwrap_or(existing);
    #[cfg(windows)]
    {
        let s = base.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
            base = PathBuf::from(format!(r"\\{stripped}"));
        } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
            base = PathBuf::from(stripped);
        }
    }
    for part in suffix.into_iter().rev() {
        if part == ".." {
            base.pop();
        } else if part != "." {
            base.push(part);
        }
    }
    let mut clean = PathBuf::new();
    for c in base.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                clean.pop();
            }
            other => clean.push(other),
        }
    }
    Ok(clean)
}

pub fn tool_schemas(mode: &str) -> Vec<Value> {
    let mut list = vec![
        schema("readFile", "Read UTF-8 file contents with optional line range.", json!({
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "startLine": {"type": "integer"},
                "endLine": {"type": "integer"}
            },
            "required": ["path"]
        })),
        schema("writeFile", "Write or overwrite a file in the workspace.", json!({
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "content": {"type": "string"}
            },
            "required": ["path", "content"]
        })),
        schema("editFile", "Replace exact target text in a file.", json!({
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "oldText": {"type": "string"},
                "newText": {"type": "string"}
            },
            "required": ["path", "oldText", "newText"]
        })),
        schema("listDirectory", "List files and folders inside a directory.", json!({
            "type": "object",
            "properties": { "path": {"type": "string"} }
        })),
        schema("createFile", "Create a new file with content.", json!({
            "type": "object",
            "properties": { "path": {"type": "string"}, "content": {"type": "string"} },
            "required": ["path"]
        })),
        schema("deleteFile", "Delete a file or empty directory.", json!({
            "type": "object",
            "properties": { "path": {"type": "string"} },
            "required": ["path"]
        })),
        schema("makeDirectory", "Create a directory recursively.", json!({
            "type": "object",
            "properties": { "path": {"type": "string"} },
            "required": ["path"]
        })),
        schema("moveFile", "Move or rename a file.", json!({
            "type": "object",
            "properties": { "source": {"type": "string"}, "destination": {"type": "string"} },
            "required": ["source", "destination"]
        })),
        schema("copyFile", "Copy a file.", json!({
            "type": "object",
            "properties": { "source": {"type": "string"}, "destination": {"type": "string"} },
            "required": ["source", "destination"]
        })),
        schema("localSearch", "Find files by filename pattern.", json!({
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "pattern": {"type": "string"},
                "maxResults": {"type": "integer"}
            },
            "required": ["pattern"]
        })),
        schema("searchInFiles", "Search text/regex across files in workspace.", json!({
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "pattern": {"type": "string"},
                "regex": {"type": "boolean"},
                "maxResults": {"type": "integer"}
            },
            "required": ["pattern"]
        })),
        schema("runTerminalCommand", "Execute a shell command inside the workspace.", json!({
            "type": "object",
            "properties": {
                "command": {"type": "string"},
                "cwd": {"type": "string"},
                "timeoutMs": {"type": "integer"}
            },
            "required": ["command"]
        })),
        schema("webFetch", "Fetch a web page URL and extract clean text.", json!({
            "type": "object",
            "properties": { "url": {"type": "string"}, "maxChars": {"type": "integer"} },
            "required": ["url"]
        })),
        schema("webSearch", "Search the web for a query.", json!({
            "type": "object",
            "properties": { "query": {"type": "string"}, "limit": {"type": "integer"} },
            "required": ["query"]
        })),
        schema("todoList", "Read or update the shared todo list (monotonic integer IDs matching Node TodoService).", json!({
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["list", "add", "update", "toggle", "remove", "clearDone"]},
                "text": {"type": "string"},
                "id": {"type": ["integer", "string"]},
                "operations": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "action": {"type": "string"},
                            "text": {"type": "string"},
                            "id": {"type": ["integer", "string"]}
                        }
                    }
                }
            },
            "required": []
        })),
        schema("memory", "Search, add, or remove persistent user memories.", json!({
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["search", "list", "add", "delete"]},
                "query": {"type": "string"},
                "content": {"type": "string"},
                "category": {"type": "string"},
                "id": {"type": "string"}
            },
            "required": ["action"]
        })),
        schema("knowledge", "Search, list, add, or delete persistent knowledge base notes.", json!({
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["search", "list", "add", "delete"]},
                "query": {"type": "string"},
                "title": {"type": "string"},
                "content": {"type": "string"},
                "id": {"type": "string"}
            },
            "required": ["action"]
        })),
        schema("skills", "List available local skills.", json!({
            "type": "object",
            "properties": {}
        })),
        schema("toolSearch", "Search the complete CIBYP tool catalog (both native Rust tools and full Node-backend tools such as browser/Playwright, Office, CAD, PCB, image generation, email, OCR, Quant, Wallet, Voice, etc.). Discovered tools are activated so you can call them directly; calling a Node-only tool prompts the user to switch to the Node backend seamlessly.", json!({
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Keyword or tool name to search (e.g. 'image', 'browser', 'excel', 'cad', 'email', 'ocr')"},
                "category": {"type": "string", "description": "Optional category filter"},
                "limit": {"type": "integer", "description": "Max results (default 12, max 30)"}
            },
            "required": ["query"]
        })),
    ];
    if mode == "babe" {
        list.retain(|t| {
            matches!(
                t.pointer("/function/name").and_then(Value::as_str),
                Some("todoList" | "memory" | "knowledge" | "webFetch" | "webSearch" | "skills" | "toolSearch")
            )
        });
    }
    list
}

#[derive(Clone, Debug)]
pub struct NodeCatalogTool {
    pub name: String,
    pub desc: String,
    pub category: String,
    pub sensitive: bool,
    pub modes: Vec<String>,
    pub parameters: Value,
}

#[derive(Clone, Debug, Default)]
pub struct NodeToolCatalog {
    pub tools: Vec<NodeCatalogTool>,
}

impl NodeToolCatalog {
    pub fn load(repo_root: &Path) -> Self {
        let path = repo_root.join("src/shared/generated/node-tools-catalog.json");
        let Ok(raw) = fs::read_to_string(&path) else {
            return Self::default();
        };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            return Self::default();
        };
        let tools = val["tools"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| {
                let name = t.get("name").and_then(Value::as_str)?.to_owned();
                let desc = t.get("desc").and_then(Value::as_str).unwrap_or("").to_owned();
                let category = t.get("category").and_then(Value::as_str).unwrap_or("other").to_owned();
                let sensitive = t.get("sensitive").and_then(Value::as_bool).unwrap_or(false);
                let modes = t
                    .get("modes")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
                    .unwrap_or_else(|| vec!["chat".into(), "code".into()]);
                let parameters = t
                    .get("parameters")
                    .cloned()
                    .unwrap_or_else(|| json!({"type": "object", "properties": {}}));
                Some(NodeCatalogTool {
                    name,
                    desc,
                    category,
                    sensitive,
                    modes,
                    parameters,
                })
            })
            .collect();
        Self { tools }
    }

    pub fn get_schema(&self, name: &str) -> Option<Value> {
        let t = self.tools.iter().find(|t| t.name == name)?;
        Some(schema(
            &t.name,
            &format!("[Node Backend Tool] {}", t.desc),
            t.parameters.clone(),
        ))
    }

    pub fn search(&self, query: &str, category: &str, mode: &str, limit: usize) -> Vec<Value> {
        let q = query.trim().to_ascii_lowercase();
        let cat_q = category.trim().to_ascii_lowercase();
        let terms: Vec<&str> = q.split_whitespace().filter(|s| !s.is_empty()).collect();
        let mut hits: Vec<(i32, Value)> = Vec::new();
        for t in &self.tools {
            if !mode.is_empty() && !t.modes.iter().any(|m| m == mode) {
                continue;
            }
            if !cat_q.is_empty() && !t.category.to_ascii_lowercase().contains(&cat_q) {
                continue;
            }
            let hay_name = t.name.to_ascii_lowercase();
            let hay_desc = t.desc.to_ascii_lowercase();
            let hay_cat = t.category.to_ascii_lowercase();
            let score = if terms.is_empty() {
                1
            } else {
                let mut s = 0;
                for term in &terms {
                    if hay_name == *term {
                        s += 100;
                    } else if hay_name.contains(term) {
                        s += 40;
                    }
                    if hay_cat.contains(term) {
                        s += 15;
                    }
                    if hay_desc.contains(term) {
                        s += 10;
                    }
                }
                s
            };
            if score > 0 {
                let native = is_native_tool(&t.name);
                hits.push((
                    score,
                    json!({
                        "name": t.name,
                        "description": t.desc,
                        "category": t.category,
                        "requiresNodeBackend": !native,
                        "parameters": t.parameters
                    }),
                ));
            }
        }
        hits.sort_by_key(|a| std::cmp::Reverse(a.0));
        hits.into_iter().take(limit.clamp(1, 30)).map(|(_, v)| v).collect()
    }
}

fn schema(name: &str, description: &str, parameters: Value) -> Value {
    json!({
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": parameters
        }
    })
}

pub struct ToolContext<'a> {
    pub workspace: &'a Path,
    pub paths: &'a DataPaths,
    pub sandbox_mode: &'a str,
    pub proxy: &'a ProxyConfig,
}

pub async fn execute_native_tool(name: &str, args: &Value, ctx: &ToolContext<'_>) -> Value {
    logging::debug("tools", format!("exec tool={name}"));
    let allow_outside = ctx.sandbox_mode == "danger-full-access";
    if ctx.sandbox_mode == "read-only" && !is_read_only_tool(name, args) {
        return json!({"ok": false, "error": "Read-only session"});
    }
    match name {
        "readFile" => {
            let raw = args.get("path").or_else(|| args.get("filePath")).and_then(Value::as_str).unwrap_or("");
            let target = match confine_path(ctx.workspace, raw, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            match fs::read_to_string(&target) {
                Ok(text) => {
                    let lines: Vec<&str> = text.lines().collect();
                    let start = args.get("startLine").and_then(Value::as_u64).unwrap_or(1).max(1) as usize;
                    let end = args.get("endLine").and_then(Value::as_u64).map(|n| n as usize).unwrap_or(lines.len()).min(lines.len());
                    let slice = if start <= end && start <= lines.len() {
                        lines[start - 1..end].join("\n")
                    } else {
                        String::new()
                    };
                    json!({"ok": true, "path": target.to_string_lossy(), "content": slice, "totalLines": lines.len()})
                }
                Err(e) => json!({"ok": false, "error": e.to_string()}),
            }
        }
        "writeFile" | "createFile" => {
            let raw = args.get("path").or_else(|| args.get("filePath")).and_then(Value::as_str).unwrap_or("");
            let content = args.get("content").and_then(Value::as_str).unwrap_or("");
            let target = match confine_path(ctx.workspace, raw, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            if let Some(parent) = target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            match fs::write(&target, content) {
                Ok(_) => json!({"ok": true, "path": target.to_string_lossy(), "bytes": content.len()}),
                Err(e) => json!({"ok": false, "error": e.to_string()}),
            }
        }
        "editFile" | "str_replace_editor" => {
            let raw = args.get("path").or_else(|| args.get("filePath")).and_then(Value::as_str).unwrap_or("");
            let target = match confine_path(ctx.workspace, raw, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            if name == "str_replace_editor" && args.get("command").and_then(Value::as_str) == Some("view") {
                return match fs::read_to_string(&target) {
                    Ok(c) => json!({"ok": true, "content": c}),
                    Err(e) => json!({"ok": false, "error": e.to_string()}),
                };
            }
            let old = args.get("oldText").or_else(|| args.get("old_str")).and_then(Value::as_str).unwrap_or("");
            let new = args.get("newText").or_else(|| args.get("new_str")).and_then(Value::as_str).unwrap_or("");
            if old.is_empty() {
                return json!({"ok": false, "error": "oldText is required"});
            }
            let current = match fs::read_to_string(&target) {
                Ok(s) => s,
                Err(e) => return json!({"ok": false, "error": e.to_string()}),
            };
            if !current.contains(old) {
                return json!({"ok": false, "error": "Target text not found in file"});
            }
            let updated = current.replacen(old, new, 1);
            match fs::write(&target, &updated) {
                Ok(_) => json!({"ok": true, "path": target.to_string_lossy()}),
                Err(e) => json!({"ok": false, "error": e.to_string()}),
            }
        }
        "deleteFile" => {
            let raw = args.get("path").and_then(Value::as_str).unwrap_or("");
            let target = match confine_path(ctx.workspace, raw, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            let res = if target.is_dir() {
                fs::remove_dir(&target)
            } else {
                fs::remove_file(&target)
            };
            match res {
                Ok(_) => json!({"ok": true}),
                Err(e) => json!({"ok": false, "error": e.to_string()}),
            }
        }
        "makeDirectory" => {
            let raw = args.get("path").and_then(Value::as_str).unwrap_or("");
            let target = match confine_path(ctx.workspace, raw, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            match fs::create_dir_all(&target) {
                Ok(_) => json!({"ok": true, "path": target.to_string_lossy()}),
                Err(e) => json!({"ok": false, "error": e.to_string()}),
            }
        }
        "moveFile" | "copyFile" => {
            let src = args.get("source").and_then(Value::as_str).unwrap_or("");
            let dst = args.get("destination").and_then(Value::as_str).unwrap_or("");
            let s_path = match confine_path(ctx.workspace, src, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            let d_path = match confine_path(ctx.workspace, dst, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            if let Some(parent) = d_path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let res = if name == "moveFile" {
                fs::rename(&s_path, &d_path).map(|_| 0u64)
            } else {
                fs::copy(&s_path, &d_path)
            };
            match res {
                Ok(_) => json!({"ok": true}),
                Err(e) => json!({"ok": false, "error": e.to_string()}),
            }
        }
        "listDirectory" => {
            let raw = args.get("path").and_then(Value::as_str).unwrap_or(".");
            let target = match confine_path(ctx.workspace, raw, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            match fs::read_dir(&target) {
                Ok(rd) => {
                    let mut entries = Vec::new();
                    for entry in rd.flatten().take(500) {
                        let meta = entry.metadata().ok();
                        entries.push(json!({
                            "name": entry.file_name().to_string_lossy(),
                            "isDirectory": meta.as_ref().is_some_and(|m| m.is_dir()),
                            "size": meta.as_ref().map(|m| m.len()).unwrap_or(0),
                        }));
                    }
                    json!({"ok": true, "path": target.to_string_lossy(), "entries": entries})
                }
                Err(e) => json!({"ok": false, "error": e.to_string()}),
            }
        }
        "localSearch" => {
            let raw = args.get("path").and_then(Value::as_str).unwrap_or(".");
            let pattern = args.get("pattern").and_then(Value::as_str).unwrap_or("");
            let max_results = args.get("maxResults").and_then(Value::as_u64).unwrap_or(100).min(500) as usize;
            let target = match confine_path(ctx.workspace, raw, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            let pat_lower = pattern.to_ascii_lowercase();
            let mut results = Vec::new();
            for entry in WalkDir::new(&target)
                .max_depth(12)
                .into_iter()
                .filter_entry(|e| !is_ignored_dir(e.file_name().to_string_lossy().as_ref()))
                .flatten()
            {
                let name = entry.file_name().to_string_lossy();
                if pat_lower.is_empty() || name.to_ascii_lowercase().contains(&pat_lower) {
                    results.push(json!({
                        "path": entry.path().to_string_lossy(),
                        "name": name,
                        "isDirectory": entry.file_type().is_dir()
                    }));
                    if results.len() >= max_results {
                        break;
                    }
                }
            }
            json!({"ok": true, "results": results, "total": results.len()})
        }
        "searchInFiles" => {
            let raw = args.get("path").and_then(Value::as_str).unwrap_or(".");
            let pattern = args.get("pattern").and_then(Value::as_str).unwrap_or("");
            let use_regex = args.get("regex").and_then(Value::as_bool).unwrap_or(false);
            let max_results = args.get("maxResults").and_then(Value::as_u64).unwrap_or(100).min(500) as usize;
            if pattern.is_empty() {
                return json!({"ok": false, "error": "pattern is required"});
            }
            let target = match confine_path(ctx.workspace, raw, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            let re = if use_regex {
                match Regex::new(pattern) {
                    Ok(r) => Some(r),
                    Err(e) => return json!({"ok": false, "error": e.to_string()}),
                }
            } else {
                None
            };
            let pat_lower = pattern.to_ascii_lowercase();
            let mut matches = Vec::new();
            for entry in WalkDir::new(&target)
                .max_depth(12)
                .into_iter()
                .filter_entry(|e| !is_ignored_dir(e.file_name().to_string_lossy().as_ref()))
                .flatten()
            {
                if !entry.file_type().is_file() {
                    continue;
                }
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                if meta.len() > 2 * 1024 * 1024 {
                    continue;
                }
                let Ok(text) = fs::read_to_string(entry.path()) else {
                    continue;
                };
                for (idx, line) in text.lines().enumerate() {
                    let hit = match &re {
                        Some(r) => r.is_match(line),
                        None => line.to_ascii_lowercase().contains(&pat_lower),
                    };
                    if hit {
                        matches.push(json!({
                            "file": entry.path().to_string_lossy(),
                            "line": idx + 1,
                            "text": line.chars().take(300).collect::<String>()
                        }));
                        if matches.len() >= max_results {
                            break;
                        }
                    }
                }
                if matches.len() >= max_results {
                    break;
                }
            }
            json!({"ok": true, "matches": matches, "total": matches.len()})
        }
        "runTerminalCommand" => {
            let cmd = args.get("command").and_then(Value::as_str).unwrap_or("");
            if cmd.trim().is_empty() {
                return json!({"ok": false, "error": "command is required"});
            }
            let cwd_raw = args.get("cwd").and_then(Value::as_str).unwrap_or(".");
            let cwd = match confine_path(ctx.workspace, cwd_raw, allow_outside) {
                Ok(p) => p,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            let timeout_ms = args.get("timeoutMs").and_then(Value::as_u64).unwrap_or(30_000).clamp(1_000, 120_000);
            let mut proc_cmd = if cfg!(windows) {
                let mut c = tokio::process::Command::new("cmd.exe");
                c.args(["/C", cmd]);
                #[cfg(windows)]
                {
                    c.creation_flags(0x08000000); // CREATE_NO_WINDOW: run completely in background
                }
                c
            } else {
                let mut c = tokio::process::Command::new("sh");
                c.args(["-lc", cmd]);
                c
            };
            proc_cmd
                .current_dir(&cwd)
                .stdin(std::process::Stdio::null())
                .kill_on_drop(true);
            for (k, v) in ctx.proxy.env_overrides() {
                proc_cmd.env(k, v);
            }
            match tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), proc_cmd.output()).await {
                Ok(Ok(out)) => {
                    let stdout = redact_secrets(&String::from_utf8_lossy(&out.stdout));
                    let stderr = redact_secrets(&String::from_utf8_lossy(&out.stderr));
                    json!({
                        "ok": out.status.success(),
                        "exitCode": out.status.code().unwrap_or(-1),
                        "stdout": stdout.chars().take(16000).collect::<String>(),
                        "stderr": stderr.chars().take(8000).collect::<String>(),
                    })
                }
                Ok(Err(e)) => json!({"ok": false, "error": e.to_string()}),
                Err(_) => json!({"ok": false, "error": "Command timed out"}),
            }
        }
        "webFetch" => {
            let url_str = args.get("url").and_then(Value::as_str).unwrap_or("");
            let max_chars = args.get("maxChars").and_then(Value::as_u64).unwrap_or(12000).min(50000) as usize;
            let Ok(parsed) = url::Url::parse(url_str) else {
                return json!({"ok": false, "error": "Invalid URL"});
            };
            if !matches!(parsed.scheme(), "http" | "https") {
                return json!({"ok": false, "error": "Only http/https URLs are supported"});
            }
            let client = match build_http_client_with_proxy(20_000, ctx.proxy) {
                Ok(c) => c,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            match client.get(url_str).send().await {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    let body = resp.text().await.unwrap_or_default();
                    let clean = strip_html_to_text(&body);
                    json!({
                        "ok": (200..400).contains(&status),
                        "status": status,
                        "url": url_str,
                        "content": clean.chars().take(max_chars).collect::<String>()
                    })
                }
                Err(e) => json!({"ok": false, "error": e.to_string()}),
            }
        }
        "webSearch" => {
            let query = args.get("query").and_then(Value::as_str).unwrap_or("").trim();
            if query.is_empty() {
                return json!({"ok": false, "error": "query is required"});
            }
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(5).clamp(1, 10) as usize;
            let client = match build_http_client_with_proxy(15_000, ctx.proxy) {
                Ok(c) => c,
                Err(e) => return json!({"ok": false, "error": e}),
            };
            let url = format!(
                "https://html.duckduckgo.com/html/?q={}",
                url::form_urlencoded::byte_serialize(query.as_bytes()).collect::<String>()
            );
            match client.get(&url).send().await {
                Ok(resp) => {
                    let html = resp.text().await.unwrap_or_default();
                    let results = parse_ddg_results(&html, limit);
                    json!({"ok": true, "query": query, "results": results})
                }
                Err(e) => json!({"ok": false, "error": e.to_string()}),
            }
        }
        "todoList" => match mutate_todos(ctx.paths, args) {
            Ok(v) => v,
            Err(e) => json!({"ok": false, "error": e}),
        },
        "memory" => {
            let action = args.get("action").and_then(Value::as_str).unwrap_or("list");
            match action {
                "list" | "search" => {
                    let q = args.get("query").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
                    let items: Vec<Value> = load_memories(ctx.paths)
                        .into_iter()
                        .filter(|m| {
                            q.is_empty()
                                || m.get("content")
                                    .and_then(Value::as_str)
                                    .is_some_and(|c| c.to_ascii_lowercase().contains(&q))
                        })
                        .collect();
                    json!({"ok": true, "memories": items})
                }
                "add" => {
                    let content = args.get("content").and_then(Value::as_str).unwrap_or("").trim();
                    let cat = args.get("category").and_then(Value::as_str).unwrap_or("general");
                    if content.is_empty() {
                        return json!({"ok": false, "error": "content is required"});
                    }
                    match add_memory(ctx.paths, content, cat) {
                        Ok(entry) => json!({"ok": true, "memory": entry}),
                        Err(e) => json!({"ok": false, "error": e}),
                    }
                }
                "delete" => {
                    let id = args.get("id").and_then(Value::as_str).unwrap_or("");
                    let mut items = load_memories(ctx.paths);
                    items.retain(|m| m.get("id").and_then(Value::as_str) != Some(id));
                    let _ = save_memories(ctx.paths, &items);
                    json!({"ok": true})
                }
                _ => json!({"ok": false, "error": "Unknown memory action"}),
            }
        }
        "knowledge" => {
            let action = args.get("action").and_then(Value::as_str).unwrap_or("list");
            match action {
                "list" | "search" => {
                    let q = args.get("query").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
                    let items: Vec<Value> = load_knowledge(ctx.paths)
                        .into_iter()
                        .filter(|k| {
                            q.is_empty()
                                || k.get("title").and_then(Value::as_str).is_some_and(|s| s.to_ascii_lowercase().contains(&q))
                                || k.get("content").and_then(Value::as_str).is_some_and(|s| s.to_ascii_lowercase().contains(&q))
                        })
                        .collect();
                    json!({"ok": true, "items": items})
                }
                "add" => {
                    let title = args.get("title").and_then(Value::as_str).unwrap_or("Note");
                    let content = args.get("content").and_then(Value::as_str).unwrap_or("");
                    match add_knowledge(ctx.paths, title, content) {
                        Ok(entry) => json!({"ok": true, "item": entry}),
                        Err(e) => json!({"ok": false, "error": e}),
                    }
                }
                "delete" => {
                    let id = args.get("id").and_then(Value::as_str).unwrap_or("");
                    json!({"ok": delete_knowledge(ctx.paths, id).unwrap_or(false)})
                }
                _ => json!({"ok": false, "error": "Unknown knowledge action"}),
            }
        }
        "skills" => json!({"ok": true, "skills": load_skills(ctx.paths)}),
        _ => cibyp_protocol::capabilities::capability_unavailable_error(name),
    }
}

fn is_ignored_dir(name: &str) -> bool {
    matches!(
        name,
        "node_modules" | ".git" | "target" | "dist" | ".next" | "__pycache__" | ".venv"
    )
}

fn strip_html_to_text(html: &str) -> String {
    let mut s = html.to_owned();
    for pat in [r"(?is)<script[^>]*>.*?</script>", r"(?is)<style[^>]*>.*?</style>", r"(?is)<[^>]+>"] {
        if let Ok(re) = Regex::new(pat) {
            s = re.replace_all(&s, " ").into_owned();
        }
    }
    if let Ok(re) = Regex::new(r"\s+") {
        s = re.replace_all(&s, " ").into_owned();
    }
    s.trim().to_owned()
}

fn parse_ddg_results(html: &str, limit: usize) -> Vec<Value> {
    let mut out = Vec::new();
    let Ok(re) = Regex::new(r#"(?is)<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>"#) else {
        return out;
    };
    for cap in re.captures_iter(html).take(limit) {
        let href = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let title = strip_html_to_text(cap.get(2).map(|m| m.as_str()).unwrap_or(""));
        out.push(json!({"title": title, "url": href}));
    }
    out
}
