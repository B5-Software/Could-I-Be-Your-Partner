// SPDX-License-Identifier: GPL-3.0-or-later
//! Zero-dependency native Recovery UI and safe repair actions.
//! - Windows: native Win32 modal Recovery dialog (CreateWindowExW, Segoe UI)
//! - macOS / Linux: interactive TTY Recovery menu
use crate::boot_guard::{AvailableCapabilities, BootGuardState};
use cibyp_protocol::disk::{atomic_write_json, read_json_or};
use cibyp_protocol::integrity::{
    assert_no_reparse_or_symlink, resolve_verified_node_deps, verify_source_tree,
};
use serde_json::json;
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecoveryAction {
    SafeModeLaunch,
    RetryNormal,
    Exit,
}

#[derive(Clone, Debug)]
pub struct RecoveryContext<'a> {
    pub user_data: &'a Path,
    pub app_root: &'a Path,
    pub reason: &'a str,
    pub guard: &'a BootGuardState,
    pub caps: &'a AvailableCapabilities,
}

/// Resets custom CSS and network proxy back to safe defaults in settings.json,
/// keeping a backup copy at `settings.json.recovery.bak`.
pub fn action_reset_css_and_proxy(user_data: &Path) -> Result<String, String> {
    let settings_path = user_data.join("data").join("settings.json");
    if settings_path.is_file() {
        let backup = user_data.join("data").join("settings.json.recovery.bak");
        let _ = fs::copy(&settings_path, &backup);
    }
    let mut settings = read_json_or(&settings_path, json!({}));
    if !settings.is_object() {
        settings = json!({});
    }
    if let Some(obj) = settings.as_object_mut() {
        obj.insert("customCss".into(), json!(""));
        let app = obj
            .entry("appearance")
            .or_insert_with(|| json!({}));
        if let Some(app_obj) = app.as_object_mut() {
            app_obj.insert("customCss".into(), json!(""));
        }
        let proxy = obj.entry("proxy").or_insert_with(|| json!({}));
        if let Some(proxy_obj) = proxy.as_object_mut() {
            proxy_obj.insert("mode".into(), json!("system"));
            proxy_obj.insert("enabled".into(), json!(false));
            proxy_obj.insert("http".into(), json!(""));
            proxy_obj.insert("https".into(), json!(""));
            proxy_obj.insert("url".into(), json!(""));
        }
    }
    atomic_write_json(&settings_path, &settings)?;
    Ok("Cleared custom CSS and reset network proxy to system default (backup saved).".into())
}

/// Persists Safe Mode defaults (`runtime.backendEngine = "rust"`, safe frontend)
/// and clears Boot Guard consecutive failures so the next boot starts cleanly.
pub fn action_prepare_safe_mode(user_data: &Path, has_gui_v3: bool) -> Result<String, String> {
    let settings_path = user_data.join("data").join("settings.json");
    let mut settings = read_json_or(&settings_path, json!({}));
    if !settings.is_object() {
        settings = json!({});
    }
    let safe_fe = if has_gui_v3 { "v3" } else { "tui" };
    if let Some(obj) = settings.as_object_mut() {
        let rt = obj.entry("runtime").or_insert_with(|| json!({}));
        if let Some(rt_obj) = rt.as_object_mut() {
            rt_obj.insert("backendEngine".into(), json!("rust"));
        }
        let app = obj.entry("appearance").or_insert_with(|| json!({}));
        if let Some(app_obj) = app.as_object_mut() {
            app_obj.insert("frontend".into(), json!(safe_fe));
        }
    }
    atomic_write_json(&settings_path, &settings)?;
    let mut guard = BootGuardState::load(user_data);
    guard.reset_failures();
    guard.safe_mode_active = true;
    guard.save(user_data)?;
    Ok(format!(
        "Configured Safe Mode (engine=rust, frontend={safe_fe}) and cleared crash counter."
    ))
}

/// Verifies source tree integrity, cleans any corrupted optional runtime components
/// (`node`, `electron`, `node-deps`) while preserving all user data/history/workspaces,
/// and clears the Boot Guard failure counter.
pub fn action_verify_and_repair(user_data: &Path, app_root: &Path) -> Result<String, String> {
    let mut lines: Vec<String> = Vec::new();
    match verify_source_tree(app_root, None) {
        Ok(rep) => lines.push(format!(
            "Source integrity: OK ({} files, sealed={})",
            rep.file_count, rep.sealed
        )),
        Err(err) => lines.push(format!("Source integrity: FAILED ({err})")),
    }

    let comp_dir = user_data.join("components");
    let mut cleaned = Vec::new();
    if comp_dir.is_dir() && assert_no_reparse_or_symlink(&comp_dir, user_data).is_ok() {
        // If node-deps is tampered/corrupted, remove it so the next Node install hydrates cleanly.
        if resolve_verified_node_deps(user_data, app_root).is_err() {
            let deps_dir = comp_dir.join("node-deps");
            if deps_dir.exists() && fs::remove_dir_all(&deps_dir).is_ok() {
                cleaned.push("node-deps");
            }
        }
        // Remove stale `.staging-*` directories left by interrupted runtime downloads.
        for kind in ["node", "electron", "node-deps"] {
            let dir = comp_dir.join(kind);
            if let Ok(entries) = fs::read_dir(&dir) {
                for ent in entries.flatten() {
                    let name = ent.file_name();
                    if name.to_string_lossy().starts_with(".staging-") {
                        let _ = fs::remove_dir_all(ent.path());
                        cleaned.push(kind);
                    }
                }
            }
        }
    }
    if cleaned.is_empty() {
        lines.push("Runtime components: clean (no corrupted staging files found).".into());
    } else {
        lines.push(format!("Cleaned corrupted component cache: {}", cleaned.join(", ")));
    }

    let mut guard = BootGuardState::load(user_data);
    guard.reset_failures();
    let _ = guard.save(user_data);
    lines.push("Boot Guard crash counter reset.".into());
    Ok(lines.join("\n"))
}

pub fn action_open_logs_dir(user_data: &Path) -> Result<String, String> {
    let logs = user_data.join("logs");
    let _ = fs::create_dir_all(&logs);
    #[cfg(windows)]
    let res = Command::new("explorer.exe")
        .arg(&logs)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    #[cfg(target_os = "macos")]
    let res = Command::new("open")
        .arg(&logs)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let res = Command::new("xdg-open")
        .arg(&logs)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    res.map(|_| format!("Opened logs folder: {}", logs.display()))
        .map_err(|e| format!("Failed opening logs folder: {e}"))
}

pub fn build_summary_text(ctx: &RecoveryContext<'_>) -> String {
    let mut out = String::new();
    out.push_str("CIBYP Recovery & Boot Guard\n");
    out.push_str(&format!("Reason: {}\n", ctx.reason));
    out.push_str(&format!(
        "Integrity: {} (sealed={})\n",
        if ctx.caps.integrity_ok {
            "OK"
        } else {
            &ctx.caps.integrity_error
        },
        ctx.caps.sealed
    ));
    out.push_str(&format!(
        "Consecutive crashes: {} | Last target: {} ({})\n",
        ctx.guard.consecutive_failures,
        if ctx.guard.last_target_frontend.is_empty() {
            "none"
        } else {
            &ctx.guard.last_target_frontend
        },
        if ctx.guard.last_target_engine.is_empty() {
            "none"
        } else {
            &ctx.guard.last_target_engine
        }
    ));
    if !ctx.guard.last_error.is_empty() {
        let preview: String = ctx.guard.last_error.chars().take(240).collect();
        out.push_str(&format!("Last error: {preview}\n"));
    }
    out.push_str(&format!("User data: {}", ctx.user_data.display()));
    out
}

pub fn run_recovery_ui(ctx: &RecoveryContext<'_>) -> RecoveryAction {
    #[cfg(windows)]
    {
        win32_ui::show_recovery_dialog(ctx)
    }
    #[cfg(not(windows))]
    {
        tty_ui::show_recovery_menu(ctx)
    }
}

#[cfg(not(windows))]
mod tty_ui {
    use super::*;
    use std::io::{self, BufRead, IsTerminal, Write};

    #[cfg(target_os = "macos")]
    fn escape_applescript(input: &str) -> String {
        input
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n")
    }

    #[cfg(target_os = "macos")]
    fn show_macos_gui_dialog(ctx: &RecoveryContext<'_>) -> Option<RecoveryAction> {
        let mut status_note = String::new();
        loop {
            let mut prompt = build_summary_text(ctx);
            if !status_note.is_empty() {
                prompt.push_str("\n\nLast action: ");
                prompt.push_str(&status_note);
            }
            let escaped = escape_applescript(&prompt);
            let script = format!(
                concat!(
                    "set choice to choose from list {{",
                    "\"1. Safe Mode Launch (Rust Backend)\", ",
                    "\"2. Reset Custom CSS & Network Proxy\", ",
                    "\"3. Verify Integrity & Repair Runtime Cache\", ",
                    "\"4. Open Logs Folder\", ",
                    "\"5. Retry Normal Launch\", ",
                    "\"6. Exit\"",
                    "}} with title \"Could I Be Your Partner — Recovery\" ",
                    "with prompt \"{escaped}\" ",
                    "default items {{\"1. Safe Mode Launch (Rust Backend)\"}}\n",
                    "if choice is false then return \"CANCEL\"\n",
                    "return item 1 of choice"
                ),
                escaped = escaped
            );
            let out = Command::new("/usr/bin/osascript")
                .args(["-e", &script])
                .output()
                .ok()?;
            if !out.status.success() {
                return None;
            }
            let sel = String::from_utf8_lossy(&out.stdout).trim().to_owned();
            if sel.starts_with("1.") {
                let _ = action_prepare_safe_mode(ctx.user_data, ctx.caps.has_gui_v3);
                return Some(RecoveryAction::SafeModeLaunch);
            } else if sel.starts_with("2.") {
                status_note = action_reset_css_and_proxy(ctx.user_data)
                    .unwrap_or_else(|e| format!("Error: {e}"));
            } else if sel.starts_with("3.") {
                status_note = action_verify_and_repair(ctx.user_data, ctx.app_root)
                    .unwrap_or_else(|e| format!("Error: {e}"));
            } else if sel.starts_with("4.") {
                status_note = action_open_logs_dir(ctx.user_data)
                    .unwrap_or_else(|e| format!("Error: {e}"));
            } else if sel.starts_with("5.") {
                let mut guard = BootGuardState::load(ctx.user_data);
                guard.reset_failures();
                let _ = guard.save(ctx.user_data);
                return Some(RecoveryAction::RetryNormal);
            } else {
                return Some(RecoveryAction::Exit);
            }
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn show_linux_gui_dialog(ctx: &RecoveryContext<'_>) -> Option<RecoveryAction> {
        let has_display = std::env::var_os("DISPLAY").is_some_and(|v| !v.is_empty())
            || std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty());
        if !has_display {
            return None;
        }
        let mut status_note = String::new();
        loop {
            let mut prompt = build_summary_text(ctx);
            if !status_note.is_empty() {
                prompt.push_str("\n\nLast action: ");
                prompt.push_str(&status_note);
            }
            let zenity_out = Command::new("zenity")
                .args([
                    "--list",
                    "--title=Could I Be Your Partner — Recovery",
                    &format!("--text={prompt}"),
                    "--width=560",
                    "--height=380",
                    "--column=ID",
                    "--column=Action",
                    "1",
                    "Safe Mode Launch (Rust Backend)",
                    "2",
                    "Reset Custom CSS & Network Proxy",
                    "3",
                    "Verify Integrity & Repair Runtime Cache",
                    "4",
                    "Open Logs Folder",
                    "5",
                    "Retry Normal Launch",
                    "6",
                    "Exit",
                ])
                .output();
            let chosen = match zenity_out {
                Ok(out) if out.status.success() => {
                    Some(String::from_utf8_lossy(&out.stdout).trim().to_owned())
                }
                Ok(_) => return Some(RecoveryAction::Exit),
                Err(_) => {
                    let kd_out = Command::new("kdialog")
                        .args([
                            "--title",
                            "Could I Be Your Partner — Recovery",
                            "--menu",
                            &prompt,
                            "1",
                            "Safe Mode Launch (Rust Backend)",
                            "2",
                            "Reset Custom CSS & Network Proxy",
                            "3",
                            "Verify Integrity & Repair Runtime Cache",
                            "4",
                            "Open Logs Folder",
                            "5",
                            "Retry Normal Launch",
                            "6",
                            "Exit",
                        ])
                        .output()
                        .ok()?;
                    if !kd_out.status.success() {
                        return Some(RecoveryAction::Exit);
                    }
                    Some(String::from_utf8_lossy(&kd_out.stdout).trim().to_owned())
                }
            }?;
            match chosen.as_str() {
                "1" => {
                    let _ = action_prepare_safe_mode(ctx.user_data, ctx.caps.has_gui_v3);
                    return Some(RecoveryAction::SafeModeLaunch);
                }
                "2" => {
                    status_note = action_reset_css_and_proxy(ctx.user_data)
                        .unwrap_or_else(|e| format!("Error: {e}"));
                }
                "3" => {
                    status_note = action_verify_and_repair(ctx.user_data, ctx.app_root)
                        .unwrap_or_else(|e| format!("Error: {e}"));
                }
                "4" => {
                    status_note = action_open_logs_dir(ctx.user_data)
                        .unwrap_or_else(|e| format!("Error: {e}"));
                }
                "5" => {
                    let mut guard = BootGuardState::load(ctx.user_data);
                    guard.reset_failures();
                    let _ = guard.save(ctx.user_data);
                    return Some(RecoveryAction::RetryNormal);
                }
                _ => return Some(RecoveryAction::Exit),
            }
        }
    }

    pub fn show_recovery_menu(ctx: &RecoveryContext<'_>) -> RecoveryAction {
        if !io::stdin().is_terminal() {
            #[cfg(target_os = "macos")]
            if let Some(action) = show_macos_gui_dialog(ctx) {
                return action;
            }
            #[cfg(not(target_os = "macos"))]
            if let Some(action) = show_linux_gui_dialog(ctx) {
                return action;
            }
        }

        let mut status_note = String::new();
        loop {
            eprintln!("\n============================================================");
            eprintln!("{}", build_summary_text(ctx));
            if !status_note.is_empty() {
                eprintln!("\n[Result]\n{status_note}");
            }
            eprintln!("============================================================");
            eprintln!("  1) Safe Mode Launch (Rust Backend + Safe Frontend)");
            eprintln!("  2) Reset Custom CSS & Network Proxy");
            eprintln!("  3) Verify Integrity & Repair Runtime Components");
            eprintln!("  4) Open Logs Directory");
            eprintln!("  5) Retry Normal Launch");
            eprintln!("  6) Exit");
            eprint!("Select [1-6]: ");
            let _ = io::stderr().flush();

            let mut line = String::new();
            let stdin = io::stdin();
            if stdin.lock().read_line(&mut line).unwrap_or(0) == 0 {
                return RecoveryAction::Exit;
            }
            match line.trim() {
                "1" => {
                    let _ = action_prepare_safe_mode(ctx.user_data, ctx.caps.has_gui_v3);
                    return RecoveryAction::SafeModeLaunch;
                }
                "2" => {
                    status_note = match action_reset_css_and_proxy(ctx.user_data) {
                        Ok(msg) => msg,
                        Err(e) => format!("Error: {e}"),
                    };
                }
                "3" => {
                    status_note = match action_verify_and_repair(ctx.user_data, ctx.app_root) {
                        Ok(msg) => msg,
                        Err(e) => format!("Error: {e}"),
                    };
                }
                "4" => {
                    status_note = match action_open_logs_dir(ctx.user_data) {
                        Ok(msg) => msg,
                        Err(e) => format!("Error: {e}"),
                    };
                }
                "5" => {
                    let mut guard = BootGuardState::load(ctx.user_data);
                    guard.reset_failures();
                    let _ = guard.save(ctx.user_data);
                    return RecoveryAction::RetryNormal;
                }
                "6" | "q" | "Q" => return RecoveryAction::Exit,
                _ => status_note = "Please enter a number from 1 to 6.".into(),
            }
        }
    }
}

#[cfg(windows)]
mod win32_ui {
    use super::*;
    use std::cell::RefCell;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        COLOR_WINDOW, CreateFontW, DEFAULT_CHARSET, DEFAULT_PITCH, DeleteObject, FF_SWISS,
        FW_NORMAL, FW_SEMIBOLD, HFONT,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BS_DEFPUSHBUTTON, BS_PUSHBUTTON, CreateWindowExW, DefWindowProcW, DestroyWindow,
        DispatchMessageW, GetMessageW, GetSystemMetrics, IDC_ARROW, LoadCursorW,
        MB_ICONINFORMATION, MB_OK, MSG, MessageBoxW, PostQuitMessage, RegisterClassW,
        SM_CXSCREEN, SM_CYSCREEN, SW_SHOW, SendMessageW, SetWindowTextW, ShowWindow,
        TranslateMessage, WM_CLOSE, WM_COMMAND, WM_DESTROY, WM_SETFONT, WNDCLASSW, WS_CAPTION,
        WS_CHILD, WS_SYSMENU, WS_TABSTOP, WS_VISIBLE,
    };

    const SS_LEFT: u32 = 0x0000;
    const ID_SAFE_MODE: usize = 1001;
    const ID_RESET_CSS_PROXY: usize = 1002;
    const ID_VERIFY_REPAIR: usize = 1003;
    const ID_OPEN_LOGS: usize = 1004;
    const ID_RETRY_NORMAL: usize = 1005;
    const ID_EXIT: usize = 1006;

    struct DialogState {
        user_data: std::path::PathBuf,
        app_root: std::path::PathBuf,
        has_gui_v3: bool,
        status_hwnd: HWND,
        chosen: RecoveryAction,
    }

    thread_local! {
        static DLG_STATE: RefCell<Option<DialogState>> = const { RefCell::new(None) };
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn set_font(hwnd: HWND, font: HFONT) {
        if !hwnd.is_null() && !font.is_null() {
            unsafe {
                SendMessageW(hwnd, WM_SETFONT, font as WPARAM, 1);
            }
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_COMMAND => {
                let id = wparam & 0xFFFF;
                match id {
                    ID_SAFE_MODE => {
                        DLG_STATE.with(|cell| {
                            if let Some(ref mut st) = *cell.borrow_mut() {
                                let _ = action_prepare_safe_mode(&st.user_data, st.has_gui_v3);
                                st.chosen = RecoveryAction::SafeModeLaunch;
                            }
                        });
                        unsafe {
                            DestroyWindow(hwnd);
                        }
                        return 0;
                    }
                    ID_RESET_CSS_PROXY => {
                        let msg = DLG_STATE.with(|cell| {
                            cell.borrow()
                                .as_ref()
                                .map(|st| match action_reset_css_and_proxy(&st.user_data) {
                                    Ok(m) => m,
                                    Err(e) => format!("Failed: {e}"),
                                })
                                .unwrap_or_default()
                        });
                        update_status_and_notify(hwnd, &msg);
                        return 0;
                    }
                    ID_VERIFY_REPAIR => {
                        let msg = DLG_STATE.with(|cell| {
                            cell.borrow()
                                .as_ref()
                                .map(|st| match action_verify_and_repair(&st.user_data, &st.app_root) {
                                    Ok(m) => m,
                                    Err(e) => format!("Failed: {e}"),
                                })
                                .unwrap_or_default()
                        });
                        update_status_and_notify(hwnd, &msg);
                        return 0;
                    }
                    ID_OPEN_LOGS => {
                        let msg = DLG_STATE.with(|cell| {
                            cell.borrow()
                                .as_ref()
                                .map(|st| match action_open_logs_dir(&st.user_data) {
                                    Ok(m) => m,
                                    Err(e) => format!("Failed: {e}"),
                                })
                                .unwrap_or_default()
                        });
                        update_status_and_notify(hwnd, &msg);
                        return 0;
                    }
                    ID_RETRY_NORMAL => {
                        DLG_STATE.with(|cell| {
                            if let Some(ref mut st) = *cell.borrow_mut() {
                                let mut guard = BootGuardState::load(&st.user_data);
                                guard.reset_failures();
                                let _ = guard.save(&st.user_data);
                                st.chosen = RecoveryAction::RetryNormal;
                            }
                        });
                        unsafe {
                            DestroyWindow(hwnd);
                        }
                        return 0;
                    }
                    ID_EXIT => {
                        DLG_STATE.with(|cell| {
                            if let Some(ref mut st) = *cell.borrow_mut() {
                                st.chosen = RecoveryAction::Exit;
                            }
                        });
                        unsafe {
                            DestroyWindow(hwnd);
                        }
                        return 0;
                    }
                    _ => {}
                }
            }
            WM_CLOSE => {
                unsafe {
                    DestroyWindow(hwnd);
                }
                return 0;
            }
            WM_DESTROY => {
                unsafe {
                    PostQuitMessage(0);
                }
                return 0;
            }
            _ => {}
        }
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    fn update_status_and_notify(parent: HWND, message: &str) {
        let status_hwnd = DLG_STATE.with(|cell| {
            cell.borrow()
                .as_ref()
                .map(|st| st.status_hwnd)
                .unwrap_or(null_mut())
        });
        if !status_hwnd.is_null() {
            let w = wide(message);
            unsafe {
                SetWindowTextW(status_hwnd, w.as_ptr());
            }
        }
        let title = wide("CIBYP Recovery");
        let body = wide(message);
        unsafe {
            MessageBoxW(parent, body.as_ptr(), title.as_ptr(), MB_OK | MB_ICONINFORMATION);
        }
    }

    pub fn show_recovery_dialog(ctx: &RecoveryContext<'_>) -> RecoveryAction {
        unsafe {
            let hinst = GetModuleHandleW(null());
            let class_name = wide("CibypRecoveryDialogClass");
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinst,
                hIcon: null_mut(),
                hCursor: LoadCursorW(null_mut(), IDC_ARROW),
                hbrBackground: (COLOR_WINDOW + 1) as _,
                lpszMenuName: null(),
                lpszClassName: class_name.as_ptr(),
            };
            RegisterClassW(&wc);

            let width = 540;
            let height = 430;
            let x = (GetSystemMetrics(SM_CXSCREEN) - width).max(40) / 2;
            let y = (GetSystemMetrics(SM_CYSCREEN) - height).max(40) / 2;

            let title = wide("Could I Be Your Partner — Recovery");
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
                x.max(0),
                y.max(0),
                width,
                height,
                null_mut(),
                null_mut(),
                hinst,
                null(),
            );
            if hwnd.is_null() {
                return RecoveryAction::SafeModeLaunch;
            }

            let font_face = wide("Segoe UI");
            let title_font = CreateFontW(
                -18,
                0,
                0,
                0,
                FW_SEMIBOLD as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET as u32,
                0,
                0,
                0,
                (DEFAULT_PITCH | FF_SWISS) as u32,
                font_face.as_ptr(),
            );
            let body_font = CreateFontW(
                -14,
                0,
                0,
                0,
                FW_NORMAL as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET as u32,
                0,
                0,
                0,
                (DEFAULT_PITCH | FF_SWISS) as u32,
                font_face.as_ptr(),
            );

            let cls_static = wide("STATIC");
            let cls_button = wide("BUTTON");

            let hdr_text = wide("CIBYP Boot Guard & Recovery");
            let hdr = CreateWindowExW(
                0,
                cls_static.as_ptr(),
                hdr_text.as_ptr(),
                WS_CHILD | WS_VISIBLE | SS_LEFT,
                20,
                16,
                480,
                26,
                hwnd,
                null_mut(),
                hinst,
                null(),
            );
            set_font(hdr, title_font);

            let summary = wide(&build_summary_text(ctx));
            let status_hwnd = CreateWindowExW(
                0,
                cls_static.as_ptr(),
                summary.as_ptr(),
                WS_CHILD | WS_VISIBLE | SS_LEFT,
                20,
                48,
                480,
                110,
                hwnd,
                null_mut(),
                hinst,
                null(),
            );
            set_font(status_hwnd, body_font);

            let buttons: &[(usize, &str, bool)] = &[
                (ID_SAFE_MODE, "Safe Mode Launch (Rust Backend + V3 GUI)", true),
                (ID_RESET_CSS_PROXY, "Reset Custom CSS && Network Proxy", false),
                (ID_VERIFY_REPAIR, "Verify Integrity && Clean Corrupted Runtime Cache", false),
                (ID_OPEN_LOGS, "Open Logs Folder", false),
                (ID_RETRY_NORMAL, "Retry Normal Launch", false),
                (ID_EXIT, "Exit", false),
            ];
            for (idx, &(id, label, is_default)) in buttons.iter().enumerate() {
                let y_pos = 168 + (idx as i32) * 36;
                let style = WS_CHILD
                    | WS_VISIBLE
                    | WS_TABSTOP
                    | if is_default {
                        BS_DEFPUSHBUTTON as u32
                    } else {
                        BS_PUSHBUTTON as u32
                    };
                let wlabel = wide(label);
                let btn = CreateWindowExW(
                    0,
                    cls_button.as_ptr(),
                    wlabel.as_ptr(),
                    style,
                    20,
                    y_pos,
                    480,
                    30,
                    hwnd,
                    id as _,
                    hinst,
                    null(),
                );
                set_font(btn, body_font);
            }

            DLG_STATE.with(|cell| {
                *cell.borrow_mut() = Some(DialogState {
                    user_data: ctx.user_data.to_path_buf(),
                    app_root: ctx.app_root.to_path_buf(),
                    has_gui_v3: ctx.caps.has_gui_v3,
                    status_hwnd,
                    chosen: RecoveryAction::Exit,
                });
            });

            ShowWindow(hwnd, SW_SHOW);
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            if !title_font.is_null() {
                DeleteObject(title_font as _);
            }
            if !body_font.is_null() {
                DeleteObject(body_font as _);
            }
        }

        DLG_STATE.with(|cell| {
            cell.borrow_mut()
                .take()
                .map(|st| st.chosen)
                .unwrap_or(RecoveryAction::Exit)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reset_css_and_proxy_backs_up_and_clears_settings() {
        let dir = std::env::temp_dir().join(format!(
            "cibyp-launcher-rec-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("data")).unwrap();
        let settings_path = dir.join("data").join("settings.json");
        fs::write(
            &settings_path,
            serde_json::to_vec_pretty(&json!({
                "customCss": "body { display: none; }",
                "appearance": { "customCss": "broken", "theme": "pink" },
                "proxy": { "mode": "manual", "http": "http://127.0.0.1:9999", "enabled": true }
            }))
            .unwrap(),
        )
        .unwrap();

        let msg = action_reset_css_and_proxy(&dir).unwrap();
        assert!(msg.contains("Cleared custom CSS"));
        assert!(dir.join("data").join("settings.json.recovery.bak").is_file());
        let after = read_json_or(&settings_path, json!({}));
        assert_eq!(after["customCss"], "");
        assert_eq!(after["appearance"]["customCss"], "");
        assert_eq!(after["appearance"]["theme"], "pink");
        assert_eq!(after["proxy"]["mode"], "system");
        assert_eq!(after["proxy"]["http"], "");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prepare_safe_mode_sets_rust_and_resets_guard() {
        let dir = std::env::temp_dir().join(format!(
            "cibyp-launcher-safe-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("data")).unwrap();
        let mut guard = BootGuardState::fresh();
        guard.record_outcome(1, 100, "crash".into());
        guard.save(&dir).unwrap();

        action_prepare_safe_mode(&dir, true).unwrap();
        let settings = read_json_or(&dir.join("data").join("settings.json"), json!({}));
        assert_eq!(settings["runtime"]["backendEngine"], "rust");
        assert_eq!(settings["appearance"]["frontend"], "v3");
        let after_guard = BootGuardState::load(&dir);
        assert_eq!(after_guard.consecutive_failures, 0);
        assert!(after_guard.safe_mode_active);
        let _ = fs::remove_dir_all(&dir);
    }
}
