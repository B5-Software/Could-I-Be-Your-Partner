// SPDX-License-Identifier: GPL-3.0-or-later
//! Comprehensive native Markdown + LaTeX + syntax-highlighted code renderer for GUI V3.
//! Uses `pulldown_cmark` (`parse.rs`), `ratex` (`formula.rs`), `syntect` (`syntax.rs`),
//! and CJK Kinsoku Shori line breaking (`prose.rs`).
mod formula;
mod parse;

use super::*;
use parse::{Block, Content, Kind, Span, Spans, Style};
use pulldown_cmark::Alignment;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

type DocKey = (usize, u64, u64);
type LayoutKey = (DocKey, i32, i32, i32);

struct MdCache {
    docs: HashMap<DocKey, (String, Rc<parse::Document>)>,
    heights: HashMap<LayoutKey, Vec<i32>>,
}

thread_local! {
    static MD_CACHE: RefCell<MdCache> = RefCell::new(MdCache {
        docs: HashMap::new(),
        heights: HashMap::new(),
    });
}

fn doc_key(text: &str) -> DocKey {
    let bytes = text.as_bytes();
    let mut h1: u64 = 0xcbf29ce484222325;
    let mut h2: u64 = 0x84222325cbf29ce4;
    for &b in bytes {
        h1 ^= b as u64;
        h1 = h1.wrapping_mul(0x100000001b3);
        h2 = h2.wrapping_mul(0x9e3779b97f4a7c15) ^ (b as u64).wrapping_add(0x517cc1b727220a95);
    }
    (bytes.len(), h1, h2)
}

fn cached_parse(text: &str) -> (DocKey, Rc<parse::Document>) {
    let key = doc_key(text);
    MD_CACHE.with(|cell| {
        let mut cache = cell.borrow_mut();
        if let Some((src, doc)) = cache.docs.get(&key)
            && src == text
        {
            return (key, Rc::clone(doc));
        }
        let doc = Rc::new(parse::parse(text));
        if cache.docs.len() >= 96 {
            cache.docs.clear();
            cache.heights.clear();
        }
        cache.docs.insert(key, (text.to_owned(), Rc::clone(&doc)));
        (key, doc)
    })
}

const MD_LINE: u32 = DT_LEFT | DT_VCENTER | DT_SINGLELINE;

pub fn plain_text(text: &str) -> String {
    cached_parse(text).1.text.clone()
}

pub fn measure_markdown(p: &mut Canvas, text: &str, w: i32) -> i32 {
    layout_markdown(p, r(0, 0, w, 23), text, None, None)
}

pub fn draw_markdown(p: &mut Canvas, x: i32, y: i32, w: i32, text: &str, c: Colors) {
    layout_markdown(p, r(x, y, w, 23), text, Some(c), None);
}

fn strip_math_delimiters(raw: &str, display: bool) -> &str {
    let t = raw.trim();
    if display {
        t.strip_prefix("$$")
            .and_then(|s| s.strip_suffix("$$"))
            .unwrap_or(t)
            .trim()
    } else {
        t.strip_prefix('$')
            .and_then(|s| s.strip_suffix('$'))
            .unwrap_or(t)
            .trim()
    }
}

fn heading_metrics(level: u8, base_line: i32) -> (i32, i32, i32) {
    match level {
        1 => (20, BOLD, base_line + 8),
        2 => (18, BOLD, base_line + 6),
        3 => (16, SEMIBOLD, base_line + 4),
        4 => (15, SEMIBOLD, base_line + 2),
        5 => (14, SEMIBOLD, base_line + 1),
        6 => (13, SEMIBOLD, base_line),
        _ => (14, NORMAL, base_line),
    }
}

#[derive(Clone)]
enum Seg {
    Text {
        doc_start: usize,
        text: String,
        size: i32,
        weight: i32,
        mono: bool,
        style: Style,
        width: i32,
        code_pill: bool,
        image_badge: bool,
    },
    Formula {
        doc_start: usize,
        raw: String,
        formula: Rc<formula::Formula>,
        width: i32,
        height: i32,
    },
}

struct VisualLine {
    segs: Vec<Seg>,
    width: i32,
    height: i32,
}

#[allow(clippy::too_many_arguments)]
fn layout_spans(
    p: &mut Canvas,
    doc_text: &str,
    spans: &[Span],
    area: R,
    base_size: i32,
    base_weight: i32,
    base_line: i32,
    base_ink: Option<Ink>,
    palette: Option<Colors>,
    align: Alignment,
) -> i32 {
    let max_w = area.w.max(24);
    let mut y = area.y;
    let mut cur_segs: Vec<Seg> = Vec::new();
    let mut cur_w = 0i32;
    let mut cur_h = base_line;
    let mut lines: Vec<VisualLine> = Vec::new();

    let flush_line = |lines: &mut Vec<VisualLine>,
                      segs: &mut Vec<Seg>,
                      cw: &mut i32,
                      ch: &mut i32,
                      default_h: i32| {
        if !segs.is_empty() {
            lines.push(VisualLine {
                segs: std::mem::take(segs),
                width: *cw,
                height: *ch,
            });
            *cw = 0;
            *ch = default_h;
        }
    };

    let formula_ink = base_ink.or_else(|| palette.map(|c| c.ink)).unwrap_or(0x1f2328);

    for span in spans {
        let slice = doc_text.get(span.bytes.clone()).unwrap_or("");
        match span.kind {
            Kind::Break => {
                if cur_segs.is_empty() {
                    lines.push(VisualLine {
                        segs: Vec::new(),
                        width: 0,
                        height: base_line,
                    });
                } else {
                    flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);
                }
            }
            Kind::Display => {
                flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);
                let expr = strip_math_delimiters(slice, true);
                let inner_w = (max_w - 20).max(40);
                if let Some(f) = p.formula(expr, true, (base_size + 4).max(17), inner_w, formula_ink) {
                    let bh = (f.height + 16).max(base_line + 8);
                    if let Some(c) = palette {
                        let box_r = r(area.x, y + 3, max_w, bh);
                        let q = p.rect(box_r);
                        if q.bottom > p.clip.top && q.top < p.clip.bottom {
                            p.panel(box_r, 7, c.line_light, c.surface);
                            let fx = area.x + ((max_w - f.width) / 2).max(8);
                            p.draw_formula(&f, r(fx, box_r.y + (bh - f.height) / 2, f.width, f.height));
                            p.transcript_line(box_r, slice, span.bytes.start, (base_size, NORMAL, true));
                        }
                    }
                    y += bh + 8;
                } else {
                    // Fallback: render unparsed or streaming display formula in a clean monospace card.
                    let ch = p.prose_face(r(0, 0, inner_w, 19), expr, 12, NORMAL, None, true).max(19);
                    let bh = ch + 14;
                    if let Some(c) = palette {
                        let box_r = r(area.x, y + 3, max_w, bh);
                        let q = p.rect(box_r);
                        if q.bottom > p.clip.top && q.top < p.clip.bottom {
                            p.panel(box_r, 7, c.line_light, c.surface);
                            p.prose_face(
                                r(area.x + 10, box_r.y + 7, inner_w, 19),
                                expr,
                                12,
                                NORMAL,
                                Some(c.accent),
                                true,
                            );
                        }
                    }
                    y += bh + 8;
                }
            }
            Kind::Math => {
                let expr = strip_math_delimiters(slice, false);
                let inline_max = (max_w - 8).max(32);
                if let Some(f) = p.formula(expr, false, (base_size + 2).max(14), inline_max, formula_ink) {
                    let fw = f.width + 4;
                    let fh = f.height;
                    if cur_w > 0 && cur_w + fw > max_w {
                        flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);
                    }
                    cur_w += fw;
                    cur_h = cur_h.max(fh + 4);
                    cur_segs.push(Seg::Formula {
                        doc_start: span.bytes.start,
                        raw: slice.to_owned(),
                        formula: f,
                        width: fw,
                        height: fh,
                    });
                } else {
                    let size = (base_size - 1).max(11);
                    let tw = p.width_of_face(expr, size, NORMAL, true) + 10;
                    if cur_w > 0 && cur_w + tw > max_w {
                        flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);
                    }
                    cur_w += tw;
                    cur_segs.push(Seg::Text {
                        doc_start: span.bytes.start,
                        text: expr.to_owned(),
                        size,
                        weight: NORMAL,
                        mono: true,
                        style: span.style.clone(),
                        width: tw,
                        code_pill: true,
                        image_badge: false,
                    });
                }
            }
            Kind::Code => {
                let size = (base_size - 1).max(11);
                let mut rem = slice;
                let mut local_off = 0usize;
                while !rem.is_empty() {
                    let avail = if cur_w > 0 { max_w - cur_w - 10 } else { max_w - 10 };
                    let full_w = p.width_of_face(rem, size, NORMAL, true);
                    if cur_w > 0 && full_w > avail {
                        flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);
                        continue;
                    }
                    let take = if full_w <= (max_w - 10).max(16) {
                        rem.len()
                    } else {
                        p.line_break(rem, (max_w - 10).max(16), size, NORMAL, true)
                    };
                    let piece = &rem[..take];
                    let pw = p.width_of_face(piece, size, NORMAL, true) + 10;
                    cur_w += pw;
                    cur_segs.push(Seg::Text {
                        doc_start: span.bytes.start + local_off,
                        text: piece.to_owned(),
                        size,
                        weight: NORMAL,
                        mono: true,
                        style: span.style.clone(),
                        width: pw,
                        code_pill: true,
                        image_badge: false,
                    });
                    local_off += take;
                    rem = &rem[take..];
                    if !rem.is_empty() {
                        flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);
                    }
                }
            }
            Kind::Image => {
                let size = (base_size - 1).max(11);
                let label = if slice.is_empty() { "image" } else { slice };
                let tw = (p.width_of(label, size, MEDIUM) + 14).min(max_w);
                if cur_w > 0 && cur_w + tw > max_w {
                    flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);
                }
                cur_w += tw;
                cur_segs.push(Seg::Text {
                    doc_start: span.bytes.start,
                    text: label.to_owned(),
                    size,
                    weight: MEDIUM,
                    mono: false,
                    style: span.style.clone(),
                    width: tw,
                    code_pill: false,
                    image_badge: true,
                });
            }
            Kind::Text => {
                let size = if span.style.script != 0 {
                    (base_size - 3).max(9)
                } else {
                    base_size
                };
                let weight = if span.style.bold {
                    if base_weight >= SEMIBOLD { BOLD } else { SEMIBOLD }
                } else {
                    base_weight
                };
                let mut rem = slice;
                let mut local_off = 0usize;
                while !rem.is_empty() {
                    let avail = (max_w - cur_w).max(1);
                    let full_w = p.width_of(rem, size, weight);
                    if full_w <= avail {
                        cur_w += full_w;
                        cur_segs.push(Seg::Text {
                            doc_start: span.bytes.start + local_off,
                            text: rem.to_owned(),
                            size,
                            weight,
                            mono: false,
                            style: span.style.clone(),
                            width: full_w,
                            code_pill: false,
                            image_badge: false,
                        });
                        break;
                    }
                    // If current line already has content and the very first char cannot fit,
                    // wrap to a fresh line before splitting.
                    let mut take = p.line_break(rem, avail, size, weight, false);
                    if cur_w > 0 {
                        let first_ch_len = rem.ceil_char_boundary(1);
                        let first_w = p.width_of(&rem[..first_ch_len], size, weight);
                        if first_w > avail
                            || (take <= first_ch_len
                                && rem[take..].chars().next().is_some_and(prose::is_kinsoku_head))
                        {
                            flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);
                            continue;
                        }
                    }
                    // Keep CJK closing punctuation attached when splitting across inline spans.
                    if take == 0 {
                        take = rem.ceil_char_boundary(1);
                    }
                    let piece = &rem[..take];
                    let pw = p.width_of(piece, size, weight);
                    cur_w += pw;
                    cur_segs.push(Seg::Text {
                        doc_start: span.bytes.start + local_off,
                        text: piece.to_owned(),
                        size,
                        weight,
                        mono: false,
                        style: span.style.clone(),
                        width: pw,
                        code_pill: false,
                        image_badge: false,
                    });
                    let after = &rem[take..];
                    let trimmed = after.trim_start_matches([' ', '\t']);
                    let skipped = after.len() - trimmed.len();
                    local_off += take + skipped;
                    rem = trimmed;
                    if !rem.is_empty() {
                        flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);
                    }
                }
            }
        }
    }
    flush_line(&mut lines, &mut cur_segs, &mut cur_w, &mut cur_h, base_line);

    // Paint all laid-out visual lines (or accumulate heights when measuring).
    for vline in lines {
        let lh = vline.height;
        if let Some(c) = palette {
            let py = p.scale(y);
            let ph = p.scale(lh);
            if py + ph > p.clip.top && py < p.clip.bottom {
                let mut cx = match align {
                    Alignment::Center => area.x + ((max_w - vline.width) / 2).max(0),
                    Alignment::Right => area.x + (max_w - vline.width).max(0),
                    _ => area.x,
                };
                let default_ink = base_ink.unwrap_or(c.ink);
                for seg in &vline.segs {
                    match seg {
                        Seg::Formula { doc_start, raw, formula, width, height } => {
                            let fx = cx + 2;
                            let fy = y + ((lh - *height) / 2).max(0);
                            p.draw_formula(formula, r(fx, fy, formula.width, *height));
                            p.transcript_line(r(cx, y, *width, lh), raw, *doc_start, (base_size, NORMAL, true));
                            cx += *width;
                        }
                        Seg::Text {
                            doc_start,
                            text,
                            size,
                            weight,
                            mono,
                            style,
                            width,
                            code_pill,
                            image_badge,
                        } => {
                            let y_shift = if style.script < 0 {
                                -4
                            } else if style.script > 0 {
                                3
                            } else {
                                0
                            };
                            let seg_r = r(cx, y + y_shift, *width, lh);
                            if *code_pill {
                                let pr = r(cx + 1, y + 2, (*width - 2).max(4), (lh - 4).max(14));
                                p.panel(pr, 4, c.line_light, c.surface);
                                let tr_r = r(cx + 5, y, (*width - 10).max(1), lh);
                                p.transcript_line(tr_r, text, *doc_start, (*size, *weight, true));
                                p.mono_text(tr_r, text, *size, *weight, c.accent, MD_LINE);
                            } else if *image_badge {
                                let pr = r(cx + 1, y + 2, (*width - 2).max(8), (lh - 4).max(16));
                                p.panel(pr, 5, c.line, c.surface);
                                p.text(pr, text, *size, *weight, c.sub, CENTER);
                                p.transcript_line(pr, text, *doc_start, (*size, *weight, false));
                            } else {
                                let color = if style.link.is_some() {
                                    c.accent
                                } else if style.italic {
                                    mix_color(default_ink, c.sub, 0.28)
                                } else {
                                    default_ink
                                };
                                p.transcript_line(seg_r, text, *doc_start, (*size, *weight, *mono));
                                if *mono {
                                    p.mono_text(seg_r, text, *size, *weight, color, MD_LINE);
                                } else {
                                    p.text(seg_r, text, *size, *weight, color, MD_LINE);
                                }
                                if style.link.is_some() {
                                    p.fill(r(cx, y + lh - 3, *width, 1), c.accent);
                                }
                                if style.strike {
                                    p.fill(r(cx, y + lh / 2, *width, 1), color);
                                }
                            }
                            cx += *width;
                        }
                    }
                }
            }
        }
        y += lh;
    }
    y - area.y
}

fn draw_code_block(
    p: &mut Canvas,
    area: R,
    lang: &str,
    code: &str,
    doc_start: usize,
    palette: Option<Colors>,
    code_copies: &mut Option<&mut Vec<(R, String)>>,
) -> i32 {
    let width = (area.w - 24).max(40);
    let line_h = 18;
    let raw_lines: Vec<&str> = code.split('\n').collect();
    // Wrap each logical source line once for exact measure/draw parity.
    let mut wrapped: Vec<(usize, usize)> = Vec::new();
    let mut line_off = 0usize;
    for raw_line in &raw_lines {
        let clean = raw_line.trim_end_matches('\r');
        if clean.is_empty() {
            wrapped.push((line_off, line_off));
        } else {
            let mut rem = clean;
            let mut local = 0usize;
            while !rem.is_empty() {
                let len = p.line_break(rem, width, 12, NORMAL, true);
                wrapped.push((line_off + local, line_off + local + len));
                local += len;
                rem = &rem[len..];
            }
        }
        line_off += raw_line.len() + 1;
    }
    let ch = (wrapped.len().max(1) as i32) * line_h;
    let b = r(area.x, area.y + 2, area.w, ch + 36);
    if let Some(c) = palette {
        let q = p.rect(b);
        if q.bottom > p.clip.top && q.top < p.clip.bottom {
            p.panel(b, 8, c.line, c.surface);
            p.text(
                r(area.x + 12, b.y + 4, area.w - 72, 18),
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
            let tokens = syntax::tokens(code, lang, c.dark);
            let mut cy = b.y + 25;
            for (s_off, e_off) in wrapped {
                let py = p.scale(cy);
                let ph = p.scale(line_h);
                if py + ph > p.clip.top && py < p.clip.bottom && e_off > s_off {
                    let slice = &code[s_off..e_off];
                    p.transcript_line(
                        r(area.x + 12, cy, width, line_h),
                        slice,
                        doc_start + s_off,
                        (12, NORMAL, true),
                    );
                    if tokens.is_empty() {
                        p.mono_text(r(area.x + 12, cy, width, line_h), slice, 12, NORMAL, c.ink, MD_LINE);
                    } else {
                        let mut cx = area.x + 12;
                        let mut pos = s_off;
                        for tok in &tokens {
                            if tok.bytes.end <= s_off {
                                continue;
                            }
                            if tok.bytes.start >= e_off {
                                break;
                            }
                            let a = tok.bytes.start.max(pos);
                            let z = tok.bytes.end.min(e_off);
                            if a > pos {
                                let gap = &code[pos..a];
                                let gw = p.width_of_face(gap, 12, NORMAL, true);
                                p.mono_text(r(cx, cy, gw + 2, line_h), gap, 12, NORMAL, c.ink, MD_LINE);
                                cx += gw;
                            }
                            if z > a {
                                let seg = &code[a..z];
                                let sw = p.width_of_face(seg, 12, NORMAL, true);
                                p.mono_text(r(cx, cy, sw + 2, line_h), seg, 12, NORMAL, tok.ink, MD_LINE);
                                cx += sw;
                                pos = z;
                            }
                        }
                        if pos < e_off {
                            let tail = &code[pos..e_off];
                            let tw = p.width_of_face(tail, 12, NORMAL, true);
                            p.mono_text(r(cx, cy, tw + 2, line_h), tail, 12, NORMAL, c.ink, MD_LINE);
                        }
                    }
                }
                cy += line_h;
            }
        }
    }
    b.h + 10
}

fn cell_plain_width(p: &mut Canvas, doc_text: &str, spans: &[Span], weight: i32) -> i32 {
    let mut total = 0i32;
    for sp in spans {
        let s = doc_text.get(sp.bytes.clone()).unwrap_or("");
        let sample = &s[..s.floor_char_boundary(256)];
        total += match sp.kind {
            Kind::Code => p.width_of_face(sample, 12, NORMAL, true) + 10,
            Kind::Math | Kind::Display => {
                let expr = strip_math_delimiters(sample, sp.kind == Kind::Display);
                p.formula(expr, false, 15, 240, 0x1f2328)
                    .map_or_else(|| p.width_of_face(expr, 12, NORMAL, true) + 10, |f| f.width + 6)
            }
            _ => p.width_of(sample, 13, if sp.style.bold { SEMIBOLD } else { weight }),
        };
    }
    total
}

fn draw_table(
    p: &mut Canvas,
    doc_text: &str,
    area: R,
    aligns: &[Alignment],
    rows: &[Vec<Spans>],
    palette: Option<Colors>,
) -> i32 {
    let cols = rows.iter().map(Vec::len).max().unwrap_or(0);
    if cols == 0 {
        return 0;
    }
    let mut widths = vec![36i32; cols];
    for (i, row) in rows.iter().enumerate() {
        let weight = if i == 0 { SEMIBOLD } else { NORMAL };
        for (width, cell) in widths.iter_mut().zip(row) {
            let cw = cell_plain_width(p, doc_text, cell, weight) + 18;
            *width = (*width).max(cw.min(area.w));
        }
    }
    let total: i32 = widths.iter().sum();
    if total > area.w {
        let mut order: Vec<_> = (0..cols).collect();
        order.sort_unstable_by_key(|i| widths[*i]);
        let mut left = area.w;
        for (i, col) in order.into_iter().enumerate() {
            widths[col] = widths[col].min((left / (cols - i) as i32).max(24));
            left -= widths[col];
        }
    }
    let table_w: i32 = widths.iter().sum();
    let mut y = area.y;
    for (i, row) in rows.iter().enumerate() {
        let weight = if i == 0 { SEMIBOLD } else { NORMAL };
        let h = widths
            .iter()
            .zip(row)
            .map(|(&width, cell)| {
                layout_spans(
                    p,
                    doc_text,
                    cell,
                    r(0, 0, (width - 18).max(16), area.h),
                    13,
                    weight,
                    area.h,
                    None,
                    None,
                    Alignment::Left,
                )
            })
            .max()
            .unwrap_or(area.h)
            + 15;
        if let Some(c) = palette {
            let row_r = r(area.x, y, table_w, h);
            let q = p.rect(row_r);
            if q.bottom > p.clip.top && q.top < p.clip.bottom {
                if i == 0 {
                    p.fill(row_r, c.surface);
                    p.fill(r(area.x, y, table_w, 1), c.line);
                } else if i % 2 == 0 {
                    p.fill(row_r, mix_color(c.bg, c.surface, 0.45));
                }
                let mut cx = area.x;
                for (j, &width) in widths.iter().enumerate() {
                    p.fill(r(cx, y, 1, h), c.line);
                    if width > 18
                        && let Some(cell) = row.get(j)
                    {
                        let align = aligns.get(j).copied().unwrap_or(Alignment::Left);
                        layout_spans(
                            p,
                            doc_text,
                            cell,
                            r(cx + 9, y + 7, width - 18, area.h),
                            13,
                            weight,
                            area.h,
                            Some(c.ink),
                            Some(c),
                            align,
                        );
                    }
                    cx += width;
                }
                p.fill(r(cx, y, 1, h), c.line);
                p.fill(r(area.x, y + h - 1, table_w, 1), c.line);
            }
        }
        y += h;
    }
    y - area.y
}

fn draw_marker(p: &mut Canvas, marker: &str, x: i32, y: i32, line: i32, c: Colors) {
    match marker {
        "☑" => {
            let cb = r(x + 2, y + (line - 13) / 2, 13, 13);
            p.round(cb, 3, c.accent);
            p.icon("check", cb.center(10), c.primary_fg);
        }
        "☐" => {
            let cb = r(x + 2, y + (line - 13) / 2, 13, 13);
            p.panel(cb, 3, c.line, c.bg);
        }
        "•" => {
            p.round(r(x + 6, y + line / 2 - 2, 4, 4), 2, c.ink);
        }
        "◦" => {
            p.stroke_round(r(x + 6, y + line / 2 - 2, 5, 5), 2, 1.2, c.sub);
        }
        "▪" => {
            p.fill(r(x + 6, y + line / 2 - 2, 4, 4), c.sub);
        }
        other => {
            p.text(r(x, y, 22, line), other, 12, MEDIUM, c.muted, LEFT);
        }
    }
}

/// Comprehensive Markdown + LaTeX + syntax-highlighted layout & draw entrypoint.
/// Caches parsed ASTs and per-block heights and culls off-screen blocks during paint
/// so arbitrarily long multi-megabyte transcripts stay smooth at 144 FPS.
pub fn layout_markdown(
    p: &mut Canvas,
    area: R,
    text: &str,
    palette: Option<Colors>,
    mut code_copies: Option<&mut Vec<(R, String)>>,
) -> i32 {
    let (dkey, doc) = cached_parse(text);
    let (x, w, line) = (area.x, area.w, area.h);
    let lkey: LayoutKey = (dkey, w, p.dpi, line);
    let cached_heights: Option<Vec<i32>> = MD_CACHE.with(|cell| cell.borrow().heights.get(&lkey).cloned());
    let (clip_top, clip_bottom) = p.clip_y_bounds();
    let can_cull = palette.is_some()
        && cached_heights
            .as_ref()
            .is_some_and(|hs| hs.len() == doc.blocks.len());
    let mut measured_heights = if cached_heights.is_none() {
        Some(Vec::with_capacity(doc.blocks.len()))
    } else {
        None
    };

    let mut y = area.y + 6;
    let total_blocks = doc.blocks.len();
    for (idx, Block { quote, indent, marker, content }) in doc.blocks.iter().enumerate() {
        let block_start_y = y;
        if can_cull
            && let Some(hs) = &cached_heights
            && let Some(&bh) = hs.get(idx)
            && (y + bh < clip_top - 48 || y > clip_bottom + 48)
        {
            y += bh;
            continue;
        }
        let is_last = idx + 1 == total_blocks;
        let quote_pad = quote * 14;
        let list_pad = if *indent > 0 { (*indent - 1) * 16 } else { 0 };
        let marker_pad = if marker.is_some() { 22 } else { 0 };
        let bx = x + quote_pad + list_pad;
        let tx = bx + marker_pad;
        let tw = (w - (tx - x)).max(40);

        match content {
            Content::Code(lang, range) => {
                let code = doc.text.get(range.clone()).unwrap_or("");
                y += draw_code_block(
                    p,
                    r(bx, y, (w - (bx - x)).max(40), line),
                    lang,
                    code,
                    range.start,
                    palette,
                    &mut code_copies,
                );
            }
            Content::Rule => {
                if let Some(c) = palette {
                    p.fill(r(bx, y + 6, (w - (bx - x)).max(40), 1), c.line);
                }
                y += 14;
            }
            Content::Table(aligns, rows) => {
                y += 12;
                y += draw_table(
                    p,
                    &doc.text,
                    r(bx, y, (w - (bx - x)).max(40), line),
                    aligns,
                    rows,
                    palette,
                ) + 20;
            }
            Content::Text(heading, spans) => {
                let (size, weight, lh) = heading_metrics(*heading, line);
                let text_ink = palette.map(|c| {
                    if *quote > 0 {
                        c.sub
                    } else if *heading >= 6 {
                        c.muted
                    } else {
                        c.ink
                    }
                });
                if *heading > 0 && y > area.y + 6 {
                    y += 4;
                }
                if let (Some(c), Some(mr)) = (palette, marker) {
                    let label = doc.text.get(mr.clone()).unwrap_or("");
                    draw_marker(p, label, bx, y, lh, c);
                }
                let h = layout_spans(
                    p,
                    &doc.text,
                    spans,
                    r(tx, y, tw, lh),
                    size,
                    weight,
                    lh,
                    text_ink,
                    palette,
                    Alignment::Left,
                );
                y += h;
                if *heading > 0 && *heading <= 2 {
                    if let Some(c) = palette {
                        p.fill(r(bx, y + 3, (w - (bx - x)).max(40), 1), c.line_light);
                    }
                    y += 8;
                } else if *heading > 0 {
                    y += 5;
                } else if *indent > 0 || marker.is_some() {
                    y += 3;
                } else if !is_last {
                    y += 12;
                }
            }
        }

        if *quote > 0
            && let Some(c) = palette
        {
            let qh = (y - block_start_y - 4).max(line);
            for level in 0..*quote {
                let qx = x + level * 14 + 2;
                p.fill(r(qx, block_start_y, 3, qh), if level == 0 { c.accent } else { c.line });
            }
        }
        if let Some(ref mut mh) = measured_heights {
            mh.push(y - block_start_y);
        }
    }
    if let Some(mh) = measured_heights {
        MD_CACHE.with(|cell| {
            let mut cache = cell.borrow_mut();
            if cache.heights.len() >= 192 {
                cache.heights.clear();
            }
            cache.heights.insert(lkey, mh);
        });
    }
    y - area.y + 6
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinsoku_prevents_orphaned_closing_punctuation() {
        let mut c = Canvas::new(800, 400, 96).unwrap();
        let sample = "\u{300c}SuperAgent\u{300d}\u{9700}\u{8981}\u{5b8c}\u{6574} Node \u{540e}\u{7aef}\u{652f}\u{6301}\u{3002}\u{4f60}\u{53ef}\u{4ee5}\u{4e00}\u{952e}\u{5207}\u{6362}\u{5e76}\u{81ea}\u{52a8}\u{91cd}\u{542f}\u{540e}\u{7aef}\u{3002}";
        for width in (140..=480).step_by(4) {
            let mut rem = sample;
            let mut line_idx = 0;
            while !rem.is_empty() {
                if line_idx > 0 {
                    let first = rem.chars().next().unwrap();
                    assert!(
                        !prose::is_kinsoku_head(first),
                        "orphaned punctuation '{first}' at width {width}: {rem}"
                    );
                }
                let take = c.line_break(rem, width, 12, NORMAL, false);
                rem = rem[take..].trim_start_matches([' ', '\t']);
                line_idx += 1;
            }
        }
    }

    #[test]
    fn rich_markdown_and_latex_measure_matches_draw() {
        let md = "# Title\n\nInline **bold**, *italic*, ~~strike~~, `code`, [link](https://example.com), and $E=mc^2$.\n\n$$\\int_0^\\infty e^{-x} dx = 1$$\n\n- [x] Done\n- [ ] Todo\n\n> Nested quote\n\n| Col A | Col B |\n| :--- | ---: |\n| $\\frac{1}{2}$ | **val** |\n\n```rust\nfn main() { println!(\"ok\"); }\n```";
        let mut c = Canvas::new(900, 800, 96).unwrap();
        let measured = measure_markdown(&mut c, md, 460);
        let mut copies = Vec::new();
        let drawn = layout_markdown(&mut c, r(16, 16, 460, 23), md, Some(colors(false)), Some(&mut copies));
        assert_eq!(measured, drawn);
        assert_eq!(copies.len(), 1);
        assert!(copies[0].1.contains("fn main()"));
    }
}
