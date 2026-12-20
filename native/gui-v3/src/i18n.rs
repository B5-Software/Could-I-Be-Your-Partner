// SPDX-License-Identifier: GPL-3.0-or-later
//! UI labels only. Avoid looking up rendered content, such as chat messages,
//! paths or editor buffers, even when it happens to match a UI label.
use std::{cell::Cell, collections::HashMap, sync::OnceLock};

type Dictionary = HashMap<String, String>;
static EN: OnceLock<Dictionary> = OnceLock::new();
static DE: OnceLock<Dictionary> = OnceLock::new();
thread_local! {
    static ACTIVE: Cell<Option<&'static Dictionary>> = const { Cell::new(None) };
}

pub fn apply(language: &str, translations: serde_json::Value) {
    let slot = match language {
        "en" => Some(&EN),
        "de" => Some(&DE),
        _ => None,
    };
    ACTIVE.set(slot.and_then(|slot| {
        if slot.get().is_none()
            && let Ok(strings) = serde_json::from_value::<Dictionary>(translations)
            && !strings.is_empty()
        {
            let _ = slot.set(strings);
        }
        slot.get()
    }));
}

#[inline]
pub fn translated() -> bool {
    ACTIVE.get().is_some()
}

pub fn language() -> &'static str {
    match ACTIVE.get() {
        Some(active) if EN.get().is_some_and(|en| std::ptr::eq(active, en)) => "en",
        Some(_) => "de",
        None => "zh-CN",
    }
}

// Keep named captures, numbers and precision checked by the Rust compiler
// in all three languages. Only the active format is evaluated.
macro_rules! ui_format {
    ($zh:literal, $en:literal, $de:literal $(, $arg:expr)* $(,)?) => {
        match $crate::i18n::language() {
            "en" => format!($en $(, $arg)*),
            "de" => format!($de $(, $arg)*),
            _ => format!($zh $(, $arg)*),
        }
    };
}
pub(crate) use ui_format;

#[inline]
pub fn tr(source: &str) -> &str {
    ACTIVE
        .get()
        .and_then(|dict| dict.get(source))
        .map_or(source, String::as_str)
}
