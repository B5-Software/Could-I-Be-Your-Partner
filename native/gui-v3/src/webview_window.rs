// SPDX-License-Identifier: GPL-3.0-or-later
//! On-demand standalone window-class child host using raw Win32 + WebView2 COM.
//! Zero wry / Tauri dependencies. Only spawned when the user explicitly opens
//! a standalone Web tool (CAD, PCB, Skill/Automation editor, games, VM, Code-OSS).
//! When this process exits, 100% of WebView2 memory is reclaimed by the OS.
use crate::{
    assets,
    desktop_io::{self, Window},
    desktop_pipe::{self, Frame, Link},
    paint::{px, wide},
};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    fs,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    rc::Rc,
};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    Win32::{
        Foundation::{HWND as WinHWND, RECT as WinRECT},
        System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize},
        UI::Shell::SHCreateMemStream,
    },
    core::{Interface, PCWSTR, PWSTR, w},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{
        Dwm::{DWMWA_USE_IMMERSIVE_DARK_MODE, DwmSetWindowAttribute},
        Gdi::{COLOR_WINDOW, HBRUSH, UpdateWindow},
    },
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        HiDpi::*,
        Input::KeyboardAndMouse::ReleaseCapture,
        WindowsAndMessaging::*,
    },
};

const CLOSE_TIMEOUT: usize = 711;
const TEST_TIMEOUT: usize = 712;

#[derive(Clone, Copy)]
pub struct SurfaceSpec {
    pub page: &'static str,
    pub title: &'static str,
    pub width: i32,
    pub height: i32,
    pub min_width: i32,
    pub min_height: i32,
    pub resizable: bool,
    pub guarded_close: bool,
    pub topmost: bool,
}

const SPECS: &[SurfaceSpec] = &[
    SurfaceSpec {
        page: "skill-editor",
        title: "v3.window.skillEditor",
        width: 1180,
        height: 820,
        min_width: 880,
        min_height: 620,
        resizable: true,
        guarded_close: false,
        topmost: false,
    },
    SurfaceSpec {
        page: "automation-editor",
        title: "v3.window.automationTaskEditor",
        width: 1240,
        height: 860,
        min_width: 960,
        min_height: 660,
        resizable: true,
        guarded_close: false,
        topmost: false,
    },
    SurfaceSpec {
        page: "sanguosha",
        title: "v3.window.sanguosha",
        width: 1100,
        height: 750,
        min_width: 900,
        min_height: 650,
        resizable: true,
        guarded_close: false,
        topmost: false,
    },
    SurfaceSpec {
        page: "flyingflower",
        title: "v3.window.flyingflower",
        width: 1000,
        height: 720,
        min_width: 800,
        min_height: 600,
        resizable: true,
        guarded_close: false,
        topmost: false,
    },
    SurfaceSpec {
        page: "undercover",
        title: "v3.window.undercover",
        width: 1000,
        height: 720,
        min_width: 800,
        min_height: 600,
        resizable: true,
        guarded_close: false,
        topmost: false,
    },
    SurfaceSpec {
        page: "idiom",
        title: "v3.window.idiom",
        width: 1000,
        height: 720,
        min_width: 800,
        min_height: 600,
        resizable: true,
        guarded_close: false,
        topmost: false,
    },
    SurfaceSpec {
        page: "guesscharacter",
        title: "v3.window.guesscharacter",
        width: 1000,
        height: 720,
        min_width: 800,
        min_height: 600,
        resizable: true,
        guarded_close: false,
        topmost: false,
    },
    SurfaceSpec {
        page: "cipypcad",
        title: "CIBYP-CAD",
        width: 1280,
        height: 800,
        min_width: 900,
        min_height: 600,
        resizable: true,
        guarded_close: true,
        topmost: false,
    },
    SurfaceSpec {
        page: "pcbeda",
        title: "CIBYP-PCB-EDA",
        width: 1380,
        height: 860,
        min_width: 1000,
        min_height: 640,
        resizable: true,
        guarded_close: true,
        topmost: false,
    },
    SurfaceSpec {
        page: "vm-file-manager",
        title: "VM Files | CIBYP",
        width: 1100,
        height: 740,
        min_width: 720,
        min_height: 480,
        resizable: true,
        guarded_close: false,
        topmost: false,
    },
    SurfaceSpec {
        page: "vm-desktop",
        title: "VM Desktop | CIBYP",
        width: 1180,
        height: 800,
        min_width: 820,
        min_height: 560,
        resizable: true,
        guarded_close: false,
        topmost: false,
    },
    SurfaceSpec {
        page: "voice-bar",
        title: "v3.window.voiceBar",
        width: 360,
        height: 68,
        min_width: 300,
        min_height: 60,
        resizable: false,
        guarded_close: false,
        topmost: true,
    },
    SurfaceSpec {
        page: "voice-capture",
        title: "CIBYP Voice Capture",
        width: 320,
        height: 180,
        min_width: 240,
        min_height: 120,
        resizable: false,
        guarded_close: false,
        topmost: false,
    },
];

const CODEOSS_SPEC: SurfaceSpec = SurfaceSpec {
    page: "codeoss",
    title: "Code-OSS | CIBYP",
    width: 1380,
    height: 880,
    min_width: 960,
    min_height: 640,
    resizable: true,
    guarded_close: false,
    topmost: false,
};

pub fn spec_for(page: &str) -> Option<SurfaceSpec> {
    if page == "codeoss" {
        return Some(CODEOSS_SPEC);
    }
    SPECS.iter().copied().find(|s| s.page == page)
}

struct SurfaceHost {
    win: Window,
    spec: SurfaceSpec,
    link: Option<Link>,
    controller: RefCell<Option<ICoreWebView2Controller>>,
    webview: RefCell<Option<ICoreWebView2>>,
    closing_confirmed: Cell<bool>,
    test_result_path: Option<PathBuf>,
    codeoss_origin: String,
    initial_url: String,
    root: PathBuf,
    is_test: bool,
}

thread_local! {
    static SURFACE: RefCell<Option<Rc<SurfaceHost>>> = const { RefCell::new(None) };
}

impl SurfaceHost {
    fn post_message(&self, data: &[u16]) {
        if let Some(view) = self.webview.borrow().clone() {
            unsafe {
                let _ = view.PostWebMessageAsString(PCWSTR(data.as_ptr()));
            }
        }
    }

    fn send_json(&self, value: Value) {
        self.post_message(&wide(&value.to_string()));
    }

    fn resize_webview(&self) {
        if let Some(ctrl) = self.controller.borrow().clone() {
            let mut r = RECT::default();
            unsafe {
                GetClientRect(self.win.0, &mut r);
                let _ = ctrl.SetBounds(WinRECT {
                    left: 0,
                    top: 0,
                    right: r.right.max(1),
                    bottom: r.bottom.max(1),
                });
            }
        }
    }

    fn handle_close_request(&self) {
        if self.spec.guarded_close && !self.closing_confirmed.get() {
            let channel = format!("{}:close-requested", self.spec.page);
            self.send_json(json!({ "channel": channel, "payload": {} }));
            unsafe {
                SetTimer(self.win.0, CLOSE_TIMEOUT, 2000, None);
            }
            return;
        }
        unsafe {
            DestroyWindow(self.win.0);
        }
    }

    fn handle_host_frame(&self, msg: Value) {
        let Some(link) = &self.link else {
            return;
        };
        if msg["nativeId"].is_null() {
            return;
        }
        let op = msg["op"].as_str().unwrap_or_default();
        let payload = &msg["payload"];
        if op == "surface" {
            let cmd = payload["command"].as_str().unwrap_or_default();
            let result = self.handle_surface_command(cmd, payload);
            Link::reply(&link.tx, &msg, result);
            return;
        }
        if op == "app:renderer-failed" {
            if let Some(path) = &self.test_result_path {
                let _ = fs::write(
                    path,
                    json!({
                        "ok": false,
                        "page": self.spec.page,
                        "errors": [payload["message"].as_str().unwrap_or("renderer failed")],
                    })
                    .to_string(),
                );
                unsafe {
                    PostMessageW(self.win.0, WM_CLOSE, 0, 0);
                }
            }
            Link::reply(&link.tx, &msg, json!({ "ok": true }));
            return;
        }
        let result = desktop_io::handle(&self.win, op, payload);
        Link::reply(&link.tx, &msg, result);
    }


    fn handle_surface_command(&self, cmd: &str, payload: &Value) -> Value {
        let hwnd = self.win.0;
        match cmd {
            "loaded" => {
                let title = payload["title"].as_str().unwrap_or("");
                let errors = payload["errors"].as_array().cloned().unwrap_or_default();
                if !title.is_empty() && !self.is_test {
                    unsafe {
                        SetWindowTextW(hwnd, wide(title).as_ptr());
                    }
                }
                if let Some(path) = &self.test_result_path {
                    let ok = errors.is_empty();
                    let _ = fs::write(
                        path,
                        json!({
                            "ok": ok,
                            "page": self.spec.page,
                            "title": title,
                            "errors": errors,
                        })
                        .to_string(),
                    );
                    self.closing_confirmed.set(true);
                    unsafe {
                        PostMessageW(hwnd, WM_CLOSE, 0, 0);
                    }
                }
                json!({ "ok": true })
            }
            "drag" => {
                unsafe {
                    ReleaseCapture();
                    SendMessageW(hwnd, WM_SYSCOMMAND, 0xF012, 0);
                }
                json!({ "ok": true })
            }
            "minimize" => {
                unsafe {
                    ShowWindow(hwnd, SW_MINIMIZE);
                }
                json!({ "ok": true })
            }
            "maximize" | "maximizeToggle" | "toggleMaximize" => {
                if self.spec.resizable {
                    unsafe {
                        let cmd = if IsZoomed(hwnd) != 0 {
                            SW_RESTORE
                        } else {
                            SW_MAXIMIZE
                        };
                        ShowWindow(hwnd, cmd);
                    }
                }
                json!({ "ok": true })
            }
            "isMaximized" => json!(unsafe { IsZoomed(hwnd) != 0 }),
            "close" => {
                if payload["force"] == true {
                    self.closing_confirmed.set(true);
                }
                unsafe {
                    PostMessageW(hwnd, WM_CLOSE, 0, 0);
                }
                json!({ "ok": true })
            }
            "confirmClose" => {
                unsafe {
                    KillTimer(hwnd, CLOSE_TIMEOUT);
                }
                if payload["value"] == "close" {
                    self.closing_confirmed.set(true);
                    unsafe {
                        DestroyWindow(hwnd);
                    }
                }
                json!({ "ok": true })
            }
            _ => json!({ "ok": false, "error": "Unsupported surface operation" }),
        }
    }

    fn init_webview(
        self: &Rc<Self>,
        data_dir: PathBuf,
    ) -> std::result::Result<(), Box<dyn std::error::Error>> {
        let host = self.clone();
        let data_w = wide(&data_dir.to_string_lossy());
        let env_handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(
            move |err, env| {
                err?;
                let Some(env) = env else {
                    return Ok(());
                };
                let host_ctrl = host.clone();
                let env_for_ctrl = env.clone();
                let ctrl_handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
                    move |err, controller| {
                        err?;
                        let Some(controller) = controller else {
                            return Ok(());
                        };
                        host_ctrl.attach_controller(&env_for_ctrl, controller)?;
                        Ok(())
                    },
                ));
                unsafe {
                    env.CreateCoreWebView2Controller(
                        WinHWND(host.win.0 as *mut _),
                        &ctrl_handler,
                    )?;
                }
                Ok(())
            },
        ));
        unsafe {
            CreateCoreWebView2EnvironmentWithOptions(
                PCWSTR::null(),
                PCWSTR(data_w.as_ptr()),
                None,
                &env_handler,
            )?;
        }
        Ok(())
    }

    fn attach_controller(
        self: &Rc<Self>,
        env: &ICoreWebView2Environment,
        controller: ICoreWebView2Controller,
    ) -> windows::core::Result<()> {
        let webview = unsafe { controller.CoreWebView2()? };
        if let Ok(settings) = unsafe { webview.Settings() } {
            unsafe {
                let _ = settings.SetIsWebMessageEnabled(true);
                if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
                    let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
                }
                let _ = settings.SetIsStatusBarEnabled(false);
                let _ = settings.SetAreDefaultContextMenusEnabled(true);
                let _ = settings.SetAreDevToolsEnabled(self.is_test);
            }
        }
        let mut rect = RECT::default();
        unsafe {
            GetClientRect(self.win.0, &mut rect);
            let _ = controller.SetBounds(WinRECT {
                left: 0,
                top: 0,
                right: rect.right.max(1),
                bottom: rect.bottom.max(1),
            });
            let _ = controller.SetIsVisible(true);
        }

        // Serve cibyp.localhost assets directly from disk with strict allowlist.
        if self.spec.page != "codeoss" {
            unsafe {
                let _ = webview.AddWebResourceRequestedFilter(
                    w!("https://cibyp.localhost/*"),
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                );
            }
            let root = self.root.clone();
            let env_req = env.clone();
            let req_handler = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let request = unsafe { args.Request()? };
                let mut uri_raw = PWSTR::null();
                unsafe { request.Uri(&mut uri_raw)? };
                let uri = take_pwstr(uri_raw);
                let mut method_raw = PWSTR::null();
                unsafe { request.Method(&mut method_raw)? };
                let method = take_pwstr(method_raw);
                let parsed = url::Url::parse(&uri).ok();
                let is_local = parsed.as_ref().is_some_and(|u| {
                    u.scheme() == "https" && u.host_str() == Some("cibyp.localhost")
                });
                if !is_local {
                    return Ok(());
                }
                let path = parsed.as_ref().map(|u| u.path()).unwrap_or("/");
                let resp = assets::serve(&root, path, &method);
                let reason = if resp.status == 200 {
                    "OK"
                } else if resp.status == 405 {
                    "Method Not Allowed"
                } else {
                    "Not Found"
                };
                let headers = format!(
                    "Content-Type: {}\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nCache-Control: {}",
                    resp.mime,
                    resp.body.len(),
                    resp.cache_control
                );
                let stream = unsafe { SHCreateMemStream(Some(&resp.body)) };
                let response = unsafe {
                    env_req.CreateWebResourceResponse(
                        stream.as_ref(),
                        resp.status as i32,
                        PCWSTR(wide(reason).as_ptr()),
                        PCWSTR(wide(&headers).as_ptr()),
                    )?
                };
                unsafe {
                    let _ = args.SetResponse(&response);
                }
                Ok(())
            }));
            let mut token = 0i64;
            unsafe {
                let _ = webview.add_WebResourceRequested(&req_handler, &mut token);
            }
        }

        // Strict navigation allowlist.
        let page = self.spec.page;
        let codeoss_origin = self.codeoss_origin.clone();
        let nav_handler = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut uri_raw = PWSTR::null();
            unsafe { args.Uri(&mut uri_raw)? };
            let uri = take_pwstr(uri_raw);
            let allowed = if page == "codeoss" {
                assets::trusted_codeoss(&uri, &codeoss_origin)
            } else {
                assets::trusted_surface(page, &uri)
            };
            if !allowed {
                unsafe {
                    let _ = args.SetCancel(true);
                }
            }
            Ok(())
        }));
        let mut nav_token = 0i64;
        unsafe {
            let _ = webview.add_NavigationStarting(&nav_handler, &mut nav_token);
        }

        // Deny popups and open external HTTP(S) links in system browser.
        let dest_hwnd = self.win.0 as usize;
        let is_test = self.is_test;
        let new_win_handler = NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut uri_raw = PWSTR::null();
            if unsafe { args.Uri(&mut uri_raw) }.is_ok() {
                let uri = take_pwstr(uri_raw);
                if !is_test {
                    desktop_io::open_external(dest_hwnd as HWND, &uri);
                }
            }
            unsafe {
                let _ = args.SetHandled(true);
            }
            Ok(())
        }));
        let mut nw_token = 0i64;
        unsafe {
            let _ = webview.add_NewWindowRequested(&new_win_handler, &mut nw_token);
        }

        // Permission gate: only microphone for voice-bar / voice-capture.
        let perm_page = self.spec.page;
        let perm_handler = PermissionRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut uri_raw = PWSTR::null();
            let uri = if unsafe { args.Uri(&mut uri_raw) }.is_ok() {
                let s = String::from_utf16_lossy(unsafe { uri_raw.as_wide() });
                unsafe {
                    CoTaskMemFree(Some(uri_raw.0.cast()));
                }
                s
            } else {
                String::new()
            };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
            let _ = unsafe { args.PermissionKind(&mut kind) };
            let allow_mic = matches!(perm_page, "voice-bar" | "voice-capture")
                && assets::trusted_surface(perm_page, &uri)
                && kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE;
            unsafe {
                let _ = args.SetState(if allow_mic {
                    COREWEBVIEW2_PERMISSION_STATE_ALLOW
                } else {
                    COREWEBVIEW2_PERMISSION_STATE_DENY
                });
            }
            Ok(())
        }));
        let mut perm_token = 0i64;
        unsafe {
            let _ = webview.add_PermissionRequested(&perm_handler, &mut perm_token);
        }

        // Forward IPC messages stamped with the verified page name.
        if let Some(link) = &self.link {
            let tx = link.tx.clone();
            let msg_page = self.spec.page;
            let msg_handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut src_raw = PWSTR::null();
                unsafe { args.Source(&mut src_raw)? };
                let src = take_pwstr(src_raw);
                if !assets::trusted_surface(msg_page, &src) {
                    return Ok(());
                }
                let mut body_raw = PWSTR::null();
                unsafe { args.TryGetWebMessageAsString(&mut body_raw)? };
                let body = take_pwstr(body_raw);
                if body.starts_with('{') && !body.contains(['\r', '\n']) {
                    let _ = tx.try_send(format!("@{msg_page}|{body}"));
                }
                Ok(())
            }));
            let mut msg_token = 0i64;
            unsafe {
                let _ = webview.add_WebMessageReceived(&msg_handler, &mut msg_token);
            }
        }

        let nav_url = self.initial_url.clone();
        unsafe {
            let _ = webview.Navigate(PCWSTR(wide(&nav_url).as_ptr()));
        }
        *self.controller.borrow_mut() = Some(controller);
        *self.webview.borrow_mut() = Some(webview);
        Ok(())
    }
}

unsafe extern "system" fn surface_wndproc(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
) -> LRESULT {
    unsafe {
        if msg == WM_DESTROY {
            PostQuitMessage(0);
            return 0;
        }
        if let Some(host) = SURFACE.with(|cell| cell.borrow().clone()) {
            match msg {
                WM_GETMINMAXINFO => {
                    let info = &mut *(l as *mut MINMAXINFO);
                    let dpi = GetDpiForWindow(hwnd).max(96) as i32;
                    info.ptMinTrackSize = POINT {
                        x: px(host.spec.min_width, dpi),
                        y: px(host.spec.min_height, dpi),
                    };
                    return 0;
                }
                WM_SIZE => {
                    if w != SIZE_MINIMIZED as usize {
                        host.resize_webview();
                    }
                    return 0;
                }
                WM_DPICHANGED => {
                    let r = &*(l as *const RECT);
                    SetWindowPos(
                        hwnd,
                        null_mut(),
                        r.left,
                        r.top,
                        r.right - r.left,
                        r.bottom - r.top,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                    host.resize_webview();
                    return 0;
                }
                WM_CLOSE => {
                    host.handle_close_request();
                    return 0;
                }
                WM_TIMER if w == CLOSE_TIMEOUT => {
                    KillTimer(hwnd, CLOSE_TIMEOUT);
                    host.closing_confirmed.set(true);
                    DestroyWindow(hwnd);
                    return 0;
                }
                WM_TIMER if w == TEST_TIMEOUT => {
                    KillTimer(hwnd, TEST_TIMEOUT);
                    if let Some(path) = &host.test_result_path {
                        let _ = fs::write(
                            path,
                            json!({
                                "ok": false,
                                "page": host.spec.page,
                                "errors": ["Surface test timed out"],
                            })
                            .to_string(),
                        );
                    }
                    host.closing_confirmed.set(true);
                    DestroyWindow(hwnd);
                    return 0;
                }
                desktop_pipe::WAKE => {
                    if let Some(link) = &host.link {
                        for i in 0..32 {
                            let Ok(frame) = link.input.try_recv() else {
                                break;
                            };
                            match frame {
                                Frame::Surface(page, data) => {
                                    if page == "*" || page == host.spec.page {
                                        host.post_message(&data);
                                    }
                                }
                                Frame::Host(data) => host.handle_host_frame(data),
                                Frame::Closed => {
                                    host.send_json(json!({"type": "closed"}));
                                    break;
                                }
                            }
                            if i == 31 {
                                desktop_pipe::wake(hwnd as usize, desktop_pipe::WAKE);
                            }
                        }
                    }
                    return 0;
                }
                _ => (),
            }
        }
        DefWindowProcW(hwnd, msg, w, l)
    }
}

pub fn run_surface(
    page: &str,
    query: &str,
    explicit_url: Option<&str>,
    test_result: Option<&Path>,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let spec = spec_for(page).ok_or("Unknown WebView surface page")?;
    let root = assets::root()?;
    let profile = std::env::var_os("CIBYP_USER_DATA").map(PathBuf::from);
    let is_test = test_result.is_some();
    if is_test
        && !profile
            .as_ref()
            .is_some_and(|p| p.join(".v3-test-profile").is_file())
    {
        return Err("--surface-test requires an isolated .v3-test-profile".into());
    }
    let (initial_url, codeoss_origin) = if page == "codeoss" {
        let raw = explicit_url.ok_or("Missing --url for codeoss surface")?;
        let parsed = url::Url::parse(raw)?;
        if parsed.scheme() != "http" || parsed.host_str() != Some("127.0.0.1") {
            return Err("Invalid Code-OSS origin".into());
        }
        let origin = parsed.origin().ascii_serialization();
        (raw.to_owned(), origin)
    } else {
        let url = assets::surface_url(page, query).ok_or("Invalid surface URL or query")?;
        (url, String::new())
    };
    let dir = profile.clone().unwrap_or_else(|| {
        PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("CIBYP")
    });
    let web_data_dir = dir.join(format!("gui-v3-webview-surface-{page}"));
    fs::create_dir_all(&web_data_dir)?;

    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
    let module = unsafe { GetModuleHandleW(null()) };
    let class_name = wide(&format!("CIBYPSurface_{page}"));
    let class = WNDCLASSW {
        style: CS_DBLCLKS,
        lpfnWndProc: Some(surface_wndproc),
        hInstance: module,
        hCursor: unsafe { LoadCursorW(null_mut(), IDC_ARROW) },
        hbrBackground: (COLOR_WINDOW + 1) as HBRUSH,
        lpszClassName: class_name.as_ptr(),
        ..Default::default()
    };
    unsafe {
        RegisterClassW(&class);
    }
    let dpi = unsafe { GetDpiForSystem() as i32 };
    let mut work = RECT::default();
    unsafe {
        SystemParametersInfoW(SPI_GETWORKAREA, 0, (&mut work as *mut RECT).cast(), 0);
    }
    let w = px(spec.width, dpi).min(work.right - work.left - px(32, dpi));
    let h = px(spec.height, dpi).min(work.bottom - work.top - px(32, dpi));
    let mut style = WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN;
    if !spec.resizable {
        style &= !(WS_THICKFRAME | WS_MAXIMIZEBOX);
    }
    let mut ex_style = 0u32;
    if spec.topmost {
        ex_style |= WS_EX_TOPMOST;
    }
    if is_test {
        ex_style |= WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
    }
    let hwnd = unsafe {
        CreateWindowExW(
            ex_style,
            class_name.as_ptr(),
            wide(crate::i18n::tr(spec.title)).as_ptr(),
            style,
            if is_test {
                -24000
            } else {
                (work.left + work.right - w) / 2
            },
            if is_test {
                -24000
            } else {
                (work.top + work.bottom - h) / 2
            },
            w,
            h,
            null_mut(),
            null_mut(),
            module,
            null(),
        )
    };
    if hwnd.is_null() {
        unsafe {
            CoUninitialize();
        }
        return Err(std::io::Error::last_os_error().into());
    }
    let mut owned_icons = Vec::new();
    unsafe {
        if !is_test {
            let (big, own_big) = crate::app::create_app_icon(GetSystemMetrics(SM_CXICON).clamp(32, 64) as usize);
            let (small, own_small) = crate::app::create_app_icon(GetSystemMetrics(SM_CXSMICON).clamp(16, 32) as usize);
            SendMessageW(hwnd, WM_SETICON, ICON_BIG as _, big as _);
            SendMessageW(hwnd, WM_SETICON, ICON_SMALL as _, small as _);
            if own_big { owned_icons.push(big); }
            if own_small { owned_icons.push(small); }
        }
        let dark = query.contains("dark=1") as u32;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE as _,
            (&dark as *const u32).cast(),
            4,
        );
    }

    let link = if page == "codeoss" {
        None
    } else {
        Some(Link::start_surface(
            hwnd,
            &root,
            page,
            if is_test { profile.as_deref() } else { None },
        )?)
    };
    let host = Rc::new(SurfaceHost {
        win: Window(hwnd),
        spec,
        link,
        controller: RefCell::new(None),
        webview: RefCell::new(None),
        closing_confirmed: Cell::new(false),
        test_result_path: test_result.map(Path::to_path_buf),
        codeoss_origin,
        initial_url,
        root,
        is_test,
    });
    SURFACE.with(|cell| *cell.borrow_mut() = Some(host.clone()));

    if let Err(err) = host.init_webview(web_data_dir) {
        SURFACE.with(|cell| cell.borrow_mut().take());
        unsafe {
            DestroyWindow(hwnd);
            CoUninitialize();
        }
        return Err(err);
    }

    unsafe {
        if is_test {
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            SetTimer(hwnd, TEST_TIMEOUT, 45000, None);
        } else {
            ShowWindow(hwnd, SW_SHOW);
            ShowWindow(hwnd, SW_SHOW);
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
        }
        UpdateWindow(hwnd);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    if let Some(link) = &host.link {
        Link::notify_host(&link.tx, json!({ "surfaceClosed": spec.page }));
    }
    if let Some(ctrl) = host.controller.borrow_mut().take() {
        unsafe {
            let _ = ctrl.Close();
        }
    }
    drop(host.webview.borrow_mut().take());
    SURFACE.with(|cell| cell.borrow_mut().take());
    drop(host);
    unsafe {
        for icon in owned_icons {
            DestroyIcon(icon);
        }
        CoUninitialize();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn specs_match_asset_surface_whitelist() {
        assert_eq!(SPECS.len(), assets::SURFACES.len());
        for page in assets::SURFACES {
            assert!(
                spec_for(page).is_some(),
                "Missing SurfaceSpec for {page}"
            );
        }
        assert!(spec_for("codeoss").is_some());
        assert!(spec_for("unknown").is_none());
    }
}
