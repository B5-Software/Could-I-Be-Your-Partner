// SPDX-License-Identifier: GPL-3.0-or-later
//! CIBYP V3 — 100% pure-Rust native Win32 GUI (zero wry / zero Tauri / zero WebView2 in main window).
//! Standalone window-class Web tools spawn on-demand via `--webview-surface <page>`.
#![cfg_attr(not(test), windows_subsystem = "windows")]
mod anim;
mod app;
mod assets;
mod controls;
mod desktop_io;
mod desktop_metrics;
mod desktop_pipe;
mod i18n;
mod landscape;
mod media;
mod paint;
mod pipe;
mod profile;
mod state;
mod term;
mod ui;
mod ui_types;
mod webview_window;

use app::App;
use paint::{Canvas, px, wide};
use state::State;
use std::{
    cell::RefCell,
    path::PathBuf,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{HiDpi::*, WindowsAndMessaging::*},
};

thread_local! {
    static UI: RefCell<Option<App>> = const { RefCell::new(None) };
}

unsafe extern "system" fn procedure(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_ERASEBKGND => return 1,
            WM_NCCALCSIZE if w != 0 => {
                if IsZoomed(hwnd) != 0 {
                    let params = &mut *(l as *mut NCCALCSIZE_PARAMS);
                    let mut info = MONITORINFO {
                        cbSize: size_of::<MONITORINFO>() as _,
                        ..Default::default()
                    };
                    if GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info)
                        != 0
                    {
                        params.rgrc[0] = info.rcWork;
                    }
                }
                return 0;
            }
            WM_GETMINMAXINFO => {
                let m = &mut *(l as *mut MINMAXINFO);
                let dpi = GetDpiForWindow(hwnd).max(96) as i32;
                m.ptMinTrackSize = POINT {
                    x: px(720, dpi),
                    y: px(520, dpi),
                };
                return 0;
            }
            WM_CTLCOLOREDIT => return controls::set_edit_colors(w as HDC),
            WM_TIMER if w == 501 => {
                KillTimer(hwnd, w);
                PostMessageW(hwnd, WM_CLOSE, 0, 0);
                return 0;
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                return 0;
            }
            _ => (),
        }
        let handled = UI.with(|ui| {
            ui.try_borrow_mut()
                .ok()
                .and_then(|mut state| state.as_mut()?.handle(msg, w, l))
        });
        if let Some(v) = handled {
            return v;
        }
        DefWindowProcW(hwnd, msg, w, l)
    }
}

fn start(s: State, hidden: bool, test_mode: bool) {
    let profile = std::env::var_os("CIBYP_USER_DATA").map(PathBuf::from);
    if test_mode
        && !profile
            .as_ref()
            .is_some_and(|p| p.join(".v3-test-profile").is_file())
    {
        eprintln!("--desktop-test/--native-test requires an isolated .v3-test-profile");
        std::process::exit(1);
    }
    let dir = profile.clone().unwrap_or_else(|| {
        PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("CIBYP")
    });
    if !hidden && !test_mode && !s.preview && app::focus_existing_window(&dir) {
        return;
    }

    unsafe {
        let module = GetModuleHandleW(null());
        let name = wide("CIBYPNativeV3");
        let class = WNDCLASSW {
            style: CS_DBLCLKS,
            lpfnWndProc: Some(procedure),
            hInstance: module,
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            lpszClassName: name.as_ptr(),
            ..Default::default()
        };
        assert_ne!(RegisterClassW(&class), 0);
        let dpi = GetDpiForSystem() as i32;
        let mut work = RECT::default();
        SystemParametersInfoW(SPI_GETWORKAREA, 0, (&mut work as *mut RECT).cast(), 0);
        let w = px(1280, dpi).min(work.right - work.left - px(36, dpi));
        let h = px(820, dpi).min(work.bottom - work.top - px(40, dpi));
        let hwnd = CreateWindowExW(
            if test_mode {
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
            } else {
                0
            },
            name.as_ptr(),
            wide("CIBYP · V3 原生").as_ptr(),
            WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            if test_mode {
                -24000
            } else {
                (work.left + work.right - w) / 2
            },
            if test_mode {
                -24000
            } else {
                (work.bottom + work.top - h) / 2
            },
            w,
            h,
            null_mut(),
            null_mut(),
            module,
            null(),
        );
        assert!(!hwnd.is_null());
        if !hidden && !test_mode && !s.preview {
            app::write_window_marker(&dir, hwnd);
        }
        let mut client = App::new(hwnd, s, profile, test_mode);
        client.connect();
        UI.with(|ui| *ui.borrow_mut() = Some(client));
        SetWindowPos(
            hwnd,
            null_mut(),
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
        if hidden {
            let dc = GetDC(hwnd);
            UI.with(|ui| ui.borrow_mut().as_mut().unwrap().draw(dc));
            ReleaseDC(hwnd, dc);
            SetTimer(hwnd, 502, 5000, None);
            SetTimer(hwnd, 503, 11000, None);
            SetTimer(hwnd, 501, 12000, None);
        } else if test_mode {
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            UpdateWindow(hwnd);
        } else {
            // Double ShowWindow ensures a parent's STARTF_USESHOWWINDOW=SW_HIDE never traps us hidden.
            ShowWindow(hwnd, SW_SHOW);
            ShowWindow(hwnd, SW_SHOW);
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
            UpdateWindow(hwnd);
        }
        let mut msg = MSG::default();
        let mut running = true;
        while running {
            let animating = UI.with(|ui| ui.borrow().as_ref().is_some_and(App::is_animating));
            if animating {
                // Bound input work so a streaming session cannot starve the next frame.
                for _ in 0..64 {
                    if PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) == 0 {
                        break;
                    }
                    if msg.message == WM_QUIT {
                        running = false;
                        break;
                    }
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                if !running {
                    break;
                }
                if windows_sys::Win32::Graphics::Dwm::DwmFlush() != 0 {
                    std::thread::sleep(std::time::Duration::from_millis(8));
                }
                UI.with(|ui| {
                    if let Some(app) = ui.borrow_mut().as_mut() {
                        app.tick_frame();
                    }
                });
                // WM_PAINT re-enters procedure() synchronously. Release the App
                // borrow first, otherwise DefWindowProc validates an undrawn frame.
                UpdateWindow(hwnd);
            } else {
                let res = GetMessageW(&mut msg, null_mut(), 0, 0);
                if res <= 0 {
                    break;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        UI.with(|ui| ui.borrow_mut().take());
        if !hidden && !test_mode {
            app::clear_window_marker(&dir);
        }
    }
}

fn main() {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let args: Vec<_> = std::env::args().collect();
    let has = |key: &str| args.iter().any(|s| s == key);
    let value = |key: &str| {
        args.iter()
            .position(|s| s == key)
            .and_then(|i| args.get(i + 1))
    };
    if let Some(path) = value("--licenses") {
        std::fs::write(path, paint::LICENSE).unwrap();
        return;
    }
    if let Some(dir) = value("--export-landscapes") {
        landscape::export(std::path::Path::new(dir)).expect("export V3 illustrations");
        return;
    }
    // On-demand raw COM WebView2 subprocess for window-class tools (zero wry / zero Tauri).
    if let Some(page) = value("--webview-surface") {
        let query = value("--query").map(String::as_str).unwrap_or("");
        let url = value("--url").map(String::as_str);
        let test_result = value("--surface-test").map(std::path::Path::new);
        if let Err(error) = webview_window::run_surface(page, query, url, test_result) {
            let message = format!("独立窗口启动失败 ({page})\n{error}");
            if test_result.is_some() {
                if let Some(path) = test_result {
                    let _ = std::fs::write(
                        path,
                        serde_json::json!({"ok": false, "page": page, "errors": [message]})
                            .to_string(),
                    );
                }
            } else {
                unsafe {
                    MessageBoxW(
                        null_mut(),
                        wide(&message).as_ptr(),
                        wide("CIBYP").as_ptr(),
                        MB_ICONERROR,
                    );
                }
            }
            std::process::exit(1);
        }
        return;
    }

    let mut s = if has("--preview") || has("--snapshot") {
        State::fixture(has("--chat"))
    } else {
        State::new()
    };
    s.dark = has("--dark");
    if let Some(session) = std::env::var_os("CIBYP_V3_SESSION")
        .and_then(|v| v.into_string().ok())
        .filter(|v| !v.is_empty())
    {
        s.key = session;
    }
    if let Some(file) = value("--snapshot") {
        let dpi = value("--dpi")
            .and_then(|x| x.parse().ok())
            .unwrap_or(96i32)
            .clamp(96, 240);
        let (w, h) = if has("--small") {
            (716, 560)
        } else {
            (1280, 820)
        };
        let mut c = Canvas::new(px(w, dpi), px(h, dpi), dpi).unwrap();
        ui::render(&mut c, &mut s, false, true);
        c.save(file).unwrap();
        return;
    }
    let test_mode = has("--desktop-test") || has("--native-test");
    start(
        s,
        has("--hidden-test") && std::env::var_os("CIBYP_USER_DATA").is_some(),
        test_mode,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "manual release-mode benchmark, includes GDI completion"]
    fn measure_native_frames() {
        let mut state = State::fixture(true);
        let mut canvas = Canvas::new(1800, 1150, 120).unwrap();
        for page in [state::Page::Chat, state::Page::Settings] {
            state.page = page;
            state.setting_cat = "theme".into();
            ui::render(&mut canvas, &mut state, false, true);
            let mut times = Vec::new();
            for frame in 0..120 {
                state.anim.sidebar_w = 264.0 * ((frame % 40) as f32 / 20.0 - 1.0).abs();
                let begin = std::time::Instant::now();
                ui::render(&mut canvas, &mut state, false, false);
                unsafe { windows_sys::Win32::Graphics::Gdi::GdiFlush(); }
                times.push(begin.elapsed().as_micros());
            }
            times.sort_unstable();
            eprintln!("{page:?}: median {} us, p95 {} us", times[60], times[114]);
        }
    }
    #[test]
    fn settings_rail_and_long_page_scroll_independently() {
        let mut state = State::fixture(false);
        state.page = state::Page::Settings;
        state.setting_cat = "llm".into();
        state.setting_fields = (0..45).map(|i| state::SettingField { path: format!("llm.field{i}"), label: format!("项目 {i}"), category: "llm".into(), kind: "string".into(), ..Default::default() }).collect();
        let mut canvas = Canvas::new(1160, 720, 96).unwrap();
        ui::render(&mut canvas, &mut state, false, true);
        assert!(state.setting_rail_max > 0 && state.setting_content_max > 0);
        state.mouse = (state.setting_rail_rect.x + 5, state.setting_rail_rect.y + 10);
        ui::scroll(&mut canvas, &mut state, -120);
        assert!(state.setting_rail_scroll > 0);
        assert_eq!(state.setting_content_scroll, 0);
        let rail = state.setting_rail_scroll;
        state.mouse = (state.setting_content_rect.x + 5, state.setting_content_rect.y + 10);
        ui::scroll(&mut canvas, &mut state, -100000);
        ui::render(&mut canvas, &mut state, false, true);
        assert_eq!(state.setting_rail_scroll, rail);
        assert_eq!(state.setting_content_scroll, state.setting_content_max);
        assert!(state.hits.iter().any(|(b, action)| b.w > 0 && b.h > 0 && matches!(action, state::Action::InlineFocus(state::InlineTarget::Setting(path, _), _) if path == "llm.field44")));
    }

    #[test]
    fn native_monitor_samples_current_process_with_a_cpu_baseline() {
        let mut monitor = desktop_metrics::Monitor::default();
        let pid = std::process::id();
        monitor.sample(&[pid, pid]);
        assert_eq!(monitor.processes.iter().filter(|r| r.pid == pid).count(), 1);
        assert!(monitor.processes.iter().any(|r| r.pid == pid && r.private.is_some_and(|n| n > 0.0)));
        std::thread::sleep(std::time::Duration::from_millis(20));
        monitor.sample(&[pid]);
        assert!(monitor.cpu.is_some());
        assert_eq!(monitor.history.len(), 2);
    }
    #[test]
    fn long_reasoning_scrolls_without_moving_chat() {
        let mut state = State::fixture(true);
        let mut c = Canvas::new(1180, 730, 96).unwrap();
        let delta = |text: String| state::Frame {
            key: "0".into(),
            kind: "delta".into(),
            reasoning: text,
            ..Default::default()
        };
        state.apply(delta("思考🚀和推导过程\n".repeat(100000)));
        ui::render(&mut c, &mut state, false, true);
        let m = state.msgs.last().unwrap();
        assert!(m.pane.starts.len() > 500);
        assert!(m.pane.painted > 0 && m.pane.painted < 6);
        assert_eq!(
            (0..m.pane.starts.len())
                .map(|i| m.block(i))
                .collect::<String>(),
            m.reasoning
        );
        let b = m.pane.rect;
        state.mouse = (b.x + 20, b.y + 80);
        ui::scroll(&mut c, &mut state, 140);
        let inner = state.msgs.last().unwrap().pane.anchor.unwrap();
        state.apply(delta("下一行".into()));
        ui::render(&mut c, &mut state, false, true);
        assert_eq!(state.msgs.last().unwrap().pane.anchor, Some(inner));
        assert!(state.anchor.is_none());
    }
    #[test]
    fn long_chat_keeps_anchor_and_bounds_layout() {
        let mut state = State::fixture(true);
        let mut c = Canvas::new(1180, 730, 96).unwrap();
        for n in 0..10000 {
            state.msgs.push(state::Entry {
                role: "assistant".into(),
                text: format!("消息 {n}\n第二行"),
                ..Default::default()
            })
        }
        ui::render(&mut c, &mut state, false, true);
        assert!(state.drawn > 0 && state.drawn < 20);
        assert!(state.msgs.iter().filter(|m| m.measured.is_some()).count() < 20);
        state.mouse = (580, 330);
        ui::scroll(&mut c, &mut state, 710);
        ui::render(&mut c, &mut state, false, true);
        let anchor = state.anchor.unwrap();
        state.lines = 5;
        state.apply(state::Frame {
            key: state.key.clone(),
            kind: "delta".into(),
            text: "新增".into(),
            ..Default::default()
        });
        ui::render(&mut c, &mut state, false, true);
        assert_eq!(state.anchor, Some(anchor));
        assert!(state.drawn < 20)
    }

    #[test]
    fn all_settings_categories_render_without_panic_or_stubs() {
        const CATEGORIES: &[&str] = &[
            "overview", "ai", "babe", "user", "automatic-memory", "llm", "decision",
            "context", "artifacts", "history-management", "image", "usage", "budget",
            "wallet", "theme", "animations", "fonts", "language", "tui", "voice", "ime",
            "notifications", "mcp", "email", "fedikitten", "cibypim", "webcontrol",
            "devices", "playwright", "automation", "plugins", "terminal", "sandbox",
            "runtime", "security", "network", "network-privacy", "entropy", "firmware",
            "resources", "environment", "debug", "logs", "app-data", "updates",
        ];
        let mut canvas = Canvas::new(1180, 760, 96).unwrap();
        for cat in CATEGORIES {
            let mut state = State::fixture(false);
            state.page = state::Page::Settings;
            state.setting_cat = (*cat).into();
            state.apply(serde_json::from_value(serde_json::json!({
                "type": "rich_section",
                "section": {
                    "category": cat,
                    "title": format!("分区 {cat}"),
                    "active_tab": "main",
                    "tabs": [{"id": "main", "label": "概览"}],
                    "kpis": [{"label": "状态", "value": "正常", "tone": "green"}],
                    "toolbar": [{"label": "刷新", "action": "refresh"}],
                    "rows": [{"id": "r1", "label": "条目一", "detail": "详情说明", "badge": "已启用", "toggle": true}]
                }
            })).unwrap());
            ui::render(&mut canvas, &mut state, false, true);
            assert!(state.hits.len() > 2, "settings category {cat} produced too few hits");
        }
        assert_eq!(CATEGORIES.len(), 45);
    }

    #[test]
    fn new_modals_render_without_panic() {
        let mut canvas = Canvas::new(1180, 760, 96).unwrap();
        let modals = [
            state::Modal::Form,
            state::Modal::Interaction,
            state::Modal::QuickDelete,
            state::Modal::Tarot,
            state::Modal::Camera,
            state::Modal::QuantSub,
            state::Modal::QuickOpen,
            state::Modal::Onboarding,
            state::Modal::PendingRecovery,
            state::Modal::CloseToTray,
            state::Modal::ImagePreview,
            state::Modal::SubAgent,
        ];
        for modal in modals {
            let mut state = State::fixture(true);
            state.modal = modal;
            if modal == state::Modal::Form {
                state.apply(serde_json::from_value(serde_json::json!({
                    "type": "form_open",
                    "form": {
                        "id": "wallet_create",
                        "title": "创建钱包",
                        "category": "wallet",
                        "action": "wallet:create",
                        "fields": [
                            {"name": "label", "label": "名称", "kind": "text", "value": "主钱包"},
                            {"name": "network", "label": "网络", "kind": "select", "value": "eth", "options": [{"value": "eth", "label": "Ethereum"}]}
                        ]
                    }
                })).unwrap());
            } else if modal == state::Modal::QuantSub {
                state.quant_ext.sub_modal = "risk";
                state.quant_ext.sub_section = ui_types::RichSection {
                    title: "风控参数".into(),
                    rows: vec![ui_types::RichRow { label: "最大敞口".into(), detail: "10000".into(), ..Default::default() }],
                    ..Default::default()
                };
            }
            ui::render(&mut canvas, &mut state, false, true);
        }
        for kind in ["questions", "tool-auth", "ds-approval", "game-invite"] {
            let mut state = State::fixture(true);
            state.modal = state::Modal::Interaction;
            *state.interaction = ui_types::InteractionState {
                source: "superagent".into(),
                kind: kind.into(),
                title: format!("交互 {kind}"),
                detail: "请确认此操作".into(),
                game_name: "三国杀".into(),
                questions: vec![ui_types::QuestionItem {
                    id: "q1".into(),
                    prompt: "请选择模式".into(),
                    options: vec![ui_types::QuestionOption { id: "a".into(), label: "标准".into() }],
                    ..Default::default()
                }],
                ..Default::default()
            };
            ui::render(&mut canvas, &mut state, false, true);
        }
    }

    #[test]
    fn workspace_dock_and_secondary_pages_render_without_panic() {
        let mut canvas = Canvas::new(1180, 760, 96).unwrap();
        for rail in 0..4u8 {
            let mut state = State::fixture(false);
            state.page = state::Page::Code;
            state.code_ext.rail_tab = rail;
            state.code_ext.tabs.push(ui_types::CodeTab {
                path: "src/main.rs".into(),
                name: "main.rs".into(),
                content: "fn main() {}\n".into(),
                dirty: rail == 2,
                ..Default::default()
            });
            state.code_ext.changes.push(ui_types::CodeChangeItem {
                id: "c1".into(),
                path: "src/main.rs".into(),
                status: "modified".into(),
                summary: "更新入口".into(),
                diff: "+fn main() {}\n".into(),
            });
            ui::render(&mut canvas, &mut state, false, true);
        }
        for sub_tab in 0..6u8 {
            let mut state = State::fixture(false);
            state.page = state::Page::Quant;
            state.quant_ext.sub_tab = sub_tab;
            state.quant_candles = vec![(100.0, 105.0, 98.0, 103.0), (103.0, 106.0, 101.0, 102.0)];
            state.quant_ext.volumes = vec![12.0, 18.0];
            ui::render(&mut canvas, &mut state, false, true);
        }
        for page in [
            state::Page::SuperAgent,
            state::Page::Babe,
            state::Page::Tools,
            state::Page::Skills,
            state::Page::Knowledge,
            state::Page::Memory,
            state::Page::Automation,
            state::Page::History,
            state::Page::About,
        ] {
            let mut state = State::fixture(true);
            state.page = page;
            if page == state::Page::Babe {
                state.babe_rel_open = true;
                state.chat_ext.babe_memories.push(ui_types::BabeMemory {
                    id: "m1".into(),
                    kind: "memory".into(),
                    content: "喜欢喝冰美式".into(),
                    ..Default::default()
                });
            }
            ui::render(&mut canvas, &mut state, false, true);
        }
        for dock in [ui_types::DockPanel::Cas, ui_types::DockPanel::Canvas, ui_types::DockPanel::Spreadsheet] {
            let mut state = State::fixture(true);
            state.page = state::Page::Chat;
            state.dock.active = dock;
            state.chat_ext.popover_kind = "mention";
            state.chat_ext.popover_items.push(ui_types::MentionItem {
                kind: "file".into(),
                id: "README.md".into(),
                label: "README.md".into(),
                ..Default::default()
            });
            ui::render(&mut canvas, &mut state, false, true);
        }
    }

    #[test]
    fn frame_apply_preserves_nested_form_and_rich_section_fields() {
        let mut state = State::new();
        state.apply(serde_json::from_value(serde_json::json!({
            "type": "form_open",
            "id": "outer-id",
            "title": "outer-title",
            "error": "outer-error",
            "form": {
                "id": "inner-form",
                "title": "内部表单标题",
                "error": "内部错误提示",
                "category": "wallet",
                "action": "wallet:unlock"
            }
        })).unwrap());
        assert_eq!(state.form.id, "inner-form");
        assert_eq!(state.form.title, "内部表单标题");
        assert_eq!(state.form.error, "内部错误提示");
        state.apply(serde_json::from_value(serde_json::json!({
            "type": "rich_section",
            "title": "outer-section-title",
            "section": {
                "category": "wallet",
                "title": "钱包管理"
            }
        })).unwrap());
        assert_eq!(state.rich_sections.get("wallet").unwrap().title, "钱包管理");
    }

    #[test]
    fn chat_search_overlay_effort_preserve_and_caches() {
        let mut canvas = Canvas::new(1180, 760, 96).unwrap();
        for page in [state::Page::Chat, state::Page::Babe, state::Page::Code] {
            let mut state = State::fixture(page != state::Page::Code);
            state.page = page;
            state.chat_search_open = true;
            state.chat_search_query = "关键词".into();
            ui::render(&mut canvas, &mut state, false, true);
            assert!(state.hits.iter().any(|(_, a)| matches!(a, state::Action::InlineFocus(state::InlineTarget::ChatSearch, _))));
            assert!(state.hits.iter().any(|(_, a)| matches!(a, state::Action::ChatSearchPrev)));
            assert!(state.hits.iter().any(|(_, a)| matches!(a, state::Action::ChatSearchNext)));
        }

        let mut state = State::new();
        state.key = "v3:effort-test".into();
        state.session_variants = vec![
            state::ReasoningVariant { id: "off".into(), label: "关闭".into() },
            state::ReasoningVariant { id: "high".into(), label: "高".into() },
        ];
        state.effort = "high".into();
        state.anim.effort_pos = state.effort_ratio();
        state.apply(serde_json::from_value(serde_json::json!({
            "type": "view",
            "key": "v3:effort-test",
            "effort": ""
        })).unwrap());
        assert_eq!(state.effort, "high");
        assert!((state.anim.effort_pos - 1.0).abs() < 0.001);

        // Render welcome home stage twice to exercise logo + 9-slice shadow caches cleanly.
        let mut home = State::fixture(false);
        home.page = state::Page::Chat;
        ui::render(&mut canvas, &mut home, false, true);
        ui::render(&mut canvas, &mut home, false, true);
    }
}
