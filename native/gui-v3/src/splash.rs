// SPDX-License-Identifier: GPL-3.0-or-later
//! Pure-Rust native Win32 + tiny-skia Splash screen aligned visually and functionally
//! with V1/V2 `src/renderer/pages/splash.html`. Zero WebView2, zero extra crates.
use crate::paint::{
    CENTER, Canvas, Ink, LEFT, NORMAL, R, RIGHT, SEMIBOLD, WRAP, mix_color, parse_hex_color,
    px, r, system_dark, wide,
};
use serde_json::Value;
use std::{
    cell::RefCell,
    fs,
    path::Path,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{Dwm::*, Gdi::*},
    System::LibraryLoader::GetModuleHandleW,
    UI::{Controls::WM_MOUSELEAVE, HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

pub const SPLASH_EVENT: u32 = WM_APP + 45;
pub const EVT_RESET_CSS: usize = 1;
pub const EVT_EMERGENCY_HOST: usize = 2;
pub const EVT_RETRY: usize = 3;
pub const EVT_CLOSE: usize = 4;
pub const EVT_HOLD_RELEASED: usize = 5;

const TIMER_FALLBACK: usize = 1;
const TIMER_GRACE: usize = 2;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SplashBtn {
    ResetCss,
    EmergencyHost,
    Retry,
    Close,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum CssResetState {
    Idle,
    Resetting,
    Done,
}

#[derive(Clone, Debug)]
pub struct SplashConfig {
    pub dark: bool,
    pub bg: Ink,
    pub accent: Ink,
    pub fg: Ink,
    pub spin_bg: Ink,
    pub version: String,
    pub git_hash: String,
    pub language: String,
    pub vm_mode: bool,
    pub has_custom_css: bool,
}

impl Default for SplashConfig {
    fn default() -> Self {
        let dark = true;
        let bg = 0x17181d;
        let fg = 0xe6e8ef;
        Self {
            dark,
            bg,
            accent: 0x4f8cff,
            fg,
            spin_bg: mix_color(bg, fg, 0.18),
            version: String::new(),
            git_hash: String::new(),
            language: "zh".into(),
            vm_mode: false,
            has_custom_css: false,
        }
    }
}

impl SplashConfig {
    pub fn load(user_data: &Path) -> Self {
        let settings: Value = fs::read_to_string(user_data.join("data").join("settings.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(Value::Null);
        let th = &settings["theme"];
        let mode = th["mode"].as_str().unwrap_or("system");
        let dark = match mode {
            "dark" => true,
            "light" => false,
            _ => system_dark(),
        };
        let accent = th["accentColor"]
            .as_str()
            .and_then(parse_hex_color)
            .unwrap_or(0x4f8cff);
        let bg = th["backgroundColor"]
            .as_str()
            .and_then(parse_hex_color)
            .unwrap_or(if dark { 0x17181d } else { 0xf5f7fa });
        let fg = if dark { 0xe6e8ef } else { 0x2a2d35 };
        let spin_bg = mix_color(bg, fg, 0.18);
        let has_custom_css = th["customCssEnabled"].as_bool() == Some(true)
            && th["customCss"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty());
        let vm_mode = settings["runtime"]["location"].as_str() == Some("vm");
        let language = settings["language"]
            .as_str()
            .unwrap_or("zh")
            .split('-')
            .next()
            .unwrap_or("zh")
            .to_owned();

        let (version, git_hash) = crate::assets::root()
            .map(|root| {
                let ver = fs::read_to_string(root.join("package.json"))
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .and_then(|v| v["version"].as_str().map(str::to_owned))
                    .map(|v| format!("v{}", v.split('+').next().unwrap_or(&v)))
                    .unwrap_or_default();
                let hash = fs::read_to_string(root.join("build-info.json"))
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .and_then(|v| v["gitHash"].as_str().map(str::to_owned))
                    .unwrap_or_default();
                (ver, hash)
            })
            .unwrap_or_default();

        Self {
            dark,
            bg,
            accent,
            fg,
            spin_bg,
            version,
            git_hash,
            language,
            vm_mode,
            has_custom_css,
        }
    }
}

pub struct SplashState {
    pub cfg: SplashConfig,
    pub vm_progress: u32,
    pub vm_detail: String,
    pub vm_log: String,
    pub vm_error: String,
    pub vm_failed: bool,
    pub vm_fallback_secs: Option<u32>,
    pub startup_failed: bool,
    pub startup_note: String,
    pub spin_deg: f32,
    pub elapsed_secs: f32,
    pub css_state: CssResetState,
    pub held_by_user: bool,
    pub css_grace_until: Option<Instant>,
    pub hover_btn: Option<SplashBtn>,
    pub hits: Vec<(R, SplashBtn)>,
}

impl SplashState {
    pub fn new(cfg: SplashConfig) -> Self {
        let vm_detail = if cfg.vm_mode {
            vm_phase_label(&cfg.language, "idle").to_owned()
        } else {
            String::new()
        };
        let css_grace_until = cfg
            .has_custom_css
            .then(|| Instant::now() + Duration::from_secs(2));
        Self {
            cfg,
            vm_progress: 0,
            vm_detail,
            vm_log: String::new(),
            vm_error: String::new(),
            vm_failed: false,
            vm_fallback_secs: None,
            startup_failed: false,
            startup_note: String::new(),
            spin_deg: 0.0,
            elapsed_secs: 0.0,
            css_state: CssResetState::Idle,
            held_by_user: false,
            css_grace_until,
            hover_btn: None,
            hits: Vec::new(),
        }
    }

    pub fn desired_size(&self) -> (i32, i32) {
        if self.cfg.vm_mode || self.startup_failed {
            (540, 440)
        } else {
            (420, 300)
        }
    }

    pub fn is_spinning(&self) -> bool {
        !self.vm_failed && !self.startup_failed
    }

    pub fn is_holding(&self) -> bool {
        self.held_by_user
            || self
                .css_grace_until
                .is_some_and(|deadline| Instant::now() < deadline)
    }

    pub fn advance(&mut self, dt_secs: f32) {
        if !self.is_spinning() {
            return;
        }
        let dt = dt_secs.clamp(0.0, 0.1);
        self.elapsed_secs += dt;
        self.spin_deg = (self.spin_deg + dt * 360.0 / 0.9) % 360.0;
    }

    pub fn apply_vm_event(&mut self, channel: &str, data: &Value) {
        match channel {
            "vm:init" => {
                if let Some(mode) = data["vmMode"].as_bool() {
                    self.cfg.vm_mode = mode;
                }
                if self.cfg.vm_mode {
                    let inst = &data["status"]["inst"];
                    if let Some(p) = inst["progress"].as_f64() {
                        self.vm_progress = p.round().clamp(0.0, 100.0) as u32;
                    }
                    let st = inst["state"].as_str().unwrap_or("idle");
                    self.vm_detail = inst["detail"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| vm_phase_label(&self.cfg.language, st))
                        .to_owned();
                }
            }
            "vm:state" => {
                if !self.cfg.vm_mode {
                    return;
                }
                if let Some(p) = data["progress"].as_f64() {
                    self.vm_progress = p.round().clamp(0.0, 100.0) as u32;
                }
                let st = data["state"].as_str().unwrap_or("");
                if st != "failed" {
                    self.vm_failed = false;
                    self.vm_error.clear();
                    self.vm_fallback_secs = None;
                }
                if st == "ready" {
                    self.vm_progress = 100;
                    self.vm_detail = copy_vm_ready(&self.cfg.language).to_owned();
                } else {
                    self.vm_detail = data["detail"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| vm_phase_label(&self.cfg.language, st))
                        .to_owned();
                }
            }
            "vm:serial" => {
                if let Some(text) = data.as_str() {
                    self.set_log(text);
                }
            }
            "vm:boot-begin" => {
                if self.cfg.vm_mode {
                    self.vm_detail = copy_vm_title(&self.cfg.language).to_owned();
                }
            }
            "vm:boot-ready" => {
                self.vm_progress = 100;
                self.vm_failed = false;
                self.vm_error.clear();
                self.vm_fallback_secs = None;
                self.vm_detail = copy_vm_ready(&self.cfg.language).to_owned();
            }
            "vm:boot-failed" => {
                self.cfg.vm_mode = true;
                self.vm_failed = true;
                self.vm_progress = 0;
                self.vm_error = data["message"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or(copy_vm_failed_default(&self.cfg.language))
                    .to_owned();
                if let Some(tail) = data["serialTail"].as_str() {
                    let start = tail.len().saturating_sub(800);
                    let slice = &tail[tail
                        .char_indices()
                        .find(|&(idx, _)| idx >= start)
                        .map(|(idx, _)| idx)
                        .unwrap_or(0)..];
                    self.set_log(slice);
                }
                self.vm_detail = copy_vm_stopped(&self.cfg.language).to_owned();
                self.vm_fallback_secs = Some(20);
            }
            "vm:error" if self.cfg.vm_mode => {
                let msg = data["message"].as_str().unwrap_or("");
                self.set_log(&format!("[error] {msg}"));
            }
            _ => {}
        }
    }

    fn set_log(&mut self, text: &str) {
        if let Some(last) = text
            .lines()
            .map(str::trim)
            .rfind(|line| !line.is_empty())
        {
            if last.chars().count() > 220 {
                let tail: String = last
                    .chars()
                    .rev()
                    .take(220)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect();
                self.vm_log = tail;
            } else {
                self.vm_log = last.to_owned();
            }
        }
    }

    pub fn set_startup_failed(&mut self, message: &str) {
        self.startup_failed = true;
        self.vm_failed = false;
        self.vm_fallback_secs = None;
        self.vm_error = message.to_owned();
        self.vm_detail = copy_startup(&self.cfg.language)[1].to_owned();
        self.startup_note.clear();
    }

    pub fn set_retrying(&mut self) {
        self.startup_failed = false;
        self.vm_error.clear();
        self.vm_detail = copy_startup(&self.cfg.language)[4].to_owned();
    }

    pub fn render(&mut self, p: &mut Canvas, w: i32, h: i32) {
        self.hits.clear();
        let bg = self.cfg.bg;
        let fg = self.cfg.fg;
        let accent = self.cfg.accent;
        let spin_bg = self.cfg.spin_bg;
        let top_left = mix_color(bg, 0xffffff, 0.06);
        let muted = mix_color(bg, fg, 0.45);
        let sub = mix_color(bg, fg, 0.70);
        let strong = mix_color(bg, fg, 0.85);
        let border = mix_color(bg, fg, 0.14);

        p.linear_gradient_rect(r(0, 0, w, h), top_left, bg);
        p.fill(r(0, 0, w, 1), border);
        p.fill(r(0, h - 1, w, 1), border);
        p.fill(r(0, 0, 1, h), border);
        p.fill(r(w - 1, 0, 1, h), border);

        if !self.cfg.git_hash.is_empty() {
            p.mono_text(r(0, 20, w, 16), &self.cfg.git_hash, 11, NORMAL, muted, CENTER);
        }

        let show_panel = self.cfg.vm_mode || self.startup_failed;
        let spinner_shown = self.is_spinning();
        let panel_h = if show_panel {
            if self.vm_error.is_empty() { 132 } else { 196 }
        } else {
            0
        };
        let stack_h = 88 + 18 + 24 + if spinner_shown { 18 + 26 } else { 0 } + if show_panel { 18 + panel_h } else { 0 };
        let mut cy = ((h - stack_h) / 2).max(40);

        let icon_r = r((w - 88) / 2, cy, 88, 88);
        p.shadow_modal(icon_r, 22, self.cfg.dark);
        p.draw_app_logo(icon_r, 22);
        cy += 88 + 18;

        p.text(
            r(24, cy, w - 48, 24),
            "Could I Be Your Partner",
            17,
            SEMIBOLD,
            fg,
            CENTER,
        );
        cy += 24;

        if spinner_shown {
            cy += 18;
            let pulse = 0.70 + 0.30 * (self.elapsed_secs * std::f32::consts::TAU / 0.9).cos();
            p.spinner_ring(w / 2, cy + 13, 26, 3, spin_bg, accent, self.spin_deg, pulse);
            cy += 26;
        }

        if show_panel {
            cy += 18;
            let px0 = 34;
            let pw = (w - 68).max(200);
            let title = if self.startup_failed {
                copy_startup(&self.cfg.language)[0]
            } else {
                copy_vm_title(&self.cfg.language)
            };
            p.text(r(px0, cy, pw - 52, 18), title, 12, SEMIBOLD, strong, LEFT);
            if !self.startup_failed {
                p.mono_text(
                    r(px0 + pw - 52, cy, 52, 18),
                    &format!("{}%", self.vm_progress),
                    11,
                    NORMAL,
                    sub,
                    RIGHT,
                );
            }
            cy += 26;

            if !self.startup_failed {
                let bar = r(px0, cy, pw, 6);
                p.round(bar, 3, spin_bg);
                let fill_w = (pw * self.vm_progress as i32 / 100).clamp(0, pw);
                if fill_w > 0 {
                    p.round(r(px0, cy, fill_w, 6), 3, accent);
                }
                cy += 14;
            }

            if !self.vm_detail.is_empty() {
                p.text(r(px0, cy, pw, 16), &self.vm_detail, 11, NORMAL, sub, LEFT);
                cy += 20;
            }

            if !self.vm_log.is_empty() {
                p.mono_text(
                    r(px0, cy, pw, 16),
                    &self.vm_log,
                    10,
                    NORMAL,
                    mix_color(bg, fg, 0.58),
                    LEFT,
                );
                cy += 20;
            }

            if !self.vm_error.is_empty() {
                let err_r = r(px0, cy, pw, 54);
                p.text(err_r, &self.vm_error, 11, NORMAL, 0xff6b6b, WRAP);
                cy += 60;
            }

            if self.startup_failed {
                let copy = copy_startup(&self.cfg.language);
                let w1 = (p.width_of(copy[2], 11, NORMAL) + 22).max(68);
                let w2 = (p.width_of(copy[3], 11, NORMAL) + 22).max(68);
                let bx = (w - (w1 + 8 + w2)) / 2;
                self.draw_btn(p, r(bx, cy + 4, w1, 26), copy[2], SplashBtn::Retry, false);
                self.draw_btn(p, r(bx + w1 + 8, cy + 4, w2, 26), copy[3], SplashBtn::Close, false);
            } else {
                let lbl = copy_vm_fallback(&self.cfg.language);
                let bw = (p.width_of(lbl, 11, NORMAL) + 22).min(pw);
                let bx = (w - bw) / 2;
                self.draw_btn(p, r(bx, cy + 4, bw, 26), lbl, SplashBtn::EmergencyHost, false);
                let note = if let Some(secs) = self.vm_fallback_secs {
                    copy_vm_countdown(&self.cfg.language, secs)
                } else {
                    self.startup_note.clone()
                };
                if !note.is_empty() {
                    p.text(r(px0, cy + 34, pw, 16), &note, 10, NORMAL, muted, CENTER);
                }
            }
        }

        if !self.cfg.version.is_empty() {
            p.text(r(18, h - 28, 160, 16), &self.cfg.version, 11, NORMAL, muted, LEFT);
        }

        let css_copy = copy_css_rescue(&self.cfg.language);
        let css_label = match self.css_state {
            CssResetState::Idle => css_copy[0],
            CssResetState::Resetting => css_copy[1],
            CssResetState::Done => css_copy[2],
        };
        let cw = (p.width_of(css_label, 11, NORMAL) + 18).max(76);
        let btn_r = r(w - 14 - cw, h - 32, cw, 22);
        self.draw_btn(p, btn_r, css_label, SplashBtn::ResetCss, self.cfg.has_custom_css);
    }

    fn draw_btn(&mut self, p: &mut Canvas, b: R, label: &str, id: SplashBtn, highlight: bool) {
        let hovered = self.hover_btn == Some(id);
        let outline = if highlight || hovered {
            self.cfg.accent
        } else {
            self.cfg.spin_bg
        };
        let fill = if hovered {
            mix_color(self.cfg.bg, self.cfg.accent, 0.14)
        } else {
            mix_color(self.cfg.bg, 0xffffff, if self.cfg.dark { 0.03 } else { 0.0 })
        };
        let ink = mix_color(self.cfg.bg, self.cfg.fg, if highlight || hovered { 1.0 } else { 0.78 });
        p.panel(b, 7, outline, fill);
        p.text(b, label, 11, NORMAL, ink, CENTER);
        self.hits.push((b, id));
    }

    pub fn hit(&self, x: i32, y: i32) -> Option<SplashBtn> {
        self.hits
            .iter()
            .rev()
            .find(|(rect, _)| rect.hit(x, y))
            .map(|(_, id)| *id)
    }
}

fn copy_startup(lang: &str) -> [&'static str; 5] {
    [
        crate::i18n::tr_for(lang, "v3.splash.initFailedTitle"),
        crate::i18n::tr_for(lang, "v3.splash.initFailedBody"),
        crate::i18n::tr_for(lang, "v3.splash.retry"),
        crate::i18n::tr_for(lang, "v3.splash.close"),
        crate::i18n::tr_for(lang, "v3.splash.loading"),
    ]
}

fn copy_css_rescue(lang: &str) -> [&'static str; 3] {
    [
        crate::i18n::tr_for(lang, "v3.splash.cssReset"),
        crate::i18n::tr_for(lang, "v3.splash.cssResetting"),
        crate::i18n::tr_for(lang, "v3.splash.cssDone"),
    ]
}

fn vm_phase_label(lang: &str, state: &str) -> &'static str {
    let key = match state {
        "checking" => "v3.splash.vmChecking",
        "booting" => "v3.splash.vmBooting",
        "restoring" => "v3.splash.vmRestoring",
        "saving" => "v3.splash.vmSaving",
        "preparing" => "v3.splash.vmPreparing",
        "ready" => "v3.splash.vmReady",
        "failed" => "v3.splash.vmFailed",
        "stopping" => "v3.splash.vmStopping",
        _ => "v3.splash.vmWaiting",
    };
    crate::i18n::tr_for(lang, key)
}

fn copy_vm_title(lang: &str) -> &'static str {
    crate::i18n::tr_for(lang, "v3.splash.vmTitle")
}

fn copy_vm_ready(lang: &str) -> &'static str {
    crate::i18n::tr_for(lang, "v3.splash.vmReadyNote")
}

fn copy_vm_fallback(lang: &str) -> &'static str {
    crate::i18n::tr_for(lang, "v3.splash.vmFallback")
}

fn copy_vm_failed_default(lang: &str) -> &'static str {
    crate::i18n::tr_for(lang, "v3.splash.vmFailedDefault")
}

fn copy_vm_stopped(lang: &str) -> &'static str {
    crate::i18n::tr_for(lang, "v3.splash.vmStopped")
}

fn copy_vm_countdown(lang: &str, secs: u32) -> String {
    crate::i18n::tf_for(lang, "v3.splash.vmCountdown", &[("secs", &secs.to_string())])
}

struct SplashHost {
    hwnd: HWND,
    owner: HWND,
    dpi: i32,
    state: SplashState,
    canvas: Option<Canvas>,
    last_tick: Instant,
    fallback_timer: bool,
    grace_timer: bool,
}

thread_local! {
    static SPLASH: RefCell<Option<SplashHost>> = const { RefCell::new(None) };
    static CLASS_REGISTERED: RefCell<bool> = const { RefCell::new(false) };
}

impl SplashHost {
    fn sync_window_size(&mut self) {
        let (lw, lh) = self.state.desired_size();
        let pw = px(lw, self.dpi);
        let ph = px(lh, self.dpi);
        unsafe {
            let mut rc = RECT::default();
            GetWindowRect(self.hwnd, &mut rc);
            if rc.right - rc.left == pw && rc.bottom - rc.top == ph {
                return;
            }
            let mut work = RECT::default();
            SystemParametersInfoW(SPI_GETWORKAREA, 0, (&mut work as *mut RECT).cast(), 0);
            let x = (work.left + work.right - pw) / 2;
            let y = (work.bottom + work.top - ph) / 2;
            SetWindowPos(
                self.hwnd,
                HWND_TOPMOST,
                x,
                y,
                pw,
                ph,
                SWP_NOACTIVATE,
            );
            let rad = px(16, self.dpi) * 2;
            let rgn = CreateRoundRectRgn(0, 0, pw + 1, ph + 1, rad, rad);
            SetWindowRgn(self.hwnd, rgn, 1);
            self.canvas = None;
            InvalidateRect(self.hwnd, null(), 0);
        }
    }

    fn draw(&mut self, hdc: HDC) {
        let (lw, lh) = self.state.desired_size();
        let pw = px(lw, self.dpi);
        let ph = px(lh, self.dpi);
        if self.canvas.as_ref().is_none_or(|c| c.width != pw || c.height != ph) {
            self.canvas = Canvas::new(pw, ph, self.dpi);
        }
        if let Some(c) = self.canvas.as_mut() {
            self.state.render(c, lw, lh);
            c.present(hdc);
        }
    }

    fn logical_pt(&self, l: LPARAM, screen: bool) -> (i32, i32) {
        let mut pt = POINT {
            x: l as i16 as i32,
            y: (l >> 16) as i16 as i32,
        };
        if screen {
            unsafe {
                ScreenToClient(self.hwnd, &mut pt);
            }
        }
        (
            (pt.x as f32 * 96.0 / self.dpi.max(96) as f32).round() as i32,
            (pt.y as f32 * 96.0 / self.dpi.max(96) as f32).round() as i32,
        )
    }

    fn sync_timers(&mut self) {
        unsafe {
            let need_fallback = self.state.vm_fallback_secs.is_some();
            if need_fallback && !self.fallback_timer {
                SetTimer(self.hwnd, TIMER_FALLBACK, 1000, None);
                self.fallback_timer = true;
            } else if !need_fallback && self.fallback_timer {
                KillTimer(self.hwnd, TIMER_FALLBACK);
                self.fallback_timer = false;
            }
            let need_grace = self.state.css_grace_until.is_some();
            if need_grace && !self.grace_timer {
                SetTimer(self.hwnd, TIMER_GRACE, 250, None);
                self.grace_timer = true;
            } else if !need_grace && self.grace_timer {
                KillTimer(self.hwnd, TIMER_GRACE);
                self.grace_timer = false;
            }
        }
    }
}

unsafe extern "system" fn splash_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_ERASEBKGND => return 1,
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let dc = BeginPaint(hwnd, &mut ps);
                SPLASH.with(|cell| {
                    if let Ok(mut guard) = cell.try_borrow_mut()
                        && let Some(host) = guard.as_mut()
                    {
                        host.draw(dc);
                    }
                });
                EndPaint(hwnd, &ps);
                return 0;
            }
            WM_NCHITTEST => {
                let is_btn = SPLASH.with(|cell| {
                    cell.try_borrow().ok().and_then(|guard| {
                        let host = guard.as_ref()?;
                        let (x, y) = host.logical_pt(l, true);
                        host.state.hit(x, y)
                    })
                });
                return if is_btn.is_some() { HTCLIENT } else { HTCAPTION } as LRESULT;
            }
            WM_MOUSEMOVE => {
                let (changed, is_btn, release_evt) = SPLASH.with(|cell| {
                    let Ok(mut guard) = cell.try_borrow_mut() else {
                        return (false, false, false);
                    };
                    let Some(host) = guard.as_mut() else {
                        return (false, false, false);
                    };
                    let (x, y) = host.logical_pt(l, false);
                    let next = host.state.hit(x, y);
                    let changed = next != host.state.hover_btn;
                    let was_hold = host.state.held_by_user;
                    host.state.hover_btn = next;
                    host.state.held_by_user = next == Some(SplashBtn::ResetCss);
                    let mut tme = TRACKMOUSEEVENT {
                        cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    TrackMouseEvent(&mut tme);
                    (changed, next.is_some(), was_hold && !host.state.held_by_user)
                });
                if is_btn {
                    SetCursor(LoadCursorW(null_mut(), IDC_HAND));
                }
                if changed {
                    InvalidateRect(hwnd, null(), 0);
                }
                if release_evt {
                    post_owner(EVT_HOLD_RELEASED);
                }
                return 0;
            }
            WM_MOUSELEAVE => {
                let (changed, release_evt) = SPLASH.with(|cell| {
                    let Ok(mut guard) = cell.try_borrow_mut() else {
                        return (false, false);
                    };
                    let Some(host) = guard.as_mut() else {
                        return (false, false);
                    };
                    let changed = host.state.hover_btn.take().is_some();
                    let was_hold = host.state.held_by_user;
                    host.state.held_by_user = false;
                    (changed, was_hold)
                });
                if changed {
                    InvalidateRect(hwnd, null(), 0);
                }
                if release_evt {
                    post_owner(EVT_HOLD_RELEASED);
                }
                return 0;
            }
            WM_LBUTTONUP => {
                let (evt, owner) = SPLASH.with(|cell| {
                    let Ok(mut guard) = cell.try_borrow_mut() else {
                        return (None, null_mut());
                    };
                    let Some(host) = guard.as_mut() else {
                        return (None, null_mut());
                    };
                    let (x, y) = host.logical_pt(l, false);
                    let clicked = host.state.hit(x, y);
                    let evt = match clicked {
                        Some(SplashBtn::ResetCss) => {
                            host.state.css_state = CssResetState::Resetting;
                            InvalidateRect(hwnd, null(), 0);
                            Some(EVT_RESET_CSS)
                        }
                        Some(SplashBtn::EmergencyHost) => {
                            host.state.vm_fallback_secs = None;
                            host.state.startup_note =
                                crate::i18n::tr_for(&host.state.cfg.language, "v3.splash.startingHost").into();
                            host.sync_timers();
                            InvalidateRect(hwnd, null(), 0);
                            Some(EVT_EMERGENCY_HOST)
                        }
                        Some(SplashBtn::Retry) => Some(EVT_RETRY),
                        Some(SplashBtn::Close) => Some(EVT_CLOSE),
                        None => None,
                    };
                    (evt, host.owner)
                });
                if let Some(code) = evt
                    && !owner.is_null()
                {
                    PostMessageW(owner, SPLASH_EVENT, code, 0);
                }
                return 0;
            }
            WM_TIMER if w == TIMER_FALLBACK => {
                let fire = SPLASH.with(|cell| {
                    let Ok(mut guard) = cell.try_borrow_mut() else {
                        return false;
                    };
                    let Some(host) = guard.as_mut() else {
                        return false;
                    };
                    let trigger = if let Some(left) = host.state.vm_fallback_secs.as_mut() {
                        if *left <= 1 {
                            host.state.vm_fallback_secs = None;
                            true
                        } else {
                            *left -= 1;
                            false
                        }
                    } else {
                        false
                    };
                    host.sync_timers();
                    InvalidateRect(hwnd, null(), 0);
                    trigger
                });
                if fire {
                    post_owner(EVT_EMERGENCY_HOST);
                }
                return 0;
            }
            WM_TIMER if w == TIMER_GRACE => {
                let release = SPLASH.with(|cell| {
                    let Ok(mut guard) = cell.try_borrow_mut() else {
                        return false;
                    };
                    let Some(host) = guard.as_mut() else {
                        return false;
                    };
                    if host
                        .state
                        .css_grace_until
                        .is_some_and(|d| Instant::now() >= d)
                    {
                        host.state.css_grace_until = None;
                        host.sync_timers();
                        return true;
                    }
                    false
                });
                if release {
                    post_owner(EVT_HOLD_RELEASED);
                }
                return 0;
            }
            _ => {}
        }
        DefWindowProcW(hwnd, msg, w, l)
    }
}

fn post_owner(code: usize) {
    let owner = SPLASH.with(|cell| cell.try_borrow().ok().and_then(|g| g.as_ref().map(|h| h.owner)));
    if let Some(hwnd) = owner
        && !hwnd.is_null()
    {
        unsafe {
            PostMessageW(hwnd, SPLASH_EVENT, code, 0);
        }
    }
}

pub fn open(owner: HWND, user_data: &Path) -> bool {
    close();
    let cfg = SplashConfig::load(user_data);
    let state = SplashState::new(cfg);
    let (lw, lh) = state.desired_size();
    unsafe {
        let module = GetModuleHandleW(null());
        let name = wide("CIBYPNativeSplash");
        CLASS_REGISTERED.with(|flag| {
            if !*flag.borrow() {
                let class = WNDCLASSW {
                    lpfnWndProc: Some(splash_proc),
                    hInstance: module,
                    hCursor: LoadCursorW(null_mut(), IDC_ARROW),
                    lpszClassName: name.as_ptr(),
                    ..Default::default()
                };
                if RegisterClassW(&class) != 0 {
                    *flag.borrow_mut() = true;
                }
            }
        });
        let dpi = GetDpiForSystem().max(96) as i32;
        let pw = px(lw, dpi);
        let ph = px(lh, dpi);
        let mut work = RECT::default();
        SystemParametersInfoW(SPI_GETWORKAREA, 0, (&mut work as *mut RECT).cast(), 0);
        let x = (work.left + work.right - pw) / 2;
        let y = (work.bottom + work.top - ph) / 2;
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            name.as_ptr(),
            wide("Could I Be Your Partner").as_ptr(),
            WS_POPUP | WS_CLIPCHILDREN,
            x,
            y,
            pw,
            ph,
            null_mut(),
            null_mut(),
            module,
            null(),
        );
        if hwnd.is_null() {
            return false;
        }
        let round_pref: u32 = 2; // DWMWCP_ROUND
        DwmSetWindowAttribute(hwnd, 33, (&round_pref as *const u32).cast(), 4);
        let rad = px(16, dpi) * 2;
        let rgn = CreateRoundRectRgn(0, 0, pw + 1, ph + 1, rad, rad);
        SetWindowRgn(hwnd, rgn, 1);

        let mut host = SplashHost {
            hwnd,
            owner,
            dpi,
            state,
            canvas: None,
            last_tick: Instant::now(),
            fallback_timer: false,
            grace_timer: false,
        };
        host.sync_timers();
        SPLASH.with(|cell| *cell.borrow_mut() = Some(host));
        ShowWindow(hwnd, SW_SHOW);
        ShowWindow(hwnd, SW_SHOW);
        UpdateWindow(hwnd);
        true
    }
}

pub fn close() {
    let hwnd = SPLASH.with(|cell| cell.borrow_mut().take().map(|h| h.hwnd));
    if let Some(hwnd) = hwnd {
        unsafe {
            KillTimer(hwnd, TIMER_FALLBACK);
            KillTimer(hwnd, TIMER_GRACE);
            DestroyWindow(hwnd);
        }
    }
}

pub fn focus() {
    SPLASH.with(|cell| {
        if let Ok(guard) = cell.try_borrow()
            && let Some(host) = guard.as_ref()
        {
            unsafe {
                ShowWindow(host.hwnd, SW_SHOW);
                SetForegroundWindow(host.hwnd);
            }
        }
    });
}

pub fn tick() {
    SPLASH.with(|cell| {
        if let Ok(mut guard) = cell.try_borrow_mut()
            && let Some(host) = guard.as_mut()
            && host.state.is_spinning()
        {
            let now = Instant::now();
            let dt = now.duration_since(host.last_tick).as_secs_f32();
            host.last_tick = now;
            host.state.advance(dt);
            unsafe {
                InvalidateRect(host.hwnd, null(), 0);
                UpdateWindow(host.hwnd);
            }
        }
    });
}

pub fn is_spinning() -> bool {
    SPLASH.with(|cell| {
        cell.try_borrow()
            .ok()
            .and_then(|g| g.as_ref().map(|h| h.state.is_spinning()))
            .unwrap_or(false)
    })
}

pub fn is_holding() -> bool {
    SPLASH.with(|cell| {
        cell.try_borrow()
            .ok()
            .and_then(|g| g.as_ref().map(|h| h.state.is_holding()))
            .unwrap_or(false)
    })
}

pub fn is_vm_mode() -> bool {
    SPLASH.with(|cell| {
        cell.try_borrow()
            .ok()
            .and_then(|g| g.as_ref().map(|h| h.state.cfg.vm_mode))
            .unwrap_or(false)
    })
}

pub fn apply_vm_event(channel: &str, data: &Value) {
    SPLASH.with(|cell| {
        if let Ok(mut guard) = cell.try_borrow_mut()
            && let Some(host) = guard.as_mut()
        {
            host.state.apply_vm_event(channel, data);
            host.sync_window_size();
            host.sync_timers();
            unsafe {
                InvalidateRect(host.hwnd, null(), 0);
            }
        }
    });
}

pub fn set_startup_ready() {
    SPLASH.with(|cell| {
        if let Ok(mut guard) = cell.try_borrow_mut()
            && let Some(host) = guard.as_mut()
        {
            host.state.startup_note =
                crate::i18n::tr_for(&host.state.cfg.language, "v3.splash.preloaded").into();
            unsafe {
                InvalidateRect(host.hwnd, null(), 0);
            }
        }
    });
}

pub fn set_startup_failed(message: &str) {
    SPLASH.with(|cell| {
        if let Ok(mut guard) = cell.try_borrow_mut()
            && let Some(host) = guard.as_mut()
        {
            host.state.set_startup_failed(message);
            host.sync_window_size();
            host.sync_timers();
            unsafe {
                InvalidateRect(host.hwnd, null(), 0);
            }
        }
    });
}

pub fn set_retrying() {
    SPLASH.with(|cell| {
        if let Ok(mut guard) = cell.try_borrow_mut()
            && let Some(host) = guard.as_mut()
        {
            host.state.set_retrying();
            host.sync_window_size();
            unsafe {
                InvalidateRect(host.hwnd, null(), 0);
            }
        }
    });
}

pub fn set_css_reset_done(ok: bool) {
    SPLASH.with(|cell| {
        if let Ok(mut guard) = cell.try_borrow_mut()
            && let Some(host) = guard.as_mut()
        {
            host.state.css_state = if ok {
                host.state.cfg.has_custom_css = false;
                host.state.css_grace_until = None;
                host.state.held_by_user = false;
                CssResetState::Done
            } else {
                CssResetState::Idle
            };
            host.sync_timers();
            unsafe {
                InvalidateRect(host.hwnd, null(), 0);
            }
        }
    });
}
