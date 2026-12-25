//! Shared wrapping and block layout for the transcript, history and settings assistant.
use super::*;

const PROSE_LINE: u32 = DT_LEFT | DT_VCENTER | DT_SINGLELINE;

impl Canvas {
    // The rectangle describes one line. The drawing and measuring paths share break points.
    pub fn prose(&mut self, a: R, text: &str, size: i32, weight: i32, ink: Option<Ink>) -> i32 {
        self.prose_face(a, text, size, weight, ink, false)
    }

    pub fn prose_face(&mut self, a: R, text: &str, size: i32, weight: i32, ink: Option<Ink>, mono: bool) -> i32 {
        let mut line = a;
        let cache_weight = if mono { -weight } else { weight };
        let mut base = 0;
        for paragraph in text.split('\n') {
            let offset_in_text = base;
            base += paragraph.len() + 1;
            let rest = paragraph.trim_end_matches('\r');
            if rest.is_empty() {
                line.y += a.h;
                continue;
            }
            let hash = WrapCache::hash(rest, line.w, size, cache_weight);
            let idx = if let Some(found) = self.wrap_cache.find(hash, rest, line.w, size, cache_weight) {
                found
            } else {
                let mut computed = Vec::new();
                let mut offset = 0usize;
                let mut rem = rest;
                while !rem.is_empty() {
                    let len = self.line_break(rem, line.w, size, weight, mono);
                    computed.push((offset, offset + len));
                    let next_rem = if mono { &rem[len..] } else { rem[len..].trim_start_matches([' ', '\t']) };
                    offset += rest.len() - offset - next_rem.len();
                    rem = next_rem;
                }
                self.wrap_cache.insert(hash, rest, line.w, size, cache_weight, computed)
            };
            let slices = self.wrap_cache.take_lines(hash, idx);
            if let Some(color) = ink {
                for &(start, end) in &slices {
                    let py = self.scale(line.y);
                    let ph = self.scale(line.h);
                    if py + ph > self.clip.top && py < self.clip.bottom {
                        let slice = &rest[start..end];
                        self.transcript_line(line, slice, offset_in_text + start, (size, weight, mono));
                        if mono { self.mono_text(line, slice, size, weight, color, PROSE_LINE); }
                        else { self.text(line, slice, size, weight, color, PROSE_LINE); }
                    }
                    line.y += a.h;
                }
            } else {
                line.y += a.h * slices.len() as i32;
            }
            self.wrap_cache.put_lines(hash, idx, slices);
        }
        if ink.is_some() { self.transcript.skip(text.len() + 1); }
        line.y - a.y
    }

    fn line_break(&mut self, rest: &str, width: i32, size: i32, weight: i32, mono: bool) -> usize {
        let sample = &rest[..rest.floor_char_boundary(2048)];
        let limit_px = self.scale(width).max(1);
        let lo = self.fit_chars_px(sample, limit_px, size, weight, mono);
        if lo >= sample.len() {
            return sample.len();
        }
        if lo == 0 {
            return rest.ceil_char_boundary(1);
        }
        if rest[lo..].starts_with(char::is_whitespace) {
            return lo;
        }
        // Keep Latin words intact where possible. Chinese and long paths may break anywhere.
        let line = &rest[..lo];
        if let Some((pos, _)) = line
            .char_indices()
            .rev()
            .find(|(_, ch)| ch.is_whitespace() || *ch >= '\u{2e80}')
            && line.as_bytes()[pos].is_ascii_whitespace()
            && pos > 0
        {
            return pos;
        }
        lo
    }
}

fn table_widths(p: &mut Canvas, rows: &[Vec<&str>], w: i32) -> Vec<i32> {
    let count = rows.iter().map(Vec::len).max().unwrap_or(0);
    let mut widths = vec![28; count];
    for (i, row) in rows.iter().enumerate() {
        let weight = if i == 0 { SEMIBOLD } else { NORMAL };
        for (width, cell) in widths.iter_mut().zip(row) {
            let text = clean_inline_md(cell);
            let sample = &text[..text.floor_char_boundary(512)];
            *width = (*width).max((p.width_of(sample, 13, weight) + 18).min(w));
        }
    }
    let total: i32 = widths.iter().sum();
    if total > w {
        // Preserve short headings and share the remaining space among the wider columns.
        let mut order: Vec<_> = (0..count).collect();
        order.sort_unstable_by_key(|i| widths[*i]);
        let mut left = w;
        for (i, col) in order.into_iter().enumerate() {
            widths[col] = widths[col].min(left / (count - i) as i32);
            left -= widths[col];
        }
    }
    widths
}

fn table(p: &mut Canvas, a: R, rows: &[Vec<&str>], palette: Option<Colors>) -> i32 {
    let widths = table_widths(p, rows, a.w);
    let w = widths.iter().sum();
    let mut y = a.y;
    for (i, row) in rows.iter().enumerate() {
        let weight = if i == 0 { SEMIBOLD } else { NORMAL };
        let cells: Vec<_> = row.iter().map(|cell| clean_inline_md(cell)).collect();
        let h = widths
            .iter()
            .zip(&cells)
            .map(|(&width, cell)| {
                p.prose(r(0, 0, (width - 18).max(1), a.h), cell, 13, weight, None)
            })
            .max()
            .unwrap_or(a.h)
            + 15;
        if let Some(c) = palette {
            if i == 0 {
                p.fill(r(a.x, y, w, h), c.surface);
                p.fill(r(a.x, y, w, 1), c.line);
            }
            let mut x = a.x;
            for (j, &width) in widths.iter().enumerate() {
                p.fill(r(x, y, 1, h), c.line);
                if width > 18
                    && let Some(cell) = cells.get(j)
                {
                    p.prose(
                        r(x + 9, y + 7, width - 18, a.h),
                        cell,
                        13,
                        weight,
                        Some(c.ink),
                    );
                }
                else if let Some(cell) = cells.get(j) { p.transcript.skip(cell.len() + 1); }
                x += width;
            }
            p.fill(r(x, y, 1, h), c.line);
            p.fill(r(a.x, y + h - 1, w, 1), c.line);
        }
        y += h;
    }
    y - a.y
}

pub fn measure_markdown(p: &mut Canvas, text: &str, w: i32) -> i32 {
    layout_markdown(p, r(0, 0, w, 23), text, None, None)
}

pub fn draw_markdown(p: &mut Canvas, x: i32, y: i32, w: i32, text: &str, c: Colors) {
    layout_markdown(p, r(x, y, w, 23), text, Some(c), None);
}

/// The line height in `area.h` follows the selected interface density.
pub fn layout_markdown(
    p: &mut Canvas,
    area: R,
    text: &str,
    palette: Option<Colors>,
    mut code_copies: Option<&mut Vec<(R, String)>>,
) -> i32 {
    let (x, w, line) = (area.x, area.w, area.h);
    let mut y = area.y + 6;
    let ink = palette.map(|c| c.ink);
    for block in split_markdown(text) {
        match block {
            MdBlock::Code(lang, code) => {
                let width = (w - 24).max(40);
                let ch = p.prose_face(r(0, 0, width, 18), code, 12, NORMAL, None, true).max(18);
                let b = r(x, y + 2, w, ch + 36);
                if let Some(c) = palette {
                    let q = p.rect(b);
                    if q.bottom > p.clip.top && q.top < p.clip.bottom {
                        p.panel(b, 8, c.line, c.surface);
                        p.text(
                            r(x + 12, b.y + 4, w - 72, 18),
                            if lang.is_empty() { "code" } else { lang },
                            11,
                            SEMIBOLD,
                            c.muted,
                            LEFT,
                        );
                        if let Some(copies) = code_copies.as_deref_mut() {
                            let cb = r(b.right() - 56, b.y + 3, 46, 18);
                            p.round(cb, 4, c.raised);
                            p.text(cb, crate::i18n::tr("v3.ui.4edd1d00"), 10, MEDIUM, c.sub, CENTER);
                            copies.push((cb, code.to_owned()));
                        }
                        p.prose_face(r(x + 12, b.y + 25, width, 18), code, 12, NORMAL, Some(c.ink), true);
                    } else {
                        p.transcript.skip(code.len() + 1);
                    }
                }
                y += b.h + 10;
            }
            MdBlock::Rule => {
                if let Some(c) = palette {
                    p.transcript.skip(1);
                    p.fill(r(x, y + 6, w, 1), c.line_light);
                }
                y += 14;
            }
            MdBlock::Table(rows) => {
                y += 12;
                y += table(p, r(x, y, w, line), &rows, palette) + 20;
            }
            MdBlock::Heading(h) => {
                y += p.prose(r(x, y, w, line + 5), &clean_inline_md(h), 17, SEMIBOLD, ink) + 6;
            }
            MdBlock::Quote(q) => {
                let h = p.prose(
                    r(x + 14, y, w - 14, line),
                    &clean_inline_md(q),
                    14,
                    NORMAL,
                    palette.map(|c| c.sub),
                );
                if let Some(c) = palette {
                    p.fill(r(x, y, 3, h), c.line);
                }
                y += h + 4;
            }
            MdBlock::Bullet(item) => {
                if let Some(c) = palette {
                    p.round(r(x + 6, y + line / 2 - 2, 4, 4), 2, c.ink);
                }
                y += p.prose(
                    r(x + 21, y, w - 21, line),
                    &clean_inline_md(item),
                    14,
                    NORMAL,
                    ink,
                ) + 3;
            }
            MdBlock::Para("") => {
                if palette.is_some() { p.transcript.skip(1); }
                y += 12;
            }
            MdBlock::Para(t) => {
                y += p.prose(r(x, y, w, line), &clean_inline_md(t), 14, NORMAL, ink)
            }
        }
    }
    y - area.y + 6
}
