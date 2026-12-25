// SPDX-License-Identifier: GPL-3.0-or-later
//! Native avatar profile & frame asset loader/saver for GUI V3 on the Rust backend.
use base64::Engine as _;
use cibyp_protocol::disk::read_json_or;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

const ROLES: &[(&str, &str)] = &[("ai", "aiPersona"), ("user", "userProfile"), ("babe", "babe")];

fn decode_avatar_b64(raw: &str, user_data: &Path) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(idx) = trimmed.find(";base64,") {
        let b64 = &trimmed[idx + 8..];
        if !b64.is_empty() && b64.len() <= 32 * 1024 * 1024 {
            return Some(b64.to_owned());
        }
        return None;
    }
    let path = if Path::new(trimmed).is_absolute() {
        Path::new(trimmed).to_path_buf()
    } else {
        user_data.join("avatars").join(trimmed)
    };
    let bytes = fs::read(&path).ok()?;
    if bytes.is_empty() || bytes.len() > 24 * 1024 * 1024 {
        return None;
    }
    Some(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

fn load_builtin_frame(repo_root: &Path, id: &str) -> Option<Value> {
    if id.is_empty() || id.contains("..") || id.contains(['/', '\\']) {
        return None;
    }
    let frames_json = read_json_or(&repo_root.join("src/shared/avatar-frames.json"), json!({}));
    let meta = frames_json.get(id);
    let png_path = repo_root
        .join("src/renderer/assets/avatar-frames")
        .join(format!("{id}.png"));
    let bytes = fs::read(&png_path).ok()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(json!({
        "id": id,
        "group": if meta.is_some() { "curated" } else { "legacy" },
        "name": meta.and_then(|m| m.get("name")).and_then(Value::as_str).unwrap_or(id),
        "png": b64
    }))
}

pub fn avatar_data_frame(settings: &Value, user_data: &Path, repo_root: &Path) -> Value {
    let mut profiles = serde_json::Map::new();
    for &(role, key) in ROLES {
        let raw_av = settings
            .get(key)
            .and_then(|s| s.get("avatar"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let frame_id = settings
            .get(key)
            .and_then(|s| s.get("avatarFrame"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let photo = match decode_avatar_b64(raw_av, user_data) {
            Some(png) => json!({"png": png}),
            None => json!({}),
        };
        let frame = if !frame_id.is_empty() {
            load_builtin_frame(repo_root, frame_id).unwrap_or_else(|| json!({"id": frame_id}))
        } else {
            json!({})
        };
        profiles.insert(role.to_owned(), json!({"photo": photo, "frame": frame}));
    }
    json!({"type": "avatar_data", "profiles": Value::Object(profiles)})
}

pub fn avatar_library_frame(repo_root: &Path) -> Value {
    let frames_json = read_json_or(&repo_root.join("src/shared/avatar-frames.json"), json!({}));
    let mut assets = Vec::new();
    if let Some(map) = frames_json.as_object() {
        for id in map.keys() {
            if let Some(asset) = load_builtin_frame(repo_root, id) {
                assets.push(asset);
            }
        }
    }
    json!({
        "type": "avatar_library",
        "assets": assets,
        "replace": true,
        "local": true,
        "presets": []
    })
}

pub fn build_avatar_patch(msg: &Value) -> Result<Value, String> {
    let role = msg.get("role").and_then(Value::as_str).unwrap_or("");
    let key = ROLES
        .iter()
        .find(|&&(r, _)| r == role)
        .map(|&(_, k)| k)
        .ok_or_else(|| format!("Invalid avatar role: {role}"))?;
    let action = msg.get("action").and_then(Value::as_str).unwrap_or("");
    match action {
        "clear" => Ok(json!({ (key): { "avatar": "" } })),
        "frame" => {
            let id = msg.get("id").and_then(Value::as_str).unwrap_or("");
            Ok(json!({ (key): { "avatarFrame": id } }))
        }
        "pick" => {
            let file = msg.get("path").and_then(Value::as_str).unwrap_or("");
            let p = Path::new(file);
            if !p.is_absolute() || !p.is_file() {
                return Err("Invalid avatar image path".into());
            }
            let bytes = fs::read(p).map_err(|e| e.to_string())?;
            if bytes.len() > 24 * 1024 * 1024 {
                return Err("Avatar image exceeds 24 MiB limit".into());
            }
            let mime = match p
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("png")
                .to_ascii_lowercase()
                .as_str()
            {
                "jpg" | "jpeg" => "image/jpeg",
                "webp" => "image/webp",
                "gif" => "image/gif",
                _ => "image/png",
            };
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            Ok(json!({ (key): { "avatar": format!("data:{mime};base64,{b64}") } }))
        }
        "discard" => Ok(json!({})),
        _ => Err(format!("Unsupported avatar action: {action}")),
    }
}
