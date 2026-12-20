// SPDX-License-Identifier: GPL-3.0-or-later
//! Pure-Rust native GUI controller: zero wry/Tauri, zero WebView2 in main process.
//! Standalone window-class Web tools spawn on-demand `--webview-surface` subprocesses.
use crate::i18n::tr;
use crate::{
    anim::AnimTargets,
    controls::*,
    desktop_metrics,
    paint::*,
    pipe::Pipe,
    state::{Action, Drawer, InlineTarget, Modal, Page, Popover, State},
    ui,
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::{Child, Command},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{Dwm::*, Gdi::*},
    UI::{
        Controls::{EM_GETLINECOUNT, EM_SETREADONLY, WM_MOUSELEAVE},
        HiDpi::*,
        Input::KeyboardAndMouse::*,
        Shell::*,
        WindowsAndMessaging::*,
    },
};

pub const FOCUS_EXISTING: u32 = WM_APP + 35;
const TRAY_MSG: u32 = WM_APP + 36;
const MEDIA_READY: u32 = WM_APP + 37;
const NOTE: usize = 50;
const TERM_BLINK: usize = 4;
const TEST_TICK: usize = 601;
const MONITOR_TICK: usize = 605;
const PREVIEW_TICK: usize = 606;

pub struct App {
    hwnd: HWND,
    edit: HWND,
    find: HWND,
    inline: HWND,
    record_edit: HWND,
    pub s: State,
    canvas: Option<Canvas>,
    pipe: Option<Pipe>,
    surfaces: HashMap<String, Child>,
    last_input: R,
    last_search: R,
    last_inline: R,
    last_record: R,
    last_term_size: (String, usize, usize),
    anim_running: bool,
    blink_running: bool,
    monitor_running: bool,
    preview_session: String,
    monitor_frames: u32,
    monitor_paint_time: std::time::Duration,
    monitor_since: std::time::Instant,
    term_skip_char: bool,
    term_high_surrogate: Option<u16>,
    down: Option<Action>,
    max: bool,
    dpi: i32,
    tray: bool,
    composing_answer: Option<String>,
    profile_dir: Option<PathBuf>,
    test_mode: bool,
    fonts_dirty: bool,
    media_job: Option<std::sync::mpsc::Receiver<Option<crate::media::Preview>>>,
    test_step: u32,
    test_animation_paints: Vec<(i32, std::time::Instant)>,
    test_ticks: u32,
    test_term_wait: u32,
    test_term_sent: bool,
    test_errors: Vec<String>,
    test_webview_count_main: usize,
    test_surface_proc: Option<(Child, PathBuf)>,
    test_surface_result: Option<Value>,
}

pub fn invalidate(hwnd: HWND) {
    unsafe {
        InvalidateRect(hwnd, null(), 0);
    }
}
fn focus_wnd(hwnd: HWND) {
    unsafe {
        SetFocus(hwnd);
    }
}
pub fn coords(l: LPARAM) -> POINT {
    POINT {
        x: l as i16 as i32,
        y: (l >> 16) as i16 as i32,
    }
}

fn count_msedgewebview() -> usize {
    let my_pid = std::process::id();
    let script = format!(
        "$target = {my_pid}; \
         $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name; \
         $children = @{{}}; \
         foreach ($p in $all) {{ \
           $pp = [uint32]$p.ParentProcessId; \
           if (-not $children.ContainsKey($pp)) {{ $children[$pp] = New-Object System.Collections.Generic.List[uint32] }} \
           $children[$pp].Add([uint32]$p.ProcessId) \
         }} \
         $q = New-Object System.Collections.Generic.Queue[uint32]; \
         $seen = @{{}}; \
         $q.Enqueue([uint32]$target); $seen[[uint32]$target] = $true; \
         while ($q.Count -gt 0) {{ \
           $cur = $q.Dequeue(); \
           if ($children.ContainsKey($cur)) {{ \
             foreach ($ch in $children[$cur]) {{ \
               if (-not $seen.ContainsKey($ch)) {{ $seen[$ch] = $true; $q.Enqueue($ch) }} \
             }} \
           }} \
         }} \
         @($all | Where-Object {{ $_.Name -ieq 'msedgewebview2.exe' -and $seen.ContainsKey([uint32]$_.ProcessId) }}).Count"
    );
    let Ok(out) = Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", &script])
        .output()
    else {
        return 0;
    };
    String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse()
        .unwrap_or(0)
}

impl App {
    pub fn new(hwnd: HWND, mut s: State, profile_dir: Option<PathBuf>, test_mode: bool) -> Self {
        let edit = new_edit(hwnd, 0);
        let find = new_edit(hwnd, 1);
        let inline = new_edit(hwnd, 2);
        let record_edit = new_edit(hwnd, 3);
        assert!(!edit.is_null() && !find.is_null() && !inline.is_null() && !record_edit.is_null());
        if !s.preview {
            let path = Self::monitor_preferences_path(profile_dir.as_deref());
            if let Ok(raw) = fs::read_to_string(path) && let Ok(data) = serde_json::from_str::<Value>(&raw) {
                if let Some(stats) = data["stats"].as_array() { for (i, stat) in stats.iter().take(4).enumerate() { s.monitor_stats[i] = stat.as_bool().unwrap_or(false); } }
                s.monitor_position = data["position"].as_u64().unwrap_or(0).min(3) as usize;
                s.monitor_period = match data["period"].as_u64() { Some(2) => 2, Some(5) => 5, _ => 1 };
            }
        }
        let a = Self {
            hwnd,
            edit,
            find,
            inline,
            record_edit,
            s,
            canvas: None,
            pipe: None,
            surfaces: HashMap::new(),
            last_input: R::default(),
            last_search: R::default(),
            last_inline: R::default(),
            last_record: R::default(),
            last_term_size: (String::new(), 0, 0),
            anim_running: false,
            blink_running: false,
            monitor_running: false,
            preview_session: String::new(),
            monitor_frames: 0,
            monitor_paint_time: std::time::Duration::ZERO,
            monitor_since: std::time::Instant::now(),
            term_skip_char: false,
            term_high_surrogate: None,
            down: None,
            max: false,
            dpi: unsafe { GetDpiForWindow(hwnd) as i32 },
            tray: false,
            composing_answer: None,
            profile_dir,
            test_mode,
            fonts_dirty: false,
            media_job: None,
            test_step: 0,
            test_animation_paints: Vec::new(),
            test_ticks: 0,
            test_term_wait: 0,
            test_term_sent: false,
            test_errors: Vec::new(),
            test_webview_count_main: 0,
            test_surface_proc: None,
            test_surface_result: None,
        };
        a.theme();
        if test_mode {
            unsafe {
                SetTimer(hwnd, TEST_TICK, 300, None);
            }
        }
        a
    }

    pub fn connect(&mut self) {
        if self.s.preview {
            return;
        }
        self.s.note.clear();
        self.s.offline = false;
        let log_dir = if self.test_mode {
            self.profile_dir.as_deref()
        } else {
            None
        };
        match Pipe::connect(self.hwnd, &self.s.key, log_dir) {
            Ok(p) => self.pipe = Some(p),
            Err(e) => {
                self.s.offline = true;
                self.s.note = crate::i18n::ui_format!("无法启动本地服务 · {e}", "Local service failed to start · {e}", "Lokaler Dienst konnte nicht starten · {e}");
            }
        }
    }

    fn show_window(&self) {
        unsafe {
            let cmd = if IsIconic(self.hwnd) != 0 {
                SW_RESTORE
            } else {
                SW_SHOW
            };
            ShowWindow(self.hwnd, cmd);
            BringWindowToTop(self.hwnd);
            SetForegroundWindow(self.hwnd);
        }
    }

    fn theme(&self) {
        unsafe {
            DARK.set(self.s.dark);
            BACKGROUND.set(colors_with_background(self.s.dark, self.s.accent, self.s.bg_color).bg);
            let flag = self.s.dark as u32;
            DwmSetWindowAttribute(
                self.hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE as _,
                (&flag as *const u32).cast(),
                4,
            );
            invalidate(self.edit);
            invalidate(self.find);
            invalidate(self.inline);
        }
    }

    fn tell(&mut self, text: &str) {
        self.s.note = text.to_owned();
        unsafe {
            SetTimer(self.hwnd, NOTE, 4500, None);
        }
    }

    fn confirm(&self, title: &str, text: &str) -> bool {
        unsafe { MessageBoxW(self.hwnd, wide(text).as_ptr(), wide(title).as_ptr(), MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING) == IDYES }
    }

    fn save_record(&mut self) {
        if self.s.modal != Modal::RecordEditor || self.s.record.readonly || self.s.record.saving { return; }
        let content = contents(self.record_edit);
        if self.s.record.kind == "setting" {
            self.s.record.saving = self.send_raw(json!({"op":"settings_set","path":self.s.record.id,"value":content,"editor":true}));
            return;
        }
        if self.s.record.kind == "quant" {
            if content.trim().is_empty() { self.tell(tr("请输入项目名称")); return; }
            self.s.record.saving = self.send_raw(json!({"op":"quant_new","name":content.trim(),"venue":self.s.record.tags}));
            return;
        }
        if self.s.record.kind == "code" {
            self.s.record.saving = self.send_raw(json!({"op":"code_write","path":self.s.record.id,"content":content,"original":self.s.record.original}));
            return;
        }
        if content.trim().is_empty() { self.tell(tr("请输入内容")); return; }
        let tags: Vec<_> = self.s.record.tags.split(',').map(str::trim).filter(|tag| !tag.is_empty()).collect();
        let op = if self.s.record.id.is_empty() { "memory_add" } else { "memory_edit" };
        let message = json!({"op":op,"id":self.s.record.id,"content":content,"tags":tags,"auto":self.s.record.kind=="automatic-memory","revision":self.s.record.revision,"query":self.s.memory_query});
        self.s.record.saving = self.send_raw(message);
    }

    fn send_raw(&mut self, cmd: Value) -> bool {
        if self.s.preview {
            self.tell(tr("界面预览模式，常规启动后可连接本地服务"));
            return false;
        }
        if self.pipe.is_none() {
            self.connect();
        }
        if self.pipe.as_ref().is_some_and(|p| p.send(cmd)) {
            return true;
        }
        self.tell(tr("操作未发送，服务繁忙或已断开"));
        false
    }

    fn send(&mut self, mut cmd: Value) -> bool {
        if !self.s.online || self.s.key.is_empty() {
            self.tell(tr("正在连接本地服务，请稍后重试"));
            return false;
        }
        cmd["key"] = json!(self.s.key);
        self.send_raw(cmd)
    }

    fn spawn_surface(&mut self, page: &str, query: &str, url: &str) {
        // Reap exited surface processes first.
        self.surfaces
            .retain(|_, child| child.try_wait().ok().flatten().is_none());
        if self.surfaces.contains_key(page) {
            let class = wide(&format!("CIBYPSurface_{page}"));
            unsafe {
                let existing = FindWindowW(class.as_ptr(), null());
                if !existing.is_null() { ShowWindow(existing, SW_RESTORE); SetForegroundWindow(existing); }
            }
            self.tell(&crate::i18n::ui_format!("独立窗口 {page} 已打开", "Window {page} is already open", "Fenster {page} ist bereits geöffnet"));
            return;
        }
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let mut cmd = Command::new(exe);
        cmd.arg("--webview-surface").arg(page);
        if !query.is_empty() {
            cmd.arg("--query").arg(query);
        } else if self.s.dark {
            cmd.arg("--query").arg("dark=1");
        }
        if !url.is_empty() {
            cmd.arg("--url").arg(url);
        }
        match cmd.spawn() {
            Ok(child) => {
                self.surfaces.insert(page.to_owned(), child);
                self.tell(&crate::i18n::ui_format!("已按需启动独立窗口：{page}", "Opened window · {page}", "Fenster geöffnet · {page}"));
            }
            Err(e) => self.tell(&crate::i18n::ui_format!("启动独立窗口失败：{e}", "Could not open window · {e}", "Fenster konnte nicht geöffnet werden · {e}")),
        }
    }

    fn capture_temp_path(prefix: &str) -> PathBuf {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        std::env::temp_dir().join(format!("cibyp-v3-{prefix}-{ts}.png"))
    }

    fn tray_add(&mut self) {
        if self.tray {
            return;
        }
        unsafe {
            let mut nid = NOTIFYICONDATAW {
                cbSize: size_of::<NOTIFYICONDATAW>() as _,
                hWnd: self.hwnd,
                uID: 1,
                uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
                uCallbackMessage: TRAY_MSG,
                hIcon: LoadIconW(null_mut(), IDI_APPLICATION),
                ..Default::default()
            };
            let tip = wide("Could I Be Your Partner");
            let n = tip.len().min(nid.szTip.len());
            nid.szTip[..n].copy_from_slice(&tip[..n]);
            if Shell_NotifyIconW(NIM_ADD, &nid) != 0 {
                self.tray = true;
            }
        }
    }

    fn tray_remove(&mut self) {
        if !self.tray {
            return;
        }
        unsafe {
            let nid = NOTIFYICONDATAW {
                cbSize: size_of::<NOTIFYICONDATAW>() as _,
                hWnd: self.hwnd,
                uID: 1,
                ..Default::default()
            };
            Shell_NotifyIconW(NIM_DELETE, &nid);
        }
        self.tray = false;
    }

    fn hide_to_tray(&mut self) {
        self.tray_add();
        unsafe {
            ShowWindow(self.hwnd, SW_HIDE);
        }
    }

    fn parse_questions_json(raw: &str) -> Vec<crate::ui_types::QuestionItem> {
        let Ok(v) = serde_json::from_str::<Value>(raw) else {
            return Vec::new();
        };
        let arr = v
            .as_array()
            .or_else(|| v.get("questions").and_then(|q| q.as_array()));
        let Some(list) = arr else {
            return Vec::new();
        };
        list.iter()
            .enumerate()
            .map(|(qi, item)| {
                let id = item["id"].as_str().map(str::to_owned).unwrap_or_else(|| format!("q{qi}"));
                let prompt = item["prompt"]
                    .as_str()
                    .or_else(|| item["question"].as_str())
                    .or_else(|| item["header"].as_str())
                    .unwrap_or("")
                    .to_owned();
                let multi = item["multi"].as_bool().or_else(|| item["multiple"].as_bool()).unwrap_or(false);
                let options = item["options"]
                    .as_array()
                    .map(|opts| {
                        opts.iter()
                            .enumerate()
                            .map(|(oi, o)| {
                                if let Some(s) = o.as_str() {
                                    crate::ui_types::QuestionOption { id: s.to_owned(), label: s.to_owned() }
                                } else {
                                    let oid = o["id"]
                                        .as_str()
                                        .or_else(|| o["value"].as_str())
                                        .or_else(|| o["label"].as_str())
                                        .map(str::to_owned)
                                        .unwrap_or_else(|| oi.to_string());
                                    let lbl = o["label"]
                                        .as_str()
                                        .or_else(|| o["description"].as_str())
                                        .unwrap_or(&oid)
                                        .to_owned();
                                    crate::ui_types::QuestionOption { id: oid, label: lbl }
                                }
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                crate::ui_types::QuestionItem { id, prompt, multi, options, selected: Vec::new(), custom: String::new() }
            })
            .collect()
    }

    fn open_session_context_menu(&mut self, idx: usize, x: i32, y: i32) {
        if idx >= self.s.sessions.len() {
            return;
        }
        let items = vec![
            crate::ui_types::ContextMenuItem { label: tr("打开会话").into(), action: Action::SessionMenuAction(idx, "open"), danger: false, separator_before: false },
            crate::ui_types::ContextMenuItem { label: tr("重命名会话").into(), action: Action::SessionMenuAction(idx, "rename"), danger: false, separator_before: false },
            crate::ui_types::ContextMenuItem { label: tr("复制会话 ID").into(), action: Action::SessionMenuAction(idx, "copy-id"), danger: false, separator_before: false },
            crate::ui_types::ContextMenuItem { label: tr("关闭标签页").into(), action: Action::SessionMenuAction(idx, "close"), danger: true, separator_before: true },
        ];
        *self.s.context_menu = crate::ui_types::ContextMenuState { x, y, items };
        self.open_modal(Modal::ContextMenu);
    }

    fn open_message_context_menu(&mut self, idx: usize, x: i32, y: i32) {
        if idx >= self.s.msgs.len() {
            return;
        }
        let items = vec![
            crate::ui_types::ContextMenuItem { label: tr("复制内容").into(), action: Action::Copy(idx), danger: false, separator_before: false },
            crate::ui_types::ContextMenuItem { label: tr("引用回复").into(), action: Action::QuoteMessage(idx), danger: false, separator_before: false },
            crate::ui_types::ContextMenuItem { label: tr("朗读消息").into(), action: Action::SpeakMessage(idx), danger: false, separator_before: false },
            crate::ui_types::ContextMenuItem { label: tr("删除此消息").into(), action: Action::QuickDeleteOpen(idx, false), danger: true, separator_before: true },
            crate::ui_types::ContextMenuItem { label: tr("删除此处及后续").into(), action: Action::QuickDeleteOpen(idx, true), danger: true, separator_before: false },
        ];
        *self.s.context_menu = crate::ui_types::ContextMenuState { x, y, items };
        self.open_modal(Modal::ContextMenu);
    }

    fn open_quick_delete(&mut self, idx: usize, from_here: bool) {
        let Some(msg) = self.s.msgs.get(idx) else { return };
        let ids: Vec<String> = if from_here {
            self.s.msgs[idx..].iter().filter(|m| !m.id.is_empty()).map(|m| m.id.clone()).collect()
        } else if !msg.id.is_empty() {
            vec![msg.id.clone()]
        } else {
            Vec::new()
        };
        let excerpt: String = msg.text.chars().take(120).collect();
        *self.s.quick_delete = crate::ui_types::QuickDeleteState {
            ids,
            from_here,
            all: false,
            excerpt,
            summary: String::new(),
            scope: "both",
            busy: self.s.busy,
        };
        self.open_modal(Modal::QuickDelete);
    }

    fn active_quant_id(&self) -> String {
        self.s
            .quant_projects
            .get(self.s.quant_selected)
            .map(|p| p.id.clone())
            .unwrap_or_default()
    }

    fn set_draft(&mut self, text: &str) {
        self.s.draft.text = text.into();
        change(self.edit, text);
        focus_wnd(self.edit);
    }

    fn submit(&mut self) {
        let content = contents(self.edit);
        let line = content.trim();
        if line.is_empty() {
            return;
        }
        if self.s.page == Page::SuperAgent {
            let mode = self.s.super_tasks.iter().find(|t| t.id == self.s.super_selected).map(|t| t.mode.clone()).unwrap_or_else(|| self.s.super_mode.clone());
            if self.send_raw(json!({"op":"super_create","text":line,"id":self.s.super_selected,"mode":mode,"workspace":if self.s.super_selected.is_empty() { &self.s.super_workspace } else { "" }})) {
                self.set_draft("");
            }
            return;
        }
        if self.s.sending {
            return;
        }
        if let Some(id) = self.composing_answer.clone() {
            if self.send(json!({"op":"answer","id":id,"text":line})) {
                self.composing_answer = None;
                self.set_draft("");
            }
            return;
        }
        if self.s.prompt.is_some() {
            self.invoke(Action::Prompt);
            return;
        }
        let (cmd, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
        match cmd {
            "/new" => {
                self.set_draft("");
                self.invoke(Action::New);
            }
            "/compact" | "/undo" => {
                if self.s.busy {
                    self.tell(tr("请在任务结束后执行此命令"));
                    return;
                }
                if self.send(json!({"op":&cmd[1..],"text":rest.trim()})) {
                    self.set_draft("");
                }
            }
            "/stop" => {
                if self.send(json!({"op":"stop"})) {
                    self.set_draft("");
                }
            }
            "/help" | "/" => {
                self.tell(tr("可用命令: /new  /compact  /undo  /stop"));
            }
            _ => {
                let mut composed = String::new();
                for q in &self.s.chat_ext.quotes {
                    for ql in q.lines() {
                        composed.push_str("> ");
                        composed.push_str(ql);
                        composed.push('\n');
                    }
                    composed.push('\n');
                }
                composed.push_str(line);
                let mentions: Vec<Value> = self
                    .s
                    .chat_ext
                    .mentions
                    .iter()
                    .map(|m| json!({"kind": m.kind, "id": m.id, "label": m.label}))
                    .collect();
                let mut request = json!({
                    "op": "send",
                    "text": composed,
                    "files": self.s.draft.files,
                    "mentions": mentions,
                    "excludedTopics": self.s.chat_ext.excluded_topics,
                });
                if self.s.page == Page::Code && !self.s.busy {
                    request["editorContext"] = json!(if self.s.code_include_editor && !self.s.code_file_path.is_empty() { crate::i18n::ui_format!("当前文件: {}\n{}", "Current file: {}\n{}", "Aktuelle Datei: {}\n{}", self.s.code_file_path, self.s.code_file_content.chars().take(100000).collect::<String>()) } else { String::new() });
                }
                if self.send(request) {
                    self.s.sending = true;
                    self.s.note.clear();
                    self.s.draft.files.clear();
                    self.s.chat_ext.quotes.clear();
                    self.s.chat_ext.mentions.clear();
                    self.s.chat_ext.popover_kind = "";
                    self.set_draft("");
                    self.s.anchor = None;
                }
            }
        }
    }

    fn anim_targets(&self) -> AnimTargets {
        let mut rect = RECT::default();
        unsafe {
            GetClientRect(self.hwnd, &mut rect);
        }
        let w = logical(rect.right, self.dpi.max(96));
        let hide_chrome = self.s.page == Page::Code && self.s.code_immersive;
        let side = if hide_chrome || self.s.collapsed || (w < 900 && !self.s.narrow_open) {
            0.0
        } else {
            self.s.sidebar.clamp(228, 380) as f32
        };
        let insp = if self.s.inspector_open && w > 900 && matches!(self.s.page, Page::Chat) {
            308.0
        } else {
            0.0
        };
        let todo = if self.s.drawer == Drawer::Todo && w > 820 {
            1.0
        } else {
            0.0
        };
        let code_ai = if self.s.code_ai_open && self.s.page == Page::Code && w > 640 {
            396.0
        } else {
            0.0
        };
        let effort_pos = if self.s.slider_dragging {
            self.s.slider_drag_val
        } else {
            self.s.effort_ratio()
        };
        AnimTargets {
            sidebar_w: side,
            inspector_w: insp,
            todo_t: todo,
            code_ai_w: code_ai,
            modal_open: self.s.modal != Modal::None,
            popover_open: self.s.popover != Popover::None,
            effort_pos,
            dragging_effort: self.s.slider_dragging,
        }
    }

    pub fn is_animating(&self) -> bool {
        self.anim_running && self.s.animations
    }

    pub fn tick_frame(&mut self) {
        if !self.anim_running {
            return;
        }
        let targets = self.anim_targets();
        let moving = self.s.anim.tick(targets, self.s.animations);
        if self.s.anim.scroll_step != 0 && let Some(p) = self.canvas.as_mut() {
            let step = self.s.anim.scroll_step;
            let mouse = self.s.mouse;
            self.s.mouse = self.s.anim.scroll_origin;
            ui::scroll(p, &mut self.s, step);
            self.s.mouse = mouse;
        }
        invalidate(self.hwnd);
        if !moving {
            self.anim_running = false;
        }
    }

    fn ensure_anim_timer(&mut self) {
        if (self.test_mode && self.test_step != 14) || !self.s.animations {
            self.s.anim.snap(self.anim_targets());
            self.anim_running = false;
            return;
        }
        if !self.anim_running { self.s.anim.restart_clock(); }
        self.anim_running = true;
    }

    fn sync_term_blink_timer(&mut self) {
        let want = self.s.modal == Modal::Terminal && !self.s.terminals.is_empty();
        if want && !self.blink_running {
            self.s.anim.term_cursor_on = true;
            unsafe { SetTimer(self.hwnd, TERM_BLINK, 530, None); }
            self.blink_running = true;
        } else if !want && self.blink_running {
            unsafe { KillTimer(self.hwnd, TERM_BLINK); }
            self.blink_running = false;
        }
    }

    fn open_modal(&mut self, modal: Modal) {
        self.s.anim.scroll_delta_rem = 0;
        self.s.popover = Popover::None;
        self.s.choosing = false;
        self.s.inline_target = None;
        self.s.page_scroll = 0;
        self.s.modal = modal;
        self.s.palette_open = modal == Modal::Palette;
        self.s.show_remote_dialog = modal == Modal::Remote;
        self.s.anim.closing_modal = None;
        if !self.s.modal_animations || !self.s.animations || self.test_mode {
            self.s.anim.modal_t = 1.0;
        } else {
            self.s.anim.modal_t = 0.0;
        }
        match modal {
            Modal::Terminal => {
                self.send_raw(json!({"op":"terminal_load"}));
                if !self.s.terminal_selected.is_empty() {
                    let id = self.s.terminal_selected.clone();
                    self.send_raw(json!({"op":"terminal_history","id":id}));
                }
                focus_wnd(self.hwnd);
            }
            Modal::Downloads => {
                self.send_raw(json!({"op":"downloads_load","start":true}));
            }
            Modal::AddDownload => {
                self.s.add_dl_url.clear();
                self.s.add_dl_filename.clear();
                self.s.add_dl_dir = self.s.workspace.clone();
            }
            Modal::MessageManager => {
                self.s.mm_loading = true;
                self.s.mm_selected.clear();
                self.s.mm_summary.clear();
                self.s.mm_filter.clear();
                self.send_raw(json!({"op":"msg_manager_load"}));
            }
            Modal::Palette => {
                self.s.cmd_selected = 0;
                self.s.filter.clear();
                change(self.find, "");
                self.last_search = R::default();
            }
            Modal::TaskManager | Modal::ResourceMonitor => {
                self.s.monitor_paused = false;
                self.s.monitor_scroll = 0;
                self.sample_monitor();
            }
            Modal::SettingsAssistant => {
                self.s.settings_assistant_rows.clear();
                self.s.settings_assistant_target.clear();
                self.s.settings_assistant_busy = self.send_raw(json!({"op":"settings_assistant_open"}));
                self.s.inline_target = Some(InlineTarget::SettingsAssistant);
                set_password_mode(self.inline, false);
                change(self.inline, "");
                self.last_inline = R::default();
            }
            Modal::RecordEditor => {
                self.s.inline_target = if self.s.record.kind == "memory" { Some(InlineTarget::RecordTags) } else { None };
                change(self.inline, &self.s.record.tags);
                set_password_mode(self.inline, false);
                change(self.record_edit, &self.s.record.content);
                unsafe { SendMessageW(self.record_edit, EM_SETREADONLY, usize::from(self.s.record.readonly), 0); }
                self.last_record = R::default();
            }
            Modal::QuickOpen => {
                self.s.inline_target = Some(InlineTarget::QuickOpenQuery);
                set_password_mode(self.inline, false);
                change(self.inline, &self.s.code_ext.quick_query);
                self.last_inline = R::default();
            }
            Modal::Form => {
                self.s.form.open = true;
                self.s.form.scroll = 0;
            }
            Modal::Interaction => {
                self.s.interaction.scroll = 0;
            }
            Modal::Remote
            | Modal::None
            | Modal::ToolsGroup
            | Modal::Attachments
            | Modal::Windows
            | Modal::QuickDelete
            | Modal::ContextMenu
            | Modal::Tarot
            | Modal::ImagePreview
            | Modal::SubAgent
            | Modal::Camera
            | Modal::Onboarding
            | Modal::PendingRecovery
            | Modal::CloseToTray
            | Modal::QuantSub => {}
        }
        self.sync_term_blink_timer();
        self.ensure_anim_timer();
        self.sync_monitor_timer();
    }

    fn close_modal(&mut self) {
        self.s.anim.scroll_delta_rem = 0;
        let prev = self.s.modal;
        if prev == Modal::None {
            return;
        }
        self.s.modal = Modal::None;
        self.s.palette_open = false;
        self.s.show_remote_dialog = false;
        self.s.inline_target = None;
        self.s.page_scroll = 0;
        if prev == Modal::SettingsAssistant { self.send_raw(json!({"op":"settings_assistant_close"})); }
        if prev == Modal::ImagePreview {
            self.media_job = None;
            *self.s.media = Default::default();
        }
        if prev == Modal::Form {
            if self.s.form.action == "totp-setup" { self.send_raw(json!({"op":"form_cancel"})); }
            *self.s.form = Default::default();
            self.s.inline_value.clear();
            change(self.inline, "");
            change(self.record_edit, "");
            set_password_mode(self.inline, false);
        }
        if prev == Modal::Palette {
            self.s.searching = false;
            self.s.filter.clear();
            change(self.find, "");
        }
        if self.s.modal_animations && self.s.animations && !self.test_mode {
            self.s.anim.begin_close_modal(prev);
        } else {
            self.s.anim.closing_modal = None;
            self.s.anim.modal_t = 0.0;
        }
        self.sync_term_blink_timer();
        self.ensure_anim_timer();
        self.sync_monitor_timer();
    }

    fn refresh_chat_search(&mut self) {
        let q = self.s.chat_search_query.to_lowercase();
        self.s.chat_search_matches.clear();
        if q.is_empty() {
            self.s.chat_search_idx = 0;
            return;
        }
        for (i, m) in self.s.msgs.iter().enumerate() {
            if m.text.to_lowercase().contains(&q) {
                self.s.chat_search_matches.push(i);
            }
        }
        self.s.chat_search_idx = self.s.chat_search_matches.len().saturating_sub(1);
        if let Some(&msg_idx) = self.s.chat_search_matches.get(self.s.chat_search_idx) {
            self.s.anchor = Some((msg_idx, 20));
        }
    }

    fn handle_term_keydown(&mut self, key: u16) -> bool {
        if self.s.modal != Modal::Terminal || self.s.inline_target.is_some() {
            return false;
        }
        let ctrl = pressed(VK_CONTROL);
        let shift = pressed(VK_SHIFT);
        self.term_skip_char = false;
        if key == 84 && ctrl {
            self.close_modal();
            invalidate(self.hwnd);
            return true;
        }
        if key == VK_ESCAPE {
            // Send Esc to active terminal only if user doesn't want to close empty modal
            if self.s.terminals.is_empty() || self.s.terminal_selected.is_empty() {
                self.close_modal();
                invalidate(self.hwnd);
                return true;
            }
        }
        let id = self.s.terminal_selected.clone();
        if id.is_empty() {
            return false;
        }
        if ctrl && shift && key == 67 {
            if let Some(scr) = self.s.term_screens.get(&id) {
                let txt = scr.visible_text();
                let _ = copy_text(self.hwnd, &txt);
            }
            self.term_skip_char = true;
            return true;
        }
        if ctrl && key == 86 {
            if let Some(txt) = read_clipboard_text(self.hwnd) {
                let payload = txt.replace("\r\n", "\r").replace('\n', "\r");
                self.send_raw(json!({"op":"terminal_write","id":id,"data":payload}));
            }
            self.term_skip_char = true;
            return true;
        }
        let seq: Option<String> = if ctrl && (65..=90).contains(&key) {
            let b = (key - 64) as u8;
            Some(String::from(b as char))
        } else {
            match key {
                VK_RETURN => Some("\r".into()),
                VK_BACK => Some("\x7f".into()),
                VK_TAB => Some(if shift { "\x1b[Z" } else { "\t" }.into()),
                VK_ESCAPE => Some("\x1b".into()),
                VK_UP => Some("\x1b[A".into()),
                VK_DOWN => Some("\x1b[B".into()),
                VK_RIGHT => Some("\x1b[C".into()),
                VK_LEFT => Some("\x1b[D".into()),
                VK_HOME => Some("\x1b[H".into()),
                VK_END => Some("\x1b[F".into()),
                VK_INSERT => Some("\x1b[2~".into()),
                VK_DELETE => Some("\x1b[3~".into()),
                VK_PRIOR => Some("\x1b[5~".into()),
                VK_NEXT => Some("\x1b[6~".into()),
                VK_F1 => Some("\x1bOP".into()),
                VK_F2 => Some("\x1bOQ".into()),
                VK_F3 => Some("\x1bOR".into()),
                VK_F4 => Some("\x1bOS".into()),
                VK_F5 => Some("\x1b[15~".into()),
                VK_F6 => Some("\x1b[17~".into()),
                VK_F7 => Some("\x1b[18~".into()),
                VK_F8 => Some("\x1b[19~".into()),
                VK_F9 => Some("\x1b[20~".into()),
                VK_F10 => Some("\x1b[21~".into()),
                VK_F11 => Some("\x1b[23~".into()),
                VK_F12 => Some("\x1b[24~".into()),
                _ => None,
            }
        };
        if let Some(data) = seq {
            self.term_skip_char = true;
            self.s.anim.term_cursor_on = true;
            self.send_raw(json!({"op":"terminal_write","id":id,"data":data}));
            invalidate(self.hwnd);
            return true;
        }
        false
    }

    fn handle_term_char(&mut self, unit: u16) -> bool {
        if self.s.modal != Modal::Terminal || self.s.inline_target.is_some() {
            return false;
        }
        if self.term_skip_char {
            self.term_skip_char = false;
            return true;
        }
        let id = self.s.terminal_selected.clone();
        if id.is_empty() {
            return false;
        }
        let ch = if (0xD800..=0xDBFF).contains(&unit) {
            self.term_high_surrogate = Some(unit);
            return true;
        } else if (0xDC00..=0xDFFF).contains(&unit) {
            if let Some(hi) = self.term_high_surrogate.take() {
                let code = 0x10000 + (((hi as u32 - 0xD800) << 10) | (unit as u32 - 0xDC00));
                char::from_u32(code)
            } else {
                None
            }
        } else if unit >= 0x20 {
            self.term_high_surrogate = None;
            char::from_u32(unit as u32)
        } else {
            return false;
        };
        if let Some(c) = ch {
            self.s.anim.term_cursor_on = true;
            self.send_raw(json!({"op":"terminal_write","id":id,"data":c.to_string()}));
            invalidate(self.hwnd);
            return true;
        }
        false
    }

    fn navigate(&mut self, page: Page) {
        if self.s.page == page {
            return;
        }
        self.s.page = page;
        self.s.page_scroll = 0;
        self.s.choosing = false;
        self.s.popover = Popover::None;
        self.s.inline_target = None;
        self.s.palette_open = false;
        self.s.anim.trigger_page_fade();
        self.ensure_anim_timer();
        match page {
            Page::Chat => {
                if self.s.mode != "chat" {
                    self.send_raw(json!({"op":"switch_mode","mode":"chat"}));
                }
                self.send_raw(json!({"op":"chat_meta_load"}));
            }
            Page::Babe => {
                if self.s.mode != "babe" {
                    self.send_raw(json!({"op":"switch_mode","mode":"babe"}));
                }
                self.send_raw(json!({"op":"babe_load"}));
                self.send_raw(json!({"op":"chat_meta_load"}));
            }
            Page::Code => {
                if self.s.mode != "code" { self.send_raw(json!({"op":"switch_mode","mode":"code"})); }
                self.send_raw(json!({"op":"code_tree","path":self.s.code_root}));
                self.send_raw(json!({"op":"code_changes_load","workspace":self.s.code_root}));
                self.send_raw(json!({"op":"codeoss_status"}));
            }
            Page::SuperAgent => {
                self.send_raw(json!({"op":"super_load"}));
            }
            Page::Quant => {
                self.send_raw(json!({"op":"quant_load"}));
            }
            Page::Tools => {
                self.send_raw(json!({"op":"tools_load","mode":self.s.tools_mode}));
            }
            Page::Skills => {
                self.send_raw(json!({"op":"skills_load"}));
            }
            Page::Knowledge => {
                self.send_raw(json!({"op":"knowledge_load","query":""}));
            }
            Page::Memory => {
                self.send_raw(json!({"op":"memory_load","query":""}));
            }
            Page::Automation => {
                self.send_raw(json!({"op":"automation_load"}));
            }
            Page::History => {
                self.s.history_mode = match self.s.mode.as_str() { "code" => "code", "babe" => "babe", _ => "chat" };
                self.refresh_history();
            }
            Page::Settings => {
                self.s.setting_loading = self.send_raw(json!({"op":"settings_load"}));
                let cat = self.s.setting_cat.clone();
                if ui::settings::has_section(&cat) && cat != "environment" {
                    self.load_settings_section(&cat);
                }
            }
            Page::About => {
                self.send_raw(json!({"op":"about_load"}));
                self.refresh_metrics();
            }
        }
    }

    fn refresh_metrics(&mut self) {
        let node_pid = self.pipe.as_ref().map(|p| p.child.id());
        self.s.metrics_json = desktop_metrics::sample_shell(node_pid);
    }

    fn refresh_history(&mut self) {
        self.send_raw(json!({"op":"history_load","mode":self.s.history_mode,"view":self.s.history_view,"query":self.s.history_query,"workspace":self.s.code_root}));
    }

    fn load_settings_section(&mut self, category: &str) {
        if self.s.setting_sections.get(category).is_some_and(|section| section.loading) { return; }
        let sent = self.send_raw(json!({"op":"settings_section","category":category}));
        self.s.setting_sections.entry(category.into()).or_default().loading = sent;
    }

    fn sample_monitor(&mut self) {
        let mut roots = vec![std::process::id()];
        if let Some(pipe) = &self.pipe { roots.push(pipe.child.id()); }
        if let Some(pid) = self.s.owner_pid { roots.push(pid); }
        self.s.monitor.sample(&roots);
    }

    fn monitor_preferences_path(profile: Option<&Path>) -> PathBuf {
        profile.map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("CIBYP")).join("v3-performance.json")
    }

    fn save_monitor_preferences(&self) {
        if self.s.preview { return; }
        let path = Self::monitor_preferences_path(self.profile_dir.as_deref());
        if let Some(dir) = path.parent() { let _ = fs::create_dir_all(dir); }
        let _ = fs::write(path, json!({"stats":self.s.monitor_stats,"position":self.s.monitor_position,"period":self.s.monitor_period}).to_string());
    }

    fn sync_monitor_timer(&mut self) {
        let modal = matches!(self.s.modal, Modal::TaskManager | Modal::ResourceMonitor);
        let active = (modal && !self.s.monitor_paused) || self.s.monitor_stats.iter().any(|&shown| shown);
        unsafe {
            if active && IsWindowVisible(self.hwnd) != 0 && IsIconic(self.hwnd) == 0 {
                if !self.monitor_running {
                    self.s.monitor.reset_baseline();
                    self.sample_monitor();
                    self.monitor_since = std::time::Instant::now();
                    self.monitor_frames = 0;
                    self.monitor_paint_time = std::time::Duration::ZERO;
                    SetTimer(self.hwnd, MONITOR_TICK, self.s.monitor_period * 1000, None);
                    self.monitor_running = true;
                }
            } else if self.monitor_running {
                KillTimer(self.hwnd, MONITOR_TICK);
                self.monitor_running = false;
                self.s.monitor.reset_baseline();
            }
        }
    }

    fn frames(&mut self) {
        let mut repaint = false;
        while let Some(f) = self.pipe.as_ref().and_then(|p| p.input.try_recv().ok()) {
            if f.kind == "parked" {
                self.pipe = None;
                self.s.online = true;
                self.s.offline = false;
                repaint = true;
                break;
            }
            let is_view = f.kind == "view";
            let reset = is_view && f.key != self.s.key;
            let draft =
                reset || ((f.kind == "draft" || f.kind == "rejected") && f.key == self.s.key);
            if reset {
                self.s.draft.text = contents(self.edit);
                self.composing_answer = None;
            }
            if f.kind == "note" || f.kind == "error" {
                unsafe {
                    KillTimer(self.hwnd, NOTE);
                }
            }
            if f.kind == "superagent_dirty" && self.s.page == Page::SuperAgent {
                self.send_raw(json!({"op":"super_load"}));
                continue;
            }
            if f.kind == "history_dirty" && self.s.page == Page::History {
                self.refresh_history();
                continue;
            }
            let terminal_created = f.kind == "terminal_created";
            let terminal_changed = terminal_created || f.kind == "terminal_data" || f.kind == "terminal_chunk";
            let settings_dirty = f.kind == "settings_dirty";
            let is_form_open = f.kind == "form_open";
            let form_close = f.kind == "form_result" && f.extra.get("close").and_then(|v| v.as_bool()) == Some(true);
            let is_code_file = f.kind == "code_file";
            let is_ds_approval = f.kind == "ds_approval";
            let is_game_invite = f.kind == "game_invite";
            let is_onboarding_status = f.kind == "onboarding_status";
            let is_pending_recovery = f.kind == "pending_recovery";
            let record_saved = f.kind == "record_saved" && self.s.modal == Modal::RecordEditor && self.s.record.id == f.id;
            if f.kind == "knowledge_detail" && self.s.modal == Modal::RecordEditor && self.s.record.id == f.id {
                self.s.record.title = f.title.clone();
                self.s.record.content = f.text.clone();
                change(self.record_edit, &self.s.record.content);
            }
            let theme_before = (self.s.dark, self.s.bg_color, self.s.accent);
            let notify = matches!(f.kind.as_str(), "note" | "error");
            let ds_req = is_ds_approval.then(|| {
                (
                    f.id.clone(),
                    f.title.clone(),
                    f.text.clone(),
                    f.extra.get("permissions").and_then(|v| v.as_str()).unwrap_or("").to_owned(),
                )
            });
            let game_req = is_game_invite.then(|| {
                (
                    f.id.clone(),
                    f.name.clone(),
                    f.text.clone(),
                )
            });
            let onboard_incomplete = is_onboarding_status
                && f.extra.get("completed").and_then(|v| v.as_bool()) == Some(false);
            let locale_change = f.kind == "ui_locale";
            let fonts_change = f.kind == "fonts_changed";
            self.s.apply(f);
            if locale_change || fonts_change {
                // Recreate the canvas and all child EDIT fonts on the next paint.
                self.fonts_dirty = true;
                if locale_change && self.s.page == Page::Settings && ui::settings::has_section(&self.s.setting_cat) {
                    self.load_settings_section(&self.s.setting_cat.clone());
                }
            }
            if !self.s.animations && self.anim_running { self.ensure_anim_timer(); }
            if theme_before != (self.s.dark, self.s.bg_color, self.s.accent) { self.theme(); }
            if notify { unsafe { SetTimer(self.hwnd, NOTE, 5000, None); } }
            if record_saved { self.close_modal(); }
            if is_form_open && self.s.form.open { self.open_modal(Modal::Form); }
            if form_close && self.s.modal == Modal::Form { self.close_modal(); }
            if is_code_file && !self.s.code_file_path.is_empty() {
                self.s.code_ext.active_diff.clear();
                self.s.code_ext.active_diff_path.clear();
                let name = Path::new(&self.s.code_file_path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&self.s.code_file_path)
                    .to_owned();
                if let Some(tab) = self.s.code_ext.tabs.iter_mut().find(|t| t.path == self.s.code_file_path) {
                    tab.content = self.s.code_file_content.clone();
                    tab.original = self.s.code_file_content.clone();
                    tab.readonly = self.s.code_file_readonly;
                    tab.dirty = false;
                } else {
                    if self.s.code_ext.tabs.len() >= 12 {
                        self.s.code_ext.tabs.remove(0);
                    }
                    self.s.code_ext.tabs.push(crate::ui_types::CodeTab {
                        path: self.s.code_file_path.clone(),
                        name,
                        content: self.s.code_file_content.clone(),
                        original: self.s.code_file_content.clone(),
                        dirty: false,
                        readonly: self.s.code_file_readonly,
                    });
                }
            }
            if let Some((id, title, detail, perms)) = ds_req {
                *self.s.interaction = crate::ui_types::InteractionState {
                    source: "ds".into(),
                    id,
                    kind: "ds-approval".into(),
                    title,
                    detail,
                    permissions_text: perms,
                    ..Default::default()
                };
                self.open_modal(Modal::Interaction);
            }
            if let Some((id, game_name, detail)) = game_req {
                *self.s.interaction = crate::ui_types::InteractionState {
                    source: "game".into(),
                    id,
                    kind: "game-invite".into(),
                    title: tr("小游戏邀请").into(),
                    detail,
                    game_name,
                    game_ai_count: 1,
                    ..Default::default()
                };
                self.open_modal(Modal::Interaction);
            }
            if onboard_incomplete && !self.test_mode && !self.s.preview {
                self.open_modal(Modal::Onboarding);
            }
            if is_pending_recovery && !self.test_mode && !self.s.preview && !self.s.pending_recovery.is_empty() {
                self.open_modal(Modal::PendingRecovery);
            }
            if settings_dirty { self.send_raw(json!({"op":"settings_load"})); }
            if let Some((page, query, url)) = self.s.pending_surface.take()
                && !self.test_mode
            {
                self.spawn_surface(&page, &query, &url);
            }
            if terminal_changed {
                self.sync_term_blink_timer();
                if terminal_created && !self.s.terminal_selected.is_empty() {
                    let id = self.s.terminal_selected.clone();
                    self.send_raw(json!({"op":"terminal_history","id":id}));
                }
            }
            if is_view {
                if self.s.prompt.is_none() {
                    self.composing_answer = None;
                }
                if TEMP.replace(self.s.temp) != self.s.temp || BUSY.get() != self.s.busy {
                    BUSY.set(self.s.busy);
                    invalidate(self.edit);
                }
            }
            if draft {
                change(self.edit, &self.s.draft.text);
            }
            repaint = true;
        }
        if repaint {
            invalidate(self.hwnd);
        }
    }

    fn click_prompt(&mut self) {
        let Some(q) = &self.s.prompt else { return };
        let detail = q.detail.clone();
        let id = q.id.clone();
        let kind = q.kind.clone();
        let questions = if kind == "questions" {
            Self::parse_questions_json(&detail)
        } else {
            Vec::new()
        };
        *self.s.interaction = crate::ui_types::InteractionState {
            source: "session".into(),
            id,
            kind,
            detail,
            questions,
            ..Default::default()
        };
        self.open_modal(Modal::Interaction);
    }

    fn end_search(&mut self) {
        self.s.searching = false;
        self.s.palette_open = false;
        change(self.find, "");
        self.s.filter.clear();
        self.s.list_offset = 0;
        focus_wnd(self.edit);
    }

    fn multiline_form(&self) -> bool {
        if let Some(InlineTarget::FormField(index)) = self.s.inline_target {
            return self.s.form.fields.get(index).is_some_and(|f| matches!(f.kind.as_str(), "textarea" | "json"));
        }
        false
    }

    fn submit_inline(&mut self) {
        let editor = if self.multiline_form() { self.record_edit } else { self.inline };
        let Some(target) = self.s.inline_target.take() else {
            return;
        };
        let raw = contents(editor);
        let value = if matches!(target, InlineTarget::FormField(_) | InlineTarget::Setting(_, true)) {
            raw
        } else {
            raw.trim().to_owned()
        };
        change(editor, "");
        self.s.inline_value.clear();
        set_password_mode(self.inline, false);
        match target {
            InlineTarget::Setting(path, secret) => {
                if secret && value.is_empty() {
                    return;
                }
                let value = if self.s.setting_fields.iter().any(|f| f.path == path && f.unit == "%") {
                    let Ok(v) = value.trim_end_matches('%').parse::<f64>() else { self.tell(tr("请输入有效数值")); return; };
                    (v / 100.).to_string()
                } else { value };
                self.send_raw(json!({"op":"settings_set","path":path,"value":value}));
            }
            InlineTarget::SettingsSearch => { self.s.setting_query = value; self.s.setting_content_scroll = 0; }
            InlineTarget::SettingsAssistant => {
                if !value.is_empty() && !self.s.settings_assistant_busy {
                    self.s.settings_assistant_busy = self.send_raw(json!({"op":"settings_assistant_send","text":value}));
                }
                self.s.inline_target = Some(InlineTarget::SettingsAssistant);
            }
            InlineTarget::TodoAdd => {
                if !value.is_empty() {
                    self.send_raw(json!({"op":"todo_add","text":value}));
                }
            }
            InlineTarget::KnowledgeAdd => {
                if !value.is_empty() {
                    self.send_raw(json!({"op":"knowledge_add","title":tr("笔记"),"content":value}));
                }
            }
            InlineTarget::KnowledgeSearch => {
                self.s.knowledge_query = value;
                self.send_raw(json!({"op":"knowledge_load","query":self.s.knowledge_query}));
            }
            InlineTarget::MemorySearch => {
                self.s.memory_query = value;
                self.send_raw(json!({"op":"memory_load","query":self.s.memory_query}));
            }
            InlineTarget::RecordTags => { self.s.record.tags = value; self.s.inline_target = Some(InlineTarget::RecordTags); }
            InlineTarget::HistorySearch => { self.s.history_query = value; self.refresh_history(); }
            InlineTarget::HistoryTitle(id) => {
                if !value.is_empty() { let workspace = self.s.history_rows.iter().find(|h| h.id == id).map(|h| h.workspace.clone()).unwrap_or_default(); self.send_raw(json!({"op":"history_rename","mode":self.s.history_mode,"id":id,"title":value,"workspace":workspace})); }
            }
            InlineTarget::HistoryTopics(id) => {
                let topics: Vec<_> = value.split([',','，']).map(|t| t.trim().trim_start_matches('#')).filter(|t| !t.is_empty()).collect();
                self.send_raw(json!({"op":"history_topics","id":id,"topics":topics}));
            }
            InlineTarget::SuperSearch => { self.s.super_query = value; self.s.super_offset = 0; }
            InlineTarget::SuperConfig(field) => {
                self.s.super_config_dirty = true;
                match field {
                    "router" => self.s.super_router_model = value,
                    "worker" => self.s.super_worker_model = value,
                    "workers" => if let Ok(n) = value.parse::<usize>() { self.s.super_max_concurrency = n.clamp(1, 8); },
                    "attempts" => if let Ok(n) = value.parse::<i32>() { self.s.super_max_turns = n.clamp(1, 100); },
                    "tokens" => if let Ok(n) = value.parse::<i32>() { self.s.super_max_tokens = n.clamp(1000, 10000000); },
                    "rules" => self.s.super_rules = value,
                    _ => {}
                }
            }
            InlineTarget::MemoryAdd => {
                if !value.is_empty() {
                    self.send_raw(json!({"op":"memory_add","content":value}));
                }
            }
            InlineTarget::RemoteUrl => {
                self.s.remote_input_url = value;
            }
            InlineTarget::RemotePassword => {
                self.s.remote_input_pw = value;
            }
            InlineTarget::RemoteTotp => {
                self.s.remote_input_totp = value;
            }
            InlineTarget::AddDlUrl => {
                self.s.add_dl_url = value;
            }
            InlineTarget::AddDlFilename => {
                self.s.add_dl_filename = value;
            }
            InlineTarget::AddDlDir => {
                self.s.add_dl_dir = value;
            }
            InlineTarget::MsgMgrFilter => {
                self.s.mm_filter = value;
            }
            InlineTarget::ChatSearch => {
                self.s.chat_search_query = value;
                self.refresh_chat_search();
            }
            InlineTarget::CodeCmd => {
                self.s.code_cmd_draft = value.clone();
                if !value.is_empty() {
                    self.send_raw(json!({"op":"code_run","command":value,"cwd":self.s.code_root}));
                }
            }
            InlineTarget::FormField(idx) => {
                if let Some(f) = self.s.form.fields.get_mut(idx) {
                    f.value = value;
                }
            }
            InlineTarget::SessionTitle => {
                if !value.is_empty() && !self.s.key.is_empty() {
                    self.s.title = value.clone();
                    self.send_raw(json!({"op":"history_rename","mode":self.s.mode,"id":self.s.key,"title":value,"workspace":self.s.workspace}));
                }
            }
            InlineTarget::TodoEdit(id) => {
                if !value.is_empty() {
                    self.send_raw(json!({"op":"todo_update","id":id,"text":value}));
                }
            }
            InlineTarget::SectionSearch(owner) => {
                if let Some(sec) = self.s.rich_sections.get_mut(&owner) {
                    sec.query = value.clone();
                }
                self.send_raw(json!({"op":"settings_section","category":owner,"query":value}));
            }
            InlineTarget::ViewerSearch => {
                let owner = self.s.setting_cat.clone();
                if let Some(sec) = self.s.rich_sections.get_mut(&owner)
                    && let Some(v) = sec.viewer.as_mut()
                {
                    v.search = value.clone();
                }
                self.send_raw(json!({"op":"settings_section_action","category":owner,"action":"log-search","target":value}));
            }
            InlineTarget::CasExpr => {
                self.s.dock.cas_expr = value.clone();
                if !value.is_empty() {
                    self.send_raw(json!({"op":"cas_eval","expr":value}));
                }
            }
            InlineTarget::CasPlot2d => {
                self.s.dock.cas_plot_expr = value.clone();
                if !value.is_empty() {
                    self.send_raw(json!({"op":"cas_plot","dim":2,"expr":value,"xBounds":self.s.dock.cas_x_bounds}));
                }
            }
            InlineTarget::CasPlot3d => {
                self.s.dock.cas_plot_expr = value.clone();
                if !value.is_empty() {
                    self.send_raw(json!({"op":"cas_plot","dim":3,"expr":value,"xBounds":self.s.dock.cas_x_bounds,"yBounds":self.s.dock.cas_y_bounds}));
                }
            }
            InlineTarget::SsFormula => {
                let (rr, cc) = self.s.dock.ss_selected;
                self.s.dock.ss_formula = value.clone();
                if let Some(row) = self.s.dock.ss_cells.get_mut(rr) {
                    if cc >= row.len() { row.resize(cc + 1, String::new()); }
                    row[cc] = value.clone();
                }
                self.send_raw(json!({"op":"spreadsheet_set","row":rr,"col":cc,"value":value}));
            }
            InlineTarget::CodeSearch => {
                self.s.code_ext.search_query = value.clone();
                if !value.is_empty() {
                    self.send_raw(json!({"op":"code_search","workspace":self.s.code_root,"query":value}));
                }
            }
            InlineTarget::CodeFilter => {
                self.s.code_ext.filter = value;
            }
            InlineTarget::QuickOpenQuery => {
                self.s.code_ext.quick_query = value.clone();
                if let Some(first) = self.s.code_ext.quick_results.first().cloned() {
                    self.close_modal();
                    self.send_raw(json!({"op":"code_read","path":first}));
                }
            }
            InlineTarget::HistoryTopicFilter => {
                self.s.history_ext.topic_filter = value;
            }
            InlineTarget::QuantOrderQty => {
                self.s.quant_ext.order_qty = value;
            }
            InlineTarget::QuantOrderPrice => {
                self.s.quant_ext.order_price = value;
            }
            InlineTarget::QuantChatInput => {
                if !value.is_empty() {
                    let id = self.active_quant_id();
                    self.send_raw(json!({"op":"quant_chat_send","id":id,"text":value,"autonomous":self.s.quant_ext.chat_autonomous}));
                }
            }
            InlineTarget::QuantRisk(field) => {
                match field.as_str() {
                    "maxOrder" => self.s.quant_ext.max_order = value,
                    "maxExposure" => self.s.quant_ext.max_exposure = value,
                    "maxPosition" => self.s.quant_ext.max_position = value,
                    "feeBps" => self.s.quant_ext.risk_fee_bps = value,
                    "slippageBps" => self.s.quant_ext.risk_slippage_bps = value,
                    _ => {}
                }
            }
            InlineTarget::BabeMemoryEdit(id) => {
                if !value.is_empty() {
                    self.send_raw(json!({"op":"babe_memory_edit","id":id,"content":value,"revision":self.s.chat_ext.babe_revision}));
                }
            }
            InlineTarget::QuestionCustom(qi) => {
                if let Some(q) = self.s.interaction.questions.get_mut(qi) {
                    q.custom = value;
                }
            }
        }
    }

    fn preview_setting_slider(&mut self, x: i32) {
        let Some(drag) = &self.s.setting_drag else { return; };
        let value = drag.value_at(x);
        if let Some(f) = self.s.setting_fields.iter_mut().find(|f| f.path == drag.path) {
            f.value = value.to_string();
        }
        if drag.path == "theme.contentWidth" { self.s.content_width = value as i32; }
        invalidate(self.hwnd);
    }

    fn choose_setting(&mut self, path: String) {
        let Some(field) = self.s.setting_fields.iter().find(|f| f.path == path) else { return; };
        let Some((rect, _)) = self.s.hits.iter().find(|(_, id)| matches!(id, Action::SettingSelect(p) if p == &path)) else { return; };
        let mut point = POINT { x: px(rect.x, self.dpi), y: px(rect.bottom(), self.dpi) };
        unsafe {
            let menu = CreatePopupMenu();
            if menu.is_null() { return; }
            for (i, option) in field.options.iter().enumerate() {
                let checked = if field.value == option.value { MF_CHECKED } else { MF_UNCHECKED };
                let label = wide(&option.label.replace('&', "&&"));
                AppendMenuW(menu, MF_STRING | checked, i + 1, label.as_ptr());
            }
            ClientToScreen(self.hwnd, &mut point);
            let index = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY, point.x, point.y, 0, self.hwnd, null());
            DestroyMenu(menu);
            if index > 0 && let Some(option) = field.options.get(index as usize - 1)
                && field.value != option.value {
                self.invoke(Action::SettingOption(path, option.value.clone()));
            }
        }
    }

    fn invoke(&mut self, id: Action) {
        unsafe {
            use Action::*;
            if let Some(InlineTarget::Setting(path, secret)) = self.s.inline_target.as_ref() {
                let same = matches!(&id, InlineFocus(InlineTarget::Setting(next, _), _) if next == path);
                if !same {
                    let new_value = contents(self.inline);
                    let changed = if *secret { !new_value.trim().is_empty() } else {
                        self.s.inline_value != new_value
                    };
                    if changed { self.submit_inline(); } else { self.s.inline_target = None; }
                }
            }
            if id != Model && !matches!(id, OpenReasoningPopover | OpenModelPicker | SliderDown | ResetEffort | SetEffort(_) | SelectModelEntry(_) | ManageModelPool | Noop) {
                self.s.choosing = false;
                self.s.popover = Popover::None;
            }
            match id {
                Min => {
                    ShowWindow(self.hwnd, SW_MINIMIZE);
                }
                Max => {
                    PostMessageW(
                        self.hwnd,
                        WM_SYSCOMMAND,
                        if self.max { SC_RESTORE } else { SC_MAXIMIZE } as _,
                        0,
                    );
                }
                Close => {
                    PostMessageW(self.hwnd, WM_CLOSE, 0, 0);
                }
                New | Temp => {
                    if self.s.searching {
                        self.end_search();
                    }
                    if id == New {
                        self.s.page = if self.s.mode == "babe" {
                            Page::Babe
                        } else {
                            Page::Chat
                        };
                    }
                    if self.s.preview {
                        self.s.temp = id == Temp && !self.s.temp;
                        self.s.msgs.clear();
                        self.s.title = tr("新对话").into();
                        self.s.key = "preview".into();
                    } else {
                        self.send_raw(json!({"op":"new","temp":id==Temp&&!self.s.temp}));
                    }
                    self.s.list_offset = 0;
                    focus_wnd(self.edit);
                }
                Mode(m) => match m.as_str() {
                    "code" => self.navigate(Page::Code),
                    "babe" => self.navigate(Page::Babe),
                    _ => self.navigate(Page::Chat),
                },
                MoreNav => self.s.more_nav_open = !self.s.more_nav_open,
                Nav(pg) => self.navigate(pg),
                Palette => {
                    if self.s.modal == Modal::Palette {
                        self.close_modal();
                    } else {
                        self.open_modal(Modal::Palette);
                    }
                }
                PaletteRun(idx) => {
                    if let Some(&(_, _, pg)) = ui::PALETTE_ITEMS.get(idx) {
                        self.close_modal();
                        self.navigate(pg);
                    }
                }
                OpenModal(m) => {
                    if self.s.modal == m {
                        self.close_modal();
                    } else {
                        self.open_modal(m);
                    }
                }
                CloseModal => self.close_modal(),
                Noop => {}
                OpenReasoningPopover => {
                    if self.s.popover == Popover::Reasoning {
                        self.s.popover = Popover::None;
                    } else {
                        self.s.popover = Popover::Reasoning;
                        self.s.anim.popover_t = if self.s.animations && !self.test_mode { 0.0 } else { 1.0 };
                        self.s.anim.effort_pos = self.s.effort_ratio();
                        self.send_raw(json!({"op":"session_models"}));
                        self.ensure_anim_timer();
                    }
                }
                OpenModelPicker => {
                    self.s.popover = Popover::Model;
                    self.s.model_offset = 0;
                    self.s.filter.clear();
                    change(self.find, "");
                    self.last_search = R::default();
                    self.s.anim.popover_t = if self.s.animations && !self.test_mode { 0.0 } else { 1.0 };
                    self.send_raw(json!({"op":"session_models"}));
                    self.ensure_anim_timer();
                }
                ClosePopover => {
                    self.s.popover = Popover::None;
                    self.s.filter.clear();
                    change(self.find, "");
                }
                SetEffort(val) => {
                    self.s.effort = val.clone();
                    self.send(json!({"op":"effort","effort":val}));
                    self.ensure_anim_timer();
                }
                ResetEffort => {
                    let def = self.s.default_effort.clone();
                    self.s.effort = def;
                    self.send(json!({"op":"effort","effort":serde_json::Value::Null}));
                    self.ensure_anim_timer();
                }
                SliderDown => {}
                SelectModelEntry(entry_id) => {
                    self.s.popover = Popover::None;
                    self.s.filter.clear();
                    change(self.find, "");
                    self.send(json!({"op":"model","id":entry_id}));
                }
                ManageModelPool => {
                    self.s.popover = Popover::None;
                    self.s.setting_cat = "llm".into();
                    self.navigate(Page::Settings);
                }
                OpenWorkspaceFolder => {
                    let ws = self.s.workspace.clone();
                    self.send_raw(json!({"op":"open_workspace","path":ws}));
                }
                ChatSearchPrev => {
                    if !self.s.chat_search_matches.is_empty() {
                        let len = self.s.chat_search_matches.len();
                        self.s.chat_search_idx = (self.s.chat_search_idx + len - 1) % len;
                        self.s.anchor = Some((self.s.chat_search_matches[self.s.chat_search_idx], 20));
                    }
                }
                ChatSearchNext => {
                    if !self.s.chat_search_matches.is_empty() {
                        let len = self.s.chat_search_matches.len();
                        self.s.chat_search_idx = (self.s.chat_search_idx + 1) % len;
                        self.s.anchor = Some((self.s.chat_search_matches[self.s.chat_search_idx], 20));
                    }
                }
                DownloadRefresh => {
                    self.send_raw(json!({"op":"downloads_load","start":false}));
                }
                DownloadClearDone => {
                    self.send_raw(json!({"op":"downloads_action","action":"clear_done"}));
                }
                DownloadAction(gid, act) => {
                    self.send_raw(json!({"op":"downloads_action","action":act,"id":gid}));
                }
                DownloadAddSubmit => {
                    let url = self.s.add_dl_url.trim().to_owned();
                    let filename = self.s.add_dl_filename.trim().to_owned();
                    let dir = self.s.add_dl_dir.trim().to_owned();
                    if !url.is_empty() {
                        self.send_raw(json!({"op":"downloads_add","url":url,"filename":filename,"dir":dir}));
                        self.open_modal(Modal::Downloads);
                    }
                }
                MsgMgrToggle(mid) => {
                    if let Some(pos) = self.s.mm_selected.iter().position(|x| x == &mid) {
                        self.s.mm_selected.remove(pos);
                    } else {
                        self.s.mm_selected.push(mid);
                    }
                    let ids = self.s.mm_selected.clone();
                    let scope = self.s.mm_scope;
                    self.send_raw(json!({"op":"msg_manager_preview","ids":ids,"scope":scope}));
                }
                MsgMgrSelectFiltered => {
                    let q = self.s.mm_filter.to_lowercase();
                    self.s.mm_selected = self
                        .s
                        .mm_items
                        .iter()
                        .filter(|m| q.is_empty() || m.content.to_lowercase().contains(&q) || m.role.to_lowercase().contains(&q))
                        .map(|m| m.id.clone())
                        .collect();
                    let ids = self.s.mm_selected.clone();
                    let scope = self.s.mm_scope;
                    self.send_raw(json!({"op":"msg_manager_preview","ids":ids,"scope":scope}));
                }
                MsgMgrClearSelection => {
                    self.s.mm_selected.clear();
                    self.s.mm_summary.clear();
                }
                MsgMgrRefresh => {
                    self.s.mm_loading = true;
                    self.send_raw(json!({"op":"msg_manager_load"}));
                }
                MsgMgrScopeToggle => {
                    self.s.mm_scope = if self.s.mm_scope == "both" { "context" } else { "both" };
                    if !self.s.mm_selected.is_empty() {
                        let ids = self.s.mm_selected.clone();
                        let scope = self.s.mm_scope;
                        self.send_raw(json!({"op":"msg_manager_preview","ids":ids,"scope":scope}));
                    }
                }
                MsgMgrDelete => {
                    if !self.s.mm_selected.is_empty() {
                        let ids = self.s.mm_selected.clone();
                        let scope = self.s.mm_scope;
                        self.send_raw(json!({"op":"msg_manager_apply","ids":ids,"scope":scope}));
                        self.s.mm_selected.clear();
                        self.s.mm_summary.clear();
                    }
                }
                Pick(index) => {
                    if let Some(item) = self.s.sessions.get(index) {
                        if self.s.preview {
                            self.s.title = item.title.clone();
                            self.s.key = item.id.clone();
                            self.s.msgs = State::fixture(true).msgs;
                        } else {
                            self.send_raw(json!({"op":"open","id":item.id,"live":item.live}));
                        }
                        if !matches!(self.s.page, Page::Chat | Page::Babe) {
                            self.s.page = Page::Chat;
                        }
                    }
                    self.end_search();
                    self.s.narrow_open = false;
                }
                CloseSession(index) => {
                    if let Some(id) = self.s.sessions.get(index).map(|it| it.id.clone()) {
                        self.send_raw(json!({"op":"close_session","id":id}));
                    }
                }
                WorkspacePick => {
                    if let Some(dir) = choose_folder() {
                        self.s.workspace = dir.clone();
                        self.s.code_root = dir.clone();
                        self.s.code_dir = dir.clone();
                        self.s.code_file_path.clear();
                        self.s.code_file_content.clear();
                        self.send_raw(json!({"op":"set_workspace","path":dir}));
                        if self.s.page == Page::Code {
                            self.send_raw(json!({"op":"code_tree","path":self.s.code_root}));
                        }
                    }
                }
                Fold => {
                    self.s.collapsed = !self.s.collapsed;
                    self.s.narrow_open = !self.s.collapsed;
                    if self.s.collapsed {
                        self.end_search();
                    }
                    self.ensure_anim_timer();
                }
                Theme => {
                    self.s.dark = !self.s.dark;
                    self.theme();
                }
                Accent(col) => {
                    self.s.accent = col;
                    let hex = format!("#{col:06x}");
                    self.send_raw(json!({"op":"settings_set","path":"theme.accentColor","value":hex}));
                }
                Search => {
                    if self.s.searching {
                        self.end_search();
                    } else {
                        self.s.collapsed = false;
                        self.s.narrow_open = true;
                        self.s.searching = true;
                        self.s.palette_open = false;
                        self.s.list_offset = 0;
                    }
                }
                Idea(index) => {
                    if self.s.draft.text.is_empty() {
                        self.set_draft(tr(ui::IDEAS[index].2));
                    } else {
                        focus_wnd(self.edit);
                    }
                }
                File => {
                    if let Some(files) = rfd::FileDialog::new().set_title(tr("添加附件")).pick_files() {
                        for file in files { let file = file.to_string_lossy().into_owned(); if !self.s.draft.files.contains(&file) { self.s.draft.files.push(file); } }
                        focus_wnd(self.edit);
                    }
                }
                Remove => self.s.draft.files.clear(),
                RemoveFile(i) => { if i < self.s.draft.files.len() { self.s.draft.files.remove(i); } }
                Camera => self.open_modal(Modal::Camera),
                JumpMessage(i) => { if i < self.s.msgs.len() { self.s.anchor = Some((i, 6)); } }
                ToolDetail(i) => {
                    if let Some(msg) = self.s.msgs.get(i) {
                        self.s.record = crate::state::RecordEditor { title: tr("消息详情").into(), kind: "message", content: if msg.detail.is_empty() { msg.text.clone() } else { msg.detail.clone() }, readonly: true, ..Default::default() };
                        self.open_modal(Modal::RecordEditor);
                    }
                }
                ThoughtToggle(index) => {
                    if let Some(msg) = self.s.msgs.get_mut(index) {
                        msg.pane.manual = true;
                        msg.pane.open = !msg.pane.open;
                        msg.measured = None;
                    }
                }
                Copy(index) => {
                    if let Some(msg) = self.s.msgs.get(index) {
                        if copy_text(self.hwnd, &msg.text) {
                            self.tell(tr("消息已复制"));
                        } else {
                            self.tell(tr("剪贴板暂时不可用"));
                        }
                    }
                }
                Model => {
                    self.s.choosing = !self.s.choosing;
                    self.s.model_offset = 0;
                }
                Choose(i) => {
                    if let Some(m) = self.s.models.get(i).cloned() {
                        self.send(json!({"op":"model","id":m.id}));
                    }
                }
                Send => self.submit(),
                Stop => {
                    self.send(json!({"op":"stop"}));
                }
                Down => self.s.anchor = None,
                Retry => {
                    if self.pipe.as_ref().is_none_or(|_| !self.s.online) {
                        self.connect();
                    }
                }
                Prompt => self.click_prompt(),
                Clear => {
                    self.s.note.clear();
                    self.s.info.clear();
                }
                ToggleDrawer(d) => {
                    self.s.drawer = if self.s.drawer == d { Drawer::None } else { d };
                    if self.s.drawer == Drawer::Todo {
                        self.send_raw(json!({"op":"todo_load"}));
                    }
                    self.ensure_anim_timer();
                }
                OpenSurface(page) => self.spawn_surface(&page, "", ""),
                OpenCodeOSS => {
                    self.send_raw(json!({"op":"code_open_codeoss","workspace":self.s.code_root}));
                }
                SessionMenu(idx, x, y) => self.open_session_context_menu(idx, x, y),
                SessionMenuAction(idx, act) => {
                    self.close_modal();
                    match act {
                        "open" => self.invoke(Pick(idx)),
                        "rename" => {
                            self.invoke(Pick(idx));
                            let title = self.s.title.clone();
                            self.invoke(InlineFocus(InlineTarget::SessionTitle, title));
                        }
                        "copy-id" => {
                            if let Some(id) = self.s.sessions.get(idx).map(|it| it.id.clone()) {
                                copy_text(self.hwnd, &id);
                                self.tell(tr("已复制会话 ID"));
                            }
                        }
                        "close" => self.invoke(CloseSession(idx)),
                        _ => {}
                    }
                }
                MessageMenu(idx, x, y) => self.open_message_context_menu(idx, x, y),
                QuickDeleteOpen(idx, from_here) => self.open_quick_delete(idx, from_here),
                QuickDeleteScopeToggle => {
                    self.s.quick_delete.scope = if self.s.quick_delete.scope == "both" { "context" } else { "both" };
                }
                QuickDeleteConfirm => {
                    let ids = self.s.quick_delete.ids.clone();
                    let scope = self.s.quick_delete.scope;
                    self.close_modal();
                    if !ids.is_empty() {
                        self.send_raw(json!({"op":"msg_manager_apply","ids":ids,"scope":scope}));
                    }
                }
                ContextMenuRun(boxed) => {
                    self.close_modal();
                    self.invoke(*boxed);
                }
                CopyRaw(raw) => {
                    if copy_text(self.hwnd, &raw) {
                        self.tell(tr("已复制代码"));
                    }
                }
                QuoteMessage(idx) => {
                    if let Some(msg) = self.s.msgs.get(idx) {
                        let q: String = msg.text.chars().take(180).collect();
                        if !q.is_empty() {
                            self.s.chat_ext.quotes.push(q);
                            focus_wnd(self.edit);
                        }
                    }
                }
                SpeakMessage(idx) => {
                    if let Some(msg) = self.s.msgs.get(idx) {
                        self.send_raw(json!({"op":"tts_speak","text":msg.text}));
                    }
                }
                RemoveQuote(idx) => { if idx < self.s.chat_ext.quotes.len() { self.s.chat_ext.quotes.remove(idx); } }
                RemoveMention(idx) => { if idx < self.s.chat_ext.mentions.len() { self.s.chat_ext.mentions.remove(idx); } }
                RemoveExcludedTopic(idx) => { if idx < self.s.chat_ext.excluded_topics.len() { self.s.chat_ext.excluded_topics.remove(idx); } }
                MentionTab(tab) => {
                    self.s.chat_ext.popover_tab = tab;
                    self.send_raw(json!({"op":"mentions_search","kind":tab,"query":self.s.chat_ext.popover_query,"workspace":self.s.workspace}));
                }
                MentionPick(idx) => {
                    if let Some(it) = self.s.chat_ext.popover_items.get(idx).cloned() {
                        if self.s.chat_ext.popover_kind == "topic" {
                            if !self.s.chat_ext.excluded_topics.contains(&it.label) {
                                self.s.chat_ext.excluded_topics.push(it.label);
                            }
                        } else {
                            self.s.chat_ext.mentions.push(it);
                        }
                    }
                    self.s.chat_ext.popover_kind = "";
                }
                TopicExclude(idx) => {
                    if let Some(it) = self.s.chat_ext.popover_items.get(idx).cloned()
                        && !self.s.chat_ext.excluded_topics.contains(&it.label)
                    {
                        self.s.chat_ext.excluded_topics.push(it.label);
                    }
                }
                SlashPick(idx) => {
                    if let Some(it) = self.s.chat_ext.popover_items.get(idx).cloned() {
                        self.set_draft(&format!("{} ", it.label));
                    }
                    self.s.chat_ext.popover_kind = "";
                }
                VoiceMicToggle => {
                    if self.s.chat_ext.stt_recording {
                        self.s.chat_ext.stt_recording = false;
                        self.send_raw(json!({"op":"voice_stt_stop"}));
                    } else {
                        self.s.chat_ext.stt_recording = true;
                        self.send_raw(json!({"op":"voice_stt_start"}));
                    }
                }
                ReoptimizeTools => {
                    self.send(json!({"op":"reoptimize_tools"}));
                }
                ExitTempChat => {
                    self.invoke(New);
                }
                ToggleToolGroup(idx) => {
                    if let Some(pos) = self.s.chat_ext.expanded_tool_groups.iter().position(|x| *x == idx) {
                        self.s.chat_ext.expanded_tool_groups.remove(pos);
                    } else {
                        self.s.chat_ext.expanded_tool_groups.push(idx);
                    }
                }
                OpenTarot => {
                    self.open_modal(Modal::Tarot);
                    if self.s.chat_ext.tarot_cards.is_empty() {
                        self.send_raw(json!({"op":"tarot_draw"}));
                    }
                }
                TarotDraw => {
                    self.send_raw(json!({"op":"tarot_draw"}));
                }
                TarotFlip(idx) => {
                    if let Some(c) = self.s.chat_ext.tarot_cards.get_mut(idx) {
                        c.flipped = !c.flipped;
                    }
                }
                OpenImagePreview(path) => {
                    let title = Path::new(&path).file_name().and_then(|n| n.to_str()).unwrap_or(&path).to_owned();
                    *self.s.media = crate::ui_types::MediaModalState {
                        title,
                        loading: true,
                        zoom: 1.0,
                        ..Default::default()
                    };
                    let (tx, rx) = std::sync::mpsc::channel();
                    self.media_job = Some(rx);
                    let hwnd = self.hwnd as usize;
                    std::thread::spawn(move || {
                        if tx.send(crate::media::load(Path::new(&path))).is_ok() {
                            PostMessageW(hwnd as HWND, MEDIA_READY, 0, 0);
                        }
                    });
                    self.open_modal(Modal::ImagePreview);
                }
                ImageAction(act) => match act {
                    "zoom-in" => self.s.media.zoom = (self.s.media.zoom * 1.25).clamp(0.2, 6.0),
                    "zoom-out" => self.s.media.zoom = (self.s.media.zoom * 0.8).clamp(0.2, 6.0),
                    "zoom-reset" => {
                        self.s.media.zoom = 1.0;
                        self.s.media.pan_x = 0.0;
                        self.s.media.pan_y = 0.0;
                    }
                    "save" => {
                        if let Some(preview) = &self.s.media.preview
                            && let Some(dest) = rfd::FileDialog::new().set_file_name(&self.s.media.title).save_file() {
                            let ok = fs::write(dest, &preview.original).is_ok();
                            self.tell(if ok { tr("图片已保存") } else { tr("保存图片失败") });
                        }
                    }
                    _ => {}
                },
                OpenSubAgent(idx) => {
                    if let Some(msg) = self.s.msgs.get(idx)
                        && let Some(sa) = msg.sub_agent.as_ref()
                    {
                        self.s.chat_ext.sub_agent_title = sa["title"].as_str().unwrap_or(tr("子 Agent")).into();
                        self.s.chat_ext.sub_agent_status = sa["status"].as_str().unwrap_or("").into();
                        self.s.chat_ext.sub_agent_stats = sa["stats"].as_str().unwrap_or("").into();
                        self.s.chat_ext.sub_agent_log = sa["log"].as_str().unwrap_or(&msg.detail).into();
                        self.open_modal(Modal::SubAgent);
                    }
                }
                SavePresentedFile(path) => {
                    let name = Path::new(&path).file_name().and_then(|n| n.to_str()).unwrap_or("file");
                    if let Some(dest) = rfd::FileDialog::new().set_file_name(name).save_file() {
                        let _ = fs::copy(&path, dest);
                        self.tell(tr("文件已保存"));
                    }
                }
                CameraCapture(kind) => match kind {
                    "screen" => {
                        ShowWindow(self.hwnd, SW_HIDE);
                        std::thread::sleep(std::time::Duration::from_millis(120));
                        let dest = Self::capture_temp_path("screen");
                        let saved = capture_screen_to_png(&dest);
                        self.show_window();
                        if let Some(path) = saved {
                            self.s.draft.files.push(path.to_string_lossy().into_owned());
                            self.close_modal();
                            self.tell(tr("屏幕截图已添加为附件"));
                        } else {
                            self.tell(tr("截图失败"));
                        }
                    }
                    "clipboard" => {
                        let dest = Self::capture_temp_path("clip");
                        if let Some(path) = clipboard_image_to_png(self.hwnd, &dest) {
                            self.s.draft.files.push(path.to_string_lossy().into_owned());
                            self.close_modal();
                            self.tell(tr("剪贴板图片已添加"));
                        } else {
                            self.tell(tr("剪贴板中未检测到图片"));
                        }
                    }
                    "file" => {
                        if let Some(files) = rfd::FileDialog::new()
                            .set_title(tr("选择图片"))
                            .add_filter(tr("图片"), &["png", "jpg", "jpeg", "webp", "gif", "bmp"])
                            .pick_files()
                        {
                            for f in files {
                                self.s.draft.files.push(f.to_string_lossy().into_owned());
                            }
                            self.close_modal();
                        }
                    }
                    _ => {}
                },
                DockOpen(panel) => {
                    self.s.dock.minimized.retain(|p| *p != panel);
                    self.s.dock.active = panel;
                    match panel {
                        crate::ui_types::DockPanel::Cas => { self.send_raw(json!({"op":"cas_load"})); }
                        crate::ui_types::DockPanel::Canvas => { self.send_raw(json!({"op":"canvas_load"})); }
                        crate::ui_types::DockPanel::Spreadsheet => { self.send_raw(json!({"op":"spreadsheet_load"})); }
                        crate::ui_types::DockPanel::None => {}
                    }
                }
                DockMinimize => {
                    let cur = self.s.dock.active;
                    if cur != crate::ui_types::DockPanel::None && !self.s.dock.minimized.contains(&cur) {
                        self.s.dock.minimized.push(cur);
                    }
                    self.s.dock.active = crate::ui_types::DockPanel::None;
                }
                DockClose => {
                    self.s.dock.active = crate::ui_types::DockPanel::None;
                }
                CasTab(t) => { self.s.dock.cas_tab = t; }
                CasEval => {
                    if self.s.inline_target.is_some() {
                        self.submit_inline();
                    } else if self.s.dock.cas_tab == 0 {
                        self.send_raw(json!({"op":"cas_eval","expr":self.s.dock.cas_expr}));
                    } else {
                        let dim = if self.s.dock.cas_tab == 2 { 3 } else { 2 };
                        self.send_raw(json!({"op":"cas_plot","dim":dim,"expr":self.s.dock.cas_plot_expr,"xBounds":self.s.dock.cas_x_bounds,"yBounds":self.s.dock.cas_y_bounds}));
                    }
                }
                CasQuick(op_name) => {
                    let expr = format!("{op_name}({})", self.s.dock.cas_expr);
                    self.s.dock.cas_expr = expr.clone();
                    self.send_raw(json!({"op":"cas_eval","expr":expr}));
                }
                CasClear => { self.send_raw(json!({"op":"cas_clear"})); }
                CasToggleSteps => { self.s.dock.cas_steps_open = !self.s.dock.cas_steps_open; }
                CasZoom(pct) => {
                    let factor = (pct as f64 / 100.0).clamp(0.1, 10.0);
                    let (x0, x1) = self.s.dock.cas_x_bounds;
                    let cx = (x0 + x1) * 0.5;
                    let hw = (x1 - x0) * 0.5 * factor;
                    self.s.dock.cas_x_bounds = (cx - hw, cx + hw);
                    let (y0, y1) = self.s.dock.cas_y_bounds;
                    let cy = (y0 + y1) * 0.5;
                    let hh = (y1 - y0) * 0.5 * factor;
                    self.s.dock.cas_y_bounds = (cy - hh, cy + hh);
                }
                CasResetView => {
                    self.s.dock.cas_x_bounds = (-10.0, 10.0);
                    self.s.dock.cas_y_bounds = (-10.0, 10.0);
                }
                CasDelete(id) => { self.send_raw(json!({"op":"cas_delete","id":id})); }
                CanvasClear => { self.send_raw(json!({"op":"canvas_clear"})); }
                CanvasExport => {
                    if let Some(dest) = rfd::FileDialog::new().add_filter("SVG", &["svg"]).set_file_name("canvas.svg").save_file() {
                        let _ = fs::write(dest, &self.s.dock.canvas_svg);
                        self.tell(tr("画布已导出"));
                    }
                }
                SsSelect(rr, cc) => {
                    self.s.dock.ss_selected = (rr, cc);
                    self.s.dock.ss_formula = self.s.dock.ss_cells.get(rr).and_then(|row| row.get(cc)).cloned().unwrap_or_default();
                }
                SsImport => {
                    if let Some(file) = rfd::FileDialog::new().add_filter(tr("表格"), &["csv", "xlsx", "json"]).pick_file() {
                        self.send_raw(json!({"op":"spreadsheet_import","path":file.to_string_lossy()}));
                    }
                }
                SsExport => {
                    if let Some(dest) = rfd::FileDialog::new().add_filter("CSV", &["csv"]).set_file_name("sheet.csv").save_file() {
                        self.send_raw(json!({"op":"spreadsheet_export","path":dest.to_string_lossy()}));
                    }
                }
                InteractionCancel => {
                    let inter = self.s.interaction.clone();
                    self.close_modal();
                    match inter.source.as_str() {
                        "ds" => { self.send_raw(json!({"op":"ds_approval_respond","id":inter.id,"decision":"cancelled"})); }
                        "session" if inter.kind != "questions" => { self.send(json!({"op":"answer","id":inter.id,"allow":false})); }
                        _ => {}
                    }
                }
                InteractionRespond(decision) => {
                    let inter = self.s.interaction.clone();
                    self.close_modal();
                    match inter.source.as_str() {
                        "ds" => { self.send_raw(json!({"op":"ds_approval_respond","id":inter.id,"decision":decision})); }
                        "game" => {
                            if decision == "accept" && !inter.game_name.is_empty() {
                                self.spawn_surface(&inter.game_name, &format!("ai={}", inter.game_ai_count), "");
                            }
                        }
                        "superagent" => {
                            let response = if inter.kind == "questions" {
                                if decision == "skip" { json!({"skipped": true}) } else {
                                    let answers: Vec<Value> = inter.questions.iter().map(|q| {
                                        json!({"id": q.id, "selected": q.selected, "custom": q.custom})
                                    }).collect();
                                    json!({"answers": answers})
                                }
                            } else {
                                json!(decision)
                            };
                            self.send_raw(json!({"op":"super_action","action":"respond","id":inter.task_id,"interactionId":inter.id,"revision":inter.revision,"response":response}));
                        }
                        _ => {
                            if inter.kind == "questions" {
                                let text = if decision == "skip" {
                                    String::new()
                                } else {
                                    inter.questions.iter().map(|q| {
                                        if !q.custom.is_empty() { q.custom.clone() } else { q.selected.join(", ") }
                                    }).collect::<Vec<_>>().join("\n")
                                };
                                self.send(json!({"op":"answer","id":inter.id,"text":text}));
                            } else if inter.kind == "tool-auth" {
                                self.send(json!({"op":"answer","id":inter.id,"allow":decision != "deny","decision":decision}));
                            } else {
                                self.send(json!({"op":"answer","id":inter.id,"allow":decision == "allow"}));
                            }
                        }
                    }
                }
                QuestionToggle(qi, opt_id) => {
                    if let Some(q) = self.s.interaction.questions.get_mut(qi) {
                        if q.multi {
                            if let Some(pos) = q.selected.iter().position(|x| x == &opt_id) {
                                q.selected.remove(pos);
                            } else {
                                q.selected.push(opt_id);
                            }
                        } else {
                            q.selected = vec![opt_id];
                        }
                    }
                }
                GameAiDelta(d) => {
                    let v = self.s.interaction.game_ai_count as i8 + d;
                    self.s.interaction.game_ai_count = v.clamp(1, 5) as u8;
                }
                FormSubmit => {
                    if self.s.inline_target.is_some() {
                        self.submit_inline();
                    }
                    let mut values = serde_json::Map::new();
                    for f in &self.s.form.fields {
                        if f.required && f.value.trim().is_empty() {
                            self.s.form.error = format!("{} · {}", f.label, tr("必填"));
                            return;
                        }
                        if f.kind != "info" && f.kind != "qr" && !f.name.is_empty() {
                            values.insert(f.name.clone(), Value::String(f.value.clone()));
                        }
                    }
                    self.s.form.error.clear();
                    self.s.form.busy = self.send_raw(json!({
                        "op": "form_submit",
                        "category": self.s.form.category,
                        "action": self.s.form.action,
                        "target": self.s.form.target,
                        "values": Value::Object(values),
                    }));
                }
                FormSecondary(sec_act) => {
                    self.send_raw(json!({
                        "op": "form_submit",
                        "category": self.s.form.category,
                        "action": sec_act,
                        "target": self.s.form.target,
                        "values": json!({}),
                    }));
                }
                FormToggle(idx) => {
                    if let Some(f) = self.s.form.fields.get_mut(idx) {
                        f.value = if f.value == "true" || f.value == "1" { "false".into() } else { "true".into() };
                    }
                }
                FormSelect(idx, val) => {
                    if let Some(f) = self.s.form.fields.get_mut(idx) {
                        f.value = val;
                    }
                }
                FormCopy(idx) => {
                    if let Some(v) = self.s.form.fields.get(idx).map(|f| f.value.clone())
                        && copy_text(self.hwnd, &v)
                    {
                        self.tell(tr("已复制到剪贴板"));
                    }
                }
                FormBrowse(idx, is_dir) => {
                    let picked = if is_dir {
                        rfd::FileDialog::new().pick_folder()
                    } else {
                        rfd::FileDialog::new().pick_file()
                    };
                    if let Some(p) = picked
                        && let Some(f) = self.s.form.fields.get_mut(idx)
                    {
                        f.value = p.to_string_lossy().into_owned();
                    }
                }
                SectionTab(owner, tab_id) => {
                    if owner.starts_with("quant:") {
                        let sub = owner.trim_start_matches("quant:");
                        self.s.quant_ext.sub_section.active_tab = tab_id.clone();
                        self.send_raw(json!({"op":"quant_sub_load","sub":sub,"tab":tab_id,"id":self.active_quant_id()}));
                    } else {
                        if let Some(sec) = self.s.rich_sections.get_mut(&owner) {
                            sec.active_tab = tab_id.clone();
                            sec.loading = true;
                        }
                        self.send_raw(json!({"op":"settings_section","category":owner,"tab":tab_id}));
                    }
                }
                SectionRowSelect(owner, row_id) => {
                    if let Some(sec) = self.s.rich_sections.get_mut(&owner) {
                        if let Some(row) = sec.rows.iter_mut().find(|r| r.id == row_id) {
                            row.selected = !row.selected;
                        }
                        if let Some(pos) = sec.selected_ids.iter().position(|x| x == &row_id) {
                            sec.selected_ids.remove(pos);
                        } else {
                            sec.selected_ids.push(row_id);
                        }
                    }
                }
                OnboardingField(field) => {
                    let cur = match field {
                        "ai_name" => self.s.onboarding.ai_name.clone(),
                        "ai_personality" => self.s.onboarding.ai_personality.clone(),
                        "user_name" => self.s.onboarding.user_name.clone(),
                        "api_url" => self.s.onboarding.api_url.clone(),
                        "api_key" => self.s.onboarding.api_key.clone(),
                        "model" => self.s.onboarding.model.clone(),
                        _ => String::new(),
                    };
                    self.s.onboarding.status = crate::i18n::ui_format!("编辑 {field}", "Edit {field}", "{field} bearbeiten");
                    self.s.form.fields = vec![crate::ui_types::FormField {
                        name: field.into(),
                        label: field.into(),
                        kind: if field == "api_key" { "password".into() } else { "text".into() },
                        value: cur,
                        ..Default::default()
                    }];
                    self.s.form.category = "onboarding".into();
                    self.s.form.action = field.into();
                    self.s.form.title = tr("编辑引导配置").into();
                    self.open_modal(Modal::Form);
                }
                OnboardingProvider(prov) => {
                    self.s.onboarding.provider = prov;
                }
                OnboardingAction(act) => match act {
                    "prev" => self.s.onboarding.step = self.s.onboarding.step.saturating_sub(1),
                    "next" => self.s.onboarding.step = (self.s.onboarding.step + 1).min(2),
                    "skip" => {
                        self.send_raw(json!({"op":"onboarding_save","completed":true,"skip":true}));
                        self.close_modal();
                    }
                    "finish" => {
                        self.send_raw(json!({
                            "op": "onboarding_save",
                            "completed": true,
                            "aiName": self.s.onboarding.ai_name,
                            "aiPersonality": self.s.onboarding.ai_personality,
                            "userName": self.s.onboarding.user_name,
                            "provider": self.s.onboarding.provider,
                            "apiUrl": self.s.onboarding.api_url,
                            "apiKey": self.s.onboarding.api_key,
                            "model": self.s.onboarding.model,
                        }));
                        self.close_modal();
                    }
                    _ => {}
                },
                PendingRecoveryAction(act) => {
                    self.close_modal();
                    self.send_raw(json!({"op":"pending_recovery_action","action":act}));
                }
                TrayCloseDecision(dec) => {
                    self.close_modal();
                    match dec {
                        "once" => self.hide_to_tray(),
                        "always" => {
                            self.s.close_to_tray_pref = "always".into();
                            self.s.tray_enabled = true;
                            self.send_raw(json!({"op":"tray_prefs_save","closeToTray":"always","trayEnabled":true}));
                            self.hide_to_tray();
                        }
                        "never" => {
                            self.s.close_to_tray_pref = "never".into();
                            self.send_raw(json!({"op":"tray_prefs_save","closeToTray":"never"}));
                            self.tray_remove();
                            DestroyWindow(self.hwnd);
                        }
                        _ => {}
                    }
                }
                BabeMemorySave(id) => {
                    self.send_raw(json!({"op":"babe_memory_edit","id":id,"content":contents(self.inline),"revision":self.s.chat_ext.babe_revision}));
                }
                BabeMemoryDelete(id) => {
                    if self.confirm(tr("删除共同回忆"), tr("确定删除这条共同回忆？")) {
                        self.send_raw(json!({"op":"babe_memory_delete","id":id,"revision":self.s.chat_ext.babe_revision}));
                    }
                }
                BabeResetRel => {
                    if self.confirm(tr("重置关系"), tr("确定重置 Babe 关系状态？")) {
                        self.send_raw(json!({"op":"babe_reset","revision":self.s.chat_ext.babe_revision}));
                    }
                }
                CodeRailTab(tab) => {
                    self.s.code_ext.rail_tab = tab;
                    self.s.code_tree_scroll = 0;
                    if tab == 2 {
                        self.send_raw(json!({"op":"code_changes_load","workspace":self.s.code_root}));
                    } else if tab == 3 {
                        self.send_raw(json!({"op":"codeoss_status"}));
                    }
                }
                CodeNewFile => {
                    self.send_raw(json!({"op":"form_request","category":"code","action":"new-file","target":self.s.code_dir}));
                }
                CodeNewFolder => {
                    self.send_raw(json!({"op":"form_request","category":"code","action":"new-folder","target":self.s.code_dir}));
                }
                CodeTabSelect(i) => {
                    if let Some(tab) = self.s.code_ext.tabs.get(i).cloned() {
                        self.s.code_ext.active_diff.clear();
                        self.s.code_ext.active_diff_path.clear();
                        self.s.code_file_path = tab.path;
                        self.s.code_file_content = tab.content;
                        self.s.code_file_readonly = tab.readonly;
                        self.s.page_scroll = 0;
                    }
                }
                CodeTabClose(i) => {
                    if i < self.s.code_ext.tabs.len() {
                        let removed = self.s.code_ext.tabs.remove(i);
                        if removed.path == self.s.code_file_path {
                            if let Some(next) = self.s.code_ext.tabs.last() {
                                self.s.code_file_path = next.path.clone();
                                self.s.code_file_content = next.content.clone();
                                self.s.code_file_readonly = next.readonly;
                            } else {
                                self.s.code_file_path.clear();
                                self.s.code_file_content.clear();
                            }
                        }
                    }
                }
                CodeOpenPath(path) => {
                    self.close_modal();
                    self.send_raw(json!({"op":"code_read","path":path}));
                }
                CodeSearchRun => {
                    let q = if self.s.inline_target == Some(InlineTarget::CodeSearch) {
                        contents(self.inline)
                    } else {
                        self.s.code_ext.search_query.clone()
                    };
                    self.s.code_ext.search_query = q.clone();
                    if !q.trim().is_empty() {
                        self.send_raw(json!({"op":"code_search","workspace":self.s.code_root,"query":q}));
                    }
                }
                CodeChangeView(id) => {
                    if let Some(ch) = self.s.code_ext.changes.iter().find(|c| c.id == id) {
                        self.s.code_ext.active_diff = ch.diff.clone();
                        self.s.code_ext.active_diff_path = ch.path.clone();
                        self.s.page_scroll = 0;
                    }
                }
                CodeChangeAction(id, act) => {
                    self.send_raw(json!({"op":"code_change_action","id":id,"action":act,"workspace":self.s.code_root}));
                }
                CodeChangesToggle => {
                    self.s.code_ext.changes_open = !self.s.code_ext.changes_open;
                }
                CodeQuickOpen => {
                    self.open_modal(Modal::QuickOpen);
                    self.send_raw(json!({"op":"code_quick_search","workspace":self.s.code_root,"query":self.s.code_ext.quick_query}));
                }
                CodeInstallCodeOSS => {
                    self.send_raw(json!({"op":"codeoss_install","cancel":self.s.code_ext.codeoss_downloading}));
                }
                QuantSubTab(t) => { self.s.quant_ext.sub_tab = t; }
                QuantOpenSub(sub) => {
                    self.s.quant_ext.sub_modal = sub;
                    self.s.quant_ext.sub_section = crate::ui_types::RichSection {
                        category: format!("quant:{sub}"),
                        title: sub.into(),
                        loading: true,
                        ..Default::default()
                    };
                    self.open_modal(Modal::QuantSub);
                    self.send_raw(json!({"op":"quant_sub_load","sub":sub,"id":self.active_quant_id()}));
                }
                QuantLayoutToggle => { self.s.quant_ext.layout_immersive = !self.s.quant_ext.layout_immersive; }
                QuantFullscreenToggle => { self.s.quant_ext.chart_fullscreen = !self.s.quant_ext.chart_fullscreen; }
                QuantInterval(iv) => {
                    self.s.quant_ext.interval = iv;
                    self.send_raw(json!({"op":"quant_refresh","id":self.active_quant_id(),"interval":iv}));
                }
                QuantZoom(delta) => {
                    let total = self.s.quant_candles.len().max(1);
                    let cur = if self.s.quant_ext.zoom_count == 0 { total } else { self.s.quant_ext.zoom_count };
                    let next = if delta < 0 { cur * 3 / 4 } else { cur * 4 / 3 };
                    self.s.quant_ext.zoom_count = next.clamp(12.min(total), total);
                }
                QuantPaperToggle => {
                    let act = if self.s.quant_ext.paper_running { "pause" } else { "start" };
                    self.send_raw(json!({"op":"quant_paper","id":self.active_quant_id(),"action":act}));
                }
                QuantStrategy(st) => { self.s.quant_ext.strategy = st; }
                QuantBacktestRun => {
                    self.send_raw(json!({
                        "op": "quant_backtest",
                        "id": self.active_quant_id(),
                        "strategy": self.s.quant_ext.strategy,
                        "fast": self.s.quant_ext.fast,
                        "slow": self.s.quant_ext.slow,
                        "feeBps": self.s.quant_ext.fee_bps,
                        "slippageBps": self.s.quant_ext.slippage_bps,
                    }));
                }
                QuantExportRun(run_id) => {
                    self.send_raw(json!({"op":"quant_export_run","id":self.active_quant_id(),"runId":run_id}));
                }
                QuantOrderSide(side) => { self.s.quant_ext.order_side = side; }
                QuantOrderType(kind) => { self.s.quant_ext.order_type = kind; }
                QuantOrderSubmit => {
                    self.send_raw(json!({
                        "op": "quant_order",
                        "id": self.active_quant_id(),
                        "side": self.s.quant_ext.order_side,
                        "orderType": self.s.quant_ext.order_type,
                        "qty": self.s.quant_ext.order_qty,
                        "price": self.s.quant_ext.order_price,
                    }));
                }
                QuantOrderCancelAll => {
                    self.send_raw(json!({"op":"quant_cancel_all","id":self.active_quant_id()}));
                }
                QuantOrderCancel(order_id) => {
                    self.send_raw(json!({"op":"quant_cancel","id":self.active_quant_id(),"orderId":order_id}));
                }
                QuantRiskSave => {
                    self.send_raw(json!({
                        "op": "quant_risk_save",
                        "id": self.active_quant_id(),
                        "maxOrder": self.s.quant_ext.max_order,
                        "maxExposure": self.s.quant_ext.max_exposure,
                        "maxPosition": self.s.quant_ext.max_position,
                        "feeBps": self.s.quant_ext.risk_fee_bps,
                        "slippageBps": self.s.quant_ext.risk_slippage_bps,
                    }));
                }
                QuantChatSend => {
                    if self.s.inline_target == Some(InlineTarget::QuantChatInput) {
                        self.submit_inline();
                    }
                }
                QuantChatStop => {
                    self.send_raw(json!({"op":"quant_chat_stop","id":self.active_quant_id()}));
                }
                QuantChatAutonomousToggle => {
                    self.s.quant_ext.chat_autonomous = !self.s.quant_ext.chat_autonomous;
                }
                QuantChatPrompt(prompt) => {
                    self.send_raw(json!({"op":"quant_chat_send","id":self.active_quant_id(),"text":prompt,"autonomous":self.s.quant_ext.chat_autonomous}));
                }
                QuantImportDataset => {
                    if let Some(file) = rfd::FileDialog::new().add_filter(tr("行情数据"), &["csv", "json"]).pick_file() {
                        self.send_raw(json!({"op":"quant_import_dataset","id":self.active_quant_id(),"path":file.to_string_lossy()}));
                    }
                }
                QuantResearchOpen(doc_id) => {
                    self.send_raw(json!({"op":"quant_research_open","id":self.active_quant_id(),"docId":doc_id}));
                }
                QuantSettingsOpen => {
                    self.s.quant_ext.sub_modal = "risk";
                    self.invoke(QuantOpenSub("risk"));
                }
                QuantOpenWallet => {
                    self.s.setting_cat = "wallet".into();
                    self.navigate(Page::Settings);
                }
                KnowledgeNew => {
                    self.send_raw(json!({"op":"form_request","category":"knowledge","action":"new","target":""}));
                }
                KnowledgeEdit(id) => {
                    self.send_raw(json!({"op":"form_request","category":"knowledge","action":"edit","target":id}));
                }
                MemoryClearAuto => {
                    if self.confirm(tr("清空自动记忆"), tr("确定清空所有自动提取的记忆？")) {
                        self.send_raw(json!({"op":"memory_clear_auto","revision":self.s.memory_revision}));
                    }
                }
                MemoryRefresh => {
                    self.send_raw(json!({"op":"memory_load","query":self.s.memory_query}));
                }
                AutoCopyId(id) => {
                    if copy_text(self.hwnd, &id) {
                        self.tell(tr("已复制任务 ID"));
                    }
                }
                HistoryField(field) => {
                    self.s.history_ext.field = field;
                    self.s.history_ext.page = 0;
                    self.refresh_history();
                }
                HistoryPage(delta) => {
                    let next = (self.s.history_ext.page as i32 + delta).max(0) as usize;
                    self.s.history_ext.page = next;
                    self.refresh_history();
                }
                HistoryTopicPick(topic) => {
                    self.s.history_ext.selected_topic = topic;
                    self.s.page_scroll = 0;
                }
                HistoryOpenFolder(ws) => {
                    if !ws.is_empty() {
                        self.send_raw(json!({"op":"open_workspace","path":ws}));
                    }
                }
                HistoryExport(id, format) => {
                    let workspace = self.s.history_rows.iter().find(|h| h.id == id).map(|h| h.workspace.clone()).unwrap_or_default();
                    self.send_raw(json!({"op":"history_export","mode":self.s.history_mode,"id":id,"format":format,"workspace":workspace}));
                }
                TodoEditStart(id, text) => {
                    self.invoke(InlineFocus(InlineTarget::TodoEdit(id), text));
                }
                BabeActivity(act) => {
                    let prompt = match act { "date" => tr("我们一起构思一次虚拟约会吧，选一个你也喜欢的地点。"), "game" => tr("一起玩一个你喜欢的文字小游戏吧，你先介绍规则。"), _ => tr("我们来定一个这周可以一起坚持的小目标吧。") };
                    self.set_draft(prompt);
                    self.s.babe_rel_open = false;
                }
                CodeRefresh => {
                    self.send_raw(json!({"op":"code_tree","path":if self.s.code_dir.is_empty() { &self.s.code_root } else { &self.s.code_dir }}));
                }
                CodeUp => {
                    if self.s.code_dir != self.s.code_root
                        && let Some(parent) = Path::new(&self.s.code_dir).parent()
                    {
                        let path = parent.to_string_lossy().into_owned();
                        self.s.code_tree_scroll = 0;
                        self.send_raw(json!({"op":"code_tree","path":path}));
                    }
                }
                CodeEdit => {
                    if !self.s.code_file_path.is_empty() && !self.s.code_file_readonly {
                        self.s.record = crate::state::RecordEditor { title: self.s.code_file_path.clone(), id: self.s.code_file_path.clone(), kind: "code", content: self.s.code_file_content.clone(), original: self.s.code_file_content.clone(), ..Default::default() };
                        self.open_modal(Modal::RecordEditor);
                    }
                }
                CodePick(idx) => {
                    if let Some(entry) = self.s.code_entries.get(idx).cloned() {
                        self.s.page_scroll = 0;
                        if entry.is_dir {
                            self.s.code_tree_scroll = 0;
                            self.send_raw(json!({"op":"code_tree","path":entry.path}));
                        } else {
                            self.send_raw(json!({"op":"code_read","path":entry.path}));
                        }
                    }
                }
                CodeRun => {
                    let cmd = if self.s.inline_target == Some(InlineTarget::CodeCmd) {
                        contents(self.inline)
                    } else {
                        self.s.code_cmd_draft.clone()
                    };
                    let cmd = cmd.trim().to_owned();
                    self.s.code_cmd_draft = cmd.clone();
                    if !cmd.is_empty() {
                        self.send_raw(json!({"op":"code_run","command":cmd,"cwd":self.s.code_root}));
                    }
                }
                SuperTogglePause => {
                    let act = if self.s.super_paused {
                        "resume"
                    } else {
                        "pause"
                    };
                    self.send_raw(json!({"op":"super_action","action":act}));
                }
                SuperStop(id) => {
                    let generation = self.s.super_tasks.iter().find(|t| t.id == id).map(|t| t.generation);
                    self.send_raw(json!({"op":"super_action","action":"stop","id":id,"generation":generation}));
                }
                SuperRetry(id) => {
                    let generation = self.s.super_tasks.iter().find(|t| t.id == id).map(|t| t.generation);
                    self.send_raw(json!({"op":"super_action","action":"retry","id":id,"generation":generation}));
                }
                SuperMarkRead(id) => {
                    self.send_raw(json!({"op":"super_action","action":"mark_read","id":id}));
                }
                SuperRetryEvent(id) => { self.send_raw(json!({"op":"super_action","action":"retry-event","id":id})); }
                SuperDelete(id) => {
                    if self.confirm(tr("删除任务"), tr("确定删除该任务和交付记录？")) { self.send_raw(json!({"op":"super_action","action":"delete","id":id})); if self.s.super_selected == id { self.s.super_selected.clear(); } }
                }
                SuperSelect(id) => {
                    self.s.super_selected = id.clone();
                    self.s.super_detail_scroll = 0;
                    self.s.super_detail_rows.clear(); self.s.super_detail_summary.clear(); self.s.super_detail_prompt = None;
                    self.send_raw(json!({"op":"super_detail","id":id}));
                }
                SuperPage(delta) => { self.s.super_offset = self.s.super_offset.saturating_add_signed(delta as isize); self.s.page_scroll = 0; }
                SuperMode => self.s.super_mode = if self.s.super_mode == "chat" { "code".into() } else { "chat".into() },
                SuperWorkspace => { if let Some(dir) = choose_folder() { self.s.super_workspace = dir; } }
                SuperRespond(allow) => {
                    if let Some(prompt) = self.s.super_detail_prompt.as_ref() {
                        if prompt.kind == "questions" {
                            let questions = Self::parse_questions_json(&prompt.detail);
                            *self.s.interaction = crate::ui_types::InteractionState {
                                source: "superagent".into(),
                                task_id: self.s.super_selected.clone(),
                                id: prompt.id.clone(),
                                revision: self.s.super_detail_revision,
                                kind: "questions".into(),
                                detail: prompt.detail.clone(),
                                questions,
                                ..Default::default()
                            };
                            self.open_modal(Modal::Interaction);
                            return;
                        }
                        let response = if prompt.kind == "tool-auth" { json!(if allow { "allow-once" } else { "deny" }) } else { json!(allow) };
                        if !allow || self.confirm(tr("确认任务操作"), &prompt.detail) { self.send_raw(json!({"op":"super_action","action":"respond","id":self.s.super_selected,"interactionId":prompt.id,"revision":self.s.super_detail_revision,"response":response})); }
                    }
                }
                QuantSelect(i) => {
                    if let Some(id) = self.s.quant_projects.get(i).map(|p| p.id.clone()) {
                        self.s.quant_selected = i;
                        self.send_raw(json!({"op":"quant_load","id":id}));
                    }
                }
                ToolAutoToggle => {
                    self.send_raw(
                        json!({"op":"tools_auto_optimize","enabled":!self.s.tool_auto_optimize}),
                    );
                }
                ToolToggle(name, enabled) => {
                    self.send_raw(json!({"op":"tools_toggle","name":name,"enabled":enabled}));
                }
                ToolGroup(category) => { self.s.tool_group = category; self.open_modal(Modal::ToolsGroup); }
                ToolGroupToggle(enabled) => {
                    let names: Vec<_> = self.s.tools.iter().filter(|t| t.category == self.s.tool_group && !t.locked).map(|t| t.name.clone()).collect();
                    self.send_raw(json!({"op":"tools_toggle","names":names,"enabled":enabled}));
                }
                ToolsRefresh => { self.send_raw(json!({"op":"tools_load","mode":self.s.tools_mode})); }
                ToolRevoke(category) => { self.send_raw(json!({"op":"tools_revoke","category":category})); }
                SkillDelete(id) => {
                    if self.confirm(tr("删除技能"), tr("确定删除这个技能？")) { self.send_raw(json!({"op":"skills_delete","id":id})); }
                }
                SkillImport => {
                    if let Some(files) = rfd::FileDialog::new().set_title(tr("选择 SKILL.md")).add_filter("Markdown", &["md", "markdown"]).pick_files() {
                        self.send_raw(json!({"op":"skills_import","paths":files}));
                    }
                }
                SkillOpen(id, readonly) => {
                    let mut query = url::form_urlencoded::Serializer::new(String::new());
                    query.append_pair("id", &id).append_pair("readonly", if readonly { "1" } else { "0" });
                    let query = query.finish();
                    self.spawn_surface("skill-editor", &query, "");
                }
                KnowledgeDelete(id) => {
                    if self.confirm(tr("删除知识"), tr("确定删除这条知识？")) { self.send_raw(json!({"op":"knowledge_delete","id":id,"query":self.s.knowledge_query})); }
                }
                KnowledgeImport => {
                    if let Some(files) = rfd::FileDialog::new().set_title(tr("选择知识库文件")).pick_files() {
                        self.send_raw(json!({"op":"knowledge_import","paths":files,"workspace":self.s.workspace,"query":self.s.knowledge_query}));
                    }
                }
                KnowledgeDetails(id) => {
                    self.s.record = crate::state::RecordEditor { title: tr("知识详情").into(), id: id.clone(), kind: "knowledge", readonly: true, ..Default::default() };
                    self.open_modal(Modal::RecordEditor);
                    self.send_raw(json!({"op":"knowledge_detail","id":id}));
                }
                MemoryTab(auto) => { self.s.memory_auto_tab = auto; self.s.page_scroll = 0; },
                MemoryDelete(id, auto) => {
                    if self.confirm(tr("删除记忆"), tr("确定删除这条记忆？")) { self.send_raw(json!({"op":"memory_delete","id":id,"auto":auto,"revision":self.s.memory_revision,"query":self.s.memory_query})); }
                }
                MemoryAdd => {
                    self.s.record = crate::state::RecordEditor { title: tr("添加手动记忆").into(), kind: "memory", ..Default::default() };
                    self.open_modal(Modal::RecordEditor);
                }
                MemoryEdit(id, auto) => {
                    let items = if auto { &self.s.memory_auto } else { &self.s.memory_manual };
                    if let Some(item) = items.iter().find(|m| m.id == id) {
                        self.s.record = crate::state::RecordEditor { title: if auto { tr("编辑自动记忆") } else { tr("编辑手动记忆") }.into(), id, kind: if auto { "automatic-memory" } else { "memory" }, content: item.content.clone(), tags: item.tags.clone(), readonly: item.truncated, revision: self.s.memory_revision, ..Default::default() };
                        self.open_modal(Modal::RecordEditor);
                    }
                }
                RecordSave => self.save_record(),
                AutoToggle(id, enabled) => {
                    self.send_raw(json!({"op":"automation_toggle","id":id,"enabled":enabled}));
                }
                AutoRun(id) => {
                    self.send_raw(json!({"op":"automation_run","id":id}));
                }
                AutoDelete(id) => {
                    if self.confirm(tr("删除触发任务"), tr("确定删除这个自动化任务？")) { self.send_raw(json!({"op":"automation_delete","id":id})); }
                }
                AutoOpen(id) => {
                    let mut query = url::form_urlencoded::Serializer::new(String::new());
                    query.append_pair("id", &id);
                    let query = query.finish();
                    self.spawn_surface("automation-editor", &query, "");
                }
                HistoryMode(m) => {
                    self.s.history_mode = m;
                    self.s.page_scroll = 0;
                    self.refresh_history();
                }
                HistoryOpen(id) => {
                    self.s.mode = self.s.history_mode.into();
                    let workspace = self.s.history_rows.iter().find(|h| h.id == id).map(|h| h.workspace.clone()).unwrap_or_default();
                    self.send_raw(json!({"op":"history_open","mode":self.s.history_mode,"id":id,"workspace":workspace}));
                    self.s.page = if self.s.mode == "babe" {
                        Page::Babe
                    } else if self.s.mode == "code" {
                        Page::Code
                    } else {
                        Page::Chat
                    };
                }
                HistoryDelete(id) => {
                    let workspace = self.s.history_rows.iter().find(|h| h.id == id).map(|h| h.workspace.clone()).unwrap_or_default();
                    if self.confirm(tr("删除历史"), tr("确定删除这段会话历史？")) { self.send_raw(json!({"op":"delete_history","mode":self.s.history_mode,"id":id,"workspace":workspace})); }
                }
                TodoToggle(id) => {
                    self.send_raw(json!({"op":"todo_toggle","id":id}));
                }
                TodoDelete(id) => {
                    self.send_raw(json!({"op":"todo_delete","id":id}));
                }
                TerminalMake => {
                    let cwd = self.s.workspace.clone();
                    self.send_raw(json!({"op":"terminal_make","cwd":cwd}));
                }
                TerminalKill(id) => {
                    self.send_raw(json!({"op":"terminal_kill","id":id}));
                }
                TerminalSelect(id) => {
                    self.s.terminal_selected = id.clone();
                    self.send_raw(json!({"op":"terminal_history","id":id}));
                    focus_wnd(self.hwnd);
                }
                SettingCategory(cat) => {
                    self.s.anim.scroll_delta_rem = 0;
                    if self.s.modal == Modal::SettingsAssistant { self.close_modal(); }
                    self.s.setting_cat = cat.clone();
                    self.s.setting_content_scroll = 0;
                    self.s.setting_query.clear();
                    self.s.inline_target = None;
                    ui::settings::reveal_category(&mut self.s);
                    if ui::settings::has_section(&cat) && !matches!(cat.as_str(), "environment" | "app-data") {
                        self.load_settings_section(&cat);
                    }
                }
                SettingsSearch => {
                    self.s.inline_target = Some(InlineTarget::SettingsSearch);
                    change(self.inline, &self.s.setting_query);
                    set_password_mode(self.inline, false);
                    self.last_inline = R::default();
                }
                SettingsClearSearch => {
                    self.s.setting_query.clear();
                    self.s.setting_content_scroll = 0;
                    self.s.inline_target = None;
                }
                SettingsRefresh => { self.s.setting_loading = self.send_raw(json!({"op":"settings_load"})); }
                SettingsSectionLoad(category) => self.load_settings_section(&category),
                SettingsAssistantSend => self.submit_inline(),
                SettingsAssistantStop => { self.send_raw(json!({"op":"settings_assistant_stop"})); }
                SettingsSectionAction(category, action, target) => {
                    if category.starts_with("quant:") {
                        let sub = category.trim_start_matches("quant:");
                        self.send_raw(json!({"op":"quant_sub_action","sub":sub,"action":action,"target":target,"id":self.active_quant_id()}));
                        return;
                    }
                    if action == "custom-css" {
                        self.send_raw(json!({"op":"form_request","category":"theme","action":"custom-css","target":""}));
                        return;
                    }
                    if !self.s.setting_sections.get(&category).is_some_and(|section| section.loading) {
                        if action == "vm-stop" && MessageBoxW(self.hwnd, wide(tr("停止虚拟机可能中断运行中的虚拟机任务。确定继续？")).as_ptr(), wide(tr("停止虚拟机")).as_ptr(), MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING) != IDYES { return; }
                        let selected = self.s.rich_sections.get(&category).map(|sec| sec.selected_ids.clone()).unwrap_or_default();
                        if action == "hist-delete-selected" {
                            if selected.is_empty() { self.tell(tr("请先选择会话")); return; }
                            if !self.confirm(tr("删除历史"), &format!("{} ({})", tr("确定删除所选会话？"), selected.len())) { return; }
                        } else if matches!(action.as_str(), "llm-delete" | "auto-mem-clear" | "auto-mem-delete" | "logs-clear"
                            | "mcp-delete" | "plugin-uninstall" | "voice-delete" | "component-delete" | "device-revoke")
                            && !self.confirm(tr("操作确认"), tr("确定移除所选内容？此操作无法撤销。")) { return; }
                        let sent = self.send_raw(json!({"op":"settings_section_action","category":category,"action":action,"target":target,"selectedIds":selected}));
                        self.s.setting_sections.entry(category).or_default().loading = sent;
                    }
                }
                SettingsScroll(rail, delta) => {
                    if rail { self.s.setting_rail_scroll = (self.s.setting_rail_scroll + delta).clamp(0, self.s.setting_rail_max); }
                    else { self.s.setting_content_scroll = (self.s.setting_content_scroll + delta).clamp(0, self.s.setting_content_max); }
                }
                SettingToggle(path, val) => {
                    self.send_raw(json!({"op":"settings_set","path":path,"value":val}));
                }
                SettingSelect(path) => self.choose_setting(path),
                SettingSliderDown(_) => {}
                SettingClear(path) => {
                    if MessageBoxW(self.hwnd, wide(tr("确定清除此项已保存的凭据？")).as_ptr(), wide(tr("清除凭据")).as_ptr(), MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING) == IDYES {
                        self.send_raw(json!({"op":"settings_set","path":path,"value":""}));
                    }
                }
                SettingEditText(path) => {
                    if let Some(f) = self.s.setting_fields.iter().find(|f| f.path == path) {
                        self.s.record = crate::state::RecordEditor {
                            kind: "setting", id: path, title: f.label.clone(),
                            content: if f.secret { String::new() } else { f.value.clone() },
                            ..Default::default()
                        };
                        self.open_modal(Modal::RecordEditor);
                    }
                }
                SettingOption(path, val) => {
                    self.send_raw(json!({"op":"settings_set","path":path,"value":val}));
                }
                InlineFocus(target, initial) => {
                    if target == InlineTarget::KnowledgeAdd
                        && self.s.inline_target == Some(InlineTarget::KnowledgeAdd)
                        && !contents(self.inline).trim().is_empty()
                    {
                        self.submit_inline();
                    } else {
                        let secret = matches!(
                            target,
                            InlineTarget::Setting(_, true) | InlineTarget::RemotePassword
                        ) || matches!(&target, InlineTarget::FormField(i) if self.s.form.fields.get(*i).is_some_and(|f| f.secret || f.kind == "password"));
                        self.s.inline_target = Some(target);
                        self.s.inline_value = initial.clone();
                        set_password_mode(self.inline, secret);
                        if self.multiline_form() {
                            SendMessageW(self.record_edit, EM_SETREADONLY, 0, 0);
                            change(self.record_edit, &initial);
                            self.last_record = R::default();
                        } else {
                            change(self.inline, &initial);
                        }
                        self.last_inline = R::default();
                    }
                }
                RemoteDisconnect => {
                    self.send_raw(json!({"op":"remote_disconnect"}));
                }
                RemoteConnectSubmit => {
                    let url = self.s.remote_input_url.clone();
                    let pw = self.s.remote_input_pw.clone();
                    let code = self.s.remote_input_totp.clone();
                    self.close_modal();
                    self.send_raw(json!({"op":"remote_connect","url":url,"password":pw,"code":code}));
                }
                RefreshMetrics => self.refresh_metrics(),
                MonitorPause => {
                    self.s.monitor_paused = !self.s.monitor_paused;
                    if !self.s.monitor_paused { self.s.monitor.reset_baseline(); self.sample_monitor(); }
                    self.sync_monitor_timer();
                }
                MonitorSort(col) => {
                    self.s.monitor_desc = self.s.monitor_sort != col || !self.s.monitor_desc;
                    self.s.monitor_sort = col;
                    self.s.monitor_scroll = 0;
                }
                MonitorStat(i) => {
                    if let Some(stat) = self.s.monitor_stats.get_mut(i) { *stat = !*stat; }
                    self.save_monitor_preferences();
                    self.sync_monitor_timer();
                }
                MonitorPosition(i) => { self.s.monitor_position = i.min(3); self.save_monitor_preferences(); }
                MonitorPeriod(secs) => {
                    self.s.monitor_period = secs.clamp(1, 5);
                    self.save_monitor_preferences();
                    if self.monitor_running { KillTimer(self.hwnd, MONITOR_TICK); self.monitor_running = false; }
                    self.sync_monitor_timer();
                }
                ClearChat => {
                    self.send_raw(json!({"op":"clear_chat"}));
                }
                ToggleInspector => {
                    self.s.inspector_open = !self.s.inspector_open;
                    self.ensure_anim_timer();
                }
                InspectorTab(t) => {
                    self.s.inspector_tab = t;
                }
                ToggleChatSearch => {
                    self.s.chat_search_open = !self.s.chat_search_open;
                    if !self.s.chat_search_open {
                        self.s.chat_search_query.clear();
                        self.s.chat_search_matches.clear();
                        if self.s.inline_target == Some(InlineTarget::ChatSearch) {
                            self.s.inline_target = None;
                        }
                    } else {
                        self.s.inline_target = Some(InlineTarget::ChatSearch);
                        change(self.inline, &self.s.chat_search_query);
                        self.last_inline = R::default();
                    }
                }
                ToggleReasoning => {
                    self.s.reasoning_open = !self.s.reasoning_open;
                }
                ToggleRemoteDialog => {
                    if self.s.modal == Modal::Remote {
                        self.close_modal();
                    } else {
                        self.open_modal(Modal::Remote);
                    }
                }
                OpenOsk => {
                    let _ = Command::new("osk.exe").spawn();
                }
                BabeRelToggle => {
                    self.s.babe_rel_open = !self.s.babe_rel_open;
                }
                BabeProactive => {
                    self.send_raw(json!({"op":"babe_proactive"}));
                }
                CodeAiToggle => {
                    self.s.code_ai_open = !self.s.code_ai_open;
                    self.ensure_anim_timer();
                }
                CodeImmersiveToggle => {
                    self.s.code_immersive = !self.s.code_immersive;
                }
                CodeIncludeToggle => {
                    self.s.code_include_editor = !self.s.code_include_editor;
                }
                SuperInspectorToggle => {
                    self.s.super_inspector_open = !self.s.super_inspector_open;
                }
                SuperInspectorTab(t) => {
                    self.s.super_inspector_tab = t;
                    self.s.super_inspector_scroll = 0;
                }
                SuperFilter(f) => {
                    self.s.super_filter = f;
                    self.s.super_offset = 0;
                }
                SuperSortToggle => {
                    self.s.super_sort = if self.s.super_sort == "priority" { "updated" } else { "priority" };
                }
                SuperNewTask => {
                    self.s.super_selected.clear();
                    self.s.super_detail_prompt = None;
                    self.send_raw(json!({"op":"super_detail","id":""}));
                    focus_wnd(self.edit);
                }
                SuperTemplate(title) => {
                    self.set_draft(&crate::i18n::ui_format!("执行任务：{title}", "Run task: {title}", "Aufgabe ausführen: {title}"));
                }
                SuperConfigToggle(idx) => {
                    self.s.super_config_dirty = true;
                    match idx { 0 => self.s.super_enabled = !self.s.super_enabled, 1 => self.s.super_independent = !self.s.super_independent, _ => self.s.super_observe = !self.s.super_observe }
                }
                SuperSourceToggle(src) => {
                    self.s.super_config_dirty = true;
                    if let Some(pos) = self.s.super_sources.iter().position(|x| x == src) {
                        self.s.super_sources.remove(pos);
                    } else {
                        self.s.super_sources.push(src.to_owned());
                    }
                }
                SuperSaveConfig => {
                    self.send_raw(json!({
                        "op": "super_save_config",
                        "config": {
                            "enabled": self.s.super_enabled,
                            "watchdog": self.s.super_independent,
                            "proactive": self.s.super_observe,
                            "maxWorkers": self.s.super_max_concurrency,
                            "maxAttempts": self.s.super_max_turns,
                            "maxTokens": self.s.super_max_tokens,
                            "sources": self.s.super_sources,
                            "routerModel": self.s.super_router_model,
                            "workerModel": self.s.super_worker_model,
                            "rules": self.s.super_rules,
                        }
                    }));
                    self.s.super_config_dirty = false;
                }
                QuantNew => {
                    let venue = self.s.quant_venues.iter().find(|v| v.as_str() == "base").or(self.s.quant_venues.first()).cloned().unwrap_or_else(|| "base".into());
                    self.s.record = crate::state::RecordEditor { title: tr("新建量化项目").into(), kind: "quant", tags: venue, ..Default::default() };
                    self.open_modal(Modal::RecordEditor);
                }
                QuantVenue(venue) => self.s.record.tags = venue,
                QuantRefresh => { if let Some(id) = self.s.quant_projects.get(self.s.quant_selected).map(|p| p.id.clone()) { self.send_raw(json!({"op":"quant_refresh","id":id})); } }
                ToolMode(m) => {
                    self.s.tools_mode = m;
                    self.s.page_scroll = 0;
                    self.send_raw(json!({"op":"tools_load","mode":m}));
                }
                HistoryView(v) => {
                    self.s.history_view = v;
                    self.s.page_scroll = 0;
                    self.refresh_history();
                }
                TodoFilter(f) => {
                    self.s.todo_filter = f;
                }
                TodoClearDone => {
                    let done_ids: Vec<String> = self
                        .s
                        .todos
                        .iter()
                        .filter(|t| t.done)
                        .map(|t| t.id.clone())
                        .collect();
                    for id in done_ids {
                        self.send_raw(json!({"op":"todo_delete","id":id}));
                    }
                }
                SettingBgColor(col) => {
                    self.s.bg_color = col;
                    let hex = format!("#{col:06x}");
                    self.send_raw(json!({"op":"settings_set","path":"theme.backgroundColor","value":hex}));
                }
                SettingScheme(ac, bg) => {
                    self.s.accent = ac;
                    self.s.bg_color = bg;
                    self.send_raw(json!({"op":"settings_set","path":"theme.accentColor","value":format!("#{ac:06x}")}));
                    self.send_raw(json!({"op":"settings_set","path":"theme.backgroundColor","value":format!("#{bg:06x}")}));
                }
                SettingThemeMode(mode) => {
                    self.s.theme_mode = mode.to_owned();
                    self.s.dark = mode == "dark" || (mode == "system" && system_dark());
                    self.theme();
                    self.send_raw(json!({"op":"settings_set","path":"theme.mode","value":mode}));
                }
            }
            invalidate(self.hwnd);
        }
    }

    fn key(&mut self, k: u16, kind: usize) {
        match k {
            VK_RETURN if kind == 3 => self.save_record(),
            VK_RETURN if kind == 2 => self.submit_inline(),
            VK_UP if kind == 1 && self.s.modal == Modal::Palette => {
                self.s.cmd_selected = self.s.cmd_selected.saturating_sub(1);
            }
            VK_DOWN if kind == 1 && self.s.modal == Modal::Palette => {
                let len = ui::modals::palette_entries(&self.s).len();
                if len > 0 {
                    self.s.cmd_selected = (self.s.cmd_selected + 1).min(len - 1);
                }
            }
            VK_RETURN if kind == 1 => {
                if self.s.modal == Modal::Palette {
                    let entries = ui::modals::palette_entries(&self.s);
                    if let Some((_, _, _, _, act)) = entries.get(self.s.cmd_selected).cloned() {
                        self.close_modal();
                        self.invoke(act);
                    }
                } else if let Some(i) = self.s.visible_sessions().first() {
                    self.invoke(Action::Pick(*i));
                }
            }
            VK_RETURN => self.invoke(Action::Send),
            66 => self.invoke(Action::Fold),
            68 => self.invoke(Action::OpenModal(Modal::Downloads)),
            70 if self.s.page == Page::Settings => self.invoke(Action::SettingsSearch),
            70 => self.invoke(Action::ToggleChatSearch),
            73 => self.invoke(Action::ToggleInspector),
            75 => self.invoke(Action::Palette),
            78 => self.invoke(Action::New),
            80 if self.s.page == Page::Code => self.invoke(Action::CodeQuickOpen),
            83 if self.s.page == Page::Code => {
                if !self.s.code_file_path.is_empty() && !self.s.code_file_readonly {
                    self.send_raw(json!({"op":"code_write","path":self.s.code_file_path,"content":self.s.code_file_content,"original":self.s.code_file_content}));
                }
            }
            84 => self.invoke(Action::OpenModal(Modal::Terminal)),
            VK_ESCAPE => {
                self.s.choosing = false;
                self.s.popover = Popover::None;
                self.s.inline_target = None;
                self.s.chat_search_open = false;
                if self.s.modal != Modal::None {
                    self.close_modal();
                } else if self.s.searching {
                    self.end_search();
                }
                self.s.note.clear();
            }
            _ => (),
        }
        invalidate(self.hwnd);
    }

    fn update_input(&mut self, edit: HWND) {
        if edit == self.inline && self.s.inline_target == Some(InlineTarget::RecordTags) {
            self.s.record.tags = contents(self.inline);
        } else if edit == self.inline && self.s.inline_target == Some(InlineTarget::SuperSearch) {
            self.s.super_query = contents(self.inline);
            self.s.super_offset = 0;
            invalidate(self.hwnd);
        } else if edit == self.inline && self.s.inline_target == Some(InlineTarget::HistorySearch) {
            let query = contents(self.inline);
            if query != self.s.history_query { self.s.history_query = query; self.s.page_scroll = 0; self.refresh_history(); }
        } else if edit == self.inline && self.s.inline_target == Some(InlineTarget::KnowledgeSearch) {
            let query = contents(self.inline);
            if query != self.s.knowledge_query { self.s.knowledge_query = query; self.s.page_scroll = 0; self.send_raw(json!({"op":"knowledge_load","query":self.s.knowledge_query})); }
        } else if edit == self.inline && self.s.inline_target == Some(InlineTarget::MemorySearch) {
            let query = contents(self.inline);
            if query != self.s.memory_query { self.s.memory_query = query; self.s.page_scroll = 0; self.send_raw(json!({"op":"memory_load","query":self.s.memory_query})); }
        } else if edit == self.inline && self.s.inline_target == Some(InlineTarget::SettingsSearch) {
            self.s.setting_query = contents(self.inline);
            self.s.setting_content_scroll = 0;
            invalidate(self.hwnd);
        } else if edit == self.inline && self.s.inline_target == Some(InlineTarget::CodeFilter) {
            self.s.code_ext.filter = contents(self.inline);
            self.s.code_tree_scroll = 0;
            invalidate(self.hwnd);
        } else if edit == self.inline && self.s.inline_target == Some(InlineTarget::QuickOpenQuery) {
            let q = contents(self.inline);
            if q != self.s.code_ext.quick_query {
                self.s.code_ext.quick_query = q.clone();
                self.send_raw(json!({"op":"code_quick_search","workspace":self.s.code_root,"query":q}));
            }
        } else if edit == self.inline && self.s.inline_target == Some(InlineTarget::HistoryTopicFilter) {
            self.s.history_ext.topic_filter = contents(self.inline);
            invalidate(self.hwnd);
        } else if (edit == self.inline || edit == self.record_edit) && let Some(InlineTarget::FormField(idx)) = self.s.inline_target {
            if let Some(f) = self.s.form.fields.get_mut(idx) {
                f.value = contents(edit);
            }
        } else if edit == self.find {
            self.s.list_offset = 0;
            self.s.filter = contents(self.find);
            self.s.cmd_selected = 0;
            invalidate(self.hwnd);
        } else if edit == self.edit {
            let n = unsafe { SendMessageW(self.edit, EM_GETLINECOUNT, 0, 0) as i32 };
            let txt = contents(self.edit);
            self.s.draft.text = txt.clone();
            if matches!(self.s.page, Page::Chat | Page::Code | Page::Babe) {
                if let Some(last) = txt.split_whitespace().last() {
                    if let Some(q) = last.strip_prefix('@') {
                        if self.s.chat_ext.popover_kind != "mention" || self.s.chat_ext.popover_query != q {
                            self.s.chat_ext.popover_kind = "mention";
                            self.s.chat_ext.popover_query = q.to_owned();
                            if self.s.chat_ext.popover_tab.is_empty() { self.s.chat_ext.popover_tab = "all"; }
                            self.send_raw(json!({"op":"mentions_search","kind":self.s.chat_ext.popover_tab,"query":q,"workspace":self.s.workspace}));
                        }
                    } else if let Some(q) = last.strip_prefix('#') {
                        if self.s.chat_ext.popover_kind != "topic" || self.s.chat_ext.popover_query != q {
                            self.s.chat_ext.popover_kind = "topic";
                            self.s.chat_ext.popover_query = q.to_owned();
                            self.send_raw(json!({"op":"mentions_search","kind":"topic","query":q,"workspace":self.s.workspace}));
                        }
                    } else if txt.starts_with('/') && !txt.contains(' ') {
                        self.s.chat_ext.popover_kind = "slash";
                        let cmds = [("/new", tr("新建对话")), ("/compact", tr("压缩上下文")), ("/undo", tr("撤回上一轮")), ("/stop", tr("停止生成")), ("/help", tr("命令帮助"))];
                        self.s.chat_ext.popover_items = cmds.iter().filter(|(c, _)| c.starts_with(&txt)).map(|(c, d)| crate::ui_types::MentionItem { kind: "slash".into(), id: (*c).into(), label: (*c).into(), detail: (*d).into() }).collect();
                    } else {
                        self.s.chat_ext.popover_kind = "";
                    }
                } else {
                    self.s.chat_ext.popover_kind = "";
                }
            }
            if self.s.lines != n {
                self.s.lines = n;
                invalidate(self.hwnd);
            }
        }
    }

    pub fn draw(&mut self, dc: HDC) {
        let multiline_form = self.multiline_form();
        unsafe {
            let mut rect = RECT::default();
            GetClientRect(self.hwnd, &mut rect);
            let (w, h) = (rect.right, rect.bottom);
            if w < 1 || h < 1 {
                return;
            }
            self.max = IsZoomed(self.hwnd) != 0;
            self.dpi = GetDpiForWindow(self.hwnd) as i32;
            if self.fonts_dirty || self.canvas
                .as_ref()
                .is_none_or(|p| (p.width, p.height, p.dpi) != (w, h, self.dpi) || p.font_family != self.s.font_family || p.latin_font != self.s.latin_font || p.font_dir != self.s.font_dir)
            {
                let Some(mut c) = Canvas::new(w, h, self.dpi) else {
                    return;
                };
                c.set_families(&self.s.font_family, &self.s.latin_font, &self.s.font_dir);
                self.fonts_dirty = false;
                for msg in &mut self.s.msgs { msg.measured = None; }
                SendMessageW(self.edit, WM_SETFONT, c.font(14, NORMAL) as _, 1);
                SendMessageW(self.find, WM_SETFONT, c.font(12, NORMAL) as _, 1);
                SendMessageW(self.inline, WM_SETFONT, c.font(13, NORMAL) as _, 1);
                SendMessageW(self.record_edit, WM_SETFONT, c.font(14, NORMAL) as _, 1);
                self.last_input = R::default();
                self.last_search = R::default();
                self.last_inline = R::default();
                self.last_record = R::default();
                self.canvas = Some(c);
            }
            let p = self.canvas.as_mut().unwrap();
            let cm = match self.s.page {
                Page::Code => 1,
                Page::Babe => 2,
                Page::SuperAgent => 3,
                _ => 0,
            };
            if COMPOSER_MODE.replace(cm) != cm {
                invalidate(self.edit);
            }
            let fm = if self.s.modal == Modal::Palette {
                1
            } else if self.s.popover == Popover::Model {
                2
            } else {
                0
            };
            if FIND_MODE.replace(fm) != fm {
                invalidate(self.find);
            }
            self.s.focused = GetFocus() == self.edit;
            ui::render(p, &mut self.s, self.max, false);

            // Auto-resize active PTY when terminal viewport dimensions change.
            let mut term_resize = None;
            if self.s.modal == Modal::Terminal && !self.s.terminal_selected.is_empty() {
                let want = (self.s.terminal_selected.clone(), self.s.term_cols, self.s.term_rows);
                if want != self.last_term_size && want.1 >= 20 && want.2 >= 6 {
                    self.last_term_size = want.clone();
                    if let Some(scr) = self.s.term_screens.get_mut(&want.0) {
                        scr.resize(want.1, want.2);
                    }
                    term_resize = Some(json!({"op":"terminal_resize","id":want.0,"cols":want.1,"rows":want.2}));
                }
            }

            // Sync composer EDIT visibility & position (never punch through active modals/popovers)
            let input = self.s.input;
            if input.w > 0 && input.h > 0 && self.s.modal == Modal::None && self.s.popover == Popover::None {
                if self.last_input != input {
                    let q = p.rect(input);
                    SetWindowPos(
                        self.edit,
                        null_mut(),
                        q.left,
                        q.top,
                        q.right - q.left,
                        q.bottom - q.top,
                        SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW,
                    );
                    self.last_input = input;
                } else if IsWindowVisible(self.edit) == 0 {
                    ShowWindow(self.edit, SW_SHOWNOACTIVATE);
                }
            } else if IsWindowVisible(self.edit) != 0 {
                ShowWindow(self.edit, SW_HIDE);
                self.last_input = R::default();
            }

            if input.w > 0 && input.h > 0 && self.s.modal == Modal::None && self.s.popover == Popover::None {
                let count = SendMessageW(self.edit, EM_GETLINECOUNT, 0, 0) as i32;
                if self.s.lines != count {
                    self.s.lines = count;
                    PostMessageW(self.hwnd, CHANGE, 0, 0);
                }
            }

            // Sync search/palette/model-picker EDIT visibility & position
            let show_find = (self.s.searching && self.s.sidebar != 0 && self.s.modal == Modal::None)
                || self.s.modal == Modal::Palette
                || self.s.popover == Popover::Model;
            if show_find && self.s.search.w > 0 {
                if self.last_search != self.s.search {
                    self.last_search = self.s.search;
                    let q = p.rect(self.s.search);
                    SetWindowPos(
                        self.find,
                        null_mut(),
                        q.left,
                        q.top,
                        q.right - q.left,
                        q.bottom - q.top,
                        SWP_NOZORDER | SWP_SHOWWINDOW | SWP_NOACTIVATE,
                    );
                    focus_wnd(self.find);
                }
            } else if IsWindowVisible(self.find) != 0 {
                ShowWindow(self.find, SW_HIDE);
                self.last_search = R::default();
            }

            // Sync inline EDIT visibility & position
            let show_inline = self.s.inline_target.is_some()
                && !multiline_form
                && self.s.inline_rect.w > 0
                && self.s.modal != Modal::Palette
                && self.s.modal != Modal::Terminal;
            if show_inline {
                if self.last_inline != self.s.inline_rect {
                    self.last_inline = self.s.inline_rect;
                    let q = p.rect(self.s.inline_rect);
                    SetWindowPos(
                        self.inline,
                        null_mut(),
                        q.left,
                        q.top,
                        q.right - q.left,
                        q.bottom - q.top,
                        SWP_NOZORDER | SWP_SHOWWINDOW | SWP_NOACTIVATE,
                    );
                    focus_wnd(self.inline);
                }
            } else if IsWindowVisible(self.inline) != 0 {
                ShowWindow(self.inline, SW_HIDE);
                self.last_inline = R::default();
            }

            let record = if multiline_form { self.s.inline_rect } else { self.s.record.rect };
            if (self.s.modal == Modal::RecordEditor || multiline_form) && record.w > 0 && record.h > 0 {
                if self.last_record != record {
                    self.last_record = record;
                    let q = p.rect(record);
                    SetWindowPos(self.record_edit, null_mut(), q.left, q.top, q.right - q.left, q.bottom - q.top, SWP_NOZORDER | SWP_SHOWWINDOW | SWP_NOACTIVATE);
                    focus_wnd(self.record_edit);
                }
            } else if IsWindowVisible(self.record_edit) != 0 {
                ShowWindow(self.record_edit, SW_HIDE);
                self.last_record = R::default();
            }

            BitBlt(dc, 0, 0, w, h, p.dc, 0, 0, SRCCOPY);
            if self.preview_session != self.s.chat_ext.preview_target && !self.s.preview {
                self.preview_session.clone_from(&self.s.chat_ext.preview_target);
                KillTimer(self.hwnd, PREVIEW_TICK);
                if !self.preview_session.is_empty() {
                    SetTimer(self.hwnd, PREVIEW_TICK, 1000, None);
                    if self.preview_session != self.s.key {
                        self.send_raw(json!({"op":"session_stats", "id":self.preview_session}));
                    }
                }
            }
            if let Some(cmd) = term_resize { self.send_raw(cmd); }
        }
    }

    fn export_shot(&mut self, name: &str) {
        let Some(dir) = &self.profile_dir else {
            return;
        };
        let path = dir.join(name);
        let Some(c) = self.canvas.as_mut() else {
            return;
        };
        ui::render(c, &mut self.s, self.max, true);
        let _ = c.save(&path.to_string_lossy());
    }

    fn run_test_step(&mut self) {
        self.test_ticks += 1;
        if self.test_ticks > 320 {
            self.test_errors.push("Integration test timed out".into());
            self.finish_test();
            return;
        }
        match self.test_step {
            0 => {
                if self.s.online && !self.s.key.is_empty() {
                    self.test_webview_count_main = count_msedgewebview();
                    if self.test_webview_count_main > 0 {
                        self.test_errors.push(format!(
                            "Expected 0 msedgewebview2 processes in pure-Rust main window, got {}",
                            self.test_webview_count_main
                        ));
                    }
                    self.export_shot("v3-native-home.png");
                    self.send(json!({"op":"send","text":"Keep the project requirements.","file":""}));
                    self.test_step = 1;
                }
            }
            1 => {
                if self
                    .s
                    .msgs
                    .iter()
                    .any(|m| m.text.contains("The same task continued"))
                {
                    self.export_shot("v3-native-chat.png");
                    let anchor = self.s.chat_ext.context_anchor;
                    if anchor.w == 0 || self.s.chat_ext.stats.max == 0 {
                        self.test_errors.push("Missing live context indicator".into());
                    }
                    let mouse = self.s.mouse;
                    self.s.mouse = (anchor.x + 4, anchor.y + 6);
                    self.export_shot("v3-native-context.png");
                    if let Some((b, _)) = self.s.hits.iter().find(|(_, action)| matches!(action, Action::Pick(i) if self.s.sessions[*i].id == self.s.key)) {
                        self.s.mouse = (b.x + 12, b.y + 10);
                        self.export_shot("v3-native-session.png");
                    }
                    self.s.mouse = mouse;
                    // Reasoning popover screenshot (inject preview variants if model lacks them)
                    let saved_variants = self.s.session_variants.clone();
                    let saved_effort = self.s.effort.clone();
                    self.s.session_variants = vec![
                        crate::state::ReasoningVariant { id: "off".into(), label: "关闭".into() },
                        crate::state::ReasoningVariant { id: "low".into(), label: "低".into() },
                        crate::state::ReasoningVariant { id: "medium".into(), label: "中".into() },
                        crate::state::ReasoningVariant { id: "high".into(), label: "高".into() },
                        crate::state::ReasoningVariant { id: "max".into(), label: "最高".into() },
                    ];
                    self.s.effort = "high".into();
                    self.s.popover = Popover::Reasoning;
                    self.export_shot("v3-native-reasoning.png");
                    self.s.popover = Popover::None;
                    self.s.session_variants = saved_variants;
                    self.s.effort = saved_effort;

                    self.s.dark = true;
                    self.theme();
                    self.export_shot("v3-native-chat-dark.png");
                    self.s.dark = false;
                    self.theme();
                    // Open Message Manager modal
                    self.open_modal(Modal::MessageManager);
                    self.test_step = 10;
                }
            }
            10 => {
                if !self.s.mm_loading {
                    self.export_shot("v3-native-message-manager.png");
                    self.open_modal(Modal::Downloads);
                    self.test_step = 11;
                }
            }
            11 => {
                self.export_shot("v3-native-downloads.png");
                self.open_modal(Modal::Remote);
                self.test_step = 12;
            }
            12 => {
                self.export_shot("v3-native-remote.png");
                self.open_modal(Modal::Palette);
                self.export_shot("v3-native-palette.png");
                self.open_modal(Modal::Terminal);
                self.test_term_wait = 0;
                self.test_term_sent = false;
                let cwd = self.s.workspace.clone();
                self.send_raw(json!({"op":"terminal_make","cwd":cwd}));
                self.test_step = 13;
            }
            13 => {
                self.test_term_wait += 1;
                let id = self.s.terminal_selected.clone();
                if !id.is_empty() && !self.test_term_sent && self.test_term_wait >= 3 {
                    self.test_term_sent = true;
                    self.send_raw(json!({"op":"terminal_write","id":id,"data":"echo V3_XTERM_OK\r"}));
                }
                let got_output = self
                    .s
                    .term_screens
                    .get(&id)
                    .is_some_and(|scr| scr.visible_text().contains("V3_XTERM_OK"));
                if got_output || self.test_term_wait >= 24 {
                    self.export_shot("v3-native-terminal.png");
                    if !id.is_empty() {
                        self.send_raw(json!({"op":"terminal_kill","id":id}));
                    }
                    self.close_modal();
                    self.navigate(Page::Code);
                    self.test_step = 2;
                }
            }
            2 => {
                self.export_shot("v3-native-code.png");
                self.navigate(Page::Babe);
                self.test_step = 3;
            }
            3 => {
                self.export_shot("v3-native-babe.png");
                self.navigate(Page::SuperAgent);
                self.test_step = 4;
            }
            4 => {
                self.export_shot("v3-native-superagent.png");
                self.navigate(Page::Quant);
                self.test_step = 5;
            }
            5 => {
                self.export_shot("v3-native-quant.png");
                self.navigate(Page::Tools);
                self.test_step = 6;
            }
            6 => {
                self.export_shot("v3-native-tools.png");
                self.navigate(Page::Skills);
                self.navigate(Page::Knowledge);
                self.navigate(Page::Memory);
                self.navigate(Page::Automation);
                self.navigate(Page::History);
                self.navigate(Page::Settings);
                self.test_step = 7;
            }
            7 => {
                if !self.s.setting_categories.is_empty() {
                    self.s.setting_cat = "theme".into();
                    self.export_shot("v3-native-settings.png");
                    for category in ["network", "budget", "voice", "fonts", "security", "context"] {
                        self.s.setting_cat = category.into();
                        self.s.setting_content_scroll = 0;
                        ui::settings::reveal_category(&mut self.s);
                        self.export_shot(&format!("v3-native-settings-{category}.png"));
                    }
                    self.s.setting_cat = "debug".into();
                    self.s.setting_content_scroll = 0;
                    self.export_shot("v3-native-debug.png");
                    self.open_modal(Modal::TaskManager);
                    if !self.s.monitor.processes.iter().any(|row| row.pid == std::process::id() && row.private.is_some_and(|n| n > 0.0)) {
                        self.test_errors.push("Task manager could not sample native GUI process".into());
                    }
                    self.export_shot("v3-native-task-manager.png");
                    self.close_modal();
                    self.open_modal(Modal::ResourceMonitor);
                    self.export_shot("v3-native-resource-monitor.png");
                    self.close_modal();
                    self.test_step = 15;
                    self.send_raw(json!({"op":"settings_set","path":"language","value":"en"}));
                }
            }
            15..=18 => {
                let (language, title, field) = match self.test_step {
                    15 | 16 => ("en", "Settings", "Language"),
                    17 => ("de", "Einstellungen", "Sprache"),
                    _ => ("zh-CN", "设置", "语言"),
                };
                if tr("设置") != title || !self.s.setting_fields.iter().any(|f| f.path == "language" && f.label == field && f.value == language) { return; }
                if self.test_step == 15 {
                    self.s.setting_cat = "language".into();
                    ui::settings::reveal_category(&mut self.s);
                    self.export_shot("v3-native-language-en.png");
                    self.test_step = 16;
                    self.send_raw(json!({"op":"settings_set","path":"fonts.zh","value":"LXGW WenKai"}));
                    self.send_raw(json!({"op":"settings_set","path":"fonts.en","value":"Inter"}));
                } else if self.test_step == 16 {
                    if !self.canvas.as_ref().is_some_and(|c| c.font_family == "LXGW WenKai" && c.latin_font == "Inter") { return; }
                    self.s.setting_cat = "fonts".into();
                    self.export_shot("v3-native-fonts-en.png");
                    self.test_step = 17;
                    self.send_raw(json!({"op":"settings_set","path":"language","value":"de"}));
                } else if self.test_step == 17 {
                    self.s.setting_cat = "language".into();
                    self.export_shot("v3-native-language-de.png");
                    self.test_step = 18;
                    for path in ["fonts.zh", "fonts.en"] {
                        self.send_raw(json!({"op":"settings_set","path":path,"value":""}));
                    }
                    self.send_raw(json!({"op":"settings_set","path":"language","value":"zh-CN"}));
                } else {
                    self.navigate(Page::About);
                    // Exercise the real message pump between deterministic snapshots.
                    self.test_step = 14;
                    self.s.animations = true;
                    self.s.collapsed = true;
                    self.ensure_anim_timer();
                }
            }
            14 => {
                if !self.anim_running {
                    if self.test_animation_paints.len() < 2 {
                        self.test_errors.push("Missing intermediate sidebar WM_PAINT frames".into());
                    }
                    self.test_step = 8;
                    self.s.collapsed = false;
                    self.ensure_anim_timer();
                }
            }
            8 => {
                self.export_shot("v3-native-about.png");
                self.s.dark = true;
                self.theme();
                self.s.page = Page::Chat;
                self.s.msgs.clear();
                self.s.title = "未命名会话".into();
                self.export_shot("v3-native-night.png");
                // Spawn on-demand raw COM WebView2 subprocess test for skill-editor
                if let (Ok(exe), Some(dir)) = (std::env::current_exe(), &self.profile_dir) {
                    let result_path = dir.join("surface-test.json");
                    let _ = fs::remove_file(&result_path);
                    match Command::new(exe)
                        .arg("--webview-surface")
                        .arg("skill-editor")
                        .arg("--surface-test")
                        .arg(&result_path)
                        .spawn()
                    {
                        Ok(child) => {
                            self.test_surface_proc = Some((child, result_path));
                        }
                        Err(e) => self
                            .test_errors
                            .push(format!("Failed spawning raw COM WebView2 surface: {e}")),
                    }
                }
                self.test_step = 9;
            }
            9 => {
                let done = if let Some((child, path)) = self.test_surface_proc.as_mut() {
                    if let Ok(Some(_)) = child.try_wait() {
                        let raw = fs::read_to_string(path).unwrap_or_default();
                        self.test_surface_result = serde_json::from_str(&raw).ok();
                        true
                    } else {
                        false
                    }
                } else {
                    true
                };
                if done {
                    self.finish_test();
                }
            }
            _ => {}
        }
        invalidate(self.hwnd);
    }

    fn finish_test(&mut self) {
        unsafe {
            KillTimer(self.hwnd, TEST_TICK);
        }
        self.refresh_metrics();
        if let Some(dir) = &self.profile_dir {
            let gui_priv = self.s.metrics_json["rustPrivateMiB"].as_f64().unwrap_or(0.0);
            let surface_ok = self
                .test_surface_result
                .as_ref()
                .is_some_and(|v| v["ok"] == true);
            if !surface_ok {
                self.test_errors.push(format!(
                    "On-demand WebView2 surface test failed: {:?}",
                    self.test_surface_result
                ));
            }
            let report = json!({
                "ok": self.test_errors.is_empty(),
                "engine": "pure-rust-win32-tiny-skia",
                "animationPaints": self.test_animation_paints.len(),
                "animationIntervalsMs": self.test_animation_paints.windows(2)
                    .map(|pair| pair[1].1.duration_since(pair[0].1).as_micros() as f64 / 1000.0)
                    .collect::<Vec<_>>(),
                "guiPrivateMiB": gui_priv,
                "metrics": self.s.metrics_json,
                "webviewCountDuringMain": self.test_webview_count_main,
                "surfaceTest": self.test_surface_result,
                "errors": self.test_errors,
            });
            let _ = fs::write(dir.join("v3-result.json"), report.to_string());
        }
        unsafe {
            DestroyWindow(self.hwnd);
        }
    }

    fn mouse(&self, l: isize, screen: bool) -> (i32, i32) {
        let mut point = coords(l);
        if screen {
            unsafe {
                ScreenToClient(self.hwnd, &mut point);
            }
        }
        (logical(point.x, self.dpi), logical(point.y, self.dpi))
    }

    fn hit_window(&self, l: isize) -> LRESULT {
        let (x, y) = self.mouse(l, true);
        let mut area = RECT::default();
        unsafe {
            GetClientRect(self.hwnd, &mut area);
        }
        let w = logical(area.right, self.dpi);
        let h = logical(area.bottom, self.dpi);
        if !self.max {
            let edge = match (x < 6, x >= w - 6, y < 6, y >= h - 6) {
                (true, _, true, _) => HTTOPLEFT,
                (true, _, _, true) => HTBOTTOMLEFT,
                (_, true, true, _) => HTTOPRIGHT,
                (_, true, _, true) => HTBOTTOMRIGHT,
                (true, _, _, _) => HTLEFT,
                (_, true, _, _) => HTRIGHT,
                (_, _, true, _) => HTTOP,
                (_, _, _, true) => HTBOTTOM,
                _ => 0,
            };
            if edge != 0 {
                return edge as _;
            }
        }
        if y < 38 && self.s.hit(x, y).is_none() {
            HTCAPTION as _
        } else {
            HTCLIENT as _
        }
    }

    pub fn handle(&mut self, msg: u32, w: usize, l: isize) -> Option<isize> {
        unsafe {
            match msg {
                WM_PAINT => {
                    let begin = std::time::Instant::now();
                    let mut ps = PAINTSTRUCT::default();
                    let dc = BeginPaint(self.hwnd, &mut ps);
                    self.draw(dc);
                    EndPaint(self.hwnd, &ps);
                    if self.test_step == 14 {
                        let width = self.s.anim.sidebar_w.round() as i32;
                        if (1..self.s.sidebar).contains(&width)
                            && self.test_animation_paints.last().is_none_or(|item| item.0 != width) {
                            self.test_animation_paints.push((width, begin));
                        }
                    }
                    if self.monitor_running {
                        self.monitor_frames += 1;
                        self.monitor_paint_time += begin.elapsed();
                    }
                }
                WM_SIZE | CHANGE => {
                    if msg == WM_SIZE {
                        self.sync_monitor_timer();
                        self.s.anim.snap(self.anim_targets());
                        self.anim_running = false;
                    }
                    if w != SIZE_MINIMIZED as usize {
                        invalidate(self.hwnd);
                    }
                }
                WM_SHOWWINDOW => self.sync_monitor_timer(),
                WM_SETTINGCHANGE if self.s.theme_mode == "system" => { self.s.dark = system_dark(); self.theme(); invalidate(self.hwnd); }
                WM_DPICHANGED => {
                    let q = &*(l as *const RECT);
                    SetWindowPos(
                        self.hwnd,
                        null_mut(),
                        q.left,
                        q.top,
                        q.right - q.left,
                        q.bottom - q.top,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
                WM_NCHITTEST => return Some(self.hit_window(l)),
                FOCUS_EXISTING => self.show_window(),
                TRAY_MSG => {
                    match l as u32 {
                        WM_LBUTTONUP | WM_LBUTTONDBLCLK => self.show_window(),
                        WM_RBUTTONUP => self.show_window(),
                        _ => {}
                    }
                }
                PASTE_IMAGE => {
                    let dest = Self::capture_temp_path("paste");
                    if let Some(path) = clipboard_image_to_png(self.hwnd, &dest) {
                        self.s.draft.files.push(path.to_string_lossy().into_owned());
                        self.tell(tr("已粘贴剪贴板图片"));
                        invalidate(self.hwnd);
                    }
                }
                WM_SETFOCUS => {
                    if self.s.modal == Modal::Terminal && self.s.inline_target.is_none() {
                        // Keep focus on main HWND for direct PTY keystrokes
                    } else if self.s.inline_target.is_some() {
                        focus_wnd(self.inline);
                    } else if self.s.searching || self.s.modal == Modal::Palette || self.s.popover == Popover::Model {
                        focus_wnd(self.find);
                    } else if self.s.input.w > 0 && self.s.modal == Modal::None {
                        focus_wnd(self.edit);
                    }
                }
                WM_KEYDOWN => {
                    if self.handle_term_keydown(w as u16) {
                        return Some(0);
                    }
                    return None;
                }
                WM_CHAR => {
                    if self.handle_term_char(w as u16) {
                        return Some(0);
                    }
                    return None;
                }
                MEDIA_READY => {
                    if let Some(job) = &self.media_job && let Ok(preview) = job.try_recv() {
                        self.media_job = None;
                        self.s.media.preview = preview;
                        self.s.media.loading = false;
                        invalidate(self.hwnd);
                    }
                }
                WM_MOUSEMOVE => {
                    let (x, y) = self.mouse(l, false);
                    if let Some((last_x, last_y)) = self.s.media.drag {
                        self.s.media.pan_x += (x - last_x) as f32;
                        self.s.media.pan_y += (y - last_y) as f32;
                        self.s.media.drag = Some((x, y));
                        invalidate(self.hwnd);
                        return Some(0);
                    }
                    if self.s.setting_drag.is_some() {
                        self.preview_setting_slider(x);
                        return Some(0);
                    }
                    if self.s.sidebar_dragging {
                        self.s.sidebar = x.clamp(228, 380);
                        self.s.anim.sidebar_w = self.s.sidebar as f32;
                        invalidate(self.hwnd);
                        return Some(0);
                    }
                    if self.s.slider_dragging {
                        let tr = self.s.slider_track;
                        let t = ((x - (tr.x + 16)) as f32 / (tr.w - 32).max(1) as f32).clamp(0.0, 1.0);
                        self.s.slider_drag_val = t;
                        self.s.anim.effort_pos = t;
                        invalidate(self.hwnd);
                        return Some(0);
                    }
                    if self.s.mouse.0 < 0 {
                        let mut t = TRACKMOUSEEVENT {
                            cbSize: size_of::<TRACKMOUSEEVENT>() as _,
                            dwFlags: TME_LEAVE,
                            hwndTrack: self.hwnd,
                            dwHoverTime: 0,
                        };
                        TrackMouseEvent(&mut t);
                    }
                    let side_w = if self.s.collapsed { 0 } else { self.s.sidebar.clamp(228, 380) };
                    let hit = self.s.hit(x, y);
                    if side_w > 0 && (x - side_w).abs() <= 4 && y > 38 {
                        SetCursor(LoadCursorW(null_mut(), IDC_SIZEWE));
                    } else if hit.is_some() {
                        SetCursor(LoadCursorW(null_mut(), IDC_HAND));
                    }
                    if hit != self.s.hover {
                        invalidate(self.hwnd);
                    }
                    self.s.mouse = (x, y);
                }
                WM_MOUSELEAVE => {
                    self.s.mouse = (-1, -1);
                    if self.s.hover.is_some() {
                        invalidate(self.hwnd);
                    }
                }
                WM_LBUTTONDBLCLK => {
                    let (x, y) = self.mouse(l, false);
                    let side_w = if self.s.collapsed { 0 } else { self.s.sidebar.clamp(228, 380) };
                    if side_w > 0 && (x - side_w).abs() <= 5 && y > 38 {
                        self.s.sidebar = 264;
                        invalidate(self.hwnd);
                        return Some(0);
                    }
                }
                WM_RBUTTONUP => {
                    let (x, y) = self.mouse(l, false);
                    if let Some(hit) = self.s.hit(x, y) {
                        match hit {
                            Action::Pick(idx) => {
                                self.open_session_context_menu(idx, x, y);
                                invalidate(self.hwnd);
                                return Some(0);
                            }
                            Action::Copy(idx) | Action::JumpMessage(idx) => {
                                self.open_message_context_menu(idx, x, y);
                                invalidate(self.hwnd);
                                return Some(0);
                            }
                            _ => {}
                        }
                    }
                }
                WM_LBUTTONDOWN => {
                    let (x, y) = self.mouse(l, false);
                    if self.s.modal == Modal::ImagePreview && self.s.media.viewport.hit(x, y) {
                        self.s.media.drag = Some((x, y));
                        SetCapture(self.hwnd);
                        return Some(0);
                    }
                    let side_w = if self.s.collapsed || (self.s.page == Page::Code && self.s.code_immersive) {
                        0
                    } else {
                        self.s.sidebar.clamp(228, 380)
                    };
                    if side_w > 0 && (x - side_w).abs() <= 4 && y > 38 && self.s.modal == Modal::None {
                        self.s.sidebar_dragging = true;
                        SetCapture(self.hwnd);
                        return Some(0);
                    }
                    self.down = self.s.hit(x, y);
                    if let Some(Action::SettingSliderDown(slider)) = &self.down {
                        self.s.setting_drag = Some(slider.clone());
                        self.s.anim.scroll_delta_rem = 0;
                        self.down = None;
                        self.invoke(Action::Noop);
                        SetCapture(self.hwnd);
                        self.preview_setting_slider(x);
                        return Some(0);
                    }
                    if self.down == Some(Action::SliderDown)
                        && !self.s.busy
                        && self.s.session_variants.len() >= 2
                    {
                        let tr = self.s.slider_track;
                        let t = ((x - (tr.x + 16)) as f32 / (tr.w - 32).max(1) as f32).clamp(0.0, 1.0);
                        self.s.slider_dragging = true;
                        self.s.slider_drag_val = t;
                        self.s.anim.effort_pos = t;
                        SetCapture(self.hwnd);
                        invalidate(self.hwnd);
                        return Some(0);
                    }
                    if self.s.modal == Modal::Terminal && self.s.term_viewport.hit(x, y) {
                        focus_wnd(self.hwnd);
                    }
                    if self.s.popover != Popover::None
                        && self.down.is_none()
                    {
                        self.s.popover = Popover::None;
                        self.s.filter.clear();
                        change(self.find, "");
                        self.ensure_anim_timer();
                        invalidate(self.hwnd);
                    }
                    if self.s.choosing
                        && !matches!(self.down, Some(Action::Choose(_) | Action::Model))
                    {
                        self.down = None;
                        self.s.choosing = false;
                        invalidate(self.hwnd);
                    }
                    if self.down.is_none() && self.s.modal == Modal::None && self.s.input.w > 0 {
                        focus_wnd(self.edit);
                    }
                }
                WM_CAPTURECHANGED if self.s.setting_drag.is_some() => {
                    self.s.setting_drag = None;
                    self.send_raw(json!({"op":"settings_load"}));
                }
                WM_CAPTURECHANGED => { self.s.media.drag = None; }
                WM_LBUTTONUP => {
                    if self.s.media.drag.take().is_some() {
                        ReleaseCapture();
                        return Some(0);
                    }
                    if let Some(slider) = self.s.setting_drag.take() {
                        ReleaseCapture();
                        let value = slider.value_at(self.mouse(l, false).0);
                        self.send_raw(json!({"op":"settings_set","path":slider.path,"value":value}));
                        return Some(0);
                    }
                    if self.s.sidebar_dragging {
                        ReleaseCapture();
                        self.s.sidebar_dragging = false;
                        invalidate(self.hwnd);
                        return Some(0);
                    }
                    if self.s.slider_dragging {
                        ReleaseCapture();
                        self.s.slider_dragging = false;
                        let n = self.s.session_variants.len();
                        if n >= 2 {
                            let idx = ((self.s.slider_drag_val.clamp(0.0, 1.0) * (n - 1) as f32).round() as usize).min(n - 1);
                            let effort_id = self.s.session_variants[idx].id.clone();
                            self.s.effort = effort_id.clone();
                            self.send(json!({"op":"effort","effort":effort_id}));
                            self.ensure_anim_timer();
                        }
                        invalidate(self.hwnd);
                        return Some(0);
                    }
                    let (x, y) = self.mouse(l, false);
                    if let Some(id) = self.down.take()
                        && Some(&id) == self.s.hit(x, y).as_ref()
                    {
                        self.invoke(id);
                    }
                }
                WM_MOUSEWHEEL => {
                    self.s.mouse = self.mouse(l, true);
                    let d = (w >> 16) as i16 as i32;
                    let discrete = matches!(self.s.modal, Modal::ImagePreview | Modal::Terminal)
                        || self.s.popover == Popover::Model
                        || (self.s.modal == Modal::None && self.s.mouse.0 < self.s.anim.sidebar_w as i32);
                    if self.s.animations && !self.test_mode && !discrete && d.abs() >= 120 {
                        let first = d / 3;
                        if let Some(p) = self.canvas.as_mut() {
                            ui::scroll(p, &mut self.s, first);
                        }
                        self.s.anim.queue_scroll(d - first, self.s.mouse);
                        self.ensure_anim_timer();
                        invalidate(self.hwnd);
                    } else if let Some(p) = self.canvas.as_mut() {
                        self.s.anim.scroll_delta_rem = 0;
                        ui::scroll(p, &mut self.s, d);
                        invalidate(self.hwnd);
                    }
                }
                WM_TIMER if w == TERM_BLINK => {
                    if self.s.anim.tick_cursor() {
                        invalidate(self.hwnd);
                    }
                }
                WM_TIMER if w == PREVIEW_TICK => {
                    if self.preview_session.is_empty() || IsIconic(self.hwnd) != 0 || IsWindowVisible(self.hwnd) == 0 {
                        self.preview_session.clear();
                        KillTimer(self.hwnd, PREVIEW_TICK);
                    } else {
                        self.send_raw(json!({"op":"session_stats", "id":self.preview_session}));
                    }
                }
                WM_TIMER if w == MONITOR_TICK => {
                    if IsIconic(self.hwnd) != 0 || IsWindowVisible(self.hwnd) == 0 {
                        self.sync_monitor_timer();
                    } else {
                        let elapsed = self.monitor_since.elapsed().as_secs_f64();
                        self.s.monitor_fps = (elapsed > 0.0).then(|| self.monitor_frames as f64 / elapsed);
                        self.s.monitor_paint_ms = (self.monitor_frames > 0).then(|| self.monitor_paint_time.as_secs_f64() * 1000. / self.monitor_frames as f64);
                        self.monitor_paint_time = std::time::Duration::ZERO;
                        self.monitor_since = std::time::Instant::now();
                        self.monitor_frames = 0;
                        if !self.s.monitor_paused || !matches!(self.s.modal, Modal::ResourceMonitor | Modal::TaskManager) {
                            self.sample_monitor();
                        }
                        invalidate(self.hwnd);
                    }
                }
                WM_TIMER if w == NOTE => {
                    KillTimer(self.hwnd, NOTE);
                    self.s.note.clear();
                    invalidate(self.hwnd);
                }
                WM_TIMER if w == TEST_TICK => self.run_test_step(),
                WM_TIMER if w == 502 || w == 503 => {
                    KillTimer(self.hwnd, w);
                    if let Some(dir) = std::env::var_os("CIBYP_USER_DATA") {
                        let path = PathBuf::from(dir).join(format!("sample-{w}.json"));
                        let _ = fs::write(
                            path,
                            crate::profile::snapshot(self.pipe.as_ref(), &self.s),
                        );
                    }
                }
                WM_COMMAND => match (w >> 16) as u32 {
                    EN_CHANGE => self.update_input(l as HWND),
                    EN_SETFOCUS | EN_KILLFOCUS => {
                        invalidate(self.hwnd);
                        invalidate(l as HWND);
                    }
                    _ => return None,
                },
                KEY => self.key(w as _, l as usize),
                crate::pipe::EVENT => self.frames(),
                WM_CLOSE => {
                    if !self.test_mode && self.s.tray_enabled {
                        if self.s.close_to_tray_pref == "always" {
                            self.hide_to_tray();
                            return Some(0);
                        }
                        if self.s.close_to_tray_pref == "ask" && self.s.modal != Modal::CloseToTray {
                            self.open_modal(Modal::CloseToTray);
                            invalidate(self.hwnd);
                            return Some(0);
                        }
                    }
                    self.tray_remove();
                    if !self.test_mode && !self.s.shared && self.s.sessions.iter().any(|s| s.busy) {
                        let ret = MessageBoxW(
                            self.hwnd,
                            wide(tr("有任务正在执行。关闭窗口后，本地服务会在后台继续运行。确定关闭吗？"))
                                .as_ptr(),
                            wide("CIBYP").as_ptr(),
                            MB_YESNO | MB_ICONQUESTION,
                        );
                        if ret != IDYES {
                            return Some(0);
                        }
                    }
                    for (_, mut child) in self.surfaces.drain() {
                        let _ = child.kill();
                    }
                    DestroyWindow(self.hwnd);
                }
                _ => return None,
            }
            Some(0)
        }
    }
}

pub fn window_marker_path(dir: &Path) -> PathBuf {
    dir.join("gui-v3-window.json")
}

pub fn focus_existing_window(dir: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(window_marker_path(dir)) else {
        return false;
    };
    let Ok(data) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    let Some(pid) = data["pid"].as_u64().and_then(|v| u32::try_from(v).ok()) else {
        return false;
    };
    let Some(hwnd_val) = data["hwnd"].as_u64().and_then(|v| usize::try_from(v).ok()) else {
        return false;
    };
    if pid == 0 || pid == std::process::id() || hwnd_val == 0 {
        return false;
    }
    let existing = hwnd_val as HWND;
    unsafe {
        if IsWindow(existing) == 0 {
            return false;
        }
        let mut actual_pid: u32 = 0;
        GetWindowThreadProcessId(existing, &mut actual_pid);
        if actual_pid != pid {
            return false;
        }
        let mut class_buf = [0u16; 64];
        let len = GetClassNameW(existing, class_buf.as_mut_ptr(), class_buf.len() as i32);
        if len <= 0 || String::from_utf16_lossy(&class_buf[..len as usize]) != "CIBYPNativeV3" {
            return false;
        }
        let _ = AllowSetForegroundWindow(pid);
        PostMessageW(existing, FOCUS_EXISTING, 0, 0) != 0
    }
}

pub fn write_window_marker(dir: &Path, hwnd: HWND) {
    let _ = fs::create_dir_all(dir);
    let payload = json!({
        "pid": std::process::id(),
        "hwnd": hwnd as usize,
    });
    let _ = fs::write(window_marker_path(dir), payload.to_string());
}

pub fn clear_window_marker(dir: &Path) {
    let path = window_marker_path(dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(data) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    if data["pid"].as_u64() == Some(std::process::id() as u64) {
        let _ = fs::remove_file(path);
    }
}
