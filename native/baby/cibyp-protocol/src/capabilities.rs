// SPDX-License-Identifier: GPL-3.0-or-later
//! Canonical capability matrix mirrored 1:1 with src/shared/backend-capabilities.json.
use serde_json::{Map, Value, json};

pub const CAPABILITIES_VERSION: u32 = 1;

pub const RUST_SUPPORTED_FEATURES: &[&str] = &[
    "chat",
    "code",
    "babe",
    "files",
    "search",
    "terminal",
    "webFetch",
    "webSearch",
    "todo",
    "memory",
    "skills",
    "mcp",
    "webui",
    "remoteV2",
    "hardwareDevices",
    "gpio",
];

pub const NODE_ONLY_FEATURES: &[&str] = &[
    "quant",
    "wallet",
    "superAgent",
    "vm",
    "browserControl",
    "computerUse",
    "office",
    "cad",
    "pcb",
    "games",
    "voice",
    "ocr",
    "lean4",
    "email",
    "dsPlugins",
    "claudeSdk",
    "automation",
    "codeoss",
];

pub const CHANNEL_PREFIX_FEATURES: &[(&str, &str)] = &[
    ("vm:", "vm"),
    ("pw:", "browserControl"),
    ("playwright:", "browserControl"),
    ("computerUse:", "computerUse"),
    ("computer:", "computerUse"),
    ("office:", "office"),
    ("doc:", "office"),
    ("cad:", "cad"),
    ("pcb:", "pcb"),
    ("game:", "games"),
    ("games:", "games"),
    ("voice:", "voice"),
    ("tts:", "voice"),
    ("ocr:", "ocr"),
    ("lean4:", "lean4"),
    ("email:", "email"),
    ("fedikitten:", "email"),
    ("cibypim:", "email"),
    ("ds:", "dsPlugins"),
    ("plugins:", "dsPlugins"),
    ("claude:", "claudeSdk"),
    ("automation:", "automation"),
    ("codeoss:", "codeoss"),
    ("superAgent:", "superAgent"),
    ("quant:", "quant"),
    ("wallet:", "wallet"),
];

pub fn normalize_engine(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "rust" | "rs" | "baby" => Some("rust"),
        "node" | "nodejs" | "full" => Some("node"),
        _ => None,
    }
}

pub fn features_json(engine: &str) -> Value {
    let is_node = normalize_engine(engine).unwrap_or("rust") == "node";
    let mut map = Map::new();
    for &f in RUST_SUPPORTED_FEATURES {
        map.insert(f.to_owned(), Value::Bool(true));
    }
    for &f in NODE_ONLY_FEATURES {
        map.insert(f.to_owned(), Value::Bool(is_node));
    }
    Value::Object(map)
}

pub fn feature_for_rpc(method: &str) -> Option<&'static str> {
    match method {
        "quant:request" => Some("quant"),
        "wallet:request" => Some("wallet"),
        "openVmDesktop" => Some("vm"),
        _ => None,
    }
}

pub fn feature_for_channel(channel: &str) -> Option<&'static str> {
    for &(prefix, feat) in CHANNEL_PREFIX_FEATURES {
        if channel.starts_with(prefix) {
            return Some(feat);
        }
    }
    None
}

pub fn is_rust_feature_supported(feature: &str) -> bool {
    RUST_SUPPORTED_FEATURES.contains(&feature)
}

pub fn capability_unavailable_error(feature: &str) -> Value {
    json!({
        "ok": false,
        "code": "CAPABILITY_UNAVAILABLE",
        "feature": feature,
        "requiredEngine": "node",
        "switchable": true,
        "error": format!("Capability '{feature}' requires the full Node backend."),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn rust_capabilities_match_shared_json_manifest() {
        let manifest_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../src/shared/backend-capabilities.json");
        let raw = std::fs::read_to_string(&manifest_path)
            .expect("src/shared/backend-capabilities.json should exist");
        let parsed: Value = serde_json::from_str(&raw).expect("valid JSON");
        assert_eq!(parsed["version"].as_u64(), Some(CAPABILITIES_VERSION as u64));
        assert_eq!(parsed["features"]["rust"], features_json("rust"));
        assert_eq!(parsed["features"]["node"], features_json("node"));
    }
}
