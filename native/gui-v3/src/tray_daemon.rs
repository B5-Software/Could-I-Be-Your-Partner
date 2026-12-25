// SPDX-License-Identifier: GPL-3.0-or-later
//! Standalone native Windows system tray daemon (`cibyp-gui.exe --tray`).
//! Owned by the pure-Node backend so no Electron process stays resident in the background.
use crate::paint::wide;
use serde::Deserialize;
use std::{
    cell::RefCell,
    io::{self, BufRead, Write},
    mem::size_of,
    ptr::{null, null_mut},
    sync::mpsc::{self, Receiver},
    thread,
};
use windows_sys::Win32::{
    Foundation::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{Shell::*, WindowsAndMessaging::*},
};

const WM_TRAY_MSG: u32 = WM_APP + 40;
const WM_TRAY_CMD: u32 = WM_APP + 41;
const WM_TRAY_MENU: u32 = WM_APP + 42;

const CMD_OPEN_GUI: u32 = 1001;
const CMD_OPEN_WEBUI: u32 = 1002;
const CMD_TOGGLE_VOICE: u32 = 1003;
const CMD_RESET_CSS: u32 = 1004;
const CMD_QUIT: u32 = 1005;

#[derive(Deserialize, Clone, Debug)]
#[serde(default)]
struct Labels {
    #[serde(rename = "openGui")]
    open_gui: String,
    #[serde(rename = "openWebUi")]
    open_webui: String,
    #[serde(rename = "voiceWake")]
    voice_wake: String,
    #[serde(rename = "resetCss")]
    reset_css: String,
    quit: String,
}

impl Default for Labels {
    fn default() -> Self {
        Self {
            open_gui: crate::i18n::tr("tray.openGui").into(),
            open_webui: crate::i18n::tr("tray.openWebUi").into(),
            voice_wake: crate::i18n::tr("tray.voiceWake").into(),
            reset_css: crate::i18n::tr("tray.resetCss").into(),
            quit: crate::i18n::tr("tray.quit").into(),
        }
    }
}

#[derive(Deserialize, Clone, Debug)]
#[serde(default)]
struct MenuState {
    tooltip: String,
    #[serde(rename = "webuiRunning")]
    webui_running: bool,
    #[serde(rename = "voiceWakeEnabled")]
    voice_wake_enabled: bool,
    labels: Labels,
}

impl Default for MenuState {
    fn default() -> Self {
        Self {
            tooltip: "Could I Be Your Partner".into(),
            webui_running: false,
            voice_wake_enabled: false,
            labels: Labels::default(),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op")]
enum TrayCmd {
    #[serde(rename = "menu")]
    Menu {
        #[serde(default)]
        tooltip: String,
        #[serde(default, rename = "webuiRunning")]
        webui_running: bool,
        #[serde(default, rename = "voiceWakeEnabled")]
        voice_wake_enabled: bool,
        #[serde(default)]
        labels: Option<Labels>,
    },
    #[serde(rename = "notify")]
    Notify {
        #[serde(default)]
        title: String,
        #[serde(default)]
        body: String,
    },
    #[serde(rename = "quit")]
    Quit,
}

struct Daemon {
    hwnd: HWND,
    rx: Receiver<TrayCmd>,
    icon: HICON,
    icon_owned: bool,
    tray_added: bool,
    taskbar_created: u32,
    menu: MenuState,
}

thread_local! {
    static DAEMON: RefCell<Option<Daemon>> = const { RefCell::new(None) };
}

fn emit(json: serde_json::Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{json}");
    let _ = out.flush();
}

impl Daemon {
    fn fill_tip(buf: &mut [u16; 128], text: &str) {
        buf.fill(0);
        for (dst, ch) in buf.iter_mut().take(127).zip(text.encode_utf16()) {
            *dst = ch;
        }
    }

    fn install_tray(&mut self) {
        if self.icon.is_null() {
            (self.icon, self.icon_owned) = crate::app::create_tray_icon();
        }
        unsafe {
            let mut nid = NOTIFYICONDATAW {
                cbSize: size_of::<NOTIFYICONDATAW>() as _,
                hWnd: self.hwnd,
                uID: 1,
                uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
                uCallbackMessage: WM_TRAY_MSG,
                hIcon: self.icon,
                ..Default::default()
            };
            Self::fill_tip(&mut nid.szTip, &self.menu.tooltip);
            if Shell_NotifyIconW(NIM_ADD, &nid) != 0 {
                self.tray_added = true;
            }
        }
    }

    fn remove_tray(&mut self) {
        if self.tray_added {
            unsafe {
                let nid = NOTIFYICONDATAW {
                    cbSize: size_of::<NOTIFYICONDATAW>() as _,
                    hWnd: self.hwnd,
                    uID: 1,
                    ..Default::default()
                };
                Shell_NotifyIconW(NIM_DELETE, &nid);
            }
            self.tray_added = false;
        }
        if self.icon_owned && !self.icon.is_null() {
            unsafe {
                DestroyIcon(self.icon);
            }
            self.icon = null_mut();
            self.icon_owned = false;
        }
    }

    fn update_tooltip(&self) {
        if !self.tray_added {
            return;
        }
        unsafe {
            let mut nid = NOTIFYICONDATAW {
                cbSize: size_of::<NOTIFYICONDATAW>() as _,
                hWnd: self.hwnd,
                uID: 1,
                uFlags: NIF_TIP,
                ..Default::default()
            };
            Self::fill_tip(&mut nid.szTip, &self.menu.tooltip);
            Shell_NotifyIconW(NIM_MODIFY, &nid);
        }
    }

    fn notify(&self, title: &str, body: &str) {
        if !self.tray_added {
            return;
        }
        unsafe {
            let mut nid = NOTIFYICONDATAW {
                cbSize: size_of::<NOTIFYICONDATAW>() as _,
                hWnd: self.hwnd,
                uID: 1,
                uFlags: NIF_INFO,
                dwInfoFlags: NIIF_INFO,
                ..Default::default()
            };
            for (dst, ch) in nid.szInfoTitle.iter_mut().take(63).zip(title.encode_utf16()) {
                *dst = ch;
            }
            for (dst, ch) in nid.szInfo.iter_mut().take(255).zip(body.encode_utf16()) {
                *dst = ch;
            }
            Shell_NotifyIconW(NIM_MODIFY, &nid);
        }
    }

    fn drain_commands(&mut self) {
        let mut quit = false;
        while let Ok(cmd) = self.rx.try_recv() {
            match cmd {
                TrayCmd::Menu {
                    tooltip,
                    webui_running,
                    voice_wake_enabled,
                    labels,
                } => {
                    let prev_tip = self.menu.tooltip.clone();
                    if !tooltip.is_empty() {
                        self.menu.tooltip = tooltip;
                    }
                    self.menu.webui_running = webui_running;
                    self.menu.voice_wake_enabled = voice_wake_enabled;
                    if let Some(l) = labels {
                        self.menu.labels = l;
                    }
                    if self.menu.tooltip != prev_tip {
                        self.update_tooltip();
                    }
                }
                TrayCmd::Notify { title, body } => self.notify(&title, &body),
                TrayCmd::Quit => {
                    quit = true;
                    break;
                }
            }
        }
        if quit {
            self.remove_tray();
            unsafe {
                DestroyWindow(self.hwnd);
            }
        }
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        self.remove_tray();
    }
}

unsafe extern "system" fn tray_wnd_proc(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
) -> LRESULT {
    unsafe {
        match msg {
            WM_DESTROY => {
                PostQuitMessage(0);
                return 0;
            }
            WM_TRAY_MSG => {
                match l as u32 {
                    WM_LBUTTONUP | WM_LBUTTONDBLCLK => {
                        emit(serde_json::json!({ "event": "click" }));
                    }
                    WM_RBUTTONUP | WM_CONTEXTMENU => {
                        PostMessageW(hwnd, WM_TRAY_MENU, 0, 0);
                    }
                    _ => {}
                }
                return 0;
            }
            WM_TRAY_CMD => {
                DAEMON.with(|cell| {
                    if let Ok(mut guard) = cell.try_borrow_mut()
                        && let Some(daemon) = guard.as_mut()
                    {
                        daemon.drain_commands();
                    }
                });
                return 0;
            }
            WM_TRAY_MENU => {
                let snapshot = DAEMON.with(|cell| {
                    cell.try_borrow()
                        .ok()
                        .and_then(|guard| guard.as_ref().map(|d| d.menu.clone()))
                });
                if let Some(state) = snapshot {
                    let menu = CreatePopupMenu();
                    if !menu.is_null() {
                        AppendMenuW(
                            menu,
                            MF_STRING,
                            CMD_OPEN_GUI as usize,
                            wide(&state.labels.open_gui).as_ptr(),
                        );
                        AppendMenuW(
                            menu,
                            MF_STRING | if state.webui_running { 0 } else { MF_GRAYED },
                            CMD_OPEN_WEBUI as usize,
                            wide(&state.labels.open_webui).as_ptr(),
                        );
                        AppendMenuW(
                            menu,
                            MF_STRING
                                | if state.voice_wake_enabled {
                                    MF_CHECKED
                                } else {
                                    MF_UNCHECKED
                                },
                            CMD_TOGGLE_VOICE as usize,
                            wide(&state.labels.voice_wake).as_ptr(),
                        );
                        AppendMenuW(
                            menu,
                            MF_STRING,
                            CMD_RESET_CSS as usize,
                            wide(&state.labels.reset_css).as_ptr(),
                        );
                        AppendMenuW(menu, MF_SEPARATOR, 0, null());
                        AppendMenuW(
                            menu,
                            MF_STRING,
                            CMD_QUIT as usize,
                            wide(&state.labels.quit).as_ptr(),
                        );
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
                        let id = match cmd {
                            CMD_OPEN_GUI => Some("open-gui"),
                            CMD_OPEN_WEBUI => Some("open-webui"),
                            CMD_TOGGLE_VOICE => Some("toggle-voice-wake"),
                            CMD_RESET_CSS => Some("reset-css"),
                            CMD_QUIT => Some("quit"),
                            _ => None,
                        };
                        if let Some(id) = id {
                            emit(serde_json::json!({ "event": "action", "id": id }));
                        }
                    }
                }
                return 0;
            }
            _ => {
                let readd = DAEMON.with(|cell| {
                    if let Ok(mut guard) = cell.try_borrow_mut()
                        && let Some(daemon) = guard.as_mut()
                        && daemon.taskbar_created != 0
                        && msg == daemon.taskbar_created
                    {
                        daemon.tray_added = false;
                        daemon.install_tray();
                        return true;
                    }
                    false
                });
                if readd {
                    return 0;
                }
            }
        }
        DefWindowProcW(hwnd, msg, w, l)
    }
}

pub fn run() {
    unsafe {
        let module = GetModuleHandleW(null());
        let name = wide("CIBYPNativeTray");
        let class = WNDCLASSW {
            lpfnWndProc: Some(tray_wnd_proc),
            hInstance: module,
            lpszClassName: name.as_ptr(),
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            return;
        }
        // Top-level hidden window (not HWND_MESSAGE) so Explorer's TaskbarCreated broadcast arrives.
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            name.as_ptr(),
            wide("CIBYP Tray").as_ptr(),
            WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            module,
            null(),
        );
        if hwnd.is_null() {
            return;
        }
        let taskbar_created = RegisterWindowMessageW(wide("TaskbarCreated").as_ptr());
        let (tx, rx) = mpsc::channel::<TrayCmd>();
        let mut daemon = Daemon {
            hwnd,
            rx,
            icon: null_mut(),
            icon_owned: false,
            tray_added: false,
            taskbar_created,
            menu: MenuState::default(),
        };
        daemon.install_tray();
        DAEMON.with(|cell| *cell.borrow_mut() = Some(daemon));

        let target = hwnd as usize;
        thread::spawn(move || {
            let stdin = io::stdin();
            for line in stdin.lock().lines().map_while(Result::ok) {
                if let Ok(cmd) = serde_json::from_str::<TrayCmd>(&line) {
                    if tx.send(cmd).is_err() {
                        break;
                    }
                    PostMessageW(target as HWND, WM_TRAY_CMD, 0, 0);
                }
            }
            let _ = tx.send(TrayCmd::Quit);
            PostMessageW(target as HWND, WM_TRAY_CMD, 0, 0);
        });

        emit(serde_json::json!({ "event": "ready" }));

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        DAEMON.with(|cell| cell.borrow_mut().take());
    }
}
