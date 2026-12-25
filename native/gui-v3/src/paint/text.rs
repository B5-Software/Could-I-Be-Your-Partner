// SPDX-License-Identifier: GPL-3.0-or-later
//! Grayscale coverage for UI text. At common Windows DPIs GDI selects bitmap
//! strikes for small CJK fonts. Rasterize outlines at 3x once per label, then
//! reuse the coverage across hover, scroll, theme and animation frames.
use super::*;

pub(super) const SCALE: i32 = 3;
const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_ITEMS: usize = 4096;

pub(super) fn cacheable(text: &str, size: i32) -> bool {
    size <= 32 && text.len() <= 2048 && !text.contains(['\n', '\r', '\t'])
}

fn hash_key(text: &str, size: i32, weight: i32, mono: bool, extra_px: i32) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    for v in [size as u32, weight as u32, mono as u32, extra_px as u32] {
        for b in v.to_le_bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    }
    h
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
    text: String,
    size: i32,
    weight: i32,
    mono: bool,
    extra_px: i32,
    last_use: u64,
    width: i32,
    height: i32,
    alpha: Vec<u8>,
}

#[derive(Default)]
pub(super) struct LabelCache {
    surface: Option<Box<Canvas>>,
    buckets: HashMap<u64, Vec<Label>>,
    bytes: usize,
    count: usize,
    clock: u64,
}

impl LabelCache {
    fn find(&mut self, hash: u64, text: &str, size: i32, weight: i32, mono: bool, extra_px: i32) -> Option<usize> {
        let bucket = self.buckets.get_mut(&hash)?;
        let idx = bucket.iter().position(|l| {
            l.size == size && l.weight == weight && l.mono == mono && l.extra_px == extra_px && l.text == text
        })?;
        self.clock = self.clock.wrapping_add(1);
        bucket[idx].last_use = self.clock;
        Some(idx)
    }

    fn evict_oldest(&mut self) {
        if self.count == 0 {
            return;
        }
        let mut stamps = Vec::with_capacity(self.count);
        for bucket in self.buckets.values() {
            for label in bucket {
                stamps.push(label.last_use);
            }
        }
        stamps.sort_unstable();
        let cutoff = stamps[(stamps.len() * 35 / 100).min(stamps.len() - 1)];
        let mut removed_bytes = 0usize;
        let mut removed_count = 0usize;
        self.buckets.retain(|_, bucket| {
            let mut i = 0;
            while i < bucket.len() {
                if bucket[i].last_use <= cutoff {
                    let old = bucket.swap_remove(i);
                    removed_bytes += old.alpha.len();
                    removed_count += 1;
                } else {
                    i += 1;
                }
            }
            !bucket.is_empty()
        });
        self.bytes = self.bytes.saturating_sub(removed_bytes);
        self.count = self.count.saturating_sub(removed_count);
    }

    #[allow(clippy::too_many_arguments)]
    fn rasterize(
        &mut self,
        latin: HFONT,
        chinese: HFONT,
        text: &str,
        size: i32,
        weight: i32,
        mono: bool,
        extra_px: i32,
    ) -> Option<Label> {
        if self.surface.is_none() {
            self.surface = Some(Box::new(Canvas::new(1024 * SCALE, 84 * SCALE, 96)?));
        }
        let surface = self.surface.as_mut()?;
        unsafe {
            let previous = SelectObject(surface.dc, latin);
            let old_extra = if extra_px != 0 {
                SetTextCharacterExtra(surface.dc, extra_px * SCALE)
            } else {
                0
            };
            let mut line = Vec::new();
            let mut advance = 0;
            let mut baseline = 0;
            let mut descent = 0;
            for run in runs(text) {
                let font = if !mono && run.starts_with(is_cjk) {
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
            if extra_px != 0 {
                SetTextCharacterExtra(surface.dc, old_extra);
            }
            let width = (advance + SCALE - 1) / SCALE;
            let height = (baseline + descent + SCALE - 1) / SCALE;
            SelectObject(surface.dc, previous);
            if width <= 0 || height <= 0 || width > 4096 || height > 160 {
                return None;
            }
            if width * SCALE > surface.width || height * SCALE > surface.height {
                let new_w = ((width + 511) & !511).clamp(1024, 4096);
                let new_h = ((height + 31) & !31).clamp(84, 160);
                self.surface = Some(Box::new(Canvas::new(new_w * SCALE, new_h * SCALE, 96)?));
            }
            let surface = self.surface.as_mut()?;
            let previous = SelectObject(surface.dc, latin);
            let old_extra = if extra_px != 0 {
                SetTextCharacterExtra(surface.dc, extra_px * SCALE)
            } else {
                0
            };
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
            if extra_px != 0 {
                SetTextCharacterExtra(surface.dc, old_extra);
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
            self.clock = self.clock.wrapping_add(1);
            Some(Label {
                text: text.to_owned(),
                size,
                weight,
                mono,
                extra_px,
                last_use: self.clock,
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
    fn ensure_label(
        &mut self,
        text: &str,
        size: i32,
        weight: i32,
        mono: bool,
        extra_px: i32,
    ) -> Option<(u64, usize)> {
        let hash = hash_key(text, size, weight, mono, extra_px);
        if let Some(idx) = self.labels.find(hash, text, size, weight, mono, extra_px) {
            return Some((hash, idx));
        }
        let latin = self.script_font(size * SCALE, weight, mono, true, false);
        let chinese = self.script_font(size * SCALE, weight, false, false, false);
        let label = self
            .labels
            .rasterize(latin, chinese, text, size, weight, mono, extra_px)?;
        if self.labels.bytes + label.alpha.len() > MAX_BYTES || self.labels.count >= MAX_ITEMS {
            self.labels.evict_oldest();
        }
        self.labels.bytes += label.alpha.len();
        self.labels.count += 1;
        let bucket = self.labels.buckets.entry(hash).or_default();
        bucket.push(label);
        Some((hash, bucket.len() - 1))
    }

    fn ellipsize_label(&mut self, text: &str, size: i32, weight: i32, avail: i32, mono: bool) -> String {
        if self.width_px("…", size, weight, mono) > avail {
            return "…".into();
        }
        let mut lo = 0usize;
        let mut hi = text.len();
        let mut best = 0usize;
        let mut candidate = String::with_capacity(text.len() + 3);
        while lo <= hi {
            let mid = text.floor_char_boundary((lo + hi) / 2);
            candidate.clear();
            candidate.push_str(&text[..mid]);
            candidate.push('…');
            if self.width_px(&candidate, size, weight, mono) <= avail {
                best = mid;
                if mid == text.len() {
                    break;
                }
                lo = text.ceil_char_boundary(mid + 1);
            } else {
                if mid == 0 {
                    break;
                }
                hi = text.floor_char_boundary(mid - 1);
            }
        }
        format!("{}…", &text[..best])
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw_label(
        &mut self,
        area: R,
        text: &str,
        size: i32,
        weight: i32,
        ink: Ink,
        align: u32,
        mono: bool,
        extra_px: i32,
    ) -> Option<i32> {
        if (align & DT_WORDBREAK) != 0 || !cacheable(text, size) {
            return None;
        }
        let rect = self.rect(area);
        let avail = rect.right - rect.left;
        if avail <= 0 {
            return Some(0);
        }
        if rect.right <= self.clip.left
            || rect.left >= self.clip.right
            || rect.bottom <= self.clip.top
            || rect.top >= self.clip.bottom
        {
            return Some(logical(self.scale(size), self.dpi));
        }
        let (mut hash, mut idx) = self.ensure_label(text, size, weight, mono, extra_px)?;
        let width = self.labels.buckets.get(&hash)?.get(idx)?.width;
        if width > avail && (align & DT_END_ELLIPSIS) != 0 {
            let truncated = self.ellipsize_label(text, size, weight, avail, mono);
            (hash, idx) = self.ensure_label(&truncated, size, weight, mono, extra_px)?;
        }
        let label = self.labels.buckets.get(&hash)?.get(idx)?;
        let space = avail - label.width;
        let x = rect.left
            + if space <= 0 {
                0
            } else if align & DT_CENTER != 0 {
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
            let solid = 0xff00_0000 | ink;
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
                    if a == 255 {
                        *pixel = solid;
                    } else if a != 0 {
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

    #[test]
    fn edit_font_prefers_chinese_family_even_with_custom_latin_font() {
        let mut canvas = Canvas::new(400, 100, 96).unwrap();
        let root = crate::assets::root().unwrap().join("assets/ui-fonts");
        if !root.join("LXGWWenKai-Regular.ttf").is_file() {
            return;
        }
        canvas.set_families("LXGW WenKai", "Inter", "");
        let font = canvas.font(14, NORMAL);
        let mut face = [0u16; 100];
        unsafe {
            let previous = SelectObject(canvas.dc, font);
            GetTextFaceW(canvas.dc, face.len() as i32, face.as_mut_ptr());
            SelectObject(canvas.dc, previous);
        }
        let end = face.iter().position(|&v| v == 0).unwrap();
        assert_eq!(String::from_utf16_lossy(&face[..end]), "LXGW WenKai");
    }
}
