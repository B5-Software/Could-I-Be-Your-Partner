// SPDX-License-Identifier: GPL-3.0-or-later
//! Native 32-bit back buffer. GDI shapes text and tiny-skia paints crisp geometry,
//! Tabler icons, procedural landscapes, toggle switches, context rings and charts.
use resvg::{tiny_skia as sk, usvg};
use std::{collections::HashMap, fs::File, mem::size_of, ptr::null_mut, sync::OnceLock};
use windows_sys::Win32::{Foundation::*, Graphics::Gdi::*};

include!(concat!(env!("OUT_DIR"), "/icons.rs"));
mod markdown;
pub mod syntax;
mod cas;
pub use cas::number as cas_number;
mod prose;
mod transcript;
pub use transcript::TextSelection;
mod text;
pub use prose::{draw_markdown, layout_markdown, measure_markdown};
pub const LICENSE: &str = include_str!(concat!(env!("OUT_DIR"), "/tabler-license.txt"));
pub type Ink = u32;

pub fn swap(c: Ink) -> u32 {
    (c & 255) << 16 | (c & 0xff00) | (c >> 16 & 255)
}
pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}
pub fn parse_hex_color(raw: &str) -> Option<Ink> {
    let hex = raw.trim().strip_prefix('#')?;
    if hex.len() != 6 {
        return None;
    }
    u32::from_str_radix(hex, 16).ok()
}

#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub struct R {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}
pub fn r(x: i32, y: i32, w: i32, h: i32) -> R {
    R { x, y, w, h }
}
impl R {
    pub fn hit(self, x: i32, y: i32) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
    pub fn pad(self, a: i32) -> Self {
        r(self.x + a, self.y + a, self.w - 2 * a, self.h - 2 * a)
    }
    pub fn bottom(self) -> i32 {
        self.y + self.h
    }
    pub fn right(self) -> i32 {
        self.x + self.w
    }
    pub fn center(self, s: i32) -> Self {
        r(self.x + (self.w - s) / 2, self.y + (self.h - s) / 2, s, s)
    }
}
pub fn px(v: i32, dpi: i32) -> i32 {
    (v as f32 * dpi as f32 / 96.).round() as i32
}
pub fn logical(v: i32, dpi: i32) -> i32 {
    (v as f32 * 96. / dpi as f32).round() as i32
}

pub fn mix_color(a: Ink, b: Ink, t: f32) -> Ink {
    let k = t.clamp(0.0, 1.0);
    let ch = |s: u32| -> u32 {
        let va = ((a >> s) & 0xff) as f32;
        let vb = ((b >> s) & 0xff) as f32;
        (va + (vb - va) * k).round().clamp(0.0, 255.0) as u32
    };
    (ch(16) << 16) | (ch(8) << 8) | ch(0)
}

#[allow(dead_code)]
#[derive(Clone, Copy)]
pub struct Colors {
    pub shell: Ink,
    pub bg: Ink,
    pub side: Ink,
    pub surface: Ink,
    pub raised: Ink,
    pub card: Ink,
    pub line: Ink,
    pub line_light: Ink,
    pub ink: Ink,
    pub sub: Ink,
    pub muted: Ink,
    pub blue: Ink,
    pub tint: Ink,
    pub hover: Ink,
    pub active: Ink,
    pub primary: Ink,
    pub primary_fg: Ink,
    pub accent: Ink,
    pub green: Ink,
    pub danger: Ink,
    pub warn: Ink,
    pub dark: bool,
}

pub fn colors(dark: bool) -> Colors {
    colors_with_accent(dark, 0x4f8cff)
}

pub fn colors_with_accent(dark: bool, accent: Ink) -> Colors {
    // Exact V2 Precision Engineering tokens (src/renderer/css/frontend-v2.css:32-72)
    if dark {
        let canvas = 0x16181e;
        Colors {
            shell: 0x0e1013,
            side: 0x121419,
            bg: canvas,
            surface: 0x1a1d25,
            raised: 0x1f242d,
            card: canvas,
            line: 0x2b2f38,
            line_light: 0x21252d,
            ink: 0xeceef2,
            sub: 0xa1a8b8,
            muted: 0x929bad,
            blue: accent,
            tint: mix_color(accent, canvas, 0.84),
            hover: 0x20242c,
            active: 0x262b35,
            primary: 0xeceef2,
            primary_fg: canvas,
            accent,
            green: 0x22c55e,
            danger: 0xff969d,
            warn: 0xf59e0b,
            dark,
        }
    } else {
        let canvas = 0xffffff;
        Colors {
            shell: 0xebeef2,
            side: 0xf2f4f7,
            bg: canvas,
            surface: 0xf7f8fa,
            raised: 0xf0f2f6,
            card: canvas,
            line: 0xe2e4e9,
            line_light: 0xedeff2,
            ink: 0x111318,
            sub: 0x525866,
            muted: 0x7c8496,
            blue: accent,
            tint: mix_color(accent, canvas, 0.90),
            hover: 0xe5e8ee,
            active: 0xdde0e6,
            primary: 0x111318,
            primary_fg: 0xffffff,
            accent,
            green: 0x16a34a,
            danger: 0xdc2626,
            warn: 0xd97706,
            dark,
        }
    }
}

pub fn colors_with_background(dark: bool, accent: Ink, background: Ink) -> Colors {
    let mut c = colors_with_accent(dark, accent);
    let lightness = ((background >> 16 & 255) * 299 + (background >> 8 & 255) * 587 + (background & 255) * 114) / 1000;
    let bg = if (lightness < 128) == dark { background } else if dark { 0x181a20 } else { 0xf5f7fa };
    if dark {
        c.shell = mix_color(0x0b0d10, bg, 0.20);
        c.side = mix_color(0x101217, bg, 0.22);
        c.bg = mix_color(0x15181e, bg, 0.20);
        c.surface = mix_color(0x1a1e26, bg, 0.20);
        c.raised = mix_color(0x212630, bg, 0.20);
        c.primary_fg = c.bg;
    } else {
        c.shell = mix_color(0xeaedf1, bg, 0.14);
        c.side = mix_color(0xf2f4f7, bg, 0.16);
        c.bg = mix_color(0xffffff, bg, 0.10);
        c.surface = mix_color(0xf7f8fa, bg, 0.14);
        c.raised = mix_color(0xeff1f5, bg, 0.16);
    }
    c.card = c.bg;
    c.tint = mix_color(accent, c.bg, if dark { 0.84 } else { 0.90 });
    c
}

pub fn system_dark() -> bool {
    use windows_sys::Win32::System::Registry::*;
    let mut light = 1u32;
    let mut size = size_of::<u32>() as u32;
    unsafe {
        let result = RegGetValueW(HKEY_CURRENT_USER, wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize").as_ptr(), wide("AppsUseLightTheme").as_ptr(), RRF_RT_REG_DWORD, null_mut(), (&mut light as *mut u32).cast(), &mut size);
        result == 0 && light == 0
    }
}

pub const NORMAL: i32 = 400;
pub const MEDIUM: i32 = 500;
pub const SEMIBOLD: i32 = 600;
pub const BOLD: i32 = 700;
pub const CENTER: u32 = DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS;
pub const CENTER_WRAP: u32 = DT_CENTER | DT_WORDBREAK | DT_EDITCONTROL | DT_EXPANDTABS;
pub const LEFT: u32 = DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS;
pub const RIGHT: u32 = DT_RIGHT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS;
pub const WRAP: u32 = DT_WORDBREAK | DT_EDITCONTROL | DT_EXPANDTABS;

#[derive(Clone, Copy, Default)]
pub struct CandleOptions {
    pub show_volume: bool,
    pub show_ma: bool,
    pub mouse: (i32, i32),
}

struct ShadowSlices {
    pad: i32,
    corner: i32,
    tl: sk::Pixmap,
    tr: sk::Pixmap,
    bl: sk::Pixmap,
    br: sk::Pixmap,
    top: sk::Pixmap,
    bot: sk::Pixmap,
    left: sk::Pixmap,
    right: sk::Pixmap,
    full: sk::Pixmap,
}

fn copy_sub_pixmap(src: &sk::Pixmap, sx: i32, sy: i32, sw: i32, sh: i32) -> sk::Pixmap {
    let w = sw.max(1) as u32;
    let h = sh.max(1) as u32;
    let mut dst = sk::Pixmap::new(w, h).unwrap();
    let src_w = src.width() as usize;
    let src_px = src.pixels();
    let dst_px = dst.pixels_mut();
    for dy in 0..h as usize {
        let yy = (sy as usize + dy).min(src.height() as usize - 1);
        let src_row = yy * src_w;
        let dst_row = dy * w as usize;
        for dx in 0..w as usize {
            let xx = (sx as usize + dx).min(src_w - 1);
            dst_px[dst_row + dx] = src_px[src_row + xx];
        }
    }
    dst
}

fn build_shadow_slices(
    rad_px: i32,
    blur_px: f32,
    y_off_px: f32,
    peak_alpha: f32,
    dark: bool,
) -> ShadowSlices {
    let base = if dark { 0x000000 } else { 0x0f172a };
    // A blurred straight edge follows the normal CDF. Sample it once into
    // the cached nine-slice texture, using distance to a rounded rectangle
    // at the corners. CSS shadow blur has a standard deviation of blur / 2.
    let sigma = (blur_px * 0.5).max(0.5);
    let pad = (sigma * 3.0 + y_off_px.abs()).ceil() as i32 + 1;
    let corner = pad + rad_px.max(2) + y_off_px.abs().ceil() as i32;
    let size = corner * 2 + 1;
    let mut full = sk::Pixmap::new(size as u32, size as u32).unwrap();
    let radius = rad_px as f32;
    let straight = (corner - pad) as f32 - radius;
    for (i, pixel) in full.pixels_mut().iter_mut().enumerate() {
        let dx = ((i as i32 % size - corner) as f32).abs() - straight;
        let dy = ((i as i32 / size - corner) as f32 - y_off_px).abs() - straight;
        let dist = dx.max(dy).min(0.) + dx.max(0.).hypot(dy.max(0.)) - radius;
        let z = dist / sigma;
        let alpha = peak_alpha / (1. + (1.5976 * z + 0.07056 * z * z * z).exp());
        let a = (alpha * 255.).round() as u8;
        *pixel = sk::ColorU8::from_rgba(base as u8, (base >> 8) as u8, (base >> 16) as u8, a).premultiply();
    }
    let tl = copy_sub_pixmap(&full, 0, 0, corner, corner);
    let tr = copy_sub_pixmap(&full, corner + 1, 0, corner, corner);
    let bl = copy_sub_pixmap(&full, 0, corner + 1, corner, corner);
    let br = copy_sub_pixmap(&full, corner + 1, corner + 1, corner, corner);
    let top = copy_sub_pixmap(&full, corner, 0, 1, corner);
    let bot = copy_sub_pixmap(&full, corner, corner + 1, 1, corner);
    let left = copy_sub_pixmap(&full, 0, corner, corner, 1);
    let right = copy_sub_pixmap(&full, corner + 1, corner, corner, 1);
    ShadowSlices {
        pad,
        corner,
        tl,
        tr,
        bl,
        br,
        top,
        bot,
        left,
        right,
        full,
    }
}

fn pixmap_mut(bits: *mut u8, width: i32, height: i32, gdi_dirty: &mut bool) -> sk::PixmapMut<'_> {
    unsafe {
        if *gdi_dirty {
            GdiFlush();
            *gdi_dirty = false;
        }
        let data = std::slice::from_raw_parts_mut(bits, width as usize * height as usize * 4);
        sk::PixmapMut::from_bytes(data, width as u32, height as u32).unwrap()
    }
}

const MAX_WRAP_ITEMS: usize = 2048;

struct WrapEntry {
    text: String,
    width: i32,
    size: i32,
    weight: i32,
    last_use: u64,
    lines: Vec<(usize, usize)>,
}

#[derive(Default)]
struct WrapCache {
    buckets: HashMap<u64, Vec<WrapEntry>>,
    count: usize,
    clock: u64,
}

impl WrapCache {
    fn hash(text: &str, width: i32, size: i32, weight: i32) -> u64 {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for b in text.bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
        for v in [width as u32, size as u32, weight as u32] {
            for b in v.to_le_bytes() {
                h ^= b as u64;
                h = h.wrapping_mul(0x0100_0000_01b3);
            }
        }
        h
    }

    fn find(&mut self, hash: u64, text: &str, width: i32, size: i32, weight: i32) -> Option<usize> {
        let bucket = self.buckets.get_mut(&hash)?;
        let idx = bucket.iter().position(|e| {
            e.width == width && e.size == size && e.weight == weight && e.text == text
        })?;
        self.clock = self.clock.wrapping_add(1);
        bucket[idx].last_use = self.clock;
        Some(idx)
    }

    fn take_lines(&mut self, hash: u64, idx: usize) -> Vec<(usize, usize)> {
        if let Some(bucket) = self.buckets.get_mut(&hash)
            && let Some(entry) = bucket.get_mut(idx)
        {
            return std::mem::take(&mut entry.lines);
        }
        Vec::new()
    }

    fn put_lines(&mut self, hash: u64, idx: usize, lines: Vec<(usize, usize)>) {
        if let Some(bucket) = self.buckets.get_mut(&hash)
            && let Some(entry) = bucket.get_mut(idx)
        {
            entry.lines = lines;
        }
    }

    fn insert(&mut self, hash: u64, text: &str, width: i32, size: i32, weight: i32, lines: Vec<(usize, usize)>) -> usize {
        if self.count >= MAX_WRAP_ITEMS {
            self.evict_oldest();
        }
        self.clock = self.clock.wrapping_add(1);
        self.count += 1;
        let bucket = self.buckets.entry(hash).or_default();
        bucket.push(WrapEntry {
            text: text.to_owned(),
            width,
            size,
            weight,
            last_use: self.clock,
            lines,
        });
        bucket.len() - 1
    }

    fn evict_oldest(&mut self) {
        if self.count == 0 {
            return;
        }
        let mut stamps = Vec::with_capacity(self.count);
        for bucket in self.buckets.values() {
            for e in bucket {
                stamps.push(e.last_use);
            }
        }
        stamps.sort_unstable();
        let cutoff = stamps[(stamps.len() * 35 / 100).min(stamps.len() - 1)];
        let mut removed = 0usize;
        self.buckets.retain(|_, bucket| {
            let mut i = 0;
            while i < bucket.len() {
                if bucket[i].last_use <= cutoff {
                    bucket.swap_remove(i);
                    removed += 1;
                } else {
                    i += 1;
                }
            }
            !bucket.is_empty()
        });
        self.count = self.count.saturating_sub(removed);
    }
}

#[inline]
pub(crate) fn blend_premul_u32(dst: u32, src_premul: u32) -> u32 {
    let a = src_premul >> 24;
    if a == 0 {
        return dst;
    }
    if a == 255 {
        return 0xff00_0000 | src_premul;
    }
    let inv = 256 - a;
    let rb = (((dst & 0x00ff_00ff) * inv) >> 8) & 0x00ff_00ff;
    let g = (((dst & 0x0000_ff00) * inv) >> 8) & 0x0000_ff00;
    0xff00_0000 | (rb + (src_premul & 0x00ff_00ff)) | (g + (src_premul & 0x0000_ff00))
}

pub struct Canvas {
    pub dc: HDC,
    bitmap: HBITMAP,
    original: HGDIOBJ,
    bits: *mut u8,
    pub width: i32,
    pub height: i32,
    pub dpi: i32,
    gdi_dirty: bool,
    pub font_family: String,
    pub latin_font: String,
    pub font_dir: String,
    pub missing_cjk: bool,
    private_fonts: Vec<Vec<u16>>,
    fonts: HashMap<(i32, i32, bool, bool, bool), HFONT>,
    clip: RECT,
    labels: text::LabelCache,
    pub transcript: transcript::Transcript,
    wrap_cache: WrapCache,
    sprites: HashMap<(&'static str, Ink, i32), sk::Pixmap>,
    logo_cache: HashMap<(i32, i32, i32), sk::Pixmap>,
    shadow_cache: HashMap<(i32, i32, i32, u16, bool), ShadowSlices>,
    ring_cache: HashMap<(i32, Ink, Ink, u16, u16, u16), sk::Pixmap>,
    width_cache: HashMap<(String, i32, i32, bool), i32>,
    graph: Option<cas::Graph>,
    media_cache: HashMap<String, sk::Pixmap>,
    media_order: Vec<String>,
    opacity_buf: Vec<u8>,
    #[allow(dead_code)]
    landscape: Option<(i32, i32, bool, sk::Pixmap)>,
}

impl Canvas {
    pub fn new(w: i32, h: i32, dpi: i32) -> Option<Self> {
        unsafe {
            if w < 1 || h < 1 || w as i64 * h as i64 > 64_000_000 {
                return None;
            }
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as _,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    ..Default::default()
                },
                ..Default::default()
            };
            let dc = CreateCompatibleDC(null_mut());
            if dc.is_null() {
                return None;
            }
            let mut data = null_mut();
            let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut data, null_mut(), 0);
            if bitmap.is_null() {
                DeleteDC(dc);
                return None;
            }
            let original = SelectObject(dc, bitmap);
            SetBkMode(dc, TRANSPARENT as _);
            Some(Self {
                dc,
                bitmap,
                original,
                bits: data.cast(),
                width: w,
                height: h,
                dpi,
                gdi_dirty: false,
                font_family: "Microsoft YaHei".into(),
                latin_font: "Segoe UI".into(),
                font_dir: String::new(),
                missing_cjk: false,
                private_fonts: Vec::new(),
                clip: RECT { left: 0, top: 0, right: w, bottom: h },
                labels: text::LabelCache::default(),
                transcript: transcript::Transcript::default(),
                wrap_cache: WrapCache::default(),
                fonts: HashMap::new(),
                sprites: HashMap::new(),
                logo_cache: HashMap::new(),
                shadow_cache: HashMap::new(),
                ring_cache: HashMap::new(),
                width_cache: HashMap::new(),
                graph: None,
                media_cache: HashMap::new(),
                media_order: Vec::new(),
                opacity_buf: Vec::new(),
                landscape: None,
            })
        }
    }
    pub fn resize(&mut self, w: i32, h: i32) -> bool {
        if w < 1 || h < 1 || w as i64 * h as i64 > 64_000_000 {
            return false;
        }
        if self.width == w && self.height == h {
            return true;
        }
        unsafe {
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as _,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut data = null_mut();
            let bitmap = CreateDIBSection(self.dc, &info, DIB_RGB_COLORS, &mut data, null_mut(), 0);
            if bitmap.is_null() || data.is_null() {
                if !bitmap.is_null() {
                    DeleteObject(bitmap);
                }
                return false;
            }
            let old_bmp = SelectObject(self.dc, bitmap);
            DeleteObject(old_bmp);
            self.bitmap = bitmap;
            self.bits = data.cast();
            self.width = w;
            self.height = h;
            self.clip = RECT { left: 0, top: 0, right: w, bottom: h };
            self.gdi_dirty = false;
            true
        }
    }
    pub fn scale(&self, v: i32) -> i32 {
        px(v, self.dpi)
    }
    pub fn rect(&self, a: R) -> RECT {
        RECT {
            left: self.scale(a.x),
            right: self.scale(a.x + a.w),
            top: self.scale(a.y),
            bottom: self.scale(a.bottom()),
        }
    }
    fn pixels(&mut self) -> sk::PixmapMut<'_> {
        pixmap_mut(self.bits, self.width, self.height, &mut self.gdi_dirty)
    }
    pub fn set_families(&mut self, chinese: &str, latin: &str, directory: &str) {
        self.font_family = chinese.into();
        self.latin_font = latin.into();
        self.font_dir = directory.into();
        for family in [chinese, latin] {
            let file = match family {
                "Noto Sans SC" => "NotoSansSC[wght].ttf",
                "Noto Serif SC" => "NotoSerifSC[wght].ttf",
                "LXGW WenKai" => "LXGWWenKai-Regular.ttf",
                "Source Sans 3" => "SourceSans3[wght].ttf",
                "Inter" => "Inter[opsz,wght].ttf",
                "Noto Sans" => "NotoSans[wdth,wght].ttf",
                _ => continue,
            };
            let managed = std::path::Path::new(directory).join(file);
            let mut loaded = false;
            let bundled = crate::assets::root().ok().map(|root| root.join("assets/ui-fonts").join(file));
            for candidate in (!directory.is_empty()).then_some(managed).into_iter().chain(bundled) {
                let path = wide(&candidate.to_string_lossy());
                if unsafe { AddFontResourceExW(path.as_ptr(), FR_PRIVATE, null_mut()) } > 0 {
                    self.private_fonts.push(path);
                    loaded = true;
                    break;
                }
            }
            if family == chinese { self.missing_cjk = !loaded; }
        }
    }
    pub fn font(&mut self, size: i32, weight: i32) -> HFONT {
        let use_latin = crate::i18n::translated() && self.font_family == "Microsoft YaHei";
        self.script_font(size, weight, false, use_latin, true)
    }
    fn font_face(&mut self, size: i32, weight: i32, mono: bool) -> HFONT {
        self.script_font(size, weight, mono, true, true)
    }
    fn text_font(&mut self, text: &str, size: i32, weight: i32, mono: bool) -> HFONT {
        let latin = text.is_ascii() || !text.chars().any(text::is_cjk);
        self.script_font(size, weight, mono, latin, true)
    }
    fn script_font(&mut self, size: i32, weight: i32, mono: bool, latin: bool, cleartype: bool) -> HFONT {
        let h = self.scale(size);
        let family = if latin { &self.latin_font } else if self.missing_cjk { "Microsoft YaHei" } else { &self.font_family };
        *self
            .fonts
            .entry((size, weight, mono, latin, cleartype))
            .or_insert_with(|| unsafe {
                let face = if mono {
                    "Cascadia Code"
                } else {
                    family
                };
                CreateFontW(
                    -h,
                    0,
                    0,
                    0,
                    weight,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET as _,
                    OUT_TT_ONLY_PRECIS as _,
                    0,
                    if cleartype { CLEARTYPE_QUALITY } else { ANTIALIASED_QUALITY } as _,
                    if mono { FIXED_PITCH } else { VARIABLE_PITCH } as _,
                    wide(face).as_ptr(),
                )
            })
    }
    pub fn text(&mut self, a: R, text: &str, size: i32, weight: i32, ink: Ink, align: u32) -> i32 {
        self.draw_text_face(a, text, size, weight, ink, align, false)
    }
    pub fn mono_text(
        &mut self,
        a: R,
        text: &str,
        size: i32,
        weight: i32,
        ink: Ink,
        align: u32,
    ) -> i32 {
        self.draw_text_face(a, text, size, weight, ink, align, true)
    }
    #[allow(clippy::too_many_arguments)]
    pub fn tracked_text(
        &mut self,
        a: R,
        text: &str,
        size: i32,
        weight: i32,
        ink: Ink,
        align: u32,
        extra_px: i32,
        mono: bool,
    ) -> i32 {
        if text.is_empty() || a.w <= 0 {
            return 0;
        }
        if (align & DT_CALCRECT) == 0
            && let Some(height) = self.draw_label(a, text, size, weight, ink, align, mono, extra_px)
        {
            return height;
        }
        let extra = self.scale(extra_px);
        let font = self.text_font(text, size, weight, mono);
        let mut rect = self.rect(a);
        let words: Vec<_> = text.encode_utf16().collect();
        unsafe {
            let prev = SelectObject(self.dc, font);
            let old_extra = SetTextCharacterExtra(self.dc, extra);
            SetTextColor(self.dc, swap(ink));
            let draw_align = if (align & DT_CENTER) != 0 {
                let mut extent = SIZE::default();
                GetTextExtentPoint32W(self.dc, words.as_ptr(), words.len() as _, &mut extent);
                let tracked_w = (extent.cx - if !words.is_empty() { extra } else { 0 }).max(0);
                let span = (rect.right - rect.left).max(0);
                rect.left += (span - tracked_w) / 2;
                rect.right = rect.left + tracked_w + extra + 2;
                DT_LEFT | DT_VCENTER | DT_SINGLELINE
            } else {
                align
            };
            let height = DrawTextW(
                self.dc,
                words.as_ptr(),
                words.len() as i32,
                &mut rect,
                draw_align | DT_NOPREFIX,
            );
            SetTextCharacterExtra(self.dc, old_extra);
            SelectObject(self.dc, prev);
            if (align & DT_CALCRECT) == 0 {
                self.gdi_dirty = true;
            }
            logical(height, self.dpi)
        }
    }
    #[allow(clippy::too_many_arguments)]
    fn draw_text_face(
        &mut self,
        a: R,
        text: &str,
        size: i32,
        weight: i32,
        ink: Ink,
        align: u32,
        mono: bool,
    ) -> i32 {
        if text.is_empty() || a.w <= 0 {
            return 0;
        }
        if (align & DT_CALCRECT) == 0 {
            let r_px = self.rect(a);
            if r_px.right <= self.clip.left
                || r_px.left >= self.clip.right
                || r_px.bottom <= self.clip.top
                || r_px.top >= self.clip.bottom
            {
                return logical(self.scale(size), self.dpi);
            }
            if let Some(height) = self.draw_label(a, text, size, weight, ink, align, mono, 0) {
                return height;
            }
        }
        let font = self.text_font(text, size, weight, mono);
        let mut rect = self.rect(a);
        let words: Vec<_> = text.encode_utf16().collect();
        unsafe {
            let prev = SelectObject(self.dc, font);
            SetTextColor(self.dc, swap(ink));
            let height = DrawTextW(
                self.dc,
                words.as_ptr(),
                words.len() as i32,
                &mut rect,
                align | DT_NOPREFIX,
            );
            SelectObject(self.dc, prev);
            if (align & DT_CALCRECT) == 0 {
                self.gdi_dirty = true;
            }
            logical(height, self.dpi)
        }
    }
    /// Match CSS writing-mode: vertical-rl and text-orientation: mixed. CJK
    /// characters stay upright, while each Latin run is shaped as one label.
    pub fn vertical_extent(&mut self, label: &str) -> i32 {
        text::runs(label).map(|run| {
            if run.starts_with(text::is_cjk) { run.chars().count() as i32 * 14 }
            else { self.width_of(run, 12, SEMIBOLD) }
        }).sum()
    }

    pub fn vertical_label(&mut self, area: R, label: &str, ink: Ink) {
        let mut y = area.y;
        self.with_clip(area, |p| {
            for run in text::runs(label) {
                if run.starts_with(text::is_cjk) {
                    for letter in run.chars() {
                        let mut buf = [0; 4];
                        p.text(r(area.x, y, area.w, 14), letter.encode_utf8(&mut buf), 12, SEMIBOLD, ink, CENTER);
                        y += 14;
                    }
                } else {
                    let len = p.width_of(run, 12, SEMIBOLD);
                    let font = p.script_font(12, SEMIBOLD, false, true, false);
                    let words: Vec<u16> = run.encode_utf16().collect();
                    let q = p.rect(r(area.x, y, area.w, len));
                    unsafe {
                        let saved = SaveDC(p.dc);
                        if saved == 0 { continue; }
                        SetGraphicsMode(p.dc, GM_ADVANCED);
                        let matrix = XFORM {
                            eM11: 0., eM12: 1., eM21: -1., eM22: 0.,
                            eDx: q.right as f32, eDy: q.top as f32,
                        };
                        if SetWorldTransform(p.dc, &matrix) != 0 {
                            SelectObject(p.dc, font);
                            SetTextColor(p.dc, swap(ink));
                            let mut rect = RECT { left: 0, top: 0, right: q.bottom - q.top + 2, bottom: q.right - q.left };
                            DrawTextW(p.dc, words.as_ptr(), words.len() as i32, &mut rect, DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
                            p.gdi_dirty = true;
                        }
                        RestoreDC(p.dc, saved);
                    }
                    y += len;
                }
            }
        });
    }

    pub fn width_of(&mut self, s: &str, size: i32, weight: i32) -> i32 {
        self.width_of_face(s, size, weight, false)
    }
    pub(super) fn width_px(&mut self, s: &str, size: i32, weight: i32, mono: bool) -> i32 {
        let factor = if text::cacheable(s, size) { text::SCALE } else { 1 };
        let mut measure = |run: &str| unsafe {
            let mut stack = [0u16; 256];
            let heap: Vec<u16>;
            let words: &[u16] = if run.len() <= 256 {
                let mut n = 0usize;
                for u in run.encode_utf16() {
                    if n >= stack.len() {
                        break;
                    }
                    stack[n] = u;
                    n += 1;
                }
                &stack[..n]
            } else {
                heap = run.encode_utf16().collect();
                &heap
            };
            let mut extent = SIZE::default();
            let is_latin = mono || run.is_ascii() || !run.chars().any(text::is_cjk);
            let f = SelectObject(self.dc, self.script_font(size * factor, weight, mono, is_latin, false));
            GetTextExtentPoint32W(self.dc, words.as_ptr(), words.len() as _, &mut extent);
            SelectObject(self.dc, f);
            extent.cx
        };
        let width: i32 = if factor == 1 { measure(s) } else { text::runs(s).map(measure).sum() };
        (width + factor - 1) / factor
    }
    pub(super) fn fit_chars_px(&mut self, text: &str, limit_px: i32, size: i32, weight: i32, mono: bool) -> usize {
        if text.is_empty() || limit_px <= 0 {
            return 0;
        }
        let factor = if text::cacheable(text, size) { text::SCALE } else { 1 };
        let mut remaining = limit_px.saturating_mul(factor);
        let mut bytes_fit = 0usize;
        let run_iter: Box<dyn Iterator<Item = &str>> = if factor == 1 {
            Box::new(std::iter::once(text))
        } else {
            Box::new(text::runs(text))
        };
        for run in run_iter {
            let mut stack = [0u16; 256];
            let heap: Vec<u16>;
            let words: &[u16] = if run.len() <= 256 {
                let mut n = 0usize;
                for u in run.encode_utf16() {
                    if n >= stack.len() {
                        break;
                    }
                    stack[n] = u;
                    n += 1;
                }
                &stack[..n]
            } else {
                heap = run.encode_utf16().collect();
                &heap
            };
            let is_latin = mono || run.is_ascii() || !run.chars().any(text::is_cjk);
            let mut n_fit: i32 = 0;
            let mut extent = SIZE::default();
            unsafe {
                let f = SelectObject(self.dc, self.script_font(size * factor, weight, mono, is_latin, false));
                GetTextExtentExPointW(
                    self.dc,
                    words.as_ptr(),
                    words.len() as _,
                    remaining,
                    &mut n_fit,
                    null_mut(),
                    &mut extent,
                );
                SelectObject(self.dc, f);
            }
            if n_fit >= words.len() as i32 && extent.cx <= remaining {
                remaining -= extent.cx;
                bytes_fit += run.len();
            } else {
                let target_u16 = n_fit.max(0) as usize;
                let mut u16_acc = 0usize;
                let mut utf8_acc = 0usize;
                for ch in run.chars() {
                    let u = ch.len_utf16();
                    if u16_acc + u > target_u16 {
                        break;
                    }
                    u16_acc += u;
                    utf8_acc += ch.len_utf8();
                }
                bytes_fit += utf8_acc;
                break;
            }
        }
        bytes_fit
    }
    pub fn width_of_face(&mut self, s: &str, size: i32, weight: i32, mono: bool) -> i32 {
        if s.len() <= 128
            && let Some(&cached) = self.width_cache.get(&(s.to_owned(), size, weight, mono))
        {
            return cached;
        }
        let res = logical(self.width_px(s, size, weight, mono), self.dpi);
        if s.len() <= 128 {
            if self.width_cache.len() > 1024 {
                self.width_cache.clear();
            }
            self.width_cache.insert((s.to_owned(), size, weight, mono), res);
        }
        res
    }
    pub fn with_clip<F: FnOnce(&mut Self)>(&mut self, area: R, f: F) {
        let q = self.rect(area);
        unsafe {
            let dc = SaveDC(self.dc);
            if dc == 0 {
                return;
            }
            IntersectClipRect(self.dc, q.left, q.top, q.right, q.bottom);
            let previous = self.clip;
            self.clip = RECT {
                left: previous.left.max(q.left),
                top: previous.top.max(q.top),
                right: previous.right.min(q.right),
                bottom: previous.bottom.min(q.bottom),
            };
            f(self);
            self.clip = previous;
            RestoreDC(self.dc, dc);
        }
    }
    pub fn with_opacity(&mut self, area: R, opacity: f32, paint: impl FnOnce(&mut Self)) {
        if opacity <= 0.001 {
            return;
        }
        if opacity >= 0.999 {
            paint(self);
            return;
        }
        let q = self.rect(area);
        let x = q.left.max(self.clip.left);
        let y = q.top.max(self.clip.top);
        let w = q.right.min(self.clip.right) - x;
        let h = q.bottom.min(self.clip.bottom) - y;
        if w <= 0 || h <= 0 {
            return;
        }
        if self.gdi_dirty {
            unsafe {
                GdiFlush();
            }
            self.gdi_dirty = false;
        }
        let stride_bytes = self.width as usize * 4;
        let row_bytes = w as usize * 4;
        let h_u = h as usize;
        let start_bytes = y as usize * stride_bytes + x as usize * 4;
        let need = row_bytes * h_u;
        let mut before = std::mem::take(&mut self.opacity_buf);
        if before.len() < need {
            before.resize(need, 0);
        }
        {
            let pixels = unsafe {
                std::slice::from_raw_parts(self.bits, stride_bytes * self.height as usize)
            };
            for (dst_row, src_row) in before[..need]
                .chunks_exact_mut(row_bytes)
                .zip(pixels[start_bytes..].chunks(stride_bytes).take(h_u))
            {
                dst_row.copy_from_slice(&src_row[..row_bytes]);
            }
        }
        paint(self);
        if self.gdi_dirty {
            unsafe {
                GdiFlush();
            }
            self.gdi_dirty = false;
        }
        let a = (opacity.clamp(0.0, 1.0) * 256.0).round() as u16;
        let ia = 256 - a;
        let dst_bytes = unsafe {
            std::slice::from_raw_parts_mut(self.bits, stride_bytes * self.height as usize)
        };
        for (old_row, dst_row) in before[..need]
            .chunks_exact(row_bytes)
            .zip(dst_bytes[start_bytes..].chunks_mut(stride_bytes).take(h_u))
        {
            let dst_row = &mut dst_row[..row_bytes];
            for (&s, d) in old_row.iter().zip(dst_row.iter_mut()) {
                *d = ((s as u16 * ia + *d as u16 * a) >> 8) as u8;
            }
        }
        if before.capacity() <= 4_194_304 && self.opacity_buf.capacity() < before.capacity() {
            self.opacity_buf = before;
        }
    }
    pub fn copy_bgra_rect(&mut self, rect: RECT, bg: Ink) -> Option<(i32, i32, Vec<u32>)> {
        let rw = rect.right - rect.left;
        let rh = rect.bottom - rect.top;
        if rw <= 0 || rh <= 0 || rw > 8192 || rh > 8192 {
            return None;
        }
        if self.gdi_dirty {
            unsafe {
                GdiFlush();
            }
            self.gdi_dirty = false;
        }
        let mut out = vec![bg & 0x00ff_ffff; (rw as usize) * (rh as usize)];
        let sx0 = rect.left.max(0);
        let sy0 = rect.top.max(0);
        let sx1 = rect.right.min(self.width);
        let sy1 = rect.bottom.min(self.height);
        if sx0 < sx1 && sy0 < sy1 {
            let src = unsafe {
                std::slice::from_raw_parts(
                    self.bits.cast::<u32>(),
                    (self.width as usize) * (self.height as usize),
                )
            };
            let copy_w = (sx1 - sx0) as usize;
            for sy in sy0..sy1 {
                let dy = (sy - rect.top) as usize;
                let dx = (sx0 - rect.left) as usize;
                let src_off = (sy as usize) * (self.width as usize) + sx0 as usize;
                let dst_off = dy * (rw as usize) + dx;
                out[dst_off..dst_off + copy_w].copy_from_slice(&src[src_off..src_off + copy_w]);
            }
        }
        Some((rw, rh, out))
    }
    pub fn draw_bgra_fit(&mut self, dest: R, src_w: u32, src_h: u32, bgra: &[u8]) {
        if dest.w <= 0 || dest.h <= 0 || src_w == 0 || src_h == 0 {
            return;
        }
        let needed = (src_w as usize).saturating_mul(src_h as usize).saturating_mul(4);
        if bgra.len() < needed {
            return;
        }
        let target = self.rect(dest);
        let tw = target.right - target.left;
        let th = target.bottom - target.top;
        if tw <= 0 || th <= 0 {
            return;
        }
        let scale = (tw as f64 / src_w as f64).min(th as f64 / src_h as f64);
        let dw = (src_w as f64 * scale).round().max(1.0) as i32;
        let dh = (src_h as f64 * scale).round().max(1.0) as i32;
        let dx = target.left + (tw - dw) / 2;
        let dy = target.top + (th - dh) / 2;
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as _,
                biWidth: src_w as i32,
                biHeight: -(src_h as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        unsafe {
            if self.gdi_dirty {
                GdiFlush();
            }
            let old_mode = SetStretchBltMode(self.dc, HALFTONE);
            SetBrushOrgEx(self.dc, 0, 0, null_mut());
            StretchDIBits(
                self.dc,
                dx,
                dy,
                dw,
                dh,
                0,
                0,
                src_w as i32,
                src_h as i32,
                bgra.as_ptr().cast(),
                &info,
                DIB_RGB_COLORS,
                SRCCOPY,
            );
            SetStretchBltMode(self.dc, old_mode);
            self.gdi_dirty = true;
        }
    }
    pub fn fill(&mut self, a: R, c: Ink) {
        self.round(a, 0, c)
    }
    pub fn cell_rect_raw(&mut self, x: i32, y: i32, w: i32, h: i32, c: Ink) {
        if w <= 0 || h <= 0 {
            return;
        }
        let mut p = sk::Paint::default();
        p.set_color_rgba8(c as u8, (c >> 8) as u8, (c >> 16) as u8, 255);
        if let Some(rect) = sk::Rect::from_xywh(x as f32, y as f32, w as f32, h as f32) {
            self.pixels()
                .fill_rect(rect, &p, sk::Transform::identity(), None);
        }
    }
    pub fn term_font_metrics(&mut self, size: i32) -> (i32, i32) {
        let font = self.font_face(size, NORMAL, true);
        let mut extent = SIZE::default();
        let ch: [u16; 1] = [b'M' as u16];
        unsafe {
            let prev = SelectObject(self.dc, font);
            GetTextExtentPoint32W(self.dc, ch.as_ptr(), 1, &mut extent);
            SelectObject(self.dc, prev);
        }
        let cw = logical(extent.cx, self.dpi).max(6);
        let ch_px = (size as f32 * 1.38).round() as i32;
        (cw, ch_px.max(12))
    }
    #[allow(clippy::too_many_arguments)]
    pub fn term_run_text(
        &mut self,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        text: &str,
        size: i32,
        bold: bool,
        ink: Ink,
    ) {
        if text.is_empty() || w <= 0 {
            return;
        }
        let font = self.font_face(size, if bold { BOLD } else { NORMAL }, true);
        let mut rect = self.rect(r(x, y, w, h));
        let words: Vec<u16> = text.encode_utf16().collect();
        unsafe {
            let prev = SelectObject(self.dc, font);
            SetTextColor(self.dc, swap(ink));
            DrawTextW(
                self.dc,
                words.as_ptr(),
                words.len() as i32,
                &mut rect,
                DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX | DT_NOCLIP,
            );
            SelectObject(self.dc, prev);
            self.gdi_dirty = true;
        }
    }
    pub fn round(&mut self, a: R, rad: i32, c: Ink) {
        self.layer(a, rad, c, 255)
    }
    pub fn layer(&mut self, a: R, rad: i32, c: Ink, alpha: u8) {
        if a.w <= 0 || a.h <= 0 {
            return;
        }
        let b = self.rect(a);
        let (x, y, w, h) = (
            b.left as f32,
            b.top as f32,
            (b.right - b.left) as f32,
            (b.bottom - b.top) as f32,
        );
        let mut p = sk::Paint::default();
        p.set_color_rgba8(c as u8, (c >> 8) as u8, (c >> 16) as u8, alpha);
        let s = (self.scale(rad) as f32).min(w / 2.).min(h / 2.);
        if alpha == 255 {
            // GDI clipping only covers GDI calls. Fill opaque vector panels in
            // clipped horizontal spans, with fractional coverage at the corners.
            self.opaque_panel(b, s, c);
            return;
        }
        if s <= 0. {
            self.alpha_rect(b, c, alpha);
            return;
        }
        if let Some(path) = rounded_path(x, y, w, h, s) {
            self.pixels().fill_path(
                &path,
                &p,
                sk::FillRule::Winding,
                sk::Transform::identity(),
                None,
            );
        }
    }
    fn alpha_rect(&mut self, b: RECT, c: Ink, alpha: u8) {
        if alpha == 0 {
            return;
        }
        let x0 = b.left.max(self.clip.left);
        let y0 = b.top.max(self.clip.top);
        let x1 = b.right.min(self.clip.right);
        let y1 = b.bottom.min(self.clip.bottom);
        if x0 >= x1 || y0 >= y1 {
            return;
        }
        let a = alpha as u32;
        let sr = ((c >> 16) & 0xff) * a / 255;
        let sg = ((c >> 8) & 0xff) * a / 255;
        let sb = (c & 0xff) * a / 255;
        let src_premul = (a << 24) | (sr << 16) | (sg << 8) | sb;
        let stride = self.width as usize;
        let data = unsafe {
            if self.gdi_dirty {
                GdiFlush();
                self.gdi_dirty = false;
            }
            std::slice::from_raw_parts_mut(self.bits.cast::<u32>(), stride * self.height as usize)
        };
        for y in y0..y1 {
            let row = &mut data[y as usize * stride + x0 as usize..y as usize * stride + x1 as usize];
            for dst in row {
                *dst = blend_premul_u32(*dst, src_premul);
            }
        }
    }
    fn blit_pixmap_premul(&mut self, src: &sk::Pixmap, dst_x: i32, dst_y: i32) {
        let sw = src.width() as i32;
        let sh = src.height() as i32;
        let x0 = dst_x.max(self.clip.left);
        let y0 = dst_y.max(self.clip.top);
        let x1 = (dst_x + sw).min(self.clip.right);
        let y1 = (dst_y + sh).min(self.clip.bottom);
        if x0 >= x1 || y0 >= y1 {
            return;
        }
        let stride = self.width as usize;
        let data = unsafe {
            if self.gdi_dirty {
                GdiFlush();
                self.gdi_dirty = false;
            }
            std::slice::from_raw_parts_mut(self.bits.cast::<u32>(), stride * self.height as usize)
        };
        let src_px = src.pixels();
        let sw_u = sw as usize;
        for y in y0..y1 {
            let sy = (y - dst_y) as usize;
            let sx0 = (x0 - dst_x) as usize;
            let count = (x1 - x0) as usize;
            let dst_off = y as usize * stride + x0 as usize;
            let src_off = sy * sw_u + sx0;
            for (dst, p) in data[dst_off..dst_off + count]
                .iter_mut()
                .zip(&src_px[src_off..src_off + count])
            {
                let a = p.alpha();
                if a == 0 {
                    continue;
                }
                let s = u32::from_ne_bytes([p.red(), p.green(), p.blue(), a]);
                *dst = blend_premul_u32(*dst, s);
            }
        }
    }
    fn opaque_panel(&mut self, b: RECT, radius: f32, c: Ink) {
        let clip = self.clip;
        let top = b.top.max(clip.top);
        let bottom = b.bottom.min(clip.bottom);
        if top >= bottom || b.left.max(clip.left) >= b.right.min(clip.right) { return; }
        let stride = self.width as usize;
        let color = 0xff00_0000 | c;
        let data = unsafe {
            if self.gdi_dirty { GdiFlush(); self.gdi_dirty = false; }
            std::slice::from_raw_parts_mut(self.bits.cast::<u32>(), stride * self.height as usize)
        };
        if radius == 0. && b.left.max(clip.left) == 0 && b.right.min(clip.right) == self.width {
            data[top as usize * stride..bottom as usize * stride].fill(color);
            return;
        }
        for y in top..bottom {
            let row = &mut data[y as usize * stride..(y as usize + 1) * stride];
            let dy = radius - (y - b.top).min(b.bottom - y - 1) as f32 - 0.5;
            let inset = if dy > 0. { radius - (radius * radius - dy * dy).sqrt() } else { 0. };
            let pad = inset.ceil() as i32;
            let left = (b.left + pad).max(clip.left);
            let right = (b.right - pad).min(clip.right);
            if left < right { row[left as usize..right as usize].fill(color); }
            if pad > 0 {
                let coverage = pad as f32 - inset;
                for edge in [b.left + pad - 1, b.right - pad] {
                    if edge >= clip.left && edge < clip.right {
                        let pixel = &mut row[edge as usize];
                        *pixel = 0xff00_0000 | mix_color(*pixel, c, coverage);
                    }
                }
            }
        }
    }
    pub fn stroke_round(&mut self, a: R, rad: i32, stroke_w: f32, c: Ink) {
        if a.w <= 0 || a.h <= 0 {
            return;
        }
        let b = self.rect(a);
        let (x, y, w, h) = (
            b.left as f32 + 0.5,
            b.top as f32 + 0.5,
            (b.right - b.left) as f32 - 1.0,
            (b.bottom - b.top) as f32 - 1.0,
        );
        let s = (self.scale(rad) as f32).min(w / 2.).min(h / 2.);
        let Some(path) = rounded_path(x, y, w, h, s) else {
            return;
        };
        let mut p = sk::Paint::default();
        p.set_color_rgba8(c as u8, (c >> 8) as u8, (c >> 16) as u8, 255);
        p.anti_alias = true;
        let stroke = sk::Stroke {
            width: stroke_w * self.dpi as f32 / 96.0,
            ..Default::default()
        };
        self.pixels()
            .stroke_path(&path, &p, &stroke, sk::Transform::identity(), None);
    }
    pub fn panel(&mut self, b: R, rad: i32, line: Ink, bg: Ink) {
        self.round(b, rad, line);
        self.round(b.pad(1), (rad - 1).max(0), bg)
    }
    pub fn shadow_soft(&mut self, b: R, rad: i32, y_off: i32, blur: i32, peak_alpha: f32, dark: bool) {
        if b.w <= 0 || b.h <= 0 || blur <= 0 || peak_alpha <= 0.001 {
            return;
        }
        let q = self.rect(b);
        if q.right <= self.clip.left || q.bottom <= self.clip.top || q.left >= self.clip.right || q.top >= self.clip.bottom {
            return;
        }
        let bw = q.right - q.left;
        let bh = q.bottom - q.top;
        if bw <= 0 || bh <= 0 {
            return;
        }
        let rad_px = self.scale(rad).max(0);
        let blur_px = self.scale(blur).max(1);
        let y_off_px = self.scale(y_off);
        let alpha_q = (peak_alpha.clamp(0.0, 0.85) * 1000.0).round() as u16;
        let key = (rad_px, blur_px, y_off_px, alpha_q, dark);
        if self.shadow_cache.len() > 64 && !self.shadow_cache.contains_key(&key) {
            self.shadow_cache.clear();
        }
        let slices = self
            .shadow_cache
            .entry(key)
            .or_insert_with(|| build_shadow_slices(rad_px, blur_px as f32, y_off_px as f32, peak_alpha, dark));
        let outer_x = q.left - slices.pad;
        let outer_y = q.top - slices.pad;
        let outer_w = bw + slices.pad * 2;
        let outer_h = bh + slices.pad * 2;
        let corner = slices.corner;
        let mid_w = outer_w - corner * 2;
        let mid_h = outer_h - corner * 2;
        if mid_w < 0 || mid_h < 0 {
            let mut pix = pixmap_mut(self.bits, self.width, self.height, &mut self.gdi_dirty);
            let paint = sk::PixmapPaint {
                quality: sk::FilterQuality::Bilinear,
                ..Default::default()
            };
            let sx = outer_w as f32 / slices.full.width() as f32;
            let sy = outer_h as f32 / slices.full.height() as f32;
            pix.draw_pixmap(
                0,
                0,
                slices.full.as_ref(),
                &paint,
                sk::Transform::from_scale(sx, sy).post_translate(outer_x as f32, outer_y as f32),
                None,
            );
            return;
        }
        let slices_ref = self.shadow_cache.get(&key).unwrap();
        let clip = self.clip;
        let stride = self.width as usize;
        let data = unsafe {
            if self.gdi_dirty {
                GdiFlush();
                self.gdi_dirty = false;
            }
            std::slice::from_raw_parts_mut(self.bits.cast::<u32>(), stride * self.height as usize)
        };
        let blit_corner = |data: &mut [u32], src: &sk::Pixmap, dst_x: i32, dst_y: i32| {
            let sw = src.width() as i32;
            let sh = src.height() as i32;
            let x0 = dst_x.max(clip.left);
            let y0 = dst_y.max(clip.top);
            let x1 = (dst_x + sw).min(clip.right);
            let y1 = (dst_y + sh).min(clip.bottom);
            if x0 >= x1 || y0 >= y1 {
                return;
            }
            let src_px = src.pixels();
            let sw_u = sw as usize;
            for y in y0..y1 {
                let sy = (y - dst_y) as usize;
                let sx0 = (x0 - dst_x) as usize;
                let count = (x1 - x0) as usize;
                let dst_off = y as usize * stride + x0 as usize;
                let src_off = sy * sw_u + sx0;
                for (dst, p) in data[dst_off..dst_off + count]
                    .iter_mut()
                    .zip(&src_px[src_off..src_off + count])
                {
                    let a = p.alpha();
                    if a == 0 {
                        continue;
                    }
                    let s = u32::from_ne_bytes([p.red(), p.green(), p.blue(), a]);
                    *dst = blend_premul_u32(*dst, s);
                }
            }
        };
        blit_corner(data, &slices_ref.tl, outer_x, outer_y);
        blit_corner(data, &slices_ref.tr, outer_x + outer_w - corner, outer_y);
        blit_corner(data, &slices_ref.bl, outer_x, outer_y + outer_h - corner);
        blit_corner(data, &slices_ref.br, outer_x + outer_w - corner, outer_y + outer_h - corner);
        if mid_w > 0 {
            let x0 = (outer_x + corner).max(clip.left);
            let x1 = (outer_x + corner + mid_w).min(clip.right);
            if x0 < x1 {
                for (src, dst_y) in [
                    (&slices_ref.top, outer_y),
                    (&slices_ref.bot, outer_y + outer_h - corner),
                ] {
                    let y0 = dst_y.max(clip.top);
                    let y1 = (dst_y + corner).min(clip.bottom);
                    let src_px = src.pixels();
                    for y in y0..y1 {
                        let p = src_px[(y - dst_y) as usize];
                        let a = p.alpha();
                        if a == 0 {
                            continue;
                        }
                        let s = u32::from_ne_bytes([p.red(), p.green(), p.blue(), a]);
                        let row = &mut data[y as usize * stride + x0 as usize..y as usize * stride + x1 as usize];
                        for dst in row {
                            *dst = blend_premul_u32(*dst, s);
                        }
                    }
                }
            }
        }
        if mid_h > 0 {
            let y0 = (outer_y + corner).max(clip.top);
            let y1 = (outer_y + corner + mid_h).min(clip.bottom);
            if y0 < y1 {
                for (src, dst_x) in [
                    (&slices_ref.left, outer_x),
                    (&slices_ref.right, outer_x + outer_w - corner),
                ] {
                    let x0 = dst_x.max(clip.left);
                    let x1 = (dst_x + corner).min(clip.right);
                    if x0 >= x1 {
                        continue;
                    }
                    let sx0 = (x0 - dst_x) as usize;
                    let count = (x1 - x0) as usize;
                    let src_px = &src.pixels()[sx0..sx0 + count];
                    for y in y0..y1 {
                        let dst_off = y as usize * stride + x0 as usize;
                        for (dst, p) in data[dst_off..dst_off + count].iter_mut().zip(src_px) {
                            let a = p.alpha();
                            if a == 0 {
                                continue;
                            }
                            let s = u32::from_ne_bytes([p.red(), p.green(), p.blue(), a]);
                            *dst = blend_premul_u32(*dst, s);
                        }
                    }
                }
            }
        }
    }
    pub fn shadow_sm(&mut self, b: R, rad: i32, dark: bool) {
        self.shadow_soft(b, rad, 1, 5, if dark { 0.22 } else { 0.05 }, dark);
    }
    pub fn shadow_composer(&mut self, b: R, rad: i32, dark: bool) {
        self.shadow_soft(b, rad, 4, 20, if dark { 0.30 } else { 0.065 }, dark);
        self.shadow_soft(b, rad, 1, 3, if dark { 0.14 } else { 0.035 }, dark);
    }
    pub fn shadow_popover(&mut self, b: R, rad: i32, dark: bool) {
        self.shadow_soft(b, rad, 8, 30, if dark { 0.38 } else { 0.14 }, dark);
    }
    pub fn shadow_modal(&mut self, b: R, rad: i32, dark: bool) {
        self.shadow_soft(b, rad, 16, 48, if dark { 0.48 } else { 0.22 }, dark);
    }
    #[allow(dead_code)]
    pub fn shadow_round(&mut self, b: R, rad: i32, y_off: i32, spread: i32, alpha: u8, dark: bool) {
        self.shadow_soft(b, rad, y_off, (spread * 4).max(6), (alpha as f32 / 255.0).min(0.42), dark);
    }
    pub fn gradient_round(&mut self, b: R, rad: i32, c0: Ink, c1: Ink) {
        if b.w <= 0 || b.h <= 0 {
            return;
        }
        let q = self.rect(b);
        let (x, y, w, h) = (
            q.left as f32,
            q.top as f32,
            (q.right - q.left) as f32,
            (q.bottom - q.top) as f32,
        );
        let s = (self.scale(rad) as f32).min(w / 2.).min(h / 2.);
        let Some(path) = rounded_path(x, y, w, h, s) else {
            return;
        };
        let stops = vec![
            sk::GradientStop::new(0.0, sk::Color::from_rgba8(c0 as u8, (c0 >> 8) as u8, (c0 >> 16) as u8, 255)),
            sk::GradientStop::new(1.0, sk::Color::from_rgba8(c1 as u8, (c1 >> 8) as u8, (c1 >> 16) as u8, 255)),
        ];
        let Some(shader) = sk::LinearGradient::new(
            sk::Point::from_xy(x, y),
            sk::Point::from_xy(x + w, y + h),
            stops,
            sk::SpreadMode::Pad,
            sk::Transform::identity(),
        ) else {
            return;
        };
        let p = sk::Paint {
            shader,
            anti_alias: true,
            ..Default::default()
        };
        self.pixels().fill_path(
            &path,
            &p,
            sk::FillRule::Winding,
            sk::Transform::identity(),
            None,
        );
    }
    #[allow(dead_code)]
    pub fn toggle_switch(&mut self, b: R, on: bool, c: Colors) {
        self.toggle_switch_anim(b, if on { 1.0 } else { 0.0 }, c);
    }
    pub fn toggle_switch_anim(&mut self, b: R, t: f32, c: Colors) {
        let t = t.clamp(0.0, 1.0);
        let off_track = if c.dark { 0x3a3f4b } else { 0xe3e4e6 };
        let track = mix_color(c.accent, off_track, 1.0 - t);
        let border = if c.dark { c.line } else { 0xd4d5d9 };
        self.panel(b, b.h / 2, mix_color(border, c.accent, t), track);
        let knob = (b.h - 6).max(10);
        let x0 = b.x + 3;
        let x1 = b.right() - knob - 3;
        let kx = (x0 as f32 + (x1 - x0) as f32 * t).round() as i32;
        let kr = r(kx, b.y + 3, knob, knob);
        self.round(kr, knob / 2, mix_color(c.sub, 0xffffff, t));
    }
    pub fn qr_matrix(&mut self, area: R, rows: &[String], c: Colors) {
        self.panel(area, 8, c.line, 0xffffff);
        let n = rows.len() as i32;
        if n <= 0 {
            self.text(area, crate::i18n::tr("v3.ui.63ad3c95"), 11, NORMAL, c.muted, CENTER);
            return;
        }
        let inner = area.pad(8);
        let side = inner.w.min(inner.h);
        let cell = (side as f32 / n as f32).max(1.0);
        let ox = inner.x as f32 + (inner.w as f32 - cell * n as f32) * 0.5;
        let oy = inner.y as f32 + (inner.h as f32 - cell * n as f32) * 0.5;
        let dpi_s = self.dpi as f32 / 96.0;
        let mut paint = sk::Paint::default();
        paint.set_color_rgba8(0x18, 0x13, 0x11, 255);
        let mut pix = self.pixels();
        for (ry, row) in rows.iter().enumerate() {
            for (rx, ch) in row.chars().enumerate() {
                if (ch == '1' || ch == '#' || ch == '█')
                    && let Some(rect) = sk::Rect::from_xywh(
                        (ox + rx as f32 * cell) * dpi_s,
                        (oy + ry as f32 * cell) * dpi_s,
                        (cell * dpi_s).ceil(),
                        (cell * dpi_s).ceil(),
                    )
                {
                    pix.fill_rect(rect, &paint, sk::Transform::identity(), None);
                }
            }
        }
    }
    pub fn bar_chart(&mut self, area: R, labels: &[String], values: &[f64], unit: &str, c: Colors) {
        self.panel(area, 8, c.line_light, c.surface);
        let inner = area.pad(12);
        if values.is_empty() || inner.w < 40 || inner.h < 40 {
            self.text(inner, crate::i18n::tr("v3.ui.9cf5deae"), 11, NORMAL, c.muted, CENTER);
            return;
        }
        let max_v = values.iter().copied().fold(0.0f64, f64::max).max(1e-6);
        let max_lbl = if unit == "$" {
            format!("${max_v:.4}")
        } else {
            format!("{max_v:.0}{unit}")
        };
        self.mono_text(r(inner.x, inner.y, inner.w, 16), &max_lbl, 10, NORMAL, c.muted, RIGHT);
        let plot = r(inner.x, inner.y + 18, inner.w, (inner.h - 36).max(20));
        self.fill(r(plot.x, plot.bottom() - 1, plot.w, 1), c.line);
        let n = values.len();
        let step = plot.w as f32 / n as f32;
        let bw = (step * 0.68).clamp(2.0, 28.0) as i32;
        for (i, &v) in values.iter().enumerate() {
            let ratio = (v / max_v).clamp(0.0, 1.0);
            let bh = ((plot.h - 2) as f64 * ratio).round() as i32;
            let bx = plot.x + (i as f32 * step + (step - bw as f32) * 0.5).round() as i32;
            if bh > 0 {
                self.round(r(bx, plot.bottom() - bh - 1, bw, bh.max(2)), 2, c.accent);
            }
            let show_lbl = n <= 12 || i == 0 || i == n - 1 || i % (n / 6).max(1) == 0;
            if show_lbl && let Some(lbl) = labels.get(i) {
                self.mono_text(r(bx - 12, plot.bottom() + 2, bw + 24, 15), lbl, 9, NORMAL, c.muted, CENTER);
            }
        }
    }
    pub fn ring_gauge(&mut self, area: R, pct: f32, title: &str, sub: &str, color: Ink, c: Colors) {
        self.panel(area, 8, c.line_light, c.bg);
        let ring_s = (area.h - 46).clamp(36, 76);
        let ring = r(area.x + (area.w - ring_s) / 2, area.y + 10, ring_s, ring_s);
        self.circle_ring(ring, pct.clamp(0.0, 1.0), c.raised, color);
        self.mono_text(ring, &format!("{}%", (pct.clamp(0.0, 1.0) * 100.0).round() as i32), 11, SEMIBOLD, c.ink, CENTER);
        self.text(r(area.x + 6, ring.bottom() + 4, area.w - 12, 16), title, 11, MEDIUM, c.ink, CENTER);
        self.mono_text(r(area.x + 6, ring.bottom() + 20, area.w - 12, 14), sub, 9, NORMAL, c.muted, CENTER);
    }
    pub fn stacked_bar(&mut self, area: R, segments: &[(f32, Ink)], c: Colors) {
        self.round(area, area.h / 2, c.raised);
        let total: f32 = segments.iter().map(|(v, _)| v.max(0.0)).sum();
        if total <= 0.0 || area.w <= 2 {
            return;
        }
        let mut x = area.x;
        let last_idx = segments.len().saturating_sub(1);
        for (i, &(v, color)) in segments.iter().enumerate() {
            if v <= 0.0 {
                continue;
            }
            let sw = if i == last_idx {
                (area.right() - x).max(0)
            } else {
                ((v / total) * area.w as f32).round() as i32
            };
            if sw > 0 {
                self.fill(r(x, area.y, sw, area.h), color);
                x += sw;
            }
        }
    }
    pub fn activity_grid(&mut self, area: R, cells: &[(String, Ink)], c: Colors) {
        self.panel(area, 8, c.line_light, c.surface);
        let inner = area.pad(10);
        if cells.is_empty() {
            self.text(inner, crate::i18n::tr("v3.ui.3584cf63"), 11, NORMAL, c.muted, CENTER);
            return;
        }
        let cols = (inner.w / 18).max(8) as usize;
        let cell = 14;
        let gap = 4;
        for (i, (_, color)) in cells.iter().rev().take(cols * ((inner.h / 18).max(2) as usize)).enumerate() {
            let cx = inner.x + (i % cols) as i32 * (cell + gap);
            let cy = inner.y + (i / cols) as i32 * (cell + gap);
            if cy + cell > inner.bottom() {
                break;
            }
            self.round(r(cx, cy, cell, cell), 3, *color);
        }
    }
    pub fn draw_entropy_observatory(&mut self, area: R, bits_ratio: f32, shannon: f32, source: &str, seed: u64, c: Colors) {
        let bg = if c.dark { 0x0b1020 } else { 0x111827 };
        self.round(area, 10, bg);
        let q = self.rect(area);
        let (x0, y0, w, h) = (q.left as f32, q.top as f32, (q.right - q.left) as f32, (q.bottom - q.top) as f32);
        let cx = x0 + w * 0.5;
        let cy = y0 + h * 0.5;
        let max_r = w.min(h) * 0.42;
        let dpi_scale = self.dpi as f32 / 96.0;
        let stroke = sk::Stroke { width: 1.2 * dpi_scale, ..Default::default() };
        let mut pix = self.pixels();
        let mut rng = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        for ring in 1..=3 {
            let rad = max_r * ring as f32 / 3.0;
            let mut pb = sk::PathBuilder::new();
            for i in 0..=48 {
                let ang = i as f32 * std::f32::consts::TAU / 48.0;
                let px = cx + rad * ang.cos();
                let py = cy + rad * ang.sin();
                if i == 0 { pb.move_to(px, py); } else { pb.line_to(px, py); }
            }
            pb.close();
            if let Some(path) = pb.finish() {
                let mut p = sk::Paint { anti_alias: true, ..Default::default() };
                p.set_color_rgba8(148, 163, 184, 52);
                pix.stroke_path(&path, &p, &stroke, sk::Transform::identity(), None);
            }
        }
        for i in 0..72 {
            rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let f1 = ((rng >> 32) as u32) as f32 / u32::MAX as f32;
            rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let f2 = ((rng >> 32) as u32) as f32 / u32::MAX as f32;
            let ang = f1 * std::f32::consts::TAU + (i as f32) * 0.08;
            let dist = max_r * (0.15 + 0.85 * f2.sqrt());
            let sx = cx + dist * ang.cos();
            let sy = cy + dist * ang.sin();
            let dot_r = (1.5 + (i % 3) as f32) * dpi_scale;
            let mut pb = sk::PathBuilder::new();
            pb.push_circle(sx, sy, dot_r);
            if let Some(path) = pb.finish() {
                let mut p = sk::Paint { anti_alias: true, ..Default::default() };
                let col = if f1 < bits_ratio.clamp(0.1, 0.9) { 0x38bdf8u32 } else { 0xa78bfau32 };
                p.set_color_rgba8((col >> 16) as u8, (col >> 8) as u8, col as u8, 195);
                pix.fill_path(&path, &p, sk::FillRule::Winding, sk::Transform::identity(), None);
            }
        }
        self.text(r(area.x + 14, area.y + 10, area.w - 28, 20), &crate::i18n::tf("v3.fmt.d3d67861", &[("source", source)]), 12, SEMIBOLD, 0xe2e8f0, LEFT);
        self.mono_text(r(area.x + 14, area.bottom() - 26, area.w - 28, 18), &crate::i18n::tf("v3.fmt.5b00fe23", &[("shannon", &format!("{shannon:.3}")), ("p0", &format!("{:.1}", bits_ratio * 100.0))]), 10, NORMAL, 0x94a3b8, LEFT);
    }
    fn cache_media(&mut self, key: String, map: sk::Pixmap) {
        let limit = if key.starts_with("png:avatar-") { 80 } else { 32 };
        if self.media_cache.len() >= limit && !self.media_cache.contains_key(&key)
            && let Some(old) = self.media_order.first().cloned()
        {
            self.media_order.remove(0);
            self.media_cache.remove(&old);
        }
        self.media_order.retain(|k| k != &key);
        self.media_order.push(key.clone());
        self.media_cache.insert(key, map);
    }
    pub fn draw_svg_doc(&mut self, key: &str, svg: &str, area: R) -> bool {
        if svg.trim().is_empty() || area.w <= 2 || area.h <= 2 {
            return false;
        }
        let q = self.rect(area);
        let (dw, dh) = ((q.right - q.left).max(1) as u32, (q.bottom - q.top).max(1) as u32);
        let cache_key = format!("svg:{key}:{dw}x{dh}:{}", svg.len());
        let sprite = if let Some(hit) = self.media_cache.remove(&cache_key) {
            hit
        } else {
            let Ok(tree) = usvg::Tree::from_str(svg, &usvg::Options::default()) else {
                return false;
            };
            let Some(mut map) = sk::Pixmap::new(dw, dh) else {
                return false;
            };
            let sz = tree.size();
            let sx = dw as f32 / sz.width().max(1.0);
            let sy = dh as f32 / sz.height().max(1.0);
            let scale = sx.min(sy);
            let tx = (dw as f32 - sz.width() * scale) * 0.5;
            let ty = (dh as f32 - sz.height() * scale) * 0.5;
            let mut pm = map.as_mut();
            resvg::render(&tree, sk::Transform::from_scale(scale, scale).post_translate(tx, ty), &mut pm);
            for p in map.pixels_mut() {
                let (r, g, b) = (p.red(), p.green(), p.blue());
                *p = sk::PremultipliedColorU8::from_rgba(b, g, r, p.alpha()).unwrap();
            }
            map
        };
        let paint = sk::PixmapPaint::default();
        self.pixels().draw_pixmap(q.left, q.top, sprite.as_ref(), &paint, sk::Transform::identity(), None);
        self.cache_media(cache_key, sprite);
        true
    }
    pub fn draw_png_cached(&mut self, key: &str, bytes: &[u8], area: R, rad: i32) -> bool {
        if bytes.is_empty() || area.w <= 2 || area.h <= 2 {
            return false;
        }
        let pos = self.rect(area);
        let size = self.scale(area.w.min(area.h)).max(1);
        let x = self.clip.left.max(pos.left);
        let y = self.clip.top.max(pos.top);
        let w = self.clip.right.min(pos.left + size) - x;
        let h = self.clip.bottom.min(pos.top + size) - y;
        if w <= 0 || h <= 0 { return true; }
        let cache_key = format!("png:{key}:{size}:{rad}");
        let sprite = if let Some(hit) = self.media_cache.remove(&cache_key) {
            hit
        } else {
            let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
            decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
            let Ok(mut reader) = decoder.read_info() else { return false; };
            if reader.info().width > 4096 || reader.info().height > 4096 { return false; }
            let mut buf = vec![0u8; reader.output_buffer_size()];
            let Ok(info) = reader.next_frame(&mut buf) else { return false; };
            if info.width == 0 || info.height == 0 || info.width > 4096 || info.height > 4096 {
                return false;
            }
            let raw = &buf[..info.buffer_size()];
            let bpp = match info.color_type {
                png::ColorType::Rgba => 4,
                png::ColorType::Rgb => 3,
                _ => return false,
            };
            let Some(mut map) = sk::Pixmap::new(info.width, info.height) else { return false; };
            let dst = map.pixels_mut();
            for (i, px) in dst.iter_mut().enumerate() {
                let s = i * bpp;
                let a = if bpp == 4 { raw[s + 3] } else { 255 };
                let pr = (raw[s] as u16 * a as u16 / 255) as u8;
                let pg = (raw[s + 1] as u16 * a as u16 / 255) as u8;
                let pb = (raw[s + 2] as u16 * a as u16 / 255) as u8;
                *px = sk::PremultipliedColorU8::from_rgba(pb, pg, pr, a).unwrap();
            }
            // Rasterize a thumbnail once, including its circular mask. Neither the
            // mask nor its intermediate buffer should be the size of the window.
            let Some(mut scaled) = sk::Pixmap::new(size as u32, size as u32) else { return false; };
            let mask = if rad > 0 {
                let Some(mut mask) = sk::Mask::new(size as u32, size as u32) else { return false; };
                if let Some(path) = rounded_path(0., 0., size as f32, size as f32, size as f32 / 2.) {
                    mask.fill_path(&path, sk::FillRule::Winding, true, sk::Transform::identity());
                }
                Some(mask)
            } else { None };
            let paint = sk::PixmapPaint { quality: sk::FilterQuality::Bicubic, ..Default::default() };
            scaled.draw_pixmap(0, 0, map.as_ref(), &paint,
                sk::Transform::from_scale(size as f32 / info.width as f32, size as f32 / info.height as f32), mask.as_ref());
            scaled
        };
        let trimmed = (w < size || h < size).then(|| copy_sub_pixmap(&sprite, x - pos.left, y - pos.top, w, h));
        self.pixels().draw_pixmap(x, y, trimmed.as_ref().unwrap_or(&sprite).as_ref(),
            &sk::PixmapPaint::default(), sk::Transform::identity(), None);
        self.cache_media(cache_key, sprite);
        true
    }
    pub fn draw_bitmap(&mut self, sprite: &sk::Pixmap, area: R, rad: i32, zoom: f32, (pan_x, pan_y): (f32, f32)) {
        let q = self.rect(area);
        let (dw, dh) = ((q.right - q.left).max(1) as f32, (q.bottom - q.top).max(1) as f32);
        let fit = (dw / sprite.width() as f32).min(dh / sprite.height() as f32) * zoom.clamp(0.1, 8.0);
        let tx = q.left as f32 + (dw - sprite.width() as f32 * fit) * 0.5 + pan_x * self.dpi as f32 / 96.0;
        let ty = q.top as f32 + (dh - sprite.height() as f32 * fit) * 0.5 + pan_y * self.dpi as f32 / 96.0;
        let mask = if rad > 0 {
            let mut m = sk::Mask::new(self.width as u32, self.height as u32);
            if let Some(ref mut mm) = m {
                let s = (self.scale(rad) as f32).min(dw * 0.5).min(dh * 0.5);
                if let Some(path) = rounded_path(q.left as f32, q.top as f32, dw, dh, s) {
                    mm.fill_path(&path, sk::FillRule::Winding, true, sk::Transform::identity());
                }
            }
            m
        } else {
            None
        };
        let paint = sk::PixmapPaint { quality: sk::FilterQuality::Bilinear, ..Default::default() };
        self.pixels().draw_pixmap(0, 0, sprite.as_ref(), &paint, sk::Transform::from_scale(fit, fit).post_translate(tx, ty), mask.as_ref());
    }
    pub fn sparkline_chart(&mut self, area: R, pts: &[f64], stroke_c: Ink, fill_c: Ink) {
        self.panel(area, 8, fill_c, 0);
        let inner = area.pad(8);
        if pts.len() < 2 {
            return;
        }
        let min_v = pts.iter().copied().fold(f64::MAX, f64::min);
        let max_v = pts.iter().copied().fold(f64::MIN, f64::max);
        let span = (max_v - min_v).max(1e-6);
        let norm: Vec<f64> = pts.iter().map(|v| 1.0 - (v - min_v) / span).collect();
        self.sparkline(inner, &norm, stroke_c, fill_c);
    }
    pub fn draw_context_ring(&mut self, a: R, track: Ink, color: Ink, total_frac: f32, used_frac: f32, thickness: f32) {
        let q = self.rect(a);
        let size = (q.right - q.left).min(q.bottom - q.top);
        if size < 4 {
            return;
        }
        if q.right <= self.clip.left || q.left >= self.clip.right || q.bottom <= self.clip.top || q.top >= self.clip.bottom {
            return;
        }
        let thick_px = thickness * self.dpi as f32 / 96.0;
        let total_q = (total_frac.clamp(0.0, 1.0) * 1000.0).round() as u16;
        let used_q = (used_frac.clamp(0.0, 1.0) * 1000.0).round() as u16;
        let thick_q = (thick_px * 10.0).round() as u16;
        let key = (size, track, color, total_q, used_q, thick_q);
        if self.ring_cache.len() >= 32 && !self.ring_cache.contains_key(&key) {
            self.ring_cache.clear();
        }
        if let std::collections::hash_map::Entry::Vacant(e) = self.ring_cache.entry(key) {
            let Some(mut map) = sk::Pixmap::new(size as u32, size as u32) else {
                return;
            };
            let cx = size as f32 / 2.0;
            let cy = size as f32 / 2.0;
            let rad = (size as f32 - thick_px) / 2.0;
            let stroke = sk::Stroke {
                width: thick_px,
                line_cap: if thickness >= 4.0 { sk::LineCap::Butt } else { sk::LineCap::Round },
                ..Default::default()
            };
            let draw_arc = |pm: &mut sk::PixmapMut<'_>, ratio: f32, ink: Ink| {
                let clamped = ratio.clamp(0.0, 1.0);
                if clamped <= 0.0 || rad <= 1.0 {
                    return;
                }
                let mut pb = sk::PathBuilder::new();
                let steps = ((clamped * 64.0).ceil() as usize).max(2);
                for i in 0..=steps {
                    let frac = (i as f32 / steps as f32) * clamped;
                    let ang = -std::f32::consts::FRAC_PI_2 + frac * std::f32::consts::TAU;
                    let px_x = cx + rad * ang.cos();
                    let px_y = cy + rad * ang.sin();
                    if i == 0 {
                        pb.move_to(px_x, px_y);
                    } else {
                        pb.line_to(px_x, px_y);
                    }
                }
                if clamped >= 1.0 {
                    pb.close();
                }
                if let Some(path) = pb.finish() {
                    let mut p = sk::Paint { anti_alias: true, ..Default::default() };
                    // Store in GDI BGRA byte order for zero-swap blitting.
                    p.set_color_rgba8(ink as u8, (ink >> 8) as u8, (ink >> 16) as u8, 255);
                    pm.stroke_path(&path, &p, &stroke, sk::Transform::identity(), None);
                }
            };
            let mut pm = map.as_mut();
            draw_arc(&mut pm, 1.0, track);
            draw_arc(&mut pm, total_frac, mix_color(track, color, 0.32));
            draw_arc(&mut pm, used_frac, color);
            e.insert(map);
        }
        let sprite = self.ring_cache.remove(&key).unwrap();
        self.blit_pixmap_premul(&sprite, q.left, q.top);
        self.ring_cache.insert(key, sprite);
    }
    pub fn circle_ring(&mut self, a: R, ratio: f32, track: Ink, fill: Ink) {
        self.ring_arc(a, 1.0, track, 2.2);
        self.ring_arc(a, ratio, fill, 2.2);
    }
    pub fn ring_arc(&mut self, a: R, ratio: f32, fill: Ink, width: f32) {
        let q = self.rect(a);
        let cx = (q.left + q.right) as f32 / 2.0;
        let cy = (q.top + q.bottom) as f32 / 2.0;
        let thickness = width * self.dpi as f32 / 96.0;
        let rad = ((q.right - q.left).min(q.bottom - q.top) as f32 - thickness) / 2.0;
        let clamped = ratio.clamp(0.0, 1.0);
        if clamped > 0.0 && rad > 1. {
            let stroke = sk::Stroke {
                width: thickness,
                line_cap: if width >= 4.0 { sk::LineCap::Butt } else { sk::LineCap::Round },
                ..Default::default()
            };
            let mut paint = sk::Paint { anti_alias: true, ..Default::default() };
            let mut pb = sk::PathBuilder::new();
            let steps = ((clamped * 64.0).ceil() as usize).max(2);
            for i in 0..=steps {
                let frac = (i as f32 / steps as f32) * clamped;
                let ang = -std::f32::consts::FRAC_PI_2 + frac * std::f32::consts::TAU;
                let px = cx + rad * ang.cos();
                let py = cy + rad * ang.sin();
                if i == 0 {
                    pb.move_to(px, py);
                } else {
                    pb.line_to(px, py);
                }
            }
            if clamped >= 1.0 {
                pb.close();
            }
            if let Some(path) = pb.finish() {
                paint.set_color_rgba8(fill as u8, (fill >> 8) as u8, (fill >> 16) as u8, 255);
                self.pixels()
                    .stroke_path(&path, &paint, &stroke, sk::Transform::identity(), None);
            }
        }
    }
    pub fn progress_bar(&mut self, a: R, ratio: f32, track: Ink, fill: Ink) {
        self.round(a, a.h / 2, track);
        let fw = ((a.w as f32 * ratio.clamp(0.0, 1.0)).round() as i32).max(0);
        if fw > 0 {
            self.round(r(a.x, a.y, fw.min(a.w), a.h), a.h / 2, fill);
        }
    }
    pub fn candle_chart_ex(
        &mut self,
        area: R,
        candles: &[(f64, f64, f64, f64)],
        volumes: &[f64],
        opts: CandleOptions,
        c: Colors,
    ) {
        self.panel(area, 10, c.line, c.surface);
        let inner = area.pad(14);
        if candles.is_empty() || inner.w < 20 || inner.h < 20 {
            let mut curve = vec![];
            for i in 0..24 {
                let x = i as f64 / 23.0;
                let y = 0.52 + 0.14 * (x * 5.0).sin() - 0.18 * x;
                curve.push(y);
            }
            self.sparkline(inner, &curve, c.primary, c.tint);
            self.text(
                r(inner.x, inner.bottom() - 20, inner.w, 18),
                crate::i18n::tr("v3.ui.1510e355"),
                11,
                NORMAL,
                c.muted,
                CENTER,
            );
            return;
        }
        let vol_h = if opts.show_volume && !volumes.is_empty() && inner.h > 100 {
            inner.h * 22 / 100
        } else {
            0
        };
        let price_h = (inner.h - vol_h - if vol_h > 0 { 8 } else { 0 }).max(24);
        let mut min_p = f64::MAX;
        let mut max_p = f64::MIN;
        for &(_, h, l, _) in candles {
            min_p = min_p.min(l);
            max_p = max_p.max(h);
        }
        let span = (max_p - min_p).max(1e-6);
        let n = candles.len();
        let step = inner.w as f32 / n.max(1) as f32;
        let bw = (step * 0.62).max(2.0) as i32;
        let to_y = |p: f64| inner.y + ((max_p - p) / span * price_h as f64).round() as i32;
        let max_vol = volumes.iter().copied().fold(0.0f64, f64::max).max(1e-9);
        for (i, &(o, h, l, cl)) in candles.iter().enumerate() {
            let cx = inner.x + ((i as f32 + 0.5) * step).round() as i32;
            let color = if cl >= o { c.green } else { c.danger };
            let top_w = to_y(h);
            let bot_w = to_y(l);
            self.fill(r(cx, top_w, 1, (bot_w - top_w).max(1)), color);
            let top_b = to_y(o.max(cl));
            let bot_b = to_y(o.min(cl));
            self.round(r(cx - bw / 2, top_b, bw.max(2), (bot_b - top_b).max(2)), 1, color);
            if vol_h > 0 && let Some(&v) = volumes.get(i) {
                let vh = ((v / max_vol).clamp(0.0, 1.0) * vol_h as f64).round() as i32;
                if vh > 0 {
                    self.layer(r(cx - bw / 2, inner.bottom() - vh, bw.max(2), vh), 1, color, 110);
                }
            }
        }
        if opts.show_ma && candles.len() >= 9 {
            let mut series = Vec::new();
            for (period, color) in [(9usize, c.accent), (21usize, c.warn)] {
                if candles.len() < period {
                    continue;
                }
                let mut pts = Vec::new();
                for i in (period - 1)..candles.len() {
                    let avg: f64 = candles[(i + 1 - period)..=i].iter().map(|c| c.3).sum::<f64>() / period as f64;
                    pts.push((i as f64, avg));
                }
                series.push((color, pts));
            }
            let q = self.rect(inner);
            let dpi_s = self.dpi as f32 / 96.0;
            let stroke = sk::Stroke { width: 1.5 * dpi_s, line_cap: sk::LineCap::Round, ..Default::default() };
            let mut pix = self.pixels();
            for (color, pts) in series {
                let mut pb = sk::PathBuilder::new();
                for (k, (idx, avg)) in pts.iter().enumerate() {
                    let sx = q.left as f32 + (*idx as f32 + 0.5) * step * dpi_s;
                    let sy = q.top as f32 + ((max_p - *avg) / span * price_h as f64) as f32 * dpi_s;
                    if k == 0 { pb.move_to(sx, sy); } else { pb.line_to(sx, sy); }
                }
                if let Some(path) = pb.finish() {
                    let mut p = sk::Paint { anti_alias: true, ..Default::default() };
                    p.set_color_rgba8(color as u8, (color >> 8) as u8, (color >> 16) as u8, 220);
                    pix.stroke_path(&path, &p, &stroke, sk::Transform::identity(), None);
                }
            }
        }
        if inner.hit(opts.mouse.0, opts.mouse.1) {
            let idx = (((opts.mouse.0 - inner.x) as f32 / step) as usize).min(candles.len() - 1);
            let (o, h, l, cl) = candles[idx];
            let cx = inner.x + ((idx as f32 + 0.5) * step).round() as i32;
            self.fill(r(cx, inner.y, 1, inner.h), c.line);
            self.mono_text(
                r(inner.x + 2, inner.y - 2, inner.w - 4, 16),
                &format!("O {o:.2}  H {h:.2}  L {l:.2}  C {cl:.2}"),
                10,
                MEDIUM,
                c.ink,
                LEFT,
            );
        }
    }
    fn sparkline(&mut self, inner: R, pts: &[f64], stroke_c: Ink, fill_c: Ink) {
        if pts.len() < 2 {
            return;
        }
        let q = self.rect(inner);
        let w = (q.right - q.left) as f32;
        let h = (q.bottom - q.top - 22) as f32;
        if h <= 4.0 {
            return;
        }
        let mut line = sk::PathBuilder::new();
        let mut area = sk::PathBuilder::new();
        for (i, &val) in pts.iter().enumerate() {
            let x = q.left as f32 + w * i as f32 / (pts.len() - 1) as f32;
            let y = q.top as f32 + h * val.clamp(0.05, 0.95) as f32;
            if i == 0 {
                line.move_to(x, y);
                area.move_to(x, q.top as f32 + h);
                area.line_to(x, y);
            } else {
                line.line_to(x, y);
                area.line_to(x, y);
            }
        }
        area.line_to(q.right as f32, q.top as f32 + h);
        area.close();
        if let Some(path) = area.finish() {
            let mut p = sk::Paint {
                anti_alias: true,
                ..Default::default()
            };
            p.set_color_rgba8(fill_c as u8, (fill_c >> 8) as u8, (fill_c >> 16) as u8, 120);
            self.pixels()
                .fill_path(&path, &p, sk::FillRule::Winding, sk::Transform::identity(), None);
        }
        if let Some(path) = line.finish() {
            let mut p = sk::Paint {
                anti_alias: true,
                ..Default::default()
            };
            p.set_color_rgba8(
                stroke_c as u8,
                (stroke_c >> 8) as u8,
                (stroke_c >> 16) as u8,
                220,
            );
            let s = sk::Stroke {
                width: 2.0 * self.dpi as f32 / 96.0,
                line_cap: sk::LineCap::Round,
                line_join: sk::LineJoin::Round,
                ..Default::default()
            };
            self.pixels()
                .stroke_path(&path, &p, &s, sk::Transform::identity(), None);
        }
    }
    pub fn icon(&mut self, name: &'static str, a: R, color: Ink) {
        let size = self.scale(a.w.min(a.h)).max(1);
        let pos = self.rect(a);
        let x = self.clip.left.max(pos.left);
        let y = self.clip.top.max(pos.top);
        let w = self.clip.right.min(pos.left + size) - x;
        let h = self.clip.bottom.min(pos.top + size) - y;
        if w <= 0 || h <= 0 { return; }
        let key = (name, color, size);
        self.sprites.entry(key).or_insert_with(|| {
            let svg = if name == "logo" {
                include_str!("logo.svg").to_owned()
            } else {
                asset(name)
                    .replace("currentColor", &format!("#{color:06x}"))
                    .replace("stroke-width=\"2\"", "stroke-width=\"1.75\"")
            };
            let tree = usvg::Tree::from_str(&svg, &usvg::Options::default()).unwrap();
            let mut map = sk::Pixmap::new(size as u32, size as u32).unwrap();
            let s = tree.size();
            let factor = size as f32 / s.width().max(s.height());
            let mut pm = map.as_mut();
            resvg::render(&tree, sk::Transform::from_scale(factor, factor), &mut pm);
            for p in map.pixels_mut() {
                let (r, g, b) = (p.red(), p.green(), p.blue());
                *p = sk::PremultipliedColorU8::from_rgba(b, g, r, p.alpha()).unwrap();
            }
            map
        });
        let sprite = self.sprites.remove(&key).unwrap();
        self.blit_pixmap_premul(&sprite, pos.left, pos.top);
        self.sprites.insert(key, sprite);
    }
    pub fn draw_app_logo(&mut self, a: R, rad: i32) {
        let Some(logo) = app_logo_pixmap() else {
            self.icon("logo", a, 0);
            return;
        };
        let q = self.rect(a);
        let (w, h) = ((q.right - q.left).max(1), (q.bottom - q.top).max(1));
        let rad_px = self.scale(rad).max(0);
        let key = (w, h, rad_px);
        let cached = self.logo_cache.entry(key).or_insert_with(|| {
            let mut out = sk::Pixmap::new(w as u32, h as u32).unwrap();
            let mut mask = if rad_px > 0 {
                let mut m = sk::Mask::new(w as u32, h as u32);
                if let Some(ref mut mm) = m {
                    let s = (rad_px as f32).min(w as f32 / 2.0).min(h as f32 / 2.0);
                    if let Some(path) = rounded_path(0.0, 0.0, w as f32, h as f32, s) {
                        mm.fill_path(&path, sk::FillRule::Winding, true, sk::Transform::identity());
                    }
                }
                m
            } else {
                None
            };
            let paint = sk::PixmapPaint {
                quality: sk::FilterQuality::Bilinear,
                ..Default::default()
            };
            let sx = w as f32 / logo.width() as f32;
            let sy = h as f32 / logo.height() as f32;
            out.draw_pixmap(0, 0, logo.as_ref(), &paint, sk::Transform::from_scale(sx, sy), mask.as_ref());
            let _ = &mut mask;
            out
        });
        let paint = sk::PixmapPaint::default();
        pixmap_mut(self.bits, self.width, self.height, &mut self.gdi_dirty).draw_pixmap(
            q.left,
            q.top,
            cached.as_ref(),
            &paint,
            sk::Transform::identity(),
            None,
        );
    }
    #[allow(dead_code)]
    pub fn landscape(&mut self, area: R, dark: bool) {
        let b = self.rect(area);
        let (w, h) = (b.right - b.left, b.bottom - b.top);
        if w < 10 || h < 10 {
            return;
        }
        let fresh = self
            .landscape
            .as_ref()
            .is_none_or(|x| (x.0, x.1, x.2) != (w, h, dark));
        if fresh {
            let pix = crate::landscape::render(w as u32, h as u32, dark);
            self.landscape = Some((w, h, dark, pix));
        }
        let sprite = self.landscape.take().unwrap();
        self.pixels().draw_pixmap(
            b.left,
            b.top,
            sprite.3.as_ref(),
            &sk::PixmapPaint::default(),
            sk::Transform::identity(),
            None,
        );
        self.landscape = Some(sprite);
    }
    pub fn linear_gradient_rect(&mut self, a: R, top_left: Ink, bottom_right: Ink) {
        if a.w <= 0 || a.h <= 0 {
            return;
        }
        let b = self.rect(a);
        let (x, y, w, h) = (
            b.left as f32,
            b.top as f32,
            (b.right - b.left) as f32,
            (b.bottom - b.top) as f32,
        );
        // 160deg CSS linear gradient vector (matching splash.html).
        let rad = 160.0f32.to_radians();
        let (dx, dy) = (rad.sin(), -rad.cos());
        let len = (w * dx.abs() + h * dy.abs()) * 0.5;
        let (cx, cy) = (x + w * 0.5, y + h * 0.5);
        let c1 = sk::Color::from_rgba8(top_left as u8, (top_left >> 8) as u8, (top_left >> 16) as u8, 255);
        let c2 = sk::Color::from_rgba8(bottom_right as u8, (bottom_right >> 8) as u8, (bottom_right >> 16) as u8, 255);
        let stops = [sk::GradientStop::new(0.0, c1), sk::GradientStop::new(1.0, c2)];
        let Some(shader) = sk::LinearGradient::new(
            sk::Point::from_xy(cx - dx * len, cy - dy * len),
            sk::Point::from_xy(cx + dx * len, cy + dy * len),
            stops.to_vec(),
            sk::SpreadMode::Pad,
            sk::Transform::identity(),
        ) else {
            self.fill(a, bottom_right);
            return;
        };
        let paint = sk::Paint {
            shader,
            anti_alias: true,
            ..Default::default()
        };
        if let Some(rect) = sk::Rect::from_xywh(x, y, w, h) {
            self.pixels()
                .fill_rect(rect, &paint, sk::Transform::identity(), None);
        }
    }
    #[allow(clippy::too_many_arguments)]
    pub fn spinner_ring(
        &mut self,
        cx: i32,
        cy: i32,
        diameter: i32,
        stroke: i32,
        track: Ink,
        accent: Ink,
        angle_deg: f32,
        opacity: f32,
    ) {
        let fcx = self.scale(cx) as f32;
        let fcy = self.scale(cy) as f32;
        let radius = ((self.scale(diameter) as f32) * 0.5 - (self.scale(stroke) as f32) * 0.5).max(2.0);
        let width = (self.scale(stroke) as f32).max(1.5);
        let alpha = (opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
        let stroke_style = sk::Stroke {
            width,
            line_cap: sk::LineCap::Round,
            ..Default::default()
        };
        let mut pb = sk::PathBuilder::new();
        pb.push_circle(fcx, fcy, radius);
        if let Some(path) = pb.finish() {
            let mut tp = sk::Paint {
                anti_alias: true,
                ..Default::default()
            };
            tp.set_color_rgba8(track as u8, (track >> 8) as u8, (track >> 16) as u8, (alpha as f32 * 0.45) as u8);
            self.pixels().stroke_path(&path, &tp, &stroke_style, sk::Transform::identity(), None);
        }
        let mut apb = sk::PathBuilder::new();
        let start = angle_deg.to_radians();
        let sweep = 95.0f32.to_radians();
        let steps = 20;
        for i in 0..=steps {
            let t = start + sweep * (i as f32 / steps as f32);
            let px_x = fcx + radius * t.cos();
            let px_y = fcy + radius * t.sin();
            if i == 0 {
                apb.move_to(px_x, px_y);
            } else {
                apb.line_to(px_x, px_y);
            }
        }
        if let Some(path) = apb.finish() {
            let mut ap = sk::Paint {
                anti_alias: true,
                ..Default::default()
            };
            ap.set_color_rgba8(accent as u8, (accent >> 8) as u8, (accent >> 16) as u8, alpha);
            self.pixels().stroke_path(&path, &ap, &stroke_style, sk::Transform::identity(), None);
        }
    }
    pub fn present(&mut self, dst: HDC) {
        unsafe {
            if self.gdi_dirty {
                GdiFlush();
                self.gdi_dirty = false;
            }
            BitBlt(dst, 0, 0, self.width, self.height, self.dc, 0, 0, SRCCOPY);
        }
    }
    #[allow(dead_code)]
    pub fn save(&self, path: &str) -> Result<(), Box<dyn std::error::Error>> {
        let data = unsafe {
            GdiFlush();
            std::slice::from_raw_parts(self.bits, (self.width * self.height * 4) as usize)
        };
        let mut out = Vec::with_capacity(data.len());
        for p in data.as_chunks::<4>().0 {
            out.extend_from_slice(&[p[2], p[1], p[0], 255]);
        }
        let file = std::fs::File::create(path)?;
        let mut enc = png::Encoder::new(file, self.width as u32, self.height as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.write_header()?.write_image_data(&out)?;
        Ok(())
    }
}

pub fn app_logo_pixmap() -> Option<&'static sk::Pixmap> {
    static LOGO: OnceLock<Option<sk::Pixmap>> = OnceLock::new();
    LOGO.get_or_init(|| {
        let root = crate::assets::root().ok()?;
        let file = File::open(root.join("assets/icons/icon.png")).ok()?;
        let mut decoder = png::Decoder::new(file);
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder.read_info().ok()?;
        let mut buf = vec![0u8; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buf).ok()?;
        let bytes = &buf[..info.buffer_size()];
        let (sw, sh) = (info.width as usize, info.height as usize);
        let bpp = match info.color_type {
            png::ColorType::Rgba => 4,
            png::ColorType::Rgb => 3,
            _ => return None,
        };
        let (dw, dh) = (96usize, 96usize);
        let mut out = sk::Pixmap::new(dw as u32, dh as u32)?;
        let out_px = out.pixels_mut();
        for dy in 0..dh {
            let y0 = dy * sh / dh;
            let y1 = ((dy + 1) * sh / dh).max(y0 + 1).min(sh);
            for dx in 0..dw {
                let x0 = dx * sw / dw;
                let x1 = ((dx + 1) * sw / dw).max(x0 + 1).min(sw);
                let (mut sr, mut sg, mut sb, mut sa, mut cnt) = (0u64, 0u64, 0u64, 0u64, 0u64);
                for sy in y0..y1 {
                    let row = sy * sw * bpp;
                    for sx in x0..x1 {
                        let i = row + sx * bpp;
                        let r = bytes[i] as u64;
                        let g = bytes[i + 1] as u64;
                        let b = bytes[i + 2] as u64;
                        let a = if bpp == 4 { bytes[i + 3] as u64 } else { 255 };
                        sr += r * a;
                        sg += g * a;
                        sb += b * a;
                        sa += a;
                        cnt += 1;
                    }
                }
                if cnt == 0 || sa == 0 {
                    continue;
                }
                let a = (sa / cnt).min(255) as u8;
                let pr = (sr / (cnt * 255)).min(a as u64) as u8;
                let pg = (sg / (cnt * 255)).min(a as u64) as u8;
                let pb = (sb / (cnt * 255)).min(a as u64) as u8;
                // Swap R/B for GDI BGRA DIB layout.
                if let Some(col) = sk::PremultipliedColorU8::from_rgba(pb, pg, pr, a) {
                    out_px[dy * dw + dx] = col;
                }
            }
        }
        Some(out)
    })
    .as_ref()
}

fn rounded_path(x: f32, y: f32, w: f32, h: f32, s: f32) -> Option<sk::Path> {
    let mut v = sk::PathBuilder::new();
    let k = s * 0.447715;
    v.move_to(x + s, y);
    v.line_to(x + w - s, y);
    v.cubic_to(x + w - k, y, x + w, y + k, x + w, y + s);
    v.line_to(x + w, y + h - s);
    v.cubic_to(x + w, y + h - k, x + w - k, y + h, x + w - s, y + h);
    v.line_to(x + s, y + h);
    v.cubic_to(x + k, y + h, x, y + h - k, x, y + h - s);
    v.line_to(x, y + s);
    v.cubic_to(x, y + k, x + k, y, x + s, y);
    v.close();
    v.finish()
}

pub enum MdBlock<'a> {
    Para(&'a str),
    Heading(&'a str),
    Quote(&'a str),
    Bullet(&'a str),
    Rule,
    Code(&'a str, &'a str),
    Table(Vec<Vec<&'a str>>),
}

fn clean_inline_md(s: &str) -> String {
    if !s.contains(['*', '`']) {
        return s.to_owned();
    }
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if i + 1 < chars.len() && chars[i] == '*' && chars[i + 1] == '*' {
            i += 2;
            continue;
        }
        if chars[i] == '`' {
            i += 1;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

pub fn split_markdown(text: &str) -> Vec<MdBlock<'_>> {
    let mut out = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        if let Some(pos) = rest.find("```") {
            let before = rest[..pos].trim_matches('\n');
            if !before.is_empty() {
                push_text_blocks(&mut out, before);
            }
            let after_open = &rest[pos + 3..];
            let (lang, body_start) = match after_open.find('\n') {
                Some(nl) => (after_open[..nl].trim(), &after_open[nl + 1..]),
                None => ("", after_open),
            };
            if let Some(end) = body_start.find("```") {
                out.push(MdBlock::Code(lang, body_start[..end].trim_end_matches('\n')));
                rest = body_start[end + 3..].trim_start_matches('\n');
            } else {
                out.push(MdBlock::Code(lang, body_start));
                break;
            }
        } else {
            push_text_blocks(&mut out, rest);
            break;
        }
    }
    out
}

fn parse_table_row(line: &str) -> Vec<&str> {
    let inner = line.trim().trim_start_matches('|').trim_end_matches('|');
    inner.split('|').map(str::trim).collect()
}

fn is_table_sep(line: &str) -> bool {
    if !line.contains('|') {
        return false;
    }
    let cells = parse_table_row(line);
    !cells.is_empty()
        && cells.iter().all(|c| {
            let t = c.trim();
            !t.is_empty() && t.contains('-') && t.bytes().all(|b| matches!(b, b'-' | b':' | b' '))
        })
}

fn push_text_blocks<'a>(out: &mut Vec<MdBlock<'a>>, text: &'a str) {
    let lines: Vec<&'a str> = text.split('\n').map(|l| l.trim_end_matches('\r')).collect();
    let mut i = 0;
    while i < lines.len() {
        let trimmed = lines[i];
        if trimmed.contains('|') && i + 1 < lines.len() && is_table_sep(lines[i + 1]) {
            let mut rows = Vec::new();
            rows.push(parse_table_row(trimmed));
            i += 2;
            while i < lines.len() && lines[i].contains('|') && !lines[i].trim().is_empty() {
                rows.push(parse_table_row(lines[i]));
                i += 1;
            }
            out.push(MdBlock::Table(rows));
            continue;
        }
        if trimmed.trim() == "---" || trimmed.trim() == "***" {
            out.push(MdBlock::Rule);
        } else if let Some(h) = trimmed
            .strip_prefix("### ")
            .or_else(|| trimmed.strip_prefix("## "))
            .or_else(|| trimmed.strip_prefix("# "))
        {
            out.push(MdBlock::Heading(h));
        } else if let Some(q) = trimmed.strip_prefix("> ") {
            out.push(MdBlock::Quote(q));
        } else if let Some(b) = trimmed.strip_prefix("- ").or_else(|| trimmed.strip_prefix("* ")) {
            out.push(MdBlock::Bullet(b));
        } else {
            out.push(MdBlock::Para(trimmed));
        }
        i += 1;
    }
}


impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.original);
            DeleteObject(self.bitmap);
            for f in self.fonts.values() {
                DeleteObject(*f);
            }
            for path in &self.private_fonts {
                RemoveFontResourceExW(path.as_ptr(), FR_PRIVATE, null_mut());
            }
            DeleteDC(self.dc);
        }
    }
}
