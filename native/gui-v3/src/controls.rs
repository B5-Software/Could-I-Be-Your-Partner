// SPDX-License-Identifier: GPL-3.0-or-later
//! Native Win32 EDIT controls preserve full platform IME, undo, clipboard & selection.
use crate::i18n::tr;
use crate::paint::*;
use std::{
    cell::Cell,
    fs::File,
    path::{Path, PathBuf},
    ptr::{copy_nonoverlapping, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::{DataExchange::*, Memory::*},
    UI::{
        Controls::*,
        Input::KeyboardAndMouse::*,
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

pub const KEY: u32 = WM_APP + 2;
pub const CHANGE: u32 = WM_APP + 3;
pub const PASTE_IMAGE: u32 = WM_APP + 4;

thread_local! {
    pub static DARK: Cell<bool> = const { Cell::new(false) };
    pub static BACKGROUND: Cell<Ink> = const { Cell::new(0xffffff) };
    pub static COMPOSING: Cell<bool> = const { Cell::new(false) };
    static SKIP_CHAR: Cell<bool> = const { Cell::new(false) };
    pub static TEMP: Cell<bool> = const { Cell::new(false) };
    pub static BUSY: Cell<bool> = const { Cell::new(false) };
    pub static COMPOSER_MODE: Cell<u8> = const { Cell::new(0) }; // 0=chat, 1=code, 2=babe, 3=superagent
    pub static FIND_MODE: Cell<u8> = const { Cell::new(0) }; // 0=sidebar search, 1=palette, 2=model picker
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
        SetWindowTextW(hwnd, wide(&text).as_ptr());
        SendMessageW(hwnd, EM_SETSEL, usize::MAX, -1);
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

pub fn has_clipboard_image() -> bool {
    unsafe { IsClipboardFormatAvailable(8) != 0 && IsClipboardFormatAvailable(13) == 0 }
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

pub fn clipboard_image_to_png(hwnd: HWND, dest: &Path) -> Option<PathBuf> {
    unsafe {
        if OpenClipboard(hwnd) == 0 {
            return None;
        }
        let h = GetClipboardData(8); // CF_DIB
        let mut out = None;
        if !h.is_null() {
            let size = GlobalSize(h);
            let ptr = GlobalLock(h).cast::<u8>();
            if !ptr.is_null() && size >= std::mem::size_of::<BITMAPINFOHEADER>() {
                let hdr = &*ptr.cast::<BITMAPINFOHEADER>();
                let w = hdr.biWidth.max(0) as u32;
                let top_down = hdr.biHeight < 0;
                let h_px = hdr.biHeight.unsigned_abs();
                let bpp = hdr.biBitCount;
                if w > 0 && h_px > 0 && w <= 8192 && h_px <= 8192 && hdr.biCompression == BI_RGB && (bpp == 24 || bpp == 32) {
                    let palette_bytes = if hdr.biClrUsed > 0 { hdr.biClrUsed as usize * 4 } else { 0 };
                    let header_bytes = (hdr.biSize as usize).saturating_add(palette_bytes);
                    let stride = (w as usize * bpp as usize).div_ceil(32) * 4;
                    let needed = header_bytes.saturating_add(stride.saturating_mul(h_px as usize));
                    if size >= needed {
                        let pixels = std::slice::from_raw_parts(ptr.add(header_bytes), stride * h_px as usize);
                        let mut rgba = vec![255u8; (w as usize) * (h_px as usize) * 4];
                        for y in 0..h_px as usize {
                            let sy = if top_down { y } else { h_px as usize - 1 - y };
                            let row = &pixels[sy * stride..];
                            for x in 0..w as usize {
                                let si = x * (bpp as usize / 8);
                                let di = (y * w as usize + x) * 4;
                                rgba[di] = row[si + 2];
                                rgba[di + 1] = row[si + 1];
                                rgba[di + 2] = row[si];
                                rgba[di + 3] = 255;
                            }
                        }
                        out = write_rgba_png(dest, w, h_px, &rgba);
                    }
                }
                GlobalUnlock(h);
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
        .set_title(tr("选择工作目录"))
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

pub fn set_edit_colors(dc: HDC) -> LRESULT {
    unsafe {
        let c = colors(DARK.get());
        SetTextColor(dc, swap(c.ink));
        SetBkColor(dc, swap(BACKGROUND.get()));
        SetDCBrushColor(dc, swap(BACKGROUND.get()));
        GetStockObject(DC_BRUSH) as _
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
            WM_IME_ENDCOMPOSITION | WM_KILLFOCUS => COMPOSING.set(false),
            WM_KEYDOWN => {
                SKIP_CHAR.set(false);
                if !COMPOSING.get() {
                    let ctrl = pressed(VK_CONTROL);
                    let key = w as u16;
                    if ctrl && key == 65 {
                        highlight(hwnd);
                        SKIP_CHAR.set(true);
                        return 0;
                    }
                    if kind == 0 && ctrl && key == 86 && has_clipboard_image() {
                        SKIP_CHAR.set(true);
                        PostMessageW(GetParent(hwnd), PASTE_IMAGE, 0, 0);
                        return 0;
                    }
                    if (ctrl && (key == 78 || key == 75 || key == 66 || key == 70 || key == 84 || key == 68 || key == 73 || key == 83 || key == 80))
                        || key == VK_ESCAPE
                        || (kind == 1 && (key == VK_UP || key == VK_DOWN))
                        || (key == VK_RETURN && !pressed(VK_SHIFT) && (kind != 3 || ctrl))
                    {
                        SKIP_CHAR.set(true);
                        if l & (1 << 30) == 0 {
                            PostMessageW(GetParent(hwnd), KEY, w, kind as _);
                        }
                        return 0;
                    }
                }
            }
            WM_CHAR if SKIP_CHAR.replace(false) => return 0,
            WM_PAINT => {
                let ret = DefSubclassProc(hwnd, msg, w, l);
                if GetWindowTextLengthW(hwnd) == 0 && !COMPOSING.get() && kind < 2 {
                    let c = colors(DARK.get());
                    let dc = GetDC(hwnd);
                    let mut area = RECT::default();
                    GetClientRect(hwnd, &mut area);
                    let text = if kind == 1 {
                        match FIND_MODE.get() {
                            1 => tr("跳转页面、切换会话或执行操作…"),
                            2 => tr("搜索模型或提供方…"),
                            _ => tr("搜索会话"),
                        }
                    } else if TEMP.get() {
                        tr("输入消息，此对话不会保存…")
                    } else if BUSY.get() {
                        tr("追加消息…")
                    } else {
                        match COMPOSER_MODE.get() {
                            1 => tr("描述编程任务… Enter 发送，Shift+Enter 换行"),
                            2 => tr("对TA说点什么..."),
                            3 => tr("描述目标、约束与验收标准… (Ctrl+Enter 直接派发)"),
                            _ => tr("输入消息... 输入 @ 提及文件/技能/工具，# 标记话题"),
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
                    ReleaseDC(hwnd, dc);
                }
                return ret;
            }
            _ => (),
        }
        DefSubclassProc(hwnd, msg, w, l)
    }
}
