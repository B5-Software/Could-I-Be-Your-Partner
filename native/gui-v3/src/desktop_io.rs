// SPDX-License-Identifier: GPL-3.0-or-later
use crate::{controls, paint::wide};
use serde_json::{Value, json};
use std::{path::Path, ptr::null};
use windows_sys::Win32::{
    Foundation::*,
    System::{DataExchange::*, Memory::*},
    UI::{Shell::*, WindowsAndMessaging::*},
};

pub struct Window(pub HWND);

fn clipboard(hwnd: HWND) -> String {
    unsafe {
        if OpenClipboard(hwnd) == 0 {
            return String::new();
        }
        let data = GetClipboardData(13);
        let mut result = String::new();
        if !data.is_null() {
            let length = (GlobalSize(data) / 2).min(16 * 1024 * 1024);
            let text = GlobalLock(data).cast::<u16>();
            if !text.is_null() {
                let slice = std::slice::from_raw_parts(text, length);
                let end = slice.iter().position(|&n| n == 0).unwrap_or(length);
                result = String::from_utf16_lossy(&slice[..end]);
                GlobalUnlock(data);
            }
        }
        CloseClipboard();
        result
    }
}

pub fn pick_dialog(value: &Value, save: bool) -> Value {
    let mut dialog = rfd::FileDialog::new();
    if let Some(title) = value["title"].as_str() {
        dialog = dialog.set_title(title);
    }
    if let Some(raw) = value["defaultPath"].as_str() {
        let path = Path::new(raw);
        if path.is_dir() {
            dialog = dialog.set_directory(path);
        } else {
            if let Some(parent) = path.parent()
                && parent.is_dir()
            {
                dialog = dialog.set_directory(parent);
            }
            if let Some(name) = path.file_name() {
                dialog = dialog.set_file_name(name.to_string_lossy());
            }
        }
    }
    if let Some(filters) = value["filters"].as_array() {
        for filter in filters {
            let extensions: Vec<_> = filter["extensions"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            if !extensions.is_empty() {
                dialog = dialog.add_filter(filter["name"].as_str().unwrap_or("Files"), &extensions);
            }
        }
    }
    if save {
        let file = dialog.save_file();
        return json!({"filePath":file,"canceled":file.is_none()});
    }
    let has = |item: &str| {
        value["properties"]
            .as_array()
            .is_some_and(|list| list.iter().any(|v| v == item))
    };
    let folder = value["directory"] == true || has("openDirectory");
    let multiple = value["multiple"] == true || has("multiSelections");
    let selected = match (folder, multiple) {
        (true, true) => dialog.pick_folders(),
        (true, false) => dialog.pick_folder().map(|p| vec![p]),
        (false, true) => dialog.pick_files(),
        (false, false) => dialog.pick_file().map(|p| vec![p]),
    }
    .unwrap_or_default();
    json!({"filePaths":selected,"canceled":selected.is_empty()})
}

pub fn open_external(hwnd: HWND, raw: &str) -> bool {
    if raw.contains('\0')
        || !url::Url::parse(raw)
            .is_ok_and(|url| matches!(url.scheme(), "https" | "http" | "mailto"))
    {
        return false;
    }
    unsafe {
        ShellExecuteW(
            hwnd,
            null(),
            wide(raw).as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        ) as isize
            > 32
    }
}

pub fn reveal_path(hwnd: HWND, text: &str, reveal: bool) -> bool {
    let path = Path::new(text);
    if text.contains('\0') || !path.is_absolute() || !path.exists() {
        return false;
    }
    unsafe {
        if reveal || !path.is_dir() {
            ShellExecuteW(
                hwnd,
                null(),
                wide("explorer.exe").as_ptr(),
                wide(&format!("/select,\"{text}\"")).as_ptr(),
                null(),
                SW_SHOWNORMAL,
            ) as isize
                > 32
        } else {
            ShellExecuteW(
                hwnd,
                null(),
                wide(text).as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            ) as isize
                > 32
        }
    }
}

pub fn handle(window: &Window, op: &str, value: &Value) -> Value {
    let hwnd = window.0;
    let text = value.as_str().unwrap_or_default();
    match op {
        "clipboard-read" => json!(clipboard(hwnd)),
        "clipboard-write" => json!(controls::copy_text(hwnd, text)),
        "open" | "save" => pick_dialog(value, op == "save"),
        "external" => json!(open_external(hwnd, text)),
        "path" | "reveal" => {
            json!(if reveal_path(hwnd, text, op == "reveal") {
                ""
            } else {
                "Unable to open path"
            })
        }
        "message" => {
            let buttons = value["buttons"].as_array().map_or(1, Vec::len);
            let title = value["title"].as_str().unwrap_or("CIBYP");
            let description = format!(
                "{}\n{}",
                value["message"].as_str().unwrap_or_default(),
                value["detail"].as_str().unwrap_or_default()
            );
            let flags = match buttons {
                0 | 1 => MB_OK,
                2 => MB_OKCANCEL,
                _ => MB_YESNOCANCEL,
            };
            let ret = unsafe {
                MessageBoxW(
                    hwnd,
                    wide(description.trim()).as_ptr(),
                    wide(title).as_ptr(),
                    flags | MB_ICONINFORMATION,
                )
            };
            let response = match ret {
                IDOK | IDYES => 0,
                IDNO => 1,
                _ => value["cancelId"]
                    .as_u64()
                    .unwrap_or(buttons.saturating_sub(1) as u64),
            };
            json!({"response":response,"checkboxChecked":false})
        }
        _ => Value::Null,
    }
}
