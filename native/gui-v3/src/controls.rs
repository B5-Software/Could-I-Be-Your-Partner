// SPDX-License-Identifier: GPL-3.0-or-later
//! Native Win32 EDIT controls preserve full platform IME, undo, clipboard & selection.
use crate::i18n::tr;
use crate::paint::*;
use std::{
    cell::{Cell, RefCell},
    fs::File,
    mem::size_of,
    path::{Path, PathBuf},
    ptr::{copy_nonoverlapping, null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::{DataExchange::*, Memory::*},
    UI::{
        Controls::*,
        Input::KeyboardAndMouse::*,
        Shell::{DefSubclassProc, DragQueryFileW, HDROP, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

pub const KEY: u32 = WM_APP + 2;
thread_local! { pub static OSK_PAGING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }
pub const CHANGE: u32 = WM_APP + 3;
pub const PASTE_IMAGE: u32 = WM_APP + 4;

#[derive(Clone, PartialEq, Eq)]
pub struct EditShadow {
    pub width: i32,
    pub height: i32,
    pub bg: Ink,
    pub pixels: Vec<u32>,
}

struct ScratchDib {
    dc: HDC,
    bitmap: HBITMAP,
    original: HGDIOBJ,
    bits: *mut u32,
    w: i32,
    h: i32,
}

impl Drop for ScratchDib {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.original);
            DeleteObject(self.bitmap);
            DeleteDC(self.dc);
        }
    }
}

impl ScratchDib {
    fn ensure(slot: &mut Option<Self>, w: i32, h: i32) -> Option<(&mut Self, &mut [u32])> {
        let needs_new = slot.as_ref().is_none_or(|d| d.w != w || d.h != h);
        if needs_new {
            *slot = None;
            if w <= 0 || h <= 0 || w > 8192 || h > 8192 {
                return None;
            }
            unsafe {
                let dc = CreateCompatibleDC(null_mut());
                if dc.is_null() {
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
                let mut bits = null_mut();
                let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
                if bitmap.is_null() || bits.is_null() {
                    if !bitmap.is_null() {
                        DeleteObject(bitmap);
                    }
                    DeleteDC(dc);
                    return None;
                }
                let original = SelectObject(dc, bitmap);
                *slot = Some(Self {
                    dc,
                    bitmap,
                    original,
                    bits: bits.cast(),
                    w,
                    h,
                });
            }
        }
        let dib = slot.as_mut()?;
        let len = (dib.w as usize) * (dib.h as usize);
        let slice = unsafe { std::slice::from_raw_parts_mut(dib.bits, len) };
        Some((dib, slice))
    }
}

pub fn composite_edit_shadow(edit_px: &mut [u32], shadow_px: &[u32], bg: Ink) {
    let bg_rgb = bg & 0x00ff_ffff;
    let br = (bg_rgb >> 16) & 0xff;
    let bg_g = (bg_rgb >> 8) & 0xff;
    let bb = bg_rgb & 0xff;
    for (dst, &src) in edit_px.iter_mut().zip(shadow_px.iter()) {
        let s_rgb = src & 0x00ff_ffff;
        if s_rgb == bg_rgb {
            continue;
        }
        let d_rgb = *dst & 0x00ff_ffff;
        if d_rgb == bg_rgb {
            *dst = s_rgb;
            continue;
        }
        let sr = (s_rgb >> 16) & 0xff;
        let sg = (s_rgb >> 8) & 0xff;
        let sb = s_rgb & 0xff;
        let dr = (d_rgb >> 16) & 0xff;
        let dg = (d_rgb >> 8) & 0xff;
        let db = d_rgb & 0xff;
        let blend = |dc: u32, sc: u32, bc: u32| -> u32 {
            if sc <= bc && bc > 0 {
                (dc * sc + (bc >> 1)) / bc
            } else {
                (dc + sc.saturating_sub(bc)).min(255)
            }
        };
        let out_r = blend(dr, sr, br);
        let out_g = blend(dg, sg, bg_g);
        let out_b = blend(db, sb, bb);
        *dst = (out_r << 16) | (out_g << 8) | out_b;
    }
}

// EDIT may erase the margins after the parent returns from WM_CTLCOLOREDIT,
// on another DC. DC_BRUSH then uses that DC’s default (black) brush color.
// Give each control a stable solid brush and release it on theme changes.
struct EditBrush(Ink, HBRUSH);

impl Drop for EditBrush {
    fn drop(&mut self) {
        unsafe { DeleteObject(self.1); }
    }
}

thread_local! {
    static EDIT_BRUSHES: RefCell<[Option<EditBrush>; 5]> = const { RefCell::new([const { None }; 5]) };
    pub static DARK: Cell<bool> = const { Cell::new(false) };
    pub static BACKGROUND: Cell<Ink> = const { Cell::new(0xffffff) };
    static EDIT_BGS: [Cell<u32>; 4] = const {
        [
            Cell::new(u32::MAX),
            Cell::new(u32::MAX),
            Cell::new(u32::MAX),
            Cell::new(u32::MAX),
        ]
    };
    pub static COMPOSING: Cell<bool> = const { Cell::new(false) };
    static HIDDEN_CARET: Cell<HWND> = const { Cell::new(null_mut()) };
    static SKIP_CHAR: Cell<bool> = const { Cell::new(false) };
    pub static TEMP: Cell<bool> = const { Cell::new(false) };
    pub static BUSY: Cell<bool> = const { Cell::new(false) };
    pub static COMPOSER_MODE: Cell<u8> = const { Cell::new(0) }; // 0=chat, 1=code, 2=babe, 3=superagent
    pub static FIND_MODE: Cell<u8> = const { Cell::new(0) }; // 0=sidebar search, 1=palette, 2=model picker
    static EDIT_SHADOWS: RefCell<[Option<EditShadow>; 4]> = const { RefCell::new([None, None, None, None]) };
    static SCRATCH_DIB: RefCell<Option<ScratchDib>> = const { RefCell::new(None) };
}

pub fn set_edit_bg(kind: usize, bg: Ink) -> bool {
    if kind >= 4 {
        return false;
    }
    let next = bg & 0x00ff_ffff;
    EDIT_BGS.with(|bgs| bgs[kind].replace(next) != next)
}

pub fn edit_bg(kind: usize) -> Ink {
    if kind < 4 {
        let v = EDIT_BGS.with(|bgs| bgs[kind].get());
        if v != u32::MAX {
            return v;
        }
    }
    BACKGROUND.get()
}

pub fn set_edit_shadow(kind: usize, next: Option<EditShadow>) -> bool {
    if kind >= 4 {
        return false;
    }
    EDIT_SHADOWS.with(|slots| {
        let mut arr = slots.borrow_mut();
        if arr[kind] == next {
            false
        } else {
            arr[kind] = next;
            true
        }
    })
}

fn has_edit_shadow(kind: usize) -> bool {
    if kind >= 4 {
        return false;
    }
    EDIT_SHADOWS.with(|slots| slots.borrow()[kind].is_some())
}

pub fn app_shortcut(key: u16) -> bool {
    matches!(key, 66 | 68 | 70 | 73 | 75 | 78 | 80 | 83 | 84)
}

pub fn palette_navigation(key: u16) -> bool {
    matches!(key, VK_UP | VK_DOWN | VK_PRIOR | VK_NEXT | VK_TAB)
        || (pressed(VK_CONTROL) && matches!(key, VK_HOME | VK_END))
}

pub fn pressed(key: u16) -> bool {
    unsafe { GetKeyState(key as i32) < 0 }
}

pub fn contents(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        let mut buf = vec![0; len as usize + 1];
        let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), len + 1);
        String::from_utf16_lossy(&buf[..n as usize])
    }
}

pub fn change(hwnd: HWND, s: &str) {
    unsafe {
        let text = s.replace("\r\n", "\n").replace('\n', "\r\n");
        let utf16 = wide(&text);
        SetWindowTextW(hwnd, utf16.as_ptr());
        // A negative EM_SETSEL start only clears selection. Place the caret
        // explicitly after the restored draft, in UTF-16 code units.
        let end = utf16.len() - 1;
        SendMessageW(hwnd, EM_SETSEL, end, end as _);
        SendMessageW(hwnd, EM_SCROLLCARET, 0, 0);
    }
}

pub fn set_password_mode(hwnd: HWND, secret: bool) {
    unsafe {
        SendMessageW(hwnd, EM_SETPASSWORDCHAR, if secret { '•' as usize } else { 0 }, 0);
        InvalidateRect(hwnd, std::ptr::null(), 1);
    }
}

pub fn highlight(hwnd: HWND) {
    unsafe {
        SendMessageW(hwnd, EM_SETSEL, 0, -1);
    }
}

pub fn copy_text(hwnd: HWND, text: &str) -> bool {
    unsafe {
        if OpenClipboard(hwnd) == 0 {
            return false;
        }
        let utf = wide(text);
        let mem = GlobalAlloc(GMEM_MOVEABLE, utf.len() * 2);
        let mut ok = false;
        if !mem.is_null() {
            let dst = GlobalLock(mem).cast::<u16>();
            if !dst.is_null() {
                copy_nonoverlapping(utf.as_ptr(), dst, utf.len());
                GlobalUnlock(mem);
                ok = EmptyClipboard() != 0 && !SetClipboardData(13, mem).is_null();
            }
            if !ok {
                GlobalFree(mem);
            }
        }
        CloseClipboard();
        ok
    }
}

pub fn read_clipboard_text(hwnd: HWND) -> Option<String> {
    unsafe {
        if OpenClipboard(hwnd) == 0 {
            return None;
        }
        let h = GetClipboardData(13); // CF_UNICODETEXT
        let mut out = None;
        if !h.is_null() {
            let ptr = GlobalLock(h).cast::<u16>();
            if !ptr.is_null() {
                let mut len = 0usize;
                while *ptr.add(len) != 0 {
                    len += 1;
                }
                out = Some(String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len)));
                GlobalUnlock(h);
            }
        }
        CloseClipboard();
        out
    }
}

fn png_clipboard_format() -> u32 {
    static FMT: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *FMT.get_or_init(|| {
        let name: Vec<u16> = "PNG\0".encode_utf16().collect();
        unsafe { RegisterClipboardFormatW(name.as_ptr()) }
    })
}

pub fn has_clipboard_files() -> bool {
    unsafe { IsClipboardFormatAvailable(15) != 0 } // CF_HDROP
}

pub fn has_clipboard_attachment(hwnd: HWND) -> bool {
    if has_clipboard_files() {
        return true;
    }
    let has_img = unsafe {
        let png_fmt = png_clipboard_format();
        (png_fmt != 0 && IsClipboardFormatAvailable(png_fmt) != 0)
            || IsClipboardFormatAvailable(17) != 0
            || IsClipboardFormatAvailable(8) != 0
    };
    if !has_img {
        return false;
    }
    if unsafe { IsClipboardFormatAvailable(13) == 0 } {
        return true;
    }
    read_clipboard_text(hwnd).is_none_or(|t| t.trim().is_empty())
}

pub fn read_clipboard_files(hwnd: HWND) -> Vec<PathBuf> {
    let mut files = Vec::new();
    unsafe {
        if OpenClipboard(hwnd) == 0 {
            return files;
        }
        let h = GetClipboardData(15); // CF_HDROP
        if !h.is_null() {
            let hdrop = h as HDROP;
            let count = DragQueryFileW(hdrop, u32::MAX, null_mut(), 0).min(32);
            for i in 0..count {
                let len = DragQueryFileW(hdrop, i, null_mut(), 0);
                if len == 0 || len > 4096 {
                    continue;
                }
                let mut buf = vec![0u16; (len as usize) + 1];
                let copied = DragQueryFileW(hdrop, i, buf.as_mut_ptr(), buf.len() as u32);
                if copied > 0 {
                    use std::ffi::OsString;
                    use std::os::windows::ffi::OsStringExt;
                    let p = PathBuf::from(OsString::from_wide(&buf[..copied as usize]));
                    if p.is_file() {
                        files.push(p);
                    }
                }
            }
        }
        CloseClipboard();
    }
    files
}

fn write_rgba_png(dest: &Path, width: u32, height: u32, rgba: &[u8]) -> Option<PathBuf> {
    if let Some(parent) = dest.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let file = File::create(dest).ok()?;
    let mut enc = png::Encoder::new(file, width, height);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().ok()?.write_image_data(rgba).ok()?;
    Some(dest.to_path_buf())
}

fn decode_dib_to_png(slice: &[u8], dest: &Path) -> Option<PathBuf> {
    if slice.len() < size_of::<BITMAPINFOHEADER>() {
        return None;
    }
    let hdr = unsafe { &*(slice.as_ptr().cast::<BITMAPINFOHEADER>()) };
    let w = hdr.biWidth.max(0) as u32;
    let top_down = hdr.biHeight < 0;
    let h_px = hdr.biHeight.unsigned_abs();
    let bpp = hdr.biBitCount;
    let comp = hdr.biCompression;
    if w == 0 || h_px == 0 || w > 8192 || h_px > 8192 || (bpp != 24 && bpp != 32) {
        return None;
    }
    const BI_BITFIELDS_VAL: u32 = 3;
    if comp != BI_RGB && comp != BI_BITFIELDS_VAL {
        return None;
    }
    let hdr_size = hdr.biSize as usize;
    if hdr_size < size_of::<BITMAPINFOHEADER>() || hdr_size > slice.len() {
        return None;
    }
    let extra_masks = if comp == BI_BITFIELDS_VAL && hdr_size == size_of::<BITMAPINFOHEADER>() {
        12usize
    } else {
        0
    };
    let palette_bytes = if hdr.biClrUsed > 0 {
        hdr.biClrUsed as usize * 4
    } else {
        0
    };
    let header_bytes = hdr_size
        .saturating_add(extra_masks)
        .saturating_add(palette_bytes);
    let stride = (w as usize * bpp as usize).div_ceil(32) * 4;
    let needed = header_bytes.saturating_add(stride.saturating_mul(h_px as usize));
    if slice.len() < needed {
        return None;
    }
    // Extract bitfield channel masks for 32-bpp BI_BITFIELDS (default BGRA)
    let (mut rm, mut gm, mut bm, mut am) = (0x00FF0000u32, 0x0000FF00u32, 0x000000FFu32, 0xFF000000u32);
    if comp == BI_BITFIELDS_VAL && bpp == 32 {
        let mask_off = if hdr_size == size_of::<BITMAPINFOHEADER>() {
            hdr_size
        } else {
            40
        };
        if slice.len() >= mask_off + 12 {
            rm = u32::from_le_bytes(slice[mask_off..mask_off + 4].try_into().ok()?);
            gm = u32::from_le_bytes(slice[mask_off + 4..mask_off + 8].try_into().ok()?);
            bm = u32::from_le_bytes(slice[mask_off + 8..mask_off + 12].try_into().ok()?);
            if hdr_size >= 56 && slice.len() >= mask_off + 16 {
                am = u32::from_le_bytes(slice[mask_off + 12..mask_off + 16].try_into().ok()?);
            } else {
                am = 0;
            }
        }
    }
    let shift_scale = |val: u32, mask: u32| -> u8 {
        if mask == 0 {
            return 0;
        }
        let tz = mask.trailing_zeros();
        let max_v = mask >> tz;
        if max_v == 0 {
            return 0;
        }
        let comp_v = (val & mask) >> tz;
        ((comp_v as u64 * 255) / max_v as u64).min(255) as u8
    };
    let pixels = &slice[header_bytes..needed];
    let mut rgba = vec![255u8; (w as usize) * (h_px as usize) * 4];
    let mut any_alpha = false;
    for y in 0..h_px as usize {
        let sy = if top_down { y } else { h_px as usize - 1 - y };
        let row = &pixels[sy * stride..];
        for x in 0..w as usize {
            let si = x * (bpp as usize / 8);
            let di = (y * w as usize + x) * 4;
            if bpp == 32 && comp == BI_BITFIELDS_VAL {
                let px = u32::from_le_bytes([row[si], row[si + 1], row[si + 2], row[si + 3]]);
                rgba[di] = shift_scale(px, rm);
                rgba[di + 1] = shift_scale(px, gm);
                rgba[di + 2] = shift_scale(px, bm);
                let a = if am != 0 { shift_scale(px, am) } else { 255 };
                if a != 0 && a != 255 {
                    any_alpha = true;
                }
                rgba[di + 3] = a;
            } else {
                rgba[di] = row[si + 2];
                rgba[di + 1] = row[si + 1];
                rgba[di + 2] = row[si];
                if bpp == 32 {
                    let a = row[si + 3];
                    if a != 0 {
                        any_alpha = true;
                    }
                    rgba[di + 3] = a;
                } else {
                    rgba[di + 3] = 255;
                }
            }
        }
    }
    if bpp == 32 && !any_alpha {
        for px in rgba.chunks_exact_mut(4) {
            px[3] = 255;
        }
    }
    write_rgba_png(dest, w, h_px, &rgba)
}

pub fn clipboard_image_to_png(hwnd: HWND, dest: &Path) -> Option<PathBuf> {
    unsafe {
        if OpenClipboard(hwnd) == 0 {
            return None;
        }
        let mut out = None;
        // 1. Prefer raw registered "PNG" format when available (browsers, Snipaste, Figma, etc.)
        let png_fmt = png_clipboard_format();
        if png_fmt != 0 {
            let h = GetClipboardData(png_fmt);
            if !h.is_null() {
                let size = GlobalSize(h);
                let ptr = GlobalLock(h).cast::<u8>();
                if !ptr.is_null() && size >= 8 && size <= 48 * 1024 * 1024 {
                    let bytes = std::slice::from_raw_parts(ptr, size);
                    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                        if let Some(parent) = dest.parent() {
                            let _ = std::fs::create_dir_all(parent);
                        }
                        if std::fs::write(dest, bytes).is_ok() {
                            out = Some(dest.to_path_buf());
                        }
                    }
                }
                if !ptr.is_null() {
                    GlobalUnlock(h);
                }
            }
        }
        // 2. Fallback to CF_DIBV5 (17) or CF_DIB (8), supporting both BI_RGB and BI_BITFIELDS
        if out.is_none() {
            for fmt in [17u32, 8u32] {
                let h = GetClipboardData(fmt);
                if h.is_null() {
                    continue;
                }
                let size = GlobalSize(h);
                let ptr = GlobalLock(h).cast::<u8>();
                if !ptr.is_null() && size >= size_of::<BITMAPINFOHEADER>() {
                    let slice = std::slice::from_raw_parts(ptr, size);
                    out = decode_dib_to_png(slice, dest);
                }
                if !ptr.is_null() {
                    GlobalUnlock(h);
                }
                if out.is_some() {
                    break;
                }
            }
        }
        CloseClipboard();
        out
    }
}

pub fn capture_screen_to_png(dest: &Path) -> Option<PathBuf> {
    unsafe {
        let w = GetSystemMetrics(SM_CXSCREEN);
        let h = GetSystemMetrics(SM_CYSCREEN);
        if w < 1 || h < 1 || w > 8192 || h > 8192 {
            return None;
        }
        let screen_dc = GetDC(null_mut());
        if screen_dc.is_null() {
            return None;
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_null() {
            ReleaseDC(null_mut(), screen_dc);
            return None;
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as _,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = null_mut();
        let dib = CreateDIBSection(mem_dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if dib.is_null() || bits.is_null() {
            if !dib.is_null() { DeleteObject(dib); }
            DeleteDC(mem_dc);
            ReleaseDC(null_mut(), screen_dc);
            return None;
        }
        let old = SelectObject(mem_dc, dib);
        let ok = BitBlt(mem_dc, 0, 0, w, h, screen_dc, 0, 0, SRCCOPY) != 0;
        GdiFlush();
        let out = if ok {
            let src = std::slice::from_raw_parts(bits.cast::<u8>(), w as usize * h as usize * 4);
            let mut rgba = vec![255u8; w as usize * h as usize * 4];
            for (i, px) in src.as_chunks::<4>().0.iter().enumerate() {
                rgba[i * 4] = px[2];
                rgba[i * 4 + 1] = px[1];
                rgba[i * 4 + 2] = px[0];
                rgba[i * 4 + 3] = 255;
            }
            write_rgba_png(dest, w as u32, h as u32, &rgba)
        } else {
            None
        };
        SelectObject(mem_dc, old);
        DeleteObject(dib);
        DeleteDC(mem_dc);
        ReleaseDC(null_mut(), screen_dc);
        out
    }
}

pub fn choose_folder() -> Option<String> {
    rfd::FileDialog::new()
        .set_title(tr("v3.ui.1238a4c4"))
        .pick_folder()
        .map(|p| p.to_string_lossy().into_owned())
}

pub fn new_edit(parent: HWND, kind: usize) -> HWND {
    // kind: 0 = multiline composer, 1 = sidebar/palette search, 2 = inline single-line input
    unsafe {
        let style = if kind == 0 || kind == 3 {
            ES_MULTILINE | ES_AUTOVSCROLL | ES_WANTRETURN
        } else {
            ES_AUTOHSCROLL
        };
        let hwnd = CreateWindowExW(
            0,
            wide("EDIT").as_ptr(),
            std::ptr::null(),
            WS_CHILD | WS_TABSTOP | style as u32 | if kind == 3 { WS_VSCROLL } else { 0 },
            0,
            0,
            0,
            0,
            parent,
            null_mut(),
            null_mut(),
            null_mut(),
        );
        if hwnd.is_null() {
            return hwnd;
        }
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, (kind + 1) as isize);
        SetWindowSubclass(hwnd, Some(edit_proc), 1, kind);
        SendMessageW(
            hwnd,
            EM_SETLIMITTEXT,
            if kind == 0 || kind == 3 { 262144 } else { 4096 },
            0,
        );
        SendMessageW(
            hwnd,
            EM_SETMARGINS,
            (EC_LEFTMARGIN | EC_RIGHTMARGIN) as _,
            0,
        );
        hwnd
    }
}

pub fn set_edit_colors(dc: HDC, hwnd: HWND) -> LRESULT {
    unsafe {
        let c = colors(DARK.get());
        let tag = GetWindowLongPtrW(hwnd, GWLP_USERDATA);
        let bg = if (1..=4).contains(&tag) {
            edit_bg((tag - 1) as usize)
        } else {
            BACKGROUND.get()
        };
        SetTextColor(dc, swap(c.ink));
        SetBkColor(dc, swap(bg));
        SetBkMode(dc, OPAQUE as _);
        EDIT_BRUSHES.with(|brushes| {
            let mut brushes = brushes.borrow_mut();
            let slot = &mut brushes[tag.clamp(0, 4) as usize];
            if slot.as_ref().is_none_or(|brush| brush.0 != bg) {
                let brush = CreateSolidBrush(swap(bg));
                if brush.is_null() { return GetSysColorBrush(COLOR_WINDOW) as _; }
                *slot = Some(EditBrush(bg, brush));
            }
            slot.as_ref().unwrap().1 as _
        })
    }
}

/// Paint the EDIT without a native caret while an overlay owns the foreground.
/// Using the actual control preserves wrapping, horizontal offset and IME fonts.
pub fn paint_composer(hwnd: HWND, p: &mut Canvas, field: R) {
    if field.w <= 0 || field.h <= 0 || hwnd.is_null() { return; }
    unsafe {
        let rect = p.rect(field);
        let saved = SaveDC(p.dc);
        if saved == 0 { return; }
        IntersectClipRect(p.dc, rect.left, rect.top, rect.right, rect.bottom);
        SetViewportOrgEx(p.dc, rect.left, rect.top, null_mut());
        SendMessageW(hwnd, WM_PRINTCLIENT, p.dc as usize, PRF_CLIENT as isize);
        if GetWindowTextLengthW(hwnd) == 0 && !COMPOSING.get() {
            draw_edit_placeholder(hwnd, p.dc, 0);
        }
        RestoreDC(p.dc, saved);
        // WM_PRINTCLIENT and DrawTextW can queue a GDI fill on the back buffer.
        // Finish it before tiny-skia draws popovers directly into the same DIB.
        GdiFlush();
    }
}

pub fn center_edit(hwnd: HWND, centered: bool) {
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        let new = (style & !((ES_CENTER | ES_RIGHT) as isize))
            | if centered { ES_CENTER as isize } else { 0 };
        if style != new {
            SetWindowLongPtrW(hwnd, GWL_STYLE, new);
            InvalidateRect(hwnd, null(), 0);
        }
    }
}

/// A Windows EDIT caret is an independent blinking object. Window regions
/// clip text but are insufficient for it. Balance each successful HideCaret.
pub fn sync_edit_caret(hwnd: HWND, cuts: &[R], height: i32) {
    unsafe {
        if GetFocus() != hwnd { return; }
        let mut point = POINT::default();
        let covered = !cuts.is_empty() && GetCaretPos(&mut point) != 0 && cuts.iter().any(|cut| {
            point.x + 2 > cut.x && point.x < cut.right()
                && point.y + height > cut.y && point.y < cut.bottom()
        });
        if covered && HIDDEN_CARET.get() != hwnd && HideCaret(hwnd) != 0 {
            HIDDEN_CARET.set(hwnd);
        } else if !covered && HIDDEN_CARET.get() == hwnd {
            ShowCaret(hwnd);
            HIDDEN_CARET.set(null_mut());
        }
    }
}

unsafe fn draw_edit_placeholder(hwnd: HWND, dc: HDC, kind: usize) {
    unsafe {
        let c = colors(DARK.get());
        let mut area = RECT::default();
        GetClientRect(hwnd, &mut area);
        let text = if kind == 1 {
            match FIND_MODE.get() {
                1 => tr("ui.frontend.commandPlaceholder"),
                2 => tr("v3.ui.ad6c1510"),
                _ => tr("ui.frontend.search"),
            }
        } else if TEMP.get() {
            tr("v3.ui.e43ddfab")
        } else if BUSY.get() {
            tr("v3.ui.1c878e1d")
        } else {
            match COMPOSER_MODE.get() {
                1 => tr("v3.ui.7d9d2a27"),
                2 => tr("ui.babe.inputPlaceholder"),
                3 => tr("v3.ui.621ed457"),
                _ => tr("v3.ui.c955d730"),
            }
        };
        let f = SelectObject(dc, SendMessageW(hwnd, WM_GETFONT, 0, 0) as _);
        SetBkMode(dc, TRANSPARENT as _);
        SetTextColor(dc, swap(c.muted));
        area.left += 2;
        DrawTextW(
            dc,
            wide(text).as_ptr(),
            -1,
            &mut area,
            DT_LEFT | DT_TOP | DT_SINGLELINE,
        );
        SelectObject(dc, f);
    }
}

unsafe extern "system" fn edit_proc(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    kind: usize,
) -> LRESULT {
    unsafe {
        match msg {
            WM_IME_STARTCOMPOSITION => COMPOSING.set(true),
            WM_IME_ENDCOMPOSITION => COMPOSING.set(false),
            WM_KILLFOCUS => {
                COMPOSING.set(false);
                if HIDDEN_CARET.get() == hwnd {
                    ShowCaret(hwnd);
                    HIDDEN_CARET.set(null_mut());
                }
            }
            WM_MOUSEWHEEL if kind == 1 && FIND_MODE.get() == 1 => {
                PostMessageW(GetParent(hwnd), WM_MOUSEWHEEL, w, l);
                return 0;
            }
            WM_KEYDOWN => {
                SKIP_CHAR.set(false);
                if !COMPOSING.get() {
                    let ctrl = pressed(VK_CONTROL);
                    let key = w as u16;
                    if ctrl && key == 65 {
                        highlight(hwnd);
                        SKIP_CHAR.set(true);
                        if has_edit_shadow(kind) {
                            InvalidateRect(hwnd, null(), 0);
                        }
                        return 0;
                    }
                    if kind == 0 && ctrl && key == 86 && has_clipboard_attachment(hwnd) {
                        SKIP_CHAR.set(true);
                        PostMessageW(GetParent(hwnd), PASTE_IMAGE, 0, 0);
                        return 0;
                    }
                    let navigation = (kind == 1 && FIND_MODE.get() == 1 && palette_navigation(key))
                        || (OSK_PAGING.get() && matches!(key, VK_PRIOR | VK_NEXT));
                    if (ctrl && !pressed(VK_MENU) && app_shortcut(key))
                        || navigation
                        || key == VK_ESCAPE || key == VK_F8
                        || (kind == 1 && (key == VK_UP || key == VK_DOWN))
                        || (key == VK_RETURN && !pressed(VK_SHIFT) && (kind != 3 || ctrl))
                    {
                        SKIP_CHAR.set(true);
                        if navigation || l & (1 << 30) == 0 {
                            PostMessageW(GetParent(hwnd), KEY, w, kind as _);
                        }
                        return 0;
                    }
                }
            }
            WM_PASTE if kind == 0 && has_clipboard_attachment(hwnd) => {
                PostMessageW(GetParent(hwnd), PASTE_IMAGE, 0, 0);
                return 0;
            }
            WM_CHAR if SKIP_CHAR.replace(false) => return 0,
            WM_ERASEBKGND => {
                if !has_edit_shadow(kind) {
                    let mut area = RECT::default();
                    GetClientRect(hwnd, &mut area);
                    let brush = set_edit_colors(w as HDC, hwnd) as HBRUSH;
                    FillRect(w as HDC, &area, brush);
                }
                return 1;
            }
            WM_PAINT => {
                let shadowed = if kind < 4 {
                    EDIT_SHADOWS.with(|slots| slots.borrow()[kind].clone())
                } else {
                    None
                };
                if let Some(shadow) = shadowed {
                    let mut area = RECT::default();
                    GetClientRect(hwnd, &mut area);
                    let cw = area.right - area.left;
                    let ch = area.bottom - area.top;
                    if cw > 0 && ch > 0 && cw == shadow.width && ch == shadow.height {
                        let mut ps = PAINTSTRUCT::default();
                        let hdc = BeginPaint(hwnd, &mut ps);
                        let painted = SCRATCH_DIB.with(|cell| {
                            let mut guard = cell.borrow_mut();
                            let Some((dib, slice)) = ScratchDib::ensure(&mut guard, cw, ch) else {
                                return false;
                            };
                            slice.fill(shadow.bg & 0x00ff_ffff);
                            let dc = dib.dc;
                            SendMessageW(hwnd, WM_PRINTCLIENT, dc as usize, PRF_CLIENT as isize);
                            if GetWindowTextLengthW(hwnd) == 0 && !COMPOSING.get() && kind < 2 {
                                draw_edit_placeholder(hwnd, dc, kind);
                            }
                            GdiFlush();
                            composite_edit_shadow(slice, &shadow.pixels, shadow.bg);
                            BitBlt(hdc, 0, 0, cw, ch, dc, 0, 0, SRCCOPY);
                            true
                        });
                        EndPaint(hwnd, &ps);
                        if painted {
                            return 0;
                        }
                    }
                }
                let ret = DefSubclassProc(hwnd, msg, w, l);
                if GetWindowTextLengthW(hwnd) == 0 && !COMPOSING.get() && kind < 2 {
                    let dc = GetDC(hwnd);
                    draw_edit_placeholder(hwnd, dc, kind);
                    ReleaseDC(hwnd, dc);
                }
                return ret;
            }
            _ => (),
        }
        let ret = DefSubclassProc(hwnd, msg, w, l);
        if matches!(msg, WM_SETFOCUS | WM_KILLFOCUS) {
            InvalidateRect(hwnd, null(), 1);
        } else if has_edit_shadow(kind)
            && (matches!(
                msg,
                WM_CHAR
                    | WM_KEYDOWN
                    | WM_KEYUP
                    | WM_LBUTTONDOWN
                    | WM_LBUTTONUP
                    | WM_VSCROLL
                    | WM_HSCROLL
                    | WM_MOUSEWHEEL
                    | WM_PASTE
                    | WM_CUT
                    | WM_UNDO
                    | WM_SETTEXT
                    | EM_REPLACESEL
                    | EM_SETSEL
                    | WM_IME_COMPOSITION
            ) || (msg == WM_MOUSEMOVE && (w & 0x0001) != 0))
        {
            InvalidateRect(hwnd, null(), 0);
        }
        ret
    }
}
