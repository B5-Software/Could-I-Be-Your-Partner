// SPDX-License-Identifier: GPL-3.0-or-later
//! Structured rotating file + stderr logging system for the pure-Rust CIBYP backend.
//! Shares `<userData>/logs/` and `[LEVEL]` format with `src/main/app-log.js` so both
//! Node and Rust logs appear seamlessly in GUI V3's Logs viewer.
use chrono::Local;
use regex::Regex;
use serde_json::{Value, json};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum LogLevel {
    Debug = 10,
    Info = 20,
    Warn = 30,
    Error = 40,
}

impl LogLevel {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "debug" | "trace" => Self::Debug,
            "warn" | "warning" => Self::Warn,
            "error" | "fatal" => Self::Error,
            _ => Self::Info,
        }
    }

    pub fn as_upper(self) -> &'static str {
        match self {
            Self::Debug => "DEBUG",
            Self::Info => "INFO",
            Self::Warn => "WARN",
            Self::Error => "ERROR",
        }
    }

    pub fn as_lower(self) -> &'static str {
        match self {
            Self::Debug => "debug",
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

#[derive(Clone, Debug)]
pub struct LoggingConfig {
    pub enabled: bool,
    pub level: LogLevel,
    pub dir: String,
    pub max_file_size_mb: u64,
    pub max_total_size_mb: u64,
    pub max_files: usize,
    pub auto_overwrite: bool,
    pub capture_renderer: bool,
}

impl Default for LoggingConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            level: LogLevel::Info,
            dir: String::new(),
            max_file_size_mb: 10,
            max_total_size_mb: 100,
            max_files: 20,
            auto_overwrite: true,
            capture_renderer: true,
        }
    }
}

impl LoggingConfig {
    pub fn from_settings(settings: &Value) -> Self {
        let src = settings.get("logging").unwrap_or(&Value::Null);
        let env_lvl = std::env::var("CIBYP_LOG_LEVEL").ok();
        let level_raw = env_lvl
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| src.get("level").and_then(Value::as_str))
            .unwrap_or("info");
        Self {
            enabled: src.get("enabled").and_then(Value::as_bool).unwrap_or(true),
            level: LogLevel::parse(level_raw),
            dir: src
                .get("dir")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_owned())
                .unwrap_or_default(),
            max_file_size_mb: src
                .get("maxFileSizeMB")
                .and_then(Value::as_u64)
                .unwrap_or(10)
                .clamp(1, 200),
            max_total_size_mb: src
                .get("maxTotalSizeMB")
                .and_then(Value::as_u64)
                .unwrap_or(100)
                .clamp(10, 2048),
            max_files: src
                .get("maxFiles")
                .and_then(Value::as_u64)
                .unwrap_or(20)
                .clamp(1, 200) as usize,
            auto_overwrite: src
                .get("autoOverwrite")
                .and_then(Value::as_bool)
                .unwrap_or(true),
            capture_renderer: src
                .get("captureRenderer")
                .and_then(Value::as_bool)
                .unwrap_or(true),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "enabled": self.enabled,
            "level": self.level.as_lower(),
            "dir": self.dir,
            "maxFileSizeMB": self.max_file_size_mb,
            "maxTotalSizeMB": self.max_total_size_mb,
            "maxFiles": self.max_files,
            "autoOverwrite": self.auto_overwrite,
            "captureRenderer": self.capture_renderer
        })
    }
}

struct Redactors {
    bearer: Regex,
    sk: Regex,
    query: Regex,
    json_kv: Regex,
}

fn redactors() -> &'static Redactors {
    static R: OnceLock<Redactors> = OnceLock::new();
    R.get_or_init(|| Redactors {
        bearer: Regex::new(r"(?i)\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}").unwrap(),
        sk: Regex::new(r"\b(sk-[A-Za-z0-9_-]{12,})\b").unwrap(),
        query: Regex::new(
            r#"(?i)((?:^|[?&\s,;])(?:api[_-]?key|token|access_token|key|password|passphrase|secret)=)[^&\s"']+"#,
        )
        .unwrap(),
        json_kv: Regex::new(
            r#"(?i)("(?:api[_-]?key|apiKey|password|passphrase|secret|privateKey|mnemonic|accessToken|refreshToken)"\s*:\s*")[^"]+(")"#,
        )
        .unwrap(),
    })
}

pub fn redact(input: &str) -> String {
    let r = redactors();
    let s1 = r.bearer.replace_all(input, "${1}***");
    let s2 = r.sk.replace_all(&s1, "sk-***");
    let s3 = r.query.replace_all(&s2, "${1}***");
    r.json_kv.replace_all(&s3, "${1}***${2}").into_owned()
}

struct LogFileInfo {
    name: String,
    path: PathBuf,
    size: u64,
    mtime_ms: u64,
    active: bool,
    kind: &'static str,
}

struct LogManager {
    default_dir: PathBuf,
    effective_dir: PathBuf,
    active_file: PathBuf,
    current_bytes: u64,
    paused_by_limit: bool,
    config: LoggingConfig,
    writer: Option<File>,
    stderr_all: bool,
}

impl LogManager {
    fn new(user_data: &Path, settings: &Value) -> Self {
        let default_dir = user_data.join("logs");
        let config = LoggingConfig::from_settings(settings);
        let effective_dir = if !config.dir.is_empty() {
            PathBuf::from(&config.dir)
        } else {
            default_dir.clone()
        };
        let mut mgr = Self {
            default_dir,
            effective_dir,
            active_file: PathBuf::new(),
            current_bytes: 0,
            paused_by_limit: false,
            config,
            writer: None,
            stderr_all: std::env::var("CIBYP_LOG_STDERR").ok().as_deref() == Some("1"),
        };
        mgr.open_new_file();
        mgr.enforce_retention();
        mgr
    }

    fn open_new_file(&mut self) {
        self.writer = None;
        if !self.config.enabled {
            return;
        }
        let _ = fs::create_dir_all(&self.effective_dir);
        let stamp = Local::now().format("%Y%m%d-%H%M%S-%3f");
        let path = self
            .effective_dir
            .join(format!("rust-backend-{stamp}.log"));
        if let Ok(file) = OpenOptions::new().create(true).append(true).open(&path) {
            self.current_bytes = file.metadata().map(|m| m.len()).unwrap_or(0);
            self.active_file = path;
            self.writer = Some(file);
        }
    }

    fn list_files(&self) -> Vec<LogFileInfo> {
        let mut out = Vec::new();
        let Ok(entries) = fs::read_dir(&self.effective_dir) else {
            return out;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if !name.ends_with(".log") {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let kind = if name.starts_with("rust-backend-") {
                "rust"
            } else if name.starts_with("main-") {
                "main"
            } else if name.starts_with("tui-") {
                "tui"
            } else if name == "backend.log" {
                "backend"
            } else {
                "other"
            };
            out.push(LogFileInfo {
                name: name.to_owned(),
                active: path == self.active_file,
                path,
                size: meta.len(),
                mtime_ms,
                kind,
            });
        }
        out.sort_by_key(|a| std::cmp::Reverse(a.mtime_ms));
        out
    }

    fn enforce_retention(&mut self) {
        let max_total_bytes = self.config.max_total_size_mb * 1024 * 1024;
        let files = self.list_files();
        let mut total_bytes: u64 = files.iter().map(|f| f.size).sum();
        if !self.config.auto_overwrite {
            self.paused_by_limit = total_bytes >= max_total_bytes;
            return;
        }
        self.paused_by_limit = false;
        let rust_files: Vec<&LogFileInfo> = files.iter().filter(|f| f.kind == "rust").collect();
        if rust_files.len() > self.config.max_files {
            for item in rust_files.iter().skip(self.config.max_files) {
                if item.active {
                    continue;
                }
                if fs::remove_file(&item.path).is_ok() {
                    total_bytes = total_bytes.saturating_sub(item.size);
                }
            }
        }
        if total_bytes > max_total_bytes {
            let mut oldest: Vec<&LogFileInfo> = files.iter().filter(|f| !f.active).collect();
            oldest.sort_by_key(|f| f.mtime_ms);
            for item in oldest {
                if total_bytes <= max_total_bytes {
                    break;
                }
                if fs::remove_file(&item.path).is_ok() {
                    total_bytes = total_bytes.saturating_sub(item.size);
                }
            }
        }
    }

    fn reconfigure(&mut self, settings: &Value) {
        let next = LoggingConfig::from_settings(settings);
        let next_dir = if !next.dir.is_empty() {
            PathBuf::from(&next.dir)
        } else {
            self.default_dir.clone()
        };
        let dir_changed = next_dir != self.effective_dir;
        let enabled_changed = next.enabled != self.config.enabled;
        self.config = next;
        if dir_changed || enabled_changed {
            self.effective_dir = next_dir;
            if self.config.enabled {
                self.open_new_file();
            } else {
                self.writer = None;
            }
        }
        self.enforce_retention();
    }

    fn write_entry(&mut self, level: LogLevel, target: &str, msg: &str) {
        if level < self.config.level {
            return;
        }
        let clean = redact(msg).replace(['\r', '\n'], " ");
        let ts = Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        let line = format!("[{ts}] [{}] [{target}] {clean}\n", level.as_upper());
        if self.stderr_all || level >= LogLevel::Warn {
            eprint!("{line}");
        }
        if !self.config.enabled || self.paused_by_limit {
            return;
        }
        let max_file_bytes = self.config.max_file_size_mb * 1024 * 1024;
        if self.writer.is_none() || self.current_bytes >= max_file_bytes {
            self.open_new_file();
            self.enforce_retention();
        }
        if let Some(ref mut w) = self.writer
            && w.write_all(line.as_bytes()).is_ok()
        {
            let _ = w.flush();
            self.current_bytes = self.current_bytes.saturating_add(line.len() as u64);
        }
    }

    fn status(&self) -> Value {
        let files = self.list_files();
        let total_bytes: u64 = files.iter().map(|f| f.size).sum();
        let file_rows: Vec<Value> = files
            .iter()
            .map(|f| {
                json!({
                    "name": f.name,
                    "path": f.path,
                    "size": f.size,
                    "mtimeMs": f.mtime_ms,
                    "active": f.active,
                    "kind": f.kind
                })
            })
            .collect();
        json!({
            "ok": true,
            "enabled": self.config.enabled,
            "level": self.config.level.as_lower(),
            "effectiveDir": self.effective_dir,
            "defaultDir": self.default_dir,
            "activeFile": self.active_file.file_name().and_then(|s| s.to_str()).unwrap_or(""),
            "totalBytes": total_bytes,
            "fileCount": file_rows.len(),
            "pausedByLimit": self.paused_by_limit,
            "config": self.config.to_json(),
            "files": file_rows
        })
    }

    fn tail(&self, file_name: Option<&str>, level_filter: &str, search: &str, limit: usize) -> Value {
        let files = self.list_files();
        let selected = if let Some(req) = file_name.map(str::trim).filter(|s| !s.is_empty()) {
            files.iter().find(|f| f.name == req)
        } else {
            files
                .iter()
                .find(|f| f.active)
                .or_else(|| files.first())
        };
        let Some(target) = selected else {
            return json!({"ok": true, "file": "", "lines": []});
        };
        let raw = match fs::read(&target.path) {
            Ok(bytes) => {
                // Read at most the tail 512 KiB to stay fast on huge logs.
                let slice = if bytes.len() > 512 * 1024 {
                    &bytes[bytes.len() - 512 * 1024..]
                } else {
                    &bytes[..]
                };
                String::from_utf8_lossy(slice).into_owned()
            }
            Err(_) => String::new(),
        };
        let want_level = level_filter.trim().to_ascii_lowercase();
        let q = search.trim().to_ascii_lowercase();
        let max_n = limit.clamp(10, 500);
        let mut matched: Vec<Value> = Vec::new();
        for line in raw.lines() {
            let trimmed = line.trim_end();
            if trimmed.is_empty() {
                continue;
            }
            let detected = detect_line_level(trimmed);
            if !want_level.is_empty() && want_level != "all" && detected != want_level {
                continue;
            }
            if !q.is_empty() && !trimmed.to_ascii_lowercase().contains(&q) {
                continue;
            }
            matched.push(json!({
                "level": detected,
                "text": trimmed.chars().take(320).collect::<String>()
            }));
        }
        if matched.len() > max_n {
            let skip = matched.len() - max_n;
            matched.drain(0..skip);
        }
        json!({
            "ok": true,
            "file": target.name,
            "lines": matched
        })
    }

    fn clear(&mut self) -> Value {
        let files = self.list_files();
        let mut removed = 0usize;
        let mut freed = 0u64;
        for f in files {
            if f.active {
                self.writer = None;
                if let Ok(file) = OpenOptions::new()
                    .write(true)
                    .truncate(true)
                    .open(&f.path)
                {
                    freed = freed.saturating_add(f.size);
                    self.current_bytes = 0;
                    self.writer = Some(file);
                }
            } else if fs::remove_file(&f.path).is_ok() {
                removed += 1;
                freed = freed.saturating_add(f.size);
            }
        }
        self.paused_by_limit = false;
        json!({"ok": true, "removedFiles": removed, "freedBytes": freed})
    }
}

fn detect_line_level(line: &str) -> &'static str {
    let upper = line.to_ascii_uppercase();
    if upper.contains("[ERROR]") || upper.contains(" ERROR ") {
        "error"
    } else if upper.contains("[WARN]") || upper.contains("[WARNING]") || upper.contains(" WARN ") {
        "warn"
    } else if upper.contains("[DEBUG]") || upper.contains("[TRACE]") {
        "debug"
    } else {
        "info"
    }
}

static GLOBAL: OnceLock<Mutex<LogManager>> = OnceLock::new();

pub fn init(user_data: &Path, settings: &Value) {
    if let Some(lock) = GLOBAL.get() {
        if let Ok(mut mgr) = lock.lock() {
            mgr.reconfigure(settings);
        }
        return;
    }
    let mgr = LogManager::new(user_data, settings);
    let _ = GLOBAL.set(Mutex::new(mgr));
}

pub fn reconfigure(settings: &Value) {
    if let Some(lock) = GLOBAL.get()
        && let Ok(mut mgr) = lock.lock()
    {
        mgr.reconfigure(settings);
    }
}

pub fn log(level: LogLevel, target: &str, msg: &str) {
    if let Some(lock) = GLOBAL.get()
        && let Ok(mut mgr) = lock.lock()
    {
        mgr.write_entry(level, target, msg);
    } else if level >= LogLevel::Warn {
        let ts = Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        eprintln!("[{ts}] [{}] [{target}] {}", level.as_upper(), redact(msg));
    }
}

pub fn debug(target: &str, msg: impl AsRef<str>) {
    log(LogLevel::Debug, target, msg.as_ref());
}

pub fn info(target: &str, msg: impl AsRef<str>) {
    log(LogLevel::Info, target, msg.as_ref());
}

pub fn warn(target: &str, msg: impl AsRef<str>) {
    log(LogLevel::Warn, target, msg.as_ref());
}

pub fn error(target: &str, msg: impl AsRef<str>) {
    log(LogLevel::Error, target, msg.as_ref());
}

pub fn status() -> Value {
    if let Some(lock) = GLOBAL.get()
        && let Ok(mgr) = lock.lock()
    {
        return mgr.status();
    }
    json!({"ok": true, "enabled": false, "level": "info", "effectiveDir": "", "totalBytes": 0, "fileCount": 0, "files": []})
}

pub fn tail(file: Option<&str>, level: &str, search: &str, lines: usize) -> Value {
    if let Some(lock) = GLOBAL.get()
        && let Ok(mgr) = lock.lock()
    {
        return mgr.tail(file, level, search, lines);
    }
    json!({"ok": true, "file": "", "lines": []})
}

pub fn clear() -> Value {
    if let Some(lock) = GLOBAL.get()
        && let Ok(mut mgr) = lock.lock()
    {
        return mgr.clear();
    }
    json!({"ok": true, "removedFiles": 0, "freedBytes": 0})
}

pub fn effective_dir() -> Option<PathBuf> {
    GLOBAL
        .get()
        .and_then(|l| l.lock().ok())
        .map(|m| m.effective_dir.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_and_keys_in_logs() {
        let raw = r#"Authorization: Bearer secret_token_1234567890 api_key=mykey123456789 "apiKey":"sk-abcdef1234567890" sk-1234567890abcdef"#;
        let out = redact(raw);
        assert!(!out.contains("secret_token_1234567890"));
        assert!(!out.contains("mykey123456789"));
        assert!(!out.contains("sk-abcdef1234567890"));
        assert!(!out.contains("sk-1234567890abcdef"));
        assert!(out.contains("Bearer ***"));
    }

    #[test]
    fn writes_filters_and_clears_log_files() {
        let dir = std::env::temp_dir().join(format!("cibyp-log-test-{}", uuid::Uuid::new_v4()));
        let mut mgr = LogManager::new(&dir, &json!({"logging": {"level": "debug"}}));
        mgr.write_entry(LogLevel::Debug, "llm", "stream chunk parsed");
        mgr.write_entry(LogLevel::Info, "rpc", "createSession ok");
        mgr.write_entry(LogLevel::Error, "llm", "Bearer supersecret123456 failed");

        let st = mgr.status();
        assert_eq!(st["ok"], true);
        assert_eq!(st["fileCount"], 1);

        let all = mgr.tail(None, "all", "", 50);
        assert_eq!(all["lines"].as_array().unwrap().len(), 3);

        let errs = mgr.tail(None, "error", "failed", 50);
        assert_eq!(errs["lines"].as_array().unwrap().len(), 1);
        let err_txt = errs["lines"][0]["text"].as_str().unwrap();
        assert!(!err_txt.contains("supersecret123456"));
        assert!(err_txt.contains("Bearer ***"));

        let cleared = mgr.clear();
        assert_eq!(cleared["ok"], true);
        assert!(mgr.tail(None, "all", "", 50)["lines"].as_array().unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
