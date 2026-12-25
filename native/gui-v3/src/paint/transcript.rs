// SPDX-License-Identifier: GPL-3.0-or-later
//! Selection positions address displayed text, not screen pixels or Markdown source.
//! Soft wraps, scroll and resizing therefore leave the copy range unchanged.
use super::*;
use crate::state::Entry;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
pub struct TextPoint {
    pub message: usize,
    pub body: bool,
    byte: usize,
}

impl TextPoint {
    fn at(self, offset: usize) -> Self {
        Self { byte: self.byte.saturating_add(offset), ..self }
    }
}

#[derive(Clone, Copy, Default, Debug)]
pub struct TextSelection {
    anchor: Option<TextPoint>,
    focus: TextPoint,
    pub dragging: bool,
}

impl TextSelection {
    pub fn begin(&mut self, point: TextPoint, extend: bool) {
        if !extend || self.anchor.is_none() { self.anchor = Some(point); }
        self.focus = point;
        self.dragging = true;
    }

    pub fn extend(&mut self, point: TextPoint) -> bool {
        let changed = self.focus != point;
        self.focus = point;
        changed
    }

    pub fn active(&self) -> bool { self.anchor.is_some() }
    pub fn selected(&self) -> bool { self.anchor.is_some_and(|a| a != self.focus) }

    pub fn select_all(&mut self, count: usize) {
        self.anchor = (count > 0).then(TextPoint::default);
        self.focus = TextPoint { message: count.saturating_sub(1), body: true, byte: usize::MAX };
        self.dragging = false;
    }

    fn range(&self) -> Option<(TextPoint, TextPoint)> {
        let a = self.anchor?;
        (a != self.focus).then_some((a.min(self.focus), a.max(self.focus)))
    }

    pub fn contains_message(&self, index: usize) -> bool {
        self.range().is_some_and(|(a, b)| (a.message..=b.message).contains(&index))
    }

    fn slice(&self, start: TextPoint, text: &str) -> Option<std::ops::Range<usize>> {
        let (a, b) = self.range()?;
        if start >= b || start.at(text.len()) <= a { return None; }
        let left = if start < a { a.byte.saturating_sub(start.byte) } else { 0 };
        let right = if start.at(text.len()) > b { b.byte.saturating_sub(start.byte) } else { text.len() };
        (left < right && right <= text.len()).then(|| text.ceil_char_boundary(left)..text.floor_char_boundary(right))
    }

    pub fn text(&self, entries: &[Entry]) -> String {
        let Some((a,b)) = self.range() else { return String::new(); };
        let mut out = String::new();
        for (message, item) in entries.iter().enumerate().take(b.message + 1).skip(a.message) {
            let mut append = |body, text: &str| {
                let pos = TextPoint { message, body, byte: 0 };
                if let Some(range) = self.slice(pos, text) && let Some(piece) = text.get(range) && !piece.is_empty() {
                    if !out.is_empty() { out.push_str("\n\n"); }
                    out.push_str(piece);
                }
            };
            if item.pane.open { append(false, &item.reasoning); }
            match item.role.as_str() {
                "user" | "tool" | "system" => append(true, &item.text),
                _ => append(true, &plain_markdown(&item.text)),
            }
        }
        out
    }
}

// Separators correspond exactly to the offsets consumed by the prose renderer.
// Inline markup, code fences and copy controls are not part of the selection.
fn plain_markdown(text: &str) -> String {
    let mut out = String::new();
    for (i, block) in split_markdown(text).into_iter().enumerate() {
        if i > 0 { out.push('\n'); }
        match block {
            MdBlock::Para(t) | MdBlock::Heading(t) | MdBlock::Bullet(t) | MdBlock::Quote(t) => out.push_str(&clean_inline_md(t)),
            MdBlock::Code(_, code) => out.push_str(code),
            MdBlock::Rule => {}
            MdBlock::Table(rows) => for (row, cells) in rows.iter().enumerate() {
                if row > 0 { out.push('\n'); }
                for (col, cell) in cells.iter().enumerate() {
                    if col > 0 { out.push('\t'); }
                    out.push_str(&clean_inline_md(cell));
                }
            },
        }
    }
    out
}

#[derive(Default)]
struct Line {
    pos: TextPoint,
    area: R,
    text: String,
    size: i32,
    weight: i32,
    mono: bool,
}

#[derive(Default)]
pub struct Transcript {
    lines: Vec<Line>,
    count: usize,
    origin: Option<TextPoint>,
    selection: TextSelection,
    tint: Ink,
}

impl Transcript {
    pub fn reset(&mut self, selection: TextSelection, dark: bool) {
        self.count = 0;
        self.origin = None;
        self.selection = selection;
        self.tint = if dark { 0x315c91 } else { 0xb9d9ff };
    }

    pub fn source(&mut self, message: usize, body: bool) {
        self.origin = Some(TextPoint { message, body, byte: 0 });
    }

    pub fn seek(&mut self, offset: usize) {
        if let Some(origin) = &mut self.origin { origin.byte = offset; }
    }

    pub fn skip(&mut self, bytes: usize) {
        if let Some(origin) = &mut self.origin { *origin = origin.at(bytes); }
    }

    pub fn finish(&mut self) {
        self.origin = None;
        if self.lines.len() > self.count + 64 { self.lines.truncate(self.count); }
    }

    pub fn hit(&self, x: i32, y: i32) -> bool {
        self.lines[..self.count].iter().any(|line| line.area.hit(x, y))
    }

    fn nearest(&self, x: i32, y: i32, clamp: bool) -> Option<usize> {
        let lines = &self.lines[..self.count];
        if let Some(index) = lines.iter().rposition(|l| l.area.hit(x, y)) { return Some(index); }
        if !clamp { return None; }
        lines.iter().enumerate().min_by_key(|(_, l)| {
            let area = l.area;
            let dy = (area.y - y).max(y - area.bottom()).max(0);
            let dx = (area.x - x).max(x - area.right()).max(0);
            (dy, dx)
        }).map(|(index,_)| index)
    }
}

impl Canvas {
    pub(super) fn transcript_line(&mut self, area: R, text: &str, offset: usize, face: (i32, i32, bool)) {
        let Some(origin) = self.transcript.origin else { return; };
        if text.is_empty() { return; }
        let pos = origin.at(offset);
        let (size, weight, mono) = face;
        let top = area.y.max(logical(self.clip.top, self.dpi));
        let bottom = area.bottom().min(logical(self.clip.bottom, self.dpi));
        if bottom <= top { return; }
        if let Some(range) = self.transcript.selection.slice(pos, text) {
            let start = self.width_of_face(&text[..range.start], size, weight, mono);
            let end = self.width_of_face(&text[..range.end], size, weight, mono).min(area.w);
            if end > start {
                self.fill(r(area.x + start, area.y, end - start, area.h), self.transcript.tint);
            }
        }
        let map = &mut self.transcript;
        if map.count == map.lines.len() { map.lines.push(Line::default()); }
        let line = &mut map.lines[map.count];
        line.pos = pos;
        line.size = size;
        line.weight = weight;
        line.mono = mono;
        line.area = r(area.x, top, area.w, bottom - top);
        line.text.clear();
        line.text.push_str(text);
        map.count += 1;
    }

    /// Use the same script fallback, font and DPI as painting. Only a pointer
    /// event needs glyph extents. The idle rendering path builds no glyph maps.
    pub fn text_point(&mut self, x: i32, y: i32, clamp: bool) -> Option<TextPoint> {
        let idx = self.transcript.nearest(x, y, clamp)?;
        let Line { pos, area, size, weight, mono, .. } = self.transcript.lines[idx];
        let text = std::mem::take(&mut self.transcript.lines[idx].text);
        let target = self.scale(x - area.x);
        let offset = if target <= 0 || y < area.y {
            0
        } else if y >= area.bottom() {
            text.len()
        } else {
            let fit = self.fit_chars_px(&text, target, size, weight, mono);
            let mut boundary = text.len();
            for (i, cluster) in text.grapheme_indices(true) {
                if i + cluster.len() > fit {
                    let left = self.width_px(&text[..i], size, weight, mono);
                    let right = self.width_px(&text[..i + cluster.len()], size, weight, mono);
                    boundary = if 2 * target >= left + right { i + cluster.len() } else { i };
                    break;
                }
            }
            boundary
        };
        self.transcript.lines[idx].text = text;
        Some(pos.at(offset))
    }

    pub fn select_word(&mut self, x: i32, y: i32) -> Option<TextSelection> {
        let idx = self.transcript.nearest(x, y, false)?;
        let caret = self.text_point(x, y, false)?;
        let line = &self.transcript.lines[idx];
        let offset = (caret.byte - line.pos.byte).min(line.text.len().saturating_sub(1));
        let (start, word) = line.text.split_word_bound_indices().find(|(i,w)| i + w.len() > offset)?;
        Some(TextSelection {
            anchor: Some(line.pos.at(start)), focus: line.pos.at(start + word.len()), dragging: false,
        })
    }
}
