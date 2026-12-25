// SPDX-License-Identifier: GPL-3.0-or-later
//! Complete Avatar & Avatar Frame subsystem for the Rust backend, matching
//! `src/gui-v3/avatars.cjs` and `src/main/services/avatar-presets.js`:
//! - Curated PNG frames (`src/shared/avatar-frames.json`) resized to 128x128 PNG with `x`/`y`/`size`
//! - Legacy SVG frames (`src/renderer/assets/avatar-frames/frame-*.svg`) rasterized via `resvg` to 128x128 PNG
//! - Saved custom presets (`<userData>/data/avatar-presets/preset-<uuid>.{png,json}`)
//! - User/AI/Babe profile photos resized to 160x160 PNG (512x512 on `pick`) so every bitmap stays
//!   far below GUI V3's 256 KiB base64 deserialization cap.
use base64::Engine as _;
use cibyp_protocol::disk::read_json_or;
use image::ImageFormat;
use image::imageops::FilterType;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const ROLES: &[(&str, &str)] = &[("ai", "aiPersona"), ("user", "userProfile"), ("babe", "babe")];

static BUILTIN_FRAME_CACHE: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();

fn frame_cache() -> &'static Mutex<HashMap<String, Value>> {
    BUILTIN_FRAME_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn presets_dir(user_data: &Path) -> PathBuf {
    user_data.join("data").join("avatar-presets")
}

fn is_valid_preset_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("preset-") else {
        return false;
    };
    rest.len() == 36
        && rest
            .chars()
            .all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn is_valid_legacy_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("frame-") else {
        return false;
    };
    !rest.is_empty() && rest.len() <= 6 && rest.chars().all(|c| c.is_ascii_digit())
}

fn encode_square_png(raw: &[u8], size: u32) -> Result<String, String> {
    let img = image::load_from_memory(raw).map_err(|e| format!("Invalid image: {e}"))?;
    let resized = img.resize_to_fill(size, size, FilterType::Triangle).to_rgba8();
    let mut out = Cursor::new(Vec::new());
    resized
        .write_to(&mut out, ImageFormat::Png)
        .map_err(|e| format!("PNG encode failed: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(out.into_inner()))
}

fn rasterize_svg_png(svg_bytes: &[u8], size: u32) -> Result<String, String> {
    let opt = resvg::usvg::Options::default();
    let tree = resvg::usvg::Tree::from_data(svg_bytes, &opt)
        .map_err(|e| format!("SVG parse error: {e}"))?;
    let mut pixmap = resvg::tiny_skia::Pixmap::new(size, size)
        .ok_or_else(|| "Failed allocating pixmap".to_owned())?;
    let sz = tree.size();
    let sx = if sz.width() > 0.0 {
        size as f32 / sz.width()
    } else {
        1.0
    };
    let sy = if sz.height() > 0.0 {
        size as f32 / sz.height()
    } else {
        1.0
    };
    let transform = resvg::tiny_skia::Transform::from_scale(sx, sy);
    resvg::render(&tree, transform, &mut pixmap.as_mut());
    let png_bytes = pixmap
        .encode_png()
        .map_err(|e| format!("SVG PNG encode failed: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(png_bytes))
}

fn localized_frame_name(repo_root: &Path, lang: &str, name_key: &str, fallback: &str) -> String {
    if name_key.is_empty() {
        return fallback.to_owned();
    }
    let locale_file = match lang {
        "en" => "en.json",
        "de" => "de.json",
        _ => "zh-CN.json",
    };
    let locales = read_json_or(&repo_root.join("src/shared/locales").join(locale_file), Value::Null);
    if let Some(s) = locales.get(name_key).and_then(Value::as_str)
        && !s.is_empty()
    {
        return s.to_owned();
    }
    fallback.to_owned()
}

fn decode_photo_thumb_b64(raw: &str, user_data: &Path) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let bytes = if let Some(idx) = trimmed.find(";base64,") {
        let b64 = &trimmed[idx + 8..];
        if b64.is_empty() || b64.len() > 32 * 1024 * 1024 {
            return None;
        }
        base64::engine::general_purpose::STANDARD.decode(b64).ok()?
    } else {
        let path = if Path::new(trimmed).is_absolute() {
            PathBuf::from(trimmed)
        } else {
            user_data.join("avatars").join(trimmed)
        };
        let b = fs::read(&path).ok()?;
        if b.is_empty() || b.len() > 24 * 1024 * 1024 {
            return None;
        }
        b
    };
    encode_square_png(&bytes, 160).ok()
}

fn load_builtin_frame(repo_root: &Path, id: &str, lang: &str) -> Option<Value> {
    if id.is_empty() || id.contains("..") || id.contains(['/', '\\']) {
        return None;
    }
    let cache_key = format!("{lang}:{id}");
    if let Ok(map) = frame_cache().lock()
        && let Some(hit) = map.get(&cache_key)
    {
        return Some(hit.clone());
    }

    let frames_json = read_json_or(&repo_root.join("src/shared/avatar-frames.json"), json!({}));
    let assets_dir = repo_root.join("src/renderer/assets/avatar-frames");
    let asset = if let Some(meta) = frames_json.get(id) {
        let png_path = assets_dir.join(format!("{id}.png"));
        let bytes = fs::read(&png_path).ok()?;
        let b64 = encode_square_png(&bytes, 128).ok()?;
        let name_key = meta.get("nameKey").and_then(Value::as_str).unwrap_or("");
        let name = localized_frame_name(repo_root, lang, name_key, id);
        json!({
            "id": id,
            "group": "curated",
            "name": name,
            "x": meta.get("x").and_then(Value::as_f64).unwrap_or(50.0),
            "y": meta.get("y").and_then(Value::as_f64).unwrap_or(50.0),
            "size": meta.get("size").and_then(Value::as_f64).unwrap_or(100.0),
            "png": b64
        })
    } else if is_valid_legacy_id(id) {
        let svg_path = assets_dir.join(format!("{id}.svg"));
        let bytes = fs::read(&svg_path).ok()?;
        let b64 = rasterize_svg_png(&bytes, 128).ok()?;
        json!({
            "id": id,
            "group": "legacy",
            "name": id,
            "x": 50.0,
            "y": 50.0,
            "size": 100.0,
            "png": b64
        })
    } else {
        return None;
    };

    if let Ok(mut map) = frame_cache().lock() {
        map.insert(cache_key, asset.clone());
    }
    Some(asset)
}

#[derive(Clone)]
pub struct SavedPreset {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub path: PathBuf,
}

pub fn list_saved_presets(user_data: &Path) -> Vec<SavedPreset> {
    let dir = presets_dir(user_data);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Some(id) = p.file_stem().and_then(|s| s.to_str()).map(str::to_owned) else {
            continue;
        };
        if !is_valid_preset_id(&id) {
            continue;
        }
        let png_path = dir.join(format!("{id}.png"));
        if !png_path.is_file() {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&p)
            && let Ok(meta) = serde_json::from_str::<Value>(&raw)
        {
            let name = meta
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&id)
                .to_owned();
            let kind = meta
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("avatar")
                .to_owned();
            out.push(SavedPreset {
                id,
                name,
                kind,
                path: png_path,
            });
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

fn load_preset_frame(user_data: &Path, id: &str) -> Option<Value> {
    if !is_valid_preset_id(id) {
        return None;
    }
    let p = list_saved_presets(user_data)
        .into_iter()
        .find(|x| x.id == id)?;
    let bytes = fs::read(&p.path).ok()?;
    let b64 = encode_square_png(&bytes, 128).ok()?;
    Some(json!({
        "id": p.id,
        "group": "preset",
        "kind": p.kind,
        "name": p.name,
        "x": 50.0,
        "y": 50.0,
        "size": 100.0,
        "png": b64
    }))
}

pub fn avatar_data_frame(settings: &Value, user_data: &Path, repo_root: &Path) -> Value {
    let lang = settings["language"].as_str().unwrap_or("zh-CN");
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
        let photo = match decode_photo_thumb_b64(raw_av, user_data) {
            Some(png) => json!({"png": png}),
            None => json!({}),
        };
        let frame = if !frame_id.is_empty() {
            load_builtin_frame(repo_root, frame_id, lang)
                .or_else(|| load_preset_frame(user_data, frame_id))
                .unwrap_or_else(|| json!({"id": frame_id}))
        } else {
            json!({})
        };
        profiles.insert(role.to_owned(), json!({"photo": photo, "frame": frame}));
    }
    json!({"type": "avatar_data", "profiles": Value::Object(profiles)})
}

pub fn encode_avatar_file(raw: &str, user_data: &Path) -> Result<Value, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(json!({"ok": true, "dataUrl": ""}));
    }
    if trimmed.starts_with("data:image/") {
        return Ok(json!({"ok": true, "dataUrl": trimmed}));
    }
    let path = if Path::new(trimmed).is_absolute() {
        PathBuf::from(trimmed)
    } else {
        user_data.join("avatars").join(trimmed)
    };
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    if bytes.len() > 24 * 1024 * 1024 {
        return Err("Avatar image exceeds 24 MiB limit".into());
    }
    let mime = mime_guess::from_path(&path)
        .first_raw()
        .unwrap_or("image/png");
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(json!({"ok": true, "dataUrl": format!("data:{mime};base64,{b64}")}))
}

pub fn chat_appearance(settings: &Value, user_data: &Path, repo_root: &Path) -> Value {
    let encode_role = |key: &str| {
        let profile = &settings[key];
        let name = profile
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("");
        let raw_av = profile
            .get("avatar")
            .and_then(Value::as_str)
            .unwrap_or("");
        let avatar = encode_avatar_file(raw_av, user_data)
            .ok()
            .and_then(|v| v["dataUrl"].as_str().map(str::to_owned))
            .unwrap_or_default();
        let frame_id = profile
            .get("avatarFrame")
            .and_then(Value::as_str)
            .unwrap_or("");
        let frame = if !frame_id.is_empty() {
            get_frame_svg(user_data, repo_root, frame_id)
                .ok()
                .and_then(|v| v["content"].as_str().map(str::to_owned))
                .unwrap_or_default()
        } else {
            String::new()
        };
        json!({"name": name, "avatar": avatar, "frame": frame})
    };
    json!({
        "user": encode_role("userProfile"),
        "ai": encode_role("aiPersona"),
        "babe": encode_role("babe"),
        "theme": settings.get("theme").cloned().unwrap_or_else(|| json!({})),
        "animations": settings.get("animations").and_then(Value::as_bool).unwrap_or(true)
    })
}

pub fn list_frame_catalog(settings: &Value, user_data: &Path, repo_root: &Path) -> Value {
    let lang = settings["language"].as_str().unwrap_or("zh-CN");
    let frames_json = read_json_or(&repo_root.join("src/shared/avatar-frames.json"), json!({}));
    let assets_dir = repo_root.join("src/renderer/assets/avatar-frames");
    let mut rows = Vec::new();
    if let Some(map) = frames_json.as_object() {
        for (id, meta) in map {
            let name_key = meta.get("nameKey").and_then(Value::as_str).unwrap_or("");
            rows.push(json!({
                "id": id,
                "nameKey": name_key,
                "name": localized_frame_name(repo_root, lang, name_key, id),
                "file": format!("{id}.png")
            }));
        }
    }
    for preset in list_saved_presets(user_data) {
        if preset.kind == "frame" {
            rows.push(json!({"id": preset.id, "name": preset.name}));
        }
    }
    if let Ok(entries) = fs::read_dir(&assets_dir) {
        let mut legacy_ids: Vec<String> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                name.strip_suffix(".svg").map(str::to_owned)
            })
            .filter(|id| is_valid_legacy_id(id))
            .collect();
        legacy_ids.sort();
        for id in legacy_ids {
            rows.push(json!({"id": id, "file": format!("{id}.svg"), "legacy": true}));
        }
    }
    json!({"ok": true, "frames": rows})
}

pub fn get_frame_svg(user_data: &Path, repo_root: &Path, id: &str) -> Result<Value, String> {
    if id.is_empty() || id.contains("..") || id.contains(['/', '\\']) {
        return Err("Invalid avatar frame".into());
    }
    let assets_dir = repo_root.join("src/renderer/assets/avatar-frames");
    let frames_json = read_json_or(&repo_root.join("src/shared/avatar-frames.json"), json!({}));
    if frames_json.get(id).is_some() || is_valid_preset_id(id) {
        let file = if is_valid_preset_id(id) {
            presets_dir(user_data).join(format!("{id}.png"))
        } else {
            assets_dir.join(format!("{id}.png"))
        };
        let bytes = fs::read(&file).map_err(|e| e.to_string())?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        let content = format!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 512 512\"><image width=\"512\" height=\"512\" href=\"data:image/png;base64,{b64}\"/></svg>"
        );
        return Ok(json!({"ok": true, "id": id, "content": content}));
    }
    let svg_name = if id.ends_with(".svg") {
        id.to_owned()
    } else {
        format!("{id}.svg")
    };
    let content = fs::read_to_string(assets_dir.join(svg_name)).map_err(|e| e.to_string())?;
    Ok(json!({"ok": true, "id": id, "content": content}))
}

pub fn avatar_library_frame(settings: &Value, user_data: &Path, repo_root: &Path) -> Value {
    let lang = settings["language"].as_str().unwrap_or("zh-CN");
    let frames_json = read_json_or(&repo_root.join("src/shared/avatar-frames.json"), json!({}));
    let assets_dir = repo_root.join("src/renderer/assets/avatar-frames");
    let mut assets = Vec::new();
    // 1. Curated ornate PNG frames (128x128 PNG)
    if let Some(map) = frames_json.as_object() {
        for id in map.keys() {
            if let Some(asset) = load_builtin_frame(repo_root, id, lang) {
                assets.push(asset);
            }
        }
    }
    // 2. Saved custom presets
    let saved = list_saved_presets(user_data);
    for p in &saved {
        if p.kind == "frame"
            && let Some(asset) = load_preset_frame(user_data, &p.id)
        {
            assets.push(asset);
        }
    }
    // 3. Legacy SVG frames rasterized to 128x128 PNG
    if let Ok(entries) = fs::read_dir(&assets_dir) {
        let mut legacy_ids: Vec<String> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                name.strip_suffix(".svg").map(str::to_owned)
            })
            .filter(|id| is_valid_legacy_id(id))
            .collect();
        legacy_ids.sort();
        for id in legacy_ids {
            if let Some(asset) = load_builtin_frame(repo_root, &id, lang) {
                assets.push(asset);
            }
        }
    }
    let presets: Vec<Value> = saved
        .into_iter()
        .map(|p| json!({"id": p.id, "name": p.name, "kind": p.kind}))
        .collect();
    json!({
        "type": "avatar_library",
        "assets": assets,
        "replace": true,
        "local": true,
        "presets": presets
    })
}

pub enum AvatarActionOutcome {
    SettingsPatch(Value),
    RefreshLibrary,
    Noop,
}

pub fn handle_avatar_action(
    msg: &Value,
    settings: &Value,
    user_data: &Path,
) -> Result<AvatarActionOutcome, String> {
    let role = msg.get("role").and_then(Value::as_str).unwrap_or("");
    let key = ROLES
        .iter()
        .find(|&&(r, _)| r == role)
        .map(|&(_, k)| k)
        .ok_or_else(|| format!("Invalid avatar role: {role}"))?;
    let action = msg.get("action").and_then(Value::as_str).unwrap_or("");
    let id = msg.get("id").and_then(Value::as_str).unwrap_or("");
    match action {
        "clear" => Ok(AvatarActionOutcome::SettingsPatch(
            json!({ (key): { "avatar": "" } }),
        )),
        "frame" => Ok(AvatarActionOutcome::SettingsPatch(
            json!({ (key): { "avatarFrame": id } }),
        )),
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
            let b64 = encode_square_png(&bytes, 512)?;
            Ok(AvatarActionOutcome::SettingsPatch(
                json!({ (key): { "avatar": format!("data:image/png;base64,{b64}") } }),
            ))
        }
        "apply" => {
            let preset = list_saved_presets(user_data)
                .into_iter()
                .find(|p| p.id == id)
                .ok_or_else(|| "Avatar preset not found".to_owned())?;
            if preset.kind == "frame" {
                Ok(AvatarActionOutcome::SettingsPatch(
                    json!({ (key): { "avatarFrame": preset.id } }),
                ))
            } else {
                Ok(AvatarActionOutcome::SettingsPatch(
                    json!({ (key): { "avatar": preset.path.to_string_lossy() } }),
                ))
            }
        }
        "rename" => {
            if !is_valid_preset_id(id) {
                return Err("Invalid preset id".into());
            }
            let name = msg
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .chars()
                .take(60)
                .collect::<String>();
            if name.is_empty() {
                return Err("Preset name is required".into());
            }
            let meta_path = presets_dir(user_data).join(format!("{id}.json"));
            let mut meta = read_json_or(&meta_path, json!({}));
            if !meta.is_object() {
                return Err("Preset not found".into());
            }
            meta["name"] = json!(name);
            fs::write(&meta_path, serde_json::to_string(&meta).unwrap_or_default())
                .map_err(|e| e.to_string())?;
            Ok(AvatarActionOutcome::RefreshLibrary)
        }
        "delete" => {
            if !is_valid_preset_id(id) {
                return Err("Invalid preset id".into());
            }
            let preset = list_saved_presets(user_data)
                .into_iter()
                .find(|p| p.id == id)
                .ok_or_else(|| "Preset not found".to_owned())?;
            let in_use = ROLES.iter().any(|&(_, rk)| {
                let s = &settings[rk];
                s["avatarFrame"].as_str() == Some(id)
                    || s["avatar"].as_str() == Some(preset.path.to_string_lossy().as_ref())
            });
            if in_use {
                return Err("Preset is currently in use and cannot be deleted".into());
            }
            let _ = fs::remove_file(presets_dir(user_data).join(format!("{id}.json")));
            let _ = fs::remove_file(&preset.path);
            Ok(AvatarActionOutcome::RefreshLibrary)
        }
        "generate" => Err(
            "AI avatar generation requires the full Node backend (image generation service). You can pick local images or choose any curated/legacy frame on the Rust backend."
                .into(),
        ),
        "discard" => Ok(AvatarActionOutcome::Noop),
        _ => Err(format!("Unsupported avatar action: {action}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resizes_curated_png_and_rasterizes_legacy_svg_under_256kb() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let curated = load_builtin_frame(&root, "bloom", "zh-CN").expect("bloom frame");
        assert_eq!(curated["group"], "curated");
        let png = curated["png"].as_str().unwrap();
        assert!(!png.is_empty());
        assert!(
            png.len() < 256 * 1024,
            "curated PNG base64 must stay below V3 256 KiB cap (got {})",
            png.len()
        );
        assert!(curated["size"].as_f64().unwrap() > 100.0);

        let legacy = load_builtin_frame(&root, "frame-001", "zh-CN").expect("frame-001 svg");
        assert_eq!(legacy["group"], "legacy");
        let lpng = legacy["png"].as_str().unwrap();
        assert!(!lpng.is_empty());
        assert!(lpng.len() < 256 * 1024);
    }
}
