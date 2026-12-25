// SPDX-License-Identifier: GPL-3.0-or-later
//! CIBYP V3 — 100% pure-Rust native Win32 GUI (zero wry / zero Tauri / zero WebView2 in main window).
//! Standalone window-class Web tools spawn on-demand via `--webview-surface <page>`.
#![cfg_attr(not(test), windows_subsystem = "windows")]
mod anim;
mod app;
mod assets;
mod camera;
mod controls;
mod desktop_io;
mod desktop_metrics;
mod desktop_pipe;
mod i18n;
mod ime;
mod landscape;
mod media;
mod paint;
mod pipe;
mod profile;
mod splash;
mod state;
mod term;
mod tray_daemon;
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
            WM_CTLCOLOREDIT | WM_CTLCOLORSTATIC => return controls::set_edit_colors(w as HDC, l as HWND),
            WM_TIMER if w == 501 => {
                KillTimer(hwnd, w);
                PostMessageW(hwnd, WM_CLOSE, 0, 0);
                return 0;
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                return 0;
            }
            app::TRAY_MENU_OPEN => {
                let menu = CreatePopupMenu();
                if !menu.is_null() {
                    let visible = IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0;
                    AppendMenuW(menu, MF_STRING, app::TRAY_CMD_SHOW as usize, wide(crate::i18n::tr("tray.openWindow")).as_ptr());
                    if visible {
                        AppendMenuW(menu, MF_STRING, app::TRAY_CMD_HIDE as usize, wide(crate::i18n::tr("tray.hideToTray")).as_ptr());
                    }
                    AppendMenuW(menu, MF_SEPARATOR, 0, null());
                    AppendMenuW(menu, MF_STRING, app::TRAY_CMD_QUIT as usize, wide(crate::i18n::tr("tray.quitApp")).as_ptr());
                    let mut pt = POINT::default();
                    GetCursorPos(&mut pt);
                    SetForegroundWindow(hwnd);
                    let cmd = TrackPopupMenu(
                        menu,
                        TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY | TPM_BOTTOMALIGN,
                        pt.x,
                        pt.y,
                        0,
                        hwnd,
                        null(),
                    ) as u32;
                    PostMessageW(hwnd, WM_NULL, 0, 0);
                    DestroyMenu(menu);
                    if cmd != 0 {
                        UI.with(|ui| {
                            if let Ok(mut state) = ui.try_borrow_mut()
                                && let Some(app) = state.as_mut()
                            {
                                app.handle_tray_menu_cmd(cmd);
                            }
                        });
                    }
                }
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

fn start(s: State, hidden: bool, test_mode: bool, no_splash: bool) {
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
        let reference = test_mode && std::env::args().any(|arg| arg == "--v2-reference");
        let (w, h) = if reference {
            // Off-screen only. Match the Electron reference viewport at the current DPI.
            (px(1440, dpi), 942 * dpi / 96)
        } else {
            (px(1280, dpi).min(work.right - work.left - px(36, dpi)),
             px(820, dpi).min(work.bottom - work.top - px(40, dpi)))
        };
        let hwnd = CreateWindowExW(
            if test_mode {
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
            } else {
                0
            },
            name.as_ptr(),
            wide("Could I Be Your Partner").as_ptr(),
            (if reference { WS_POPUP } else { WS_OVERLAPPEDWINDOW }) | WS_CLIPCHILDREN,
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
        let mut owned_icons = Vec::new();
        if !hidden && !test_mode {
            let (big, own_big) = app::create_app_icon(GetSystemMetrics(SM_CXICON).clamp(32, 64) as usize);
            let (small, own_small) = app::create_app_icon(GetSystemMetrics(SM_CXSMICON).clamp(16, 32) as usize);
            SendMessageW(hwnd, WM_SETICON, ICON_BIG as _, big as _);
            SendMessageW(hwnd, WM_SETICON, ICON_SMALL as _, small as _);
            if own_big { owned_icons.push(big); }
            if own_small { owned_icons.push(small); }
        }
        if !hidden && !test_mode && !s.preview {
            app::write_window_marker(&dir, hwnd);
        }
        let use_splash = !hidden && !test_mode && !s.preview && !no_splash;
        if use_splash {
            splash::open(hwnd, &dir);
        }
        let mut client = App::new(hwnd, s, profile, hidden, test_mode, use_splash);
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
            // A hidden console can supply SW_HIDE for the first ShowWindow.
            // The off-screen window still needs visible child EDIT controls.
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            UpdateWindow(hwnd);
        } else if !use_splash {
            // Double ShowWindow ensures a parent's STARTF_USESHOWWINDOW=SW_HIDE never traps us hidden.
            ShowWindow(hwnd, SW_SHOW);
            ShowWindow(hwnd, SW_SHOW);
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
            UpdateWindow(hwnd);
        }
        let mut msg = MSG::default();
        loop {
            let paced = UI.with(|ui| ui.borrow().as_ref().is_some_and(App::needs_frame));
            if paced {
                let mut drain = || -> bool {
                    // Bound input work so a streaming session cannot starve the next vblank.
                    for _ in 0..64 {
                        if PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) == 0 {
                            break;
                        }
                        if msg.message == WM_QUIT {
                            return false;
                        }
                        if msg.message == WM_PAINT && msg.hwnd == hwnd {
                            ValidateRect(hwnd, null());
                            UI.with(|ui| {
                                if let Some(app) = ui.borrow_mut().as_mut() {
                                    app.mark_pending_present();
                                }
                            });
                            continue;
                        }
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                    true
                };
                if !drain() {
                    break;
                }
                if windows_sys::Win32::Graphics::Dwm::DwmFlush() != 0 {
                    std::thread::sleep(std::time::Duration::from_millis(8));
                }
                // Pull the freshest drag/wheel/stream delta into this vblank.
                if !drain() {
                    break;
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
        splash::close();
        UI.with(|ui| ui.borrow_mut().take());
        for icon in owned_icons {
            DestroyIcon(icon);
        }
        if !hidden && !test_mode {
            app::clear_window_marker(&dir);
        }
    }
}

fn main() {
    crate::i18n::init_from_args_or_settings();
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
    if has("--tray") {
        tray_daemon::run();
        return;
    }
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
            let message = crate::i18n::tf("v3.error.surfaceLaunchFailed", &[("page", page), ("error", &error.to_string())]);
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
        has("--no-splash"),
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

        // Rich 12-message CJK + Markdown + Code + Tool Call chat benchmark
        let mut rich = State::fixture(false);
        rich.page = state::Page::Chat;
        for i in 0..6 {
            rich.msgs.push(state::Entry {
                role: "user".into(),
                text: format!("第 {i} 轮提问：请帮我分析一下 Rust 渲染管线的帧率瓶颈与阴影合成性能。"),
                time: "21:30".into(),
                ..Default::default()
            });
            rich.msgs.push(state::Entry {
                role: "tool".into(),
                tool_name: "readFile".into(),
                tool_status: if i == 5 { "running".into() } else { "done".into() },
                text: format!("readFile   path: native/gui-v3/src/paint.rs (step {i})"),
                detail: "{}".into(),
                ..Default::default()
            });
            rich.msgs.push(state::Entry {
                role: "assistant".into(),
                text: format!(
                    "### 分析结论 {i}\n\n我们把热路径拆成了三部分：**文本光栅缓存**、**SWAR 预乘混合** 与 **DWM 单帧垂直同步**。\n\n```rust\nlet k = 1.0 - (-dt_ms / tau).exp();\n```\n\n- 减少每帧 `GdiFlush` 调用\n- 复用离屏 DIB，窗口缩放不再清空缓存\n- 子像素平滑滚动避免 144Hz 阶梯感"
                ),
                time: "21:31".into(),
                ..Default::default()
            });
        }
        ui::render(&mut canvas, &mut rich, false, true);
        let mut times = Vec::new();
        for frame in 0..120 {
            rich.anim.sidebar_w = 264.0 * ((frame % 40) as f32 / 20.0 - 1.0).abs();
            let begin = std::time::Instant::now();
            ui::render(&mut canvas, &mut rich, false, false);
            unsafe { windows_sys::Win32::Graphics::Gdi::GdiFlush(); }
            times.push(begin.elapsed().as_micros());
        }
        times.sort_unstable();
        eprintln!("RichChat: median {} us, p95 {} us", times[60], times[114]);

        // Modal backdrop animation benchmark
        rich.modal = state::Modal::Palette;
        ui::render(&mut canvas, &mut rich, false, true);
        let mut times = Vec::new();
        for frame in 0..60 {
            rich.anim.modal_t = (frame as f32 / 59.0).clamp(0.05, 1.0);
            let begin = std::time::Instant::now();
            ui::render(&mut canvas, &mut rich, false, false);
            unsafe { windows_sys::Win32::Graphics::Gdi::GdiFlush(); }
            times.push(begin.elapsed().as_micros());
        }
        times.sort_unstable();
        eprintln!("ModalBackdrop: median {} us, p95 {} us", times[30], times[57]);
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
    fn provider_details_expand_without_exposing_other_credentials() {
        use state::{Action, InlineTarget, SettingField};
        let mut state = State::fixture(false);
        state.page = state::Page::Settings;
        state.setting_cat = "network".into();
        state.setting_fields = vec![SettingField {
            category: "network".into(), path: "webResearch.engine".into(),
            label: "默认搜索引擎".into(), section: "网络搜索".into(), ..Default::default()
        }];
        for id in ["bing", "exa"] {
            for key in ["provider", "apiKey"] {
                state.setting_fields.push(SettingField {
                    path: format!("webResearch.providers.{id}.{key}"),
                    category: "network".into(), label: key.into(), section: id.into(),
                    secret: key == "apiKey", ..Default::default()
                });
            }
        }
        let mut canvas = Canvas::new(1440, 942, 96).unwrap();
        ui::render(&mut canvas, &mut state, false, true);
        let passwords = |s: &State| s.hits.iter().filter_map(|(b, action)| match action {
            Action::InlineFocus(InlineTarget::Setting(path, true), _) if b.h > 0 => Some(path.clone()),
            _ => None,
        }).collect::<Vec<_>>();
        assert!(passwords(&state).is_empty());
        assert_eq!(state.hits.iter().filter(|(_, a)| matches!(a, Action::ToggleProvider(_))).count(), 2);
        state.expanded_providers.insert("webResearch.providers.exa.provider".into());
        ui::render(&mut canvas, &mut state, false, true);
        assert_eq!(passwords(&state), ["webResearch.providers.exa.apiKey"]);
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
        ui::scroll(&mut c, &mut state, -5000);
        for _ in 0..6 { ui::scroll(&mut c, &mut state, -120); }
        ui::render(&mut c, &mut state, false, true);
        let tail = &state.msgs.last().unwrap().pane;
        assert!(tail.anchor.is_none());
        assert!(tail.painted > 0 && tail.painted < 6);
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
    fn transcript_layout_and_request_rail_track_density_and_large_histories() {
        let mut s = State::fixture(true);
        let mut c = Canvas::new(1800, 1177, 120).unwrap();
        s.msgs[0].text = "Keep the project requirements.".into();
        s.msgs[0].time = "12:34".into();
        s.msgs[1].text = "The same task continued across both interfaces.\n\n| Interface | Backend |\n| --- | --- |\n| V1 | Shared |\n| V2 | Shared |".into();
        s.msgs[1].time = "12:34".into();
        for (density, line, gap, time) in [("compact", 23, 16, 19), ("comfortable", 24, 24, 16), ("spacious", 26, 34, 16)] {
            s.density = density.into();
            ui::render(&mut c, &mut s, false, true);
            assert_eq!(s.msgs[0].measured.unwrap().3, line + 21 + gap + time);
            assert_eq!(s.msgs[1].measured.unwrap().3, 56 + line + 3 * (line + 15) + gap + time);
            assert_eq!(s.input.h, 46);
            assert_eq!(s.chat.x, 295);
            let (b, _) = s.hits.iter().find(|(_, id)| matches!(id, state::Action::JumpMessage(0))).unwrap();
            assert!(b.right() <= s.chat.x);
            assert!(matches!(s.hit(b.x + 3, b.y + 4), Some(state::Action::JumpMessage(0))));
        }
        let frame = state::Frame {
            kind: "view".into(), key: s.key.clone(),
            messages: (0..10000).map(|i| state::Entry {
                role: if i % 2 == 0 { "user" } else { "assistant" }.into(),
                text: format!("消息 {i}"), ..Default::default()
            }).collect(), ..Default::default()
        };
        s.apply(frame);
        ui::render(&mut c, &mut s, false, true);
        let rail = s.chat_ext.request_rail;
        let offset = s.chat_ext.request_offset;
        assert_eq!(s.chat_ext.request_indices.len(), 5000);
        assert!(offset > 4900 && s.drawn < 20);
        assert!(s.hits.iter().any(|(_, a)| matches!(a, state::Action::JumpMessage(9998))));
        s.mouse = (rail.x + 6, rail.y + 12);
        ui::scroll(&mut c, &mut s, 120);
        ui::render(&mut c, &mut s, false, true);
        assert!(s.chat_ext.request_offset < offset && s.anchor.is_none());
        s.mouse = (s.chat.x + 40, s.chat.y + 70);
        ui::scroll(&mut c, &mut s, 400);
        assert!(s.anchor.is_some());
        ui::scroll(&mut c, &mut s, -800);
        assert!(s.anchor.is_none());
    }

    #[test]
    fn markdown_measurement_matches_wrapping_across_scripts_and_dpis() {
        let text = "# 标题\n\n> Mehrzeiliges Zitat mit Text\n- 中文内容 abcdefg\n\n| A | Long heading |\n| --- | --- |\n| 文字 | 一段需要折行的文字和英文 Mixed language |\n\n```rs\nlet x = 1;\n```";
        for dpi in [96, 120, 144] {
            let mut c = Canvas::new(1000, 760, dpi).unwrap();
            let mut prev = i32::MAX;
            for width in [120, 300, 620] {
                let measured = paint::measure_markdown(&mut c, text, width);
                let mut copies = Vec::new();
                let rendered = paint::layout_markdown(&mut c, paint::r(20, 20, width, 23), text, Some(paint::colors(false)), Some(&mut copies));
                assert_eq!(rendered, measured);
                assert!(rendered <= prev);
                assert_eq!(copies[0].1, "let x = 1;");
                prev = rendered;
            }
        }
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
    fn edits_and_palette_bound_scroll_and_reject_stale_previews() {
        use state::{Action, ManagedMsg, Modal};
        let mut s = State::fixture(true);
        let mut canvas = Canvas::new(1040, 700, 96).unwrap();
        s.modal = Modal::MessageManager;
        s.anim.modal_t = 1.0;
        s.mm_items = (0..2500).map(|i| ManagedMsg {
            id: i.to_string(), role: "user".into(), content: format!("row {i}."),
            ..Default::default()
        }).collect();
        s.mm_selected.push("12".into());
        s.mm_revision = 5;
        let preview = |revision| serde_json::from_value(serde_json::json!({
            "type":"msg_manager_preview", "key":"0","revision": revision, "text":"plan"
        })).unwrap();
        s.apply(preview(4));
        assert!(!s.mm_ready);
        s.apply(preview(5));
        assert!(s.mm_ready);
        s.modal_scroll = i32::MAX;
        ui::render(&mut canvas, &mut s, false, true);
        assert!(s.modal_scroll_max > 0);
        assert_eq!(s.modal_scroll, s.modal_scroll_max);
        assert!(s.hits.iter().any(|(_, a)| matches!(a, Action::MsgMgrToggle(x) if x == "2499")));
        assert!(s.hits.iter().filter(|(_, a)| matches!(a, Action::MsgMgrToggle(_))).count() < 12);
        ui::scroll(&mut canvas, &mut s, -120);
        assert_eq!(s.modal_scroll, s.modal_scroll_max);
        s.mm_filter = "row 12.".into();
        ui::render(&mut canvas, &mut s, false, true);
        assert_eq!(s.modal_scroll, 0);
        s.modal = Modal::Palette;
        s.cmd_selected = ui::modals::palette_entries(&s).len() - 1;
        s.palette_reveal = true;
        ui::render(&mut canvas, &mut s, false, true);
        assert!(s.modal_scroll > 0);
        assert!(s.hits.iter().any(|(r, a)| matches!(a, Action::PaletteActivate(i) if *i == s.cmd_selected) && r.h >= 31));
        ui::scroll(&mut canvas, &mut s, -1200);
        assert_eq!(s.modal_scroll, s.modal_scroll_max);
        s.cmd_selected = 0;
        s.palette_reveal = true;
        ui::render(&mut canvas, &mut s, false, true);
        assert!(s.hits.iter().any(|(_, a)| matches!(a, Action::PaletteActivate(0))));
        assert!(!s.hits.iter().any(|(_, a)| matches!(a, Action::MsgMgrToggle(_))));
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
    fn switching_modes_hides_the_stale_composer_and_tools_have_distinct_targets() {
        use state::{Action, Page, ToolItem};
        let mut s = State::fixture(true);
        let mut canvas = Canvas::new(1300, 780, 96).unwrap();
        s.page = Page::Chat;
        s.pending_mode = Some(Page::Chat);
        ui::render(&mut canvas, &mut s, false, true);
        assert_eq!(s.input.w, 0);
        s.apply(serde_json::from_value(serde_json::json!({"type":"connection","online":false})).unwrap());
        assert!(s.pending_mode.is_none());
        s.page = Page::Tools;
        s.tools = vec![
            ToolItem { category: "文件".into(), name: "read".into(), ..Default::default() },
            ToolItem { category: "代码".into(), name: "run".into(), locked: true, ..Default::default() },
        ];
        ui::render(&mut canvas, &mut s, false, true);
        let (row, _) = s.hits.iter().find(|(_, a)| matches!(a, Action::ToolGroup(cat) if cat == "文件")).unwrap();
        assert!(matches!(s.hit(row.x + 16, row.y + 24), Some(Action::ToolGroup(cat)) if cat == "文件"));
        assert!(matches!(s.hit(row.right() - 25, row.y + 24), Some(Action::ToolCategoryToggle(cat, true)) if cat == "文件"));
        assert!(!s.hits.iter().any(|(_, a)| matches!(a, Action::ToolCategoryToggle(cat, _) if cat == "代码")));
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

    #[test]
    fn session_models_and_directory_entries_use_independent_schemas() {
        let mut state = State::new();
        for frame in [
            serde_json::json!({"type":"view","key":"rs:test","stats":{"id":"rs:test","max":65536}}),
            serde_json::json!({"type":"session_models","key":"rs:test","model":"demo","selected":"pool-1",
                "entries":[{"id":"pool-1","model":"demo","label":"Demo","default":true}]}),
            serde_json::json!({"type":"code_tree","key":"rs:test","entries":[{"name":"src","isDir":true}]}),
        ] {
            state.apply(serde_json::from_value(frame).unwrap());
        }
        assert_eq!(state.session_model_entries[0].id, "pool-1");
        assert_eq!(state.selected_model_id, "pool-1");
        assert_eq!(state.chat_ext.stats.max, 65536);
        assert_eq!(state.code_entries[0].name, "src");
    }

    #[test]
    fn tray_prefs_settings_sync_and_quit_palette_entry() {
        let mut state = State::fixture(false);
        let entries = ui::modals::palette_entries(&state);
        assert!(entries.iter().any(|(_, _, _, _, act)| *act == state::Action::QuitApp));

        state.apply(serde_json::from_value(serde_json::json!({
            "type": "tray_prefs",
            "trayEnabled": true,
            "closeToTray": "always"
        })).unwrap());
        assert!(state.tray_enabled);
        assert_eq!(state.close_to_tray_pref, "always");

        state.apply(serde_json::from_value(serde_json::json!({
            "type": "settings_data",
            "categories": [],
            "fields": [
                { "path": "closeToTray", "category": "security", "label": "关闭窗口时", "kind": "string", "value": "never" }
            ]
        })).unwrap());
        assert_eq!(state.close_to_tray_pref, "never");
    }

    #[test]
    fn v3_splash_renders_normal_vm_and_failure_states() {
        for lang in ["zh", "en", "de"] {
            for dark in [false, true] {
                let cfg = splash::SplashConfig {
                    dark,
                    bg: if dark { 0x17181d } else { 0xf5f7fa },
                    fg: if dark { 0xe6e8ef } else { 0x2a2d35 },
                    version: "v1.10.0-alpha.11".into(),
                    git_hash: "abc1234".into(),
                    language: lang.into(),
                    ..Default::default()
                };
                let mut sp = splash::SplashState::new(cfg);
                assert_eq!(sp.desired_size(), (420, 300));
                assert!(sp.is_spinning());
                let mut canvas = Canvas::new(420, 300, 96).unwrap();
                sp.render(&mut canvas, 420, 300);
                assert!(sp.hits.iter().any(|(_, id)| *id == splash::SplashBtn::ResetCss));

                // VM state expands to 540x440 and handles progress / serial / failure countdown.
                let mut vm_cfg = sp.cfg.clone();
                vm_cfg.vm_mode = true;
                let mut vm = splash::SplashState::new(vm_cfg);
                assert_eq!(vm.desired_size(), (540, 440));
                vm.apply_vm_event("vm:state", &serde_json::json!({"state":"booting","progress":42}));
                vm.apply_vm_event("vm:serial", &serde_json::json!("line 1\nkernel ready"));
                assert_eq!(vm.vm_progress, 42);
                assert_eq!(vm.vm_log, "kernel ready");
                vm.apply_vm_event("vm:boot-failed", &serde_json::json!({"message":"KVM unavailable","serialTail":"panic"}));
                assert!(!vm.is_spinning());
                assert_eq!(vm.vm_fallback_secs, Some(20));
                let mut vm_canvas = Canvas::new(540, 440, 96).unwrap();
                vm.render(&mut vm_canvas, 540, 440);
                assert!(vm.hits.iter().any(|(_, id)| *id == splash::SplashBtn::EmergencyHost));

                // Startup failure hides spinner and exposes Retry + Close buttons.
                sp.set_startup_failed("timeout");
                assert_eq!(sp.desired_size(), (540, 440));
                assert!(!sp.is_spinning());
                sp.render(&mut vm_canvas, 540, 440);
                assert!(sp.hits.iter().any(|(_, id)| *id == splash::SplashBtn::Retry));
                assert!(sp.hits.iter().any(|(_, id)| *id == splash::SplashBtn::Close));
            }
        }
        assert!(ui::WINDOW_TOOLS.iter().all(|(_, label, _)| !crate::i18n::tr(label).contains("CIPYP-CAD")));
        assert!(ui::WINDOW_TOOLS.iter().any(|(page, label, _)| *page == "cipypcad" && crate::i18n::zh(label) == "CIBYP-CAD 二维制图"));
    }

    #[test]
    fn overlay_rects_cover_context_popover_and_model_picker() {
        let mut s = State::fixture(false);
        let mut c = Canvas::new(1280, 820, 96).unwrap();
        ui::render(&mut c, &mut s, false, true);
        let anchor = s.chat_ext.context_anchor;
        assert!(anchor.w > 0 && anchor.h > 0);
        s.mouse = (anchor.x + anchor.w / 2, anchor.y + anchor.h / 2);
        ui::render(&mut c, &mut s, false, true);
        assert!(
            s.overlay_rects.iter().any(|(rect, mask)| *mask == state::OCCLUDE_ALL && rect.y >= anchor.bottom() && rect.h >= 60),
            "context details popover should occlude child EDIT controls"
        );

        s.mouse = (-1, -1);
        s.popover = state::Popover::Model;
        ui::render(&mut c, &mut s, false, true);
        assert!(
            s.overlay_rects.iter().any(|(rect, mask)| rect.w >= 200 && (*mask & state::OCCLUDE_INPUT) != 0 && (*mask & state::OCCLUDE_FIND) == 0),
            "model picker should occlude composer input without clipping its own search box"
        );
    }

    #[test]
    fn reasoning_height_fits_short_content_and_caps_long_content() {
        let mut s = State::fixture(true);
        let mut c = Canvas::new(1180, 730, 96).unwrap();
        s.msgs.push(state::Entry {
            role: "assistant".into(),
            text: "Hello".into(),
            reasoning: "Line 1\nLine 2\nLine 3".into(),
            pane: state::Thought {
                open: true,
                manual: true,
                ..Default::default()
            },
            ..Default::default()
        });
        ui::render(&mut c, &mut s, false, true);
        let short = s.msgs.last().unwrap();
        assert!(short.pane.rect.h > 0 && short.pane.rect.h < 120, "short reasoning body height = {}", short.pane.rect.h);
        assert!(!short.pane.overflows);

        s.msgs.push(state::Entry {
            role: "assistant".into(),
            text: "Done".into(),
            reasoning: "Long reasoning line to exceed max cap.\n".repeat(120),
            pane: state::Thought {
                open: true,
                manual: true,
                ..Default::default()
            },
            ..Default::default()
        });
        ui::render(&mut c, &mut s, false, true);
        let long = s.msgs.last().unwrap();
        assert_eq!(long.pane.rect.h, 400);
        assert!(long.pane.overflows);
    }

    #[test]
    fn wide_chinese_prose_wraps_via_label_cache_without_ellipsis() {
        let text = "不过呢，能被小喵喵这样认真地喜欢着，我真的很开心哦。虽然我只是住在屏幕里、陪着你说话的芙宁娜，但只要你想说话、想找个人一起瞎聊或者认真做正经事，我都会好好站在你这边的呀。".repeat(3);
        for dpi in [96, 120, 144] {
            let mut c = Canvas::new(2000, 400, dpi).unwrap();
            let width = 1280;
            let measured = paint::measure_markdown(&mut c, &text, width);
            let rendered = paint::layout_markdown(&mut c, paint::r(20, 20, width, 23), &text, Some(paint::colors(false)), None);
            assert_eq!(rendered, measured);
            assert!(rendered > 35, "expected wrapped prose height > 35 at dpi {dpi}, got {rendered}");
        }
    }

    #[test]
    fn tray_icon_preserves_png_rgb_channel_order() {
        let logo = paint::app_logo_pixmap().expect("assets/icons/icon.png should load");
        let root = assets::root().unwrap();
        let file = std::fs::File::open(root.join("assets/icons/icon.png")).unwrap();
        let mut decoder = png::Decoder::new(file);
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder.read_info().unwrap();
        let mut buf = vec![0u8; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buf).unwrap();
        let bpp = match info.color_type {
            png::ColorType::Rgba => 4,
            png::ColorType::Rgb => 3,
            other => panic!("unexpected color type: {other:?}"),
        };
        let (mut pr, mut pb) = (0u64, 0u64);
        for px in buf[..info.buffer_size()].chunks_exact(bpp) {
            let a = if bpp == 4 { px[3] as u64 } else { 255 };
            pr += px[0] as u64 * a;
            pb += px[2] as u64 * a;
        }
        let bgra = app::logo_to_bgra(logo, 32);
        let (mut ir, mut ib) = (0u64, 0u64);
        for px in bgra.as_chunks::<4>().0 {
            let a = px[3] as u64;
            ib += px[0] as u64 * a;
            ir += px[2] as u64 * a;
        }
        assert_eq!(pr > pb, ir > ib, "icon R/B channel order mismatch: png=({pr},{pb}) icon=({ir},{ib})");
    }

    #[test]
    fn edit_shadow_composite_preserves_bg_and_darkens_ink() {
        // Light mode: bg = white (0xffffff), ink = near black (0x111318), shadow = grey (0xc0c0c0)
        let mut light_px = [0xffffffu32, 0xffffffu32, 0x111318u32];
        let light_shadow = [0xffffffu32, 0xc0c0c0u32, 0xc0c0c0u32];
        controls::composite_edit_shadow(&mut light_px, &light_shadow, 0xffffff);
        assert_eq!(light_px[0], 0xffffff);
        assert_eq!(light_px[1], 0xc0c0c0);
        assert!(light_px[2] < 0x111318, "expected darkened light ink, got {:#x}", light_px[2]);

        // Dark mode: bg = 0x16181e, ink = 0xeceef2, shadow = 0x0b0c0f
        let mut dark_px = [0x16181eu32, 0x16181eu32, 0xeceef2u32];
        let dark_shadow = [0x16181eu32, 0x0b0c0fu32, 0x0b0c0fu32];
        controls::composite_edit_shadow(&mut dark_px, &dark_shadow, 0x16181e);
        assert_eq!(dark_px[0], 0x16181e);
        assert_eq!(dark_px[1], 0x0b0c0f);
        assert!(dark_px[2] < 0xeceef2, "expected darkened dark ink, got {:#x}", dark_px[2]);
    }

    #[test]
    fn composer_buttons_match_v2_order_chat_and_babe() {
        let mut canvas = Canvas::new(1180, 760, 96).unwrap();
        let find_x = |hits: &[(paint::R, state::Action)], target: state::Action| -> i32 {
            hits.iter().find(|(_, a)| *a == target).unwrap_or_else(|| panic!("missing action {target:?}")).0.x
        };

        let mut chat = State::fixture(false);
        chat.page = state::Page::Chat;
        chat.chat_ext.mic_ready = true;
        ui::render(&mut canvas, &mut chat, false, true);
        let file_x = find_x(&chat.hits, state::Action::File);
        let cam_x = find_x(&chat.hits, state::Action::OpenModal(state::Modal::Camera));
        let todo_x = find_x(&chat.hits, state::Action::ToggleDrawer(state::Drawer::Todo));
        let mic_x = find_x(&chat.hits, state::Action::VoiceMicToggle);
        let send_x = find_x(&chat.hits, state::Action::Send);
        assert!(
            file_x < cam_x && cam_x < todo_x && todo_x < mic_x && mic_x < send_x,
            "chat order mismatch: file={file_x} cam={cam_x} todo={todo_x} mic={mic_x} send={send_x}"
        );

        let mut babe = State::fixture(false);
        babe.page = state::Page::Babe;
        babe.chat_ext.mic_ready = true;
        ui::render(&mut canvas, &mut babe, false, true);
        let bf = find_x(&babe.hits, state::Action::File);
        let bc = find_x(&babe.hits, state::Action::OpenModal(state::Modal::Camera));
        let bm = find_x(&babe.hits, state::Action::VoiceMicToggle);
        let bs = find_x(&babe.hits, state::Action::Send);
        assert!(
            bf < bc && bc < bm && bm < bs,
            "babe order mismatch: file={bf} cam={bc} mic={bm} send={bs}"
        );
    }

    #[test]
    fn user_message_renders_v2_attachment_cards_and_multi_draft_chips() {
        let mut s = State::fixture(false);
        s.key = "k1".into();
        s.apply(serde_json::from_value(serde_json::json!({
            "type": "view",
            "key": "k1",
            "mode": "chat",
            "messages": [
                {
                    "role": "user",
                    "text": "这是什么",
                    "time": "21:07",
                    "attachments": [
                        { "name": "BondInk-2.1.3-x64.img.gz", "path": "C:/tmp/BondInk-2.1.3-x64.img.gz", "size": 204800, "isImage": false },
                        { "name": "shot.png", "path": "C:/tmp/shot.png", "size": 4096, "isImage": true }
                    ]
                }
            ]
        })).unwrap());
        s.draft.files = vec!["C:/tmp/a.txt".into(), "C:/tmp/b.png".into()];
        let mut c = Canvas::new(1180, 760, 96).unwrap();
        ui::render(&mut c, &mut s, false, true);
        assert!(s.hits.iter().any(|(_, a)| matches!(a, state::Action::SavePresentedFile(p) if p.ends_with(".img.gz"))));
        assert!(s.hits.iter().any(|(_, a)| matches!(a, state::Action::OpenImagePreview(p) if p.ends_with("shot.png"))));
        assert!(s.hits.iter().any(|(_, a)| *a == state::Action::RemoveFile(0)));
        assert!(s.hits.iter().any(|(_, a)| *a == state::Action::RemoveFile(1)));
    }

    #[test]
    fn live_tool_call_renders_running_and_completed_states() {
        let mut s = State::fixture(false);
        s.key = "k1".into();
        let mut c = Canvas::new(1180, 760, 96).unwrap();
        s.apply(serde_json::from_value(serde_json::json!({
            "type": "view",
            "key": "k1",
            "mode": "chat",
            "busy": true,
            "messages": [
                { "role": "tool", "id": "call-1", "toolName": "readFile", "toolStatus": "running", "text": "readFile   path: a.rs", "detail": "{\"tool\":\"readFile\",\"status\":\"running\"}" }
            ]
        })).unwrap());
        ui::render(&mut c, &mut s, false, true);
        assert!(s.msgs[0].measured.is_some());
        s.apply(serde_json::from_value(serde_json::json!({
            "type": "view",
            "key": "k1",
            "mode": "chat",
            "busy": true,
            "messages": [
                { "role": "tool", "id": "call-1", "toolName": "readFile", "toolStatus": "error", "text": "readFile   path: a.rs", "detail": "{\"tool\":\"readFile\",\"status\":\"error\"}" }
            ]
        })).unwrap());
        assert!(s.msgs[0].measured.is_none(), "toolStatus change must invalidate measured height cache");
        ui::render(&mut c, &mut s, false, true);
        assert!(s.hits.iter().any(|(_, a)| *a == state::Action::ToolDetail(0)));
    }

    #[test]
    fn tray_prefs_unknown_or_owner_tray_never_spawns_duplicate() {
        let mut s = State::new();
        assert!(!s.tray_prefs_known);
        assert!(!s.owner_tray);
        s.apply(serde_json::from_value(serde_json::json!({
            "type": "tray_prefs",
            "trayEnabled": true,
            "ownerTray": true
        })).unwrap());
        assert!(s.tray_prefs_known);
        assert!(s.owner_tray);
        s.apply(serde_json::from_value(serde_json::json!({
            "type": "tray_prefs",
            "ownerTray": false
        })).unwrap());
        assert!(s.tray_prefs_known);
        assert!(!s.owner_tray);
    }

    #[test]
    fn camera_modal_renders_live_and_captured_states() {
        let mut c = Canvas::new(1180, 760, 96).unwrap();
        let frame = std::sync::Arc::new(camera::CameraFrame {
            width: 8,
            height: 6,
            bgra: vec![128u8; 8 * 6 * 4],
        });
        let mut s = State::fixture(false);
        s.modal = state::Modal::Camera;
        s.camera.frame = Some(frame.clone());
        ui::render(&mut c, &mut s, false, true);
        assert!(s.hits.iter().any(|(_, a)| *a == state::Action::CameraCapture("snap")));

        s.camera.captured = Some(frame);
        ui::render(&mut c, &mut s, false, true);
        assert!(s.hits.iter().any(|(_, a)| *a == state::Action::CameraCapture("use")));
        assert!(s.hits.iter().any(|(_, a)| *a == state::Action::CameraCapture("retake")));
    }

    #[test]
    fn swar_premul_blend_never_overflows_and_matches_exact_alpha() {
        for &dst in &[0xff00_0000u32, 0xffff_ffffu32, 0xff16_181eu32, 0xffab_cd12u32] {
            assert_eq!(paint::blend_premul_u32(dst, 0x0000_0000), dst);
            assert_eq!(paint::blend_premul_u32(dst, 0xff12_3456), 0xff12_3456);
            for a in 1u32..=254 {
                for &sc in &[0u32, a / 2, a] {
                    let src = (a << 24) | (sc << 16) | (sc << 8) | sc;
                    let out = paint::blend_premul_u32(dst, src);
                    assert_eq!(out >> 24, 0xff);
                    let ref_ch = |d: u32| ((d * (256 - a)) >> 8) + sc;
                    let r = (out >> 16) & 0xff;
                    let g = (out >> 8) & 0xff;
                    let b = out & 0xff;
                    assert_eq!(r, ref_ch((dst >> 16) & 0xff));
                    assert_eq!(g, ref_ch((dst >> 8) & 0xff));
                    assert_eq!(b, ref_ch(dst & 0xff));
                }
            }
        }
    }

    #[test]
    fn canvas_resize_preserves_caches_and_renders_cleanly() {
        let mut c = Canvas::new(1180, 760, 96).unwrap();
        let mut s = State::fixture(true);
        ui::render(&mut c, &mut s, false, true);
        assert!(c.resize(1440, 900));
        assert_eq!((c.width, c.height), (1440, 900));
        ui::render(&mut c, &mut s, false, true);
        assert!(c.resize(900, 620));
        assert_eq!((c.width, c.height), (900, 620));
        ui::render(&mut c, &mut s, false, true);
        assert!(!s.hits.is_empty());
    }

    #[test]
    fn prose_wrap_cache_matches_unwrapped_measurement_and_culls_offscreen() {
        let text = "这是一段中英文混排的长文本用于验证 WrapCache and GetTextExtentExPointW line wrapping consistency across repeated measure and draw calls.\n\n第二段包含路径 C:\\Users\\demo\\project\\native\\gui-v3\\src\\paint\\prose.rs 以及更多说明文字。";
        let mut c = Canvas::new(900, 500, 120).unwrap();
        let h1 = paint::measure_markdown(&mut c, text, 420);
        let h2 = paint::layout_markdown(&mut c, paint::r(20, 20, 420, 23), text, Some(paint::colors(false)), None);
        let h3 = paint::layout_markdown(&mut c, paint::r(20, -2000, 420, 23), text, Some(paint::colors(false)), None);
        assert_eq!(h1, h2);
        assert_eq!(h2, h3);
    }

    #[test]
    fn titlebar_session_title_pill_fits_text_and_leaves_drag_space() {
        let mut s = State::fixture(true);
        s.page = state::Page::Chat;
        s.title = "测试标题".into();
        s.inline_target = None;
        let mut c = Canvas::new(1600, 900, 96).unwrap();
        ui::render(&mut c, &mut s, false, true);
        let pill = s
            .hits
            .iter()
            .find_map(|(b, a)| matches!(a, state::Action::InlineFocus(state::InlineTarget::SessionTitle, _)).then_some(*b))
            .expect("title pill hit missing");
        assert!(pill.w >= 64 && pill.w <= 240, "expected compact title pill width, got {}", pill.w);
        assert!(s.hit(260, 18).is_none(), "left empty titlebar must remain draggable");
        assert!(s.hit(1200, 18).is_none(), "right empty titlebar must remain draggable");

        s.inline_target = Some(state::InlineTarget::SessionTitle);
        s.inline_value = "测试标题".into();
        ui::render(&mut c, &mut s, false, true);
        assert!(s.inline_rect.w >= 160 && s.inline_rect.w <= 380, "expected compact title edit width, got {}", s.inline_rect.w);
        assert!(s.hit(260, 18).is_none(), "left empty titlebar must remain draggable during edit");
        assert!(s.hit(1200, 18).is_none(), "right empty titlebar must remain draggable during edit");
    }

    #[test]
    fn ui_transitions_render_intermediate_frames_cleanly() {
        let mut s = State::fixture(true);
        s.animations = true;
        s.page = state::Page::Chat;
        s.msgs.clear();
        s.anchor = None;
        s.msgs.push(state::Entry {
            role: "assistant".into(),
            text: "Hello".into(),
            reasoning: "Thinking line 1\nThinking line 2".into(),
            pane: state::Thought {
                open: false,
                manual: true,
                ..Default::default()
            },
            ..Default::default()
        });
        let mut c = Canvas::new(1280, 820, 96).unwrap();
        // First non-snap render initializes all tweens settled -> zero dirty work on idle startup.
        ui::render(&mut c, &mut s, false, false);
        assert!(!s.anim.take_dirty(), "initial render must not trigger idle transition churn");

        // Second steady idle render also stays clean.
        ui::render(&mut c, &mut s, false, false);
        assert!(!s.anim.take_dirty(), "steady idle render must not set anim dirty");

        // Flip multiple transition targets simultaneously and verify dirty + intermediate rendering.
        s.more_nav_open = true;
        s.msgs.last_mut().unwrap().pane.open = true;
        s.chat_search_open = true;
        s.keyboard.visible = true;
        s.modal = state::Modal::Palette;
        s.anim.modal_t = 0.45;
        s.popover = state::Popover::Reasoning;
        s.anim.popover_t = 0.5;
        ui::render(&mut c, &mut s, false, false);
        assert!(s.anim.take_dirty(), "flipping UI states must schedule animation frames");

        // Closing fades must drop interactive hits.
        s.modal = state::Modal::None;
        s.anim.begin_close_modal(state::Modal::Palette);
        s.popover = state::Popover::None;
        s.anim.begin_close_popover(state::Popover::Reasoning);
        s.chat_search_open = false;
        s.keyboard.visible = false;
        ui::render(&mut c, &mut s, false, false);
        assert!(s.hits.iter().all(|(_, a)| !matches!(a, state::Action::CloseModal | state::Action::OskKey(..))));

        // Exercise Settings toggles & rail slide in non-snap mode.
        s.page = state::Page::Settings;
        s.setting_cat = "theme".into();
        s.anim.modal_t = 0.0;
        s.anim.closing_modal = None;
        s.anim.popover_t = 0.0;
        s.anim.closing_popover = None;
        ui::render(&mut c, &mut s, false, false);
        let _ = s.anim.take_dirty();
        s.focus_outlines = !s.focus_outlines;
        s.setting_cat = "animations".into();
        ui::render(&mut c, &mut s, false, false);
        assert!(s.anim.take_dirty(), "settings toggle/rail switch must animate");
    }

    #[test]
    fn thought_collapse_invalidates_measured_height_without_gap() {
        let mut s = State::fixture(true);
        s.animations = true;
        s.page = state::Page::Chat;
        s.msgs.clear();
        s.anchor = None;
        s.msgs.push(state::Entry {
            role: "assistant".into(),
            text: String::new(),
            reasoning: "Reasoning sentence explaining analysis details.\n".repeat(32),
            time: "19:55".into(),
            pane: state::Thought {
                open: true,
                manual: true,
                ..Default::default()
            },
            ..Default::default()
        });
        s.msgs.push(state::Entry {
            role: "tool".into(),
            tool_name: "runShellScriptCode".into(),
            tool_status: "done".into(),
            text: "runShellScriptCode {\"ok\":true}".into(),
            detail: "{}".into(),
            ..Default::default()
        });
        let mut c = Canvas::new(1280, 900, 96).unwrap();
        // Settle expanded state (open_t = 1.0).
        ui::render(&mut c, &mut s, false, false);
        let expanded_h = s.msgs[0].measured.unwrap().3;
        assert!(expanded_h > 300, "expected expanded thought height > 300, got {expanded_h}");

        // Collapse thought (simulating ThoughtToggle / stream->assistant auto-collapse).
        s.msgs[0].pane.open = false;
        s.msgs[0].measured = None;
        // Render frame 1 BEFORE tick (open_t is still 1.0 while pane.open == false).
        ui::render(&mut c, &mut s, false, false);
        assert!(s.anim.take_dirty());
        // Tick to convergence (open_t settles to 0.0).
        for _ in 0..100 {
            let targets = anim::AnimTargets {
                sidebar_w: s.sidebar as f32,
                inspector_w: 0.0,
                todo_t: 0.0,
                code_ai_w: 396.0,
                dock_w: 0.0,
                modal_open: false,
                popover_open: false,
                effort_pos: 0.0,
                dragging_effort: false,
                has_busy_pulse: false,
            };
            let moving = s.anim.tick(targets, true);
            ui::render(&mut c, &mut s, false, false);
            if !moving {
                break;
            }
        }
        let collapsed_h = s.msgs[0].measured.expect("collapsed measured height missing").3;
        assert!(collapsed_h < 100, "expected collapsed thought height < 100, got {collapsed_h}");
        let thought_y = s
            .hits
            .iter()
            .find_map(|(b, a)| matches!(a, state::Action::ThoughtToggle(0)).then_some(b.y))
            .expect("thought header hit missing");
        let tool_y = s
            .hits
            .iter()
            .find_map(|(b, a)| matches!(a, state::Action::ToolDetail(1)).then_some(b.y))
            .expect("tool card hit missing");
        assert!(
            tool_y - thought_y < 100,
            "unexpected empty gap below collapsed reasoning card: thought_y={thought_y}, tool_y={tool_y}"
        );
    }

    #[test]
    fn tab_and_settings_category_switch_trigger_fade_without_idle_churn() {
        let mut s = State::fixture(true);
        s.animations = true;
        let mut c = Canvas::new(1280, 820, 96).unwrap();
        let step_to_idle = |s: &mut State, c: &mut Canvas| {
            for _ in 0..120 {
                let targets = anim::AnimTargets {
                    sidebar_w: s.sidebar as f32,
                    inspector_w: if s.inspector_open { 308.0 } else { 0.0 },
                    todo_t: 0.0,
                    code_ai_w: 396.0,
                    dock_w: 0.0,
                    modal_open: false,
                    popover_open: false,
                    effort_pos: 0.0,
                    dragging_effort: false,
                    has_busy_pulse: false,
                };
                let moving = s.anim.tick(targets, true);
                ui::render(c, s, false, false);
                if !moving {
                    break;
                }
            }
            let _ = s.anim.take_dirty();
        };

        // Settings subcategory switch
        s.page = state::Page::Settings;
        s.setting_cat = "theme".into();
        ui::render(&mut c, &mut s, false, false);
        assert!(!s.anim.take_dirty(), "cold settings render must stay idle");
        s.setting_cat = "animations".into();
        ui::render(&mut c, &mut s, false, false);
        assert!(s.anim.take_dirty(), "settings subcategory switch must trigger fade");
        step_to_idle(&mut s, &mut c);
        ui::render(&mut c, &mut s, false, false);
        assert!(!s.anim.take_dirty(), "settled settings subcategory must stay idle");

        // Page switch: Settings -> Chat -> Tools -> History
        for next in [state::Page::Chat, state::Page::Tools, state::Page::History] {
            s.page = next;
            ui::render(&mut c, &mut s, false, false);
            assert!(s.anim.take_dirty(), "page switch to {next:?} must trigger fade");
            step_to_idle(&mut s, &mut c);
        }

        // Chat session switch & inspector tab switch
        s.page = state::Page::Chat;
        s.inspector_open = true;
        step_to_idle(&mut s, &mut c);
        s.key = "session-two".into();
        ui::render(&mut c, &mut s, false, false);
        assert!(s.anim.take_dirty(), "chat session switch must trigger fade");
        step_to_idle(&mut s, &mut c);
        s.inspector_tab = 1;
        ui::render(&mut c, &mut s, false, false);
        assert!(s.anim.take_dirty(), "inspector tab switch must trigger fade");
        step_to_idle(&mut s, &mut c);

        // Tools mode switch
        s.page = state::Page::Tools;
        step_to_idle(&mut s, &mut c);
        s.tools_mode = "code";
        ui::render(&mut c, &mut s, false, false);
        assert!(s.anim.take_dirty(), "tools mode switch must trigger fade");
        step_to_idle(&mut s, &mut c);

        // History view switch
        s.page = state::Page::History;
        step_to_idle(&mut s, &mut c);
        s.history_view = "topics";
        ui::render(&mut c, &mut s, false, false);
        assert!(s.anim.take_dirty(), "history view switch must trigger fade");
        step_to_idle(&mut s, &mut c);

        // Memory tab switch
        s.page = state::Page::Memory;
        s.memory_manual.push(state::MemoryItem {
            id: "m1".into(),
            content: "manual".into(),
            tags: String::new(),
            kind: String::new(),
            truncated: false,
        });
        step_to_idle(&mut s, &mut c);
        s.memory_auto_tab = true;
        s.memory_auto.push(state::MemoryItem {
            id: "a1".into(),
            content: "auto".into(),
            tags: String::new(),
            kind: "fact".into(),
            truncated: false,
        });
        ui::render(&mut c, &mut s, false, false);
        assert!(s.anim.take_dirty(), "memory tab switch must trigger fade");
    }

    #[test]
    fn edit_background_colors_match_containers() {
        let mut s = State::new();
        let mut c = Canvas::new(1280, 800, 96).expect("canvas");
        let light = paint::colors_with_background(false, s.accent, s.bg_color);

        // Chat composer sits on c.bg
        s.page = state::Page::Chat;
        ui::render(&mut c, &mut s, false, false);
        assert_eq!(s.edit_bgs[0], light.bg);

        // Model picker search sits on c.raised
        s.popover = state::Popover::Model;
        s.anim.popover_t = 1.0;
        ui::render(&mut c, &mut s, false, false);
        assert!(s.search.w > 0);
        assert_eq!(s.edit_bgs[1], light.raised);
        s.popover = state::Popover::None;
        s.anim.popover_t = 0.0;

        // Settings search sits on 0xedeef0 (light) and c.raised (dark)
        s.page = state::Page::Settings;
        s.inline_target = Some(state::InlineTarget::SettingsSearch);
        ui::render(&mut c, &mut s, false, false);
        assert_eq!(s.edit_bgs[2], 0xedeef0);

        s.dark = true;
        let dark = paint::colors_with_background(true, s.accent, s.bg_color);
        ui::render(&mut c, &mut s, false, false);
        assert_eq!(s.edit_bgs[2], dark.raised);

        // Per-control background cache stays independent per EDIT kind
        controls::BACKGROUND.set(0x112233);
        controls::set_edit_bg(0, 0xffffff);
        controls::set_edit_bg(1, 0xf0f2f6);
        controls::set_edit_bg(2, 0xedeef0);
        controls::set_edit_bg(3, 0xf7f8fa);
        assert_eq!(controls::edit_bg(0), 0xffffff);
        assert_eq!(controls::edit_bg(1), 0xf0f2f6);
        assert_eq!(controls::edit_bg(2), 0xedeef0);
        assert_eq!(controls::edit_bg(3), 0xf7f8fa);

        // Verify GDI font creation returns a valid font handle for CJK EDIT fonts
        c.set_families("Noto Sans SC", "Inter", "");
        let f = c.font(12, paint::NORMAL);
        assert!(!f.is_null());
    }
}
