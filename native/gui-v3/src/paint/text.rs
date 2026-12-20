// SPDX-License-Identifier: GPL-3.0-or-later
//! Grayscale coverage for UI text. At common Windows DPIs GDI selects bitmap
//! strikes for small CJK fonts. Rasterize outlines at 3x once per label, then
//! reuse the coverage across hover, scroll, theme and animation frames.
use super::*;

pub(super) const SCALE: i32 = 3;
const MAX_BYTES: usize = 1536 * 1024;

pub(super) fn cacheable(text: &str, size: i32) -> bool {
    size <= 32 && text.len() <= 512 && !text.contains(['\n', '\r', '\t'])
}

pub(super) fn is_cjk(ch: char) -> bool {
    matches!(ch, '\u{2e80}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}' | '\u{f900}'..='\u{faff}' |
        '\u{fe30}'..='\u{fe4f}' | '\u{ff01}'..='\u{ffef}' | '\u{20000}'..='\u{2ffff}')
}

pub(super) fn runs(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = text;
    std::iter::from_fn(move || {
        let cjk = is_cjk(rest.chars().next()?);
        let end = rest.find(|ch| is_cjk(ch) != cjk).unwrap_or(rest.len());
        let (run, tail) = rest.split_at(end);
        rest = tail;
        Some(run)
    })
}

struct Label {
    width: i32,
    height: i32,
    alpha: Vec<u8>,
}

#[derive(Default)]
pub(super) struct LabelCache {
    surface: Option<Box<Canvas>>,
    items: HashMap<(String, i32, i32), Label>,
    bytes: usize,
}

impl LabelCache {
    fn rasterize(&mut self, latin: HFONT, chinese: HFONT, text: &str) -> Option<Label> {
        if self.surface.is_none() {
            self.surface = Some(Box::new(Canvas::new(1024 * SCALE, 84 * SCALE, 96)?));
        }
        let surface = self.surface.as_mut()?;
        unsafe {
            let previous = SelectObject(surface.dc, latin);
            let mut line = Vec::new();
            let mut advance = 0;
            let mut baseline = 0;
            let mut descent = 0;
            for run in runs(text) {
                let font = if run.starts_with(is_cjk) {
                    chinese
                } else {
                    latin
                };
                SelectObject(surface.dc, font);
                let words: Vec<_> = run.encode_utf16().collect();
                let mut extent = SIZE::default();
                let mut metrics = TEXTMETRICW::default();
                GetTextMetricsW(surface.dc, &mut metrics);
                GetTextExtentPoint32W(surface.dc, words.as_ptr(), words.len() as _, &mut extent);
                line.push((font, words, advance, metrics.tmAscent));
                advance += extent.cx;
                baseline = baseline.max(metrics.tmAscent);
                descent = descent.max(metrics.tmDescent);
            }
            let width = (advance + SCALE - 1) / SCALE;
            let height = (baseline + descent + SCALE - 1) / SCALE;
            if width <= 0
                || height <= 0
                || width * SCALE > surface.width
                || height * SCALE > surface.height
            {
                SelectObject(surface.dc, previous);
                return None;
            }
            let rect = RECT {
                left: 0,
                top: 0,
                right: width * SCALE,
                bottom: height * SCALE,
            };
            SetTextColor(surface.dc, 0xffffff);
            SetBkColor(surface.dc, 0);
            let mut ok = 1;
            for (font, words, x, ascent) in line {
                SelectObject(surface.dc, font);
                let mode = if x == 0 {
                    ETO_OPAQUE | ETO_CLIPPED
                } else {
                    ETO_CLIPPED
                };
                ok &= ExtTextOutW(
                    surface.dc,
                    x,
                    baseline - ascent,
                    mode,
                    &rect,
                    words.as_ptr(),
                    words.len() as _,
                    std::ptr::null(),
                );
            }
            SelectObject(surface.dc, previous);
            if ok == 0 {
                return None;
            }
            GdiFlush();
            let stride = surface.width as usize;
            let pixels = std::slice::from_raw_parts(
                surface.bits.cast::<u32>(),
                stride * rect.bottom as usize,
            );
            let mut alpha = Vec::with_capacity((width * height) as usize);
            for row in pixels.chunks_exact(stride * SCALE as usize) {
                for x in (0..rect.right as usize).step_by(SCALE as usize) {
                    let mut sum = 0;
                    for y in 0..SCALE as usize {
                        let i = x + y * stride;
                        sum += (row[i] & 255) + (row[i + 1] & 255) + (row[i + 2] & 255);
                    }
                    alpha.push(((sum + 4) / 9) as u8);
                }
            }
            Some(Label {
                width,
                height,
                alpha,
            })
        }
    }
}

fn blend(bg: u32, fg: u32, alpha: u8) -> u32 {
    let a = alpha as u32 + 1;
    let channel = |mask: u32| (((bg & mask) * (256 - a) + (fg & mask) * a) >> 8) & mask;
    0xff00_0000u32 | channel(0xff00ff) | channel(0xff00)
}

impl Canvas {
    pub(super) fn draw_label(
        &mut self,
        area: R,
        text: &str,
        size: i32,
        weight: i32,
        ink: Ink,
        align: u32,
    ) -> Option<i32> {
        if !cacheable(text, size) {
            return None;
        }
        let rect = self.rect(area);
        let key = (text.to_owned(), size, weight);
        if !self.labels.items.contains_key(&key) {
            let latin = self.script_font(size * SCALE, weight, false, true);
            let chinese = self.script_font(size * SCALE, weight, false, false);
            let label = self.labels.rasterize(latin, chinese, text)?;
            if self.labels.bytes + label.alpha.len() > MAX_BYTES || self.labels.items.len() >= 1024
            {
                self.labels.items.clear();
                self.labels.bytes = 0;
            }
            self.labels.bytes += label.alpha.len();
            self.labels.items.insert(key.clone(), label);
        }
        let label = self.labels.items.get(&key)?;
        let space = rect.right - rect.left - label.width;
        if space < 0 {
            return None;
        } // Preserve native wrapping and ellipsis.
        let x = rect.left
            + if align & DT_CENTER != 0 {
                space / 2
            } else if align & DT_RIGHT != 0 {
                space
            } else {
                0
            };
        let y = rect.top
            + if align & DT_VCENTER != 0 {
                (rect.bottom - rect.top - label.height) / 2
            } else {
                0
            };
        let left = x.max(self.clip.left);
        let right = (x + label.width).min(self.clip.right);
        let top = y.max(rect.top).max(self.clip.top);
        let bottom = (y + label.height).min(rect.bottom).min(self.clip.bottom);
        if right > left && bottom > top {
            let stride = self.width as usize;
            let pixels = unsafe {
                if self.gdi_dirty {
                    GdiFlush();
                    self.gdi_dirty = false;
                }
                std::slice::from_raw_parts_mut(
                    self.bits.cast::<u32>(),
                    stride * self.height as usize,
                )
            };
            let count = (right - left) as usize;
            for row in top..bottom {
                let dst = row as usize * stride + left as usize;
                let src = ((row - y) * label.width + left - x) as usize;
                for (pixel, &a) in pixels[dst..dst + count]
                    .iter_mut()
                    .zip(&label.alpha[src..src + count])
                {
                    if a != 0 {
                        *pixel = blend(*pixel, ink, a);
                    }
                }
            }
        }
        Some(logical(label.height, self.dpi))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_font_selection_uses_bundled_faces() {
        let mut canvas = Canvas::new(760, 100, 120).unwrap();
        let root = crate::assets::root().unwrap().join("assets/ui-fonts");
        if !root.join("NotoSansSC[wght].ttf").is_file() {
            return;
        }
        for (zh, en) in [
            ("Noto Sans SC", "Inter"),
            ("LXGW WenKai", "Source Sans 3"),
            ("Noto Serif SC", "Noto Sans"),
        ] {
            canvas.set_families(zh, en, "");
            for (sample, wanted) in [("思源中文", zh), ("Grüße", en)] {
                let font = canvas.text_font(sample, 36, NORMAL, false);
                let mut face = [0u16; 100];
                unsafe {
                    let previous = SelectObject(canvas.dc, font);
                    GetTextFaceW(canvas.dc, face.len() as i32, face.as_mut_ptr());
                    SelectObject(canvas.dc, previous);
                }
                let end = face.iter().position(|&v| v == 0).unwrap();
                let actual = String::from_utf16_lossy(&face[..end]);
                assert_eq!(actual, wanted);
            }
            canvas.text(
                r(0, 0, 540, 34),
                "字体测试 · Chat · Grüße",
                12,
                NORMAL,
                0xffffff,
                LEFT,
            );
            canvas = Canvas::new(760, 100, 120).unwrap();
        }
    }
}
