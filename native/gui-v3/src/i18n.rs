// SPDX-License-Identifier: GPL-3.0-or-later
//! Pure KV dictionary localization embedded from src/shared/locales/{zh-CN,en,de}.json.
//! Lock-free across main UI, splash, tray daemon, and standalone WebView2 windows.
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU8, Ordering},
};

include!(concat!(env!("OUT_DIR"), "/locales.rs"));

// 0 = zh-CN, 1 = en, 2 = de
static ACTIVE_LANG: AtomicU8 = AtomicU8::new(0);

fn lang_code(lang: &str) -> u8 {
    let raw = lang.trim();
    if raw == "en" || raw.starts_with("en-") || raw.starts_with("en_") {
        1
    } else if raw == "de" || raw.starts_with("de-") || raw.starts_with("de_") {
        2
    } else {
        0
    }
}

pub fn set_language(lang: &str) {
    ACTIVE_LANG.store(lang_code(lang), Ordering::Relaxed);
}

pub fn apply(language: &str) {
    set_language(language);
}

pub fn init_from_args_or_settings() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(pos) = args.iter().position(|a| a == "--lang")
        && let Some(val) = args.get(pos + 1)
    {
        set_language(val);
        return;
    }
    if let Ok(env_lang) = std::env::var("CIBYP_LANG")
        && !env_lang.trim().is_empty()
    {
        set_language(&env_lang);
        return;
    }
    let candidate = std::env::var_os("APPDATA")
        .map(|d| PathBuf::from(d).join("could-i-be-your-partner/data/settings.json"))
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(|d| PathBuf::from(d).join(".cibyp/settings.json"))
        });
    if let Some(path) = candidate
        && let Ok(text) = fs::read_to_string(path)
        && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
        && let Some(lang) = val["language"].as_str()
    {
        set_language(lang);
    }
}

#[inline]
pub fn translated() -> bool {
    ACTIVE_LANG.load(Ordering::Relaxed) != 0
}

#[inline]
pub fn language() -> &'static str {
    match ACTIVE_LANG.load(Ordering::Relaxed) {
        1 => "en",
        2 => "de",
        _ => "zh-CN",
    }
}

#[inline]
pub fn tr(key: &str) -> &str {
    if let Ok(idx) = LOCALES.binary_search_by_key(&key, |row| row.0) {
        let row = LOCALES[idx];
        return match ACTIVE_LANG.load(Ordering::Relaxed) {
            1 => row.2,
            2 => row.3,
            _ => row.1,
        };
    }
    key
}

#[inline]
pub fn lookup<'a>(key: &str, fallback: &'a str) -> &'a str {
    if let Ok(idx) = LOCALES.binary_search_by_key(&key, |row| row.0) {
        let row = LOCALES[idx];
        return match ACTIVE_LANG.load(Ordering::Relaxed) {
            1 => row.2,
            2 => row.3,
            _ => row.1,
        };
    }
    fallback
}

#[inline]
pub fn tr_for<'a>(lang: &str, key: &'a str) -> &'a str {
    if let Ok(idx) = LOCALES.binary_search_by_key(&key, |row| row.0) {
        let row = LOCALES[idx];
        return match lang_code(lang) {
            1 => row.2,
            2 => row.3,
            _ => row.1,
        };
    }
    key
}

#[inline]
pub fn zh(key: &str) -> &'static str {
    if let Ok(idx) = LOCALES.binary_search_by_key(&key, |row| row.0) {
        LOCALES[idx].1
    } else {
        ""
    }
}

#[inline]
pub fn zh_eq(value: &str, key: &str) -> bool {
    !value.is_empty() && value == zh(key)
}

pub fn tf(key: &str, args: &[(&str, &str)]) -> String {
    let template = tr(key);
    if args.is_empty() || !template.contains('{') {
        return template.to_owned();
    }
    let mut out = String::with_capacity(template.len() + 16);
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        if let Some(close) = after.find('}') {
            let name = &after[..close];
            if let Some((_, val)) = args.iter().find(|(k, _)| *k == name) {
                out.push_str(val);
            } else {
                out.push('{');
                out.push_str(name);
                out.push('}');
            }
            rest = &after[close + 1..];
        } else {
            out.push_str(&rest[open..]);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

pub fn tf_for(lang: &str, key: &str, args: &[(&str, &str)]) -> String {
    let template = tr_for(lang, key);
    if args.is_empty() || !template.contains('{') {
        return template.to_owned();
    }
    let mut out = String::with_capacity(template.len() + 16);
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        if let Some(close) = after.find('}') {
            let name = &after[..close];
            if let Some((_, val)) = args.iter().find(|(k, _)| *k == name) {
                out.push_str(val);
            } else {
                out.push('{');
                out.push_str(name);
                out.push('}');
            }
            rest = &after[close + 1..];
        } else {
            out.push_str(&rest[open..]);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locales_sorted_unique_and_switch_languages() {
        for pair in LOCALES.windows(2) {
            assert!(pair[0].0 < pair[1].0, "unsorted or duplicate locale key: {}", pair[0].0);
        }
        let saved = language();
        set_language("zh-CN");
        assert!(!translated());
        assert_eq!(tr("ui.frontend.new"), "新对话");
        set_language("en");
        assert!(translated());
        assert_eq!(tr("ui.frontend.new"), "New conversation");
        set_language("de");
        assert_eq!(tr("ui.frontend.new"), "Neue Unterhaltung");
        set_language(saved);
    }

    #[test]
    fn tf_interpolates_placeholders_without_double_replace() {
        let out = tf_for("en", "ui.settingsOverview.context", &[("context", "{output}"), ("output", "8K")]);
        assert_eq!(out, "{output} context · 8K output");
    }
}
