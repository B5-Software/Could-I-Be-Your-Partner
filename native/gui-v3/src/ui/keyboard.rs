// SPDX-License-Identifier: GPL-3.0-or-later
//! Floating, non-focus-stealing on-screen keyboard.
use crate::{i18n::tr, paint::*, state::*, ui};
use Action::*;

const LETTERS: [&str; 3] = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
const GERMAN: [&str; 3] = ["qwertzuiop", "asdfghjklö", "yxcvbnmäüß"];
const NUMBERS: [&str; 3] = ["1234567890", "-/:;()€&@\"", ".,?!'¿¡#"];
const SYMBOLS: [&str; 3] = ["[]{}#%^*+=", "_\\|~<>€£¥·", ".,?!'\"()"];

fn key(p: &mut Canvas, s: &mut State, c: Colors, b: R, action: Action, label: &str, icon: Option<&'static str>) {
    let active = action == OskKey("shift", ' ') && s.keyboard.shift;
    let schema = action == OskKey("schema", ' ');
    let hot = ui::link(s, b, action);
    let small = b.h <= 25;
    let base = if c.dark { if small { c.surface } else { c.raised } } else if small { 0xedeef0 } else { 0xe3e4e6 };
    let fill = if active { 0x4f8cff } else if hot { c.hover } else { base };
    let color = if active { 0xffffff } else if schema { 0x4f8cff } else { c.ink };
    let line = if active { fill } else if c.dark { c.line } else { 0xc3c5c8 };
    p.panel(b, if small { 6 } else { 8 }, line, fill);
    if let Some(icon) = icon {
        p.icon(icon, b.center(if small { 12 } else { 17 }), color);
    } else {
        let size = if small { 11 } else if label.chars().count() > 1 { 13 } else { 16 };
        p.text(b.pad(2), label, size, if schema { SEMIBOLD } else { NORMAL }, color, CENTER);
    }
}

pub fn render(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, alpha: f32, interactive: bool) {
    s.keyboard.position(w, h);
    let mut b = s.keyboard.area;
    b.y += ((1.0 - alpha.clamp(0.0, 1.0)) * 14.0).round() as i32;
    let zh = s.keyboard.mode == "zh";
    let de = s.keyboard.mode == "de";
    let panel = if c.dark { c.surface } else { 0xedeef0 };
    let surface = if c.dark { c.raised } else { 0xe3e4e6 };
    let border = if c.dark { c.line } else { 0xbfc1c5 };
    let hit_start = s.hits.len();
    if interactive {
        ui::link(s, b, Noop);
        ui::occlude(s, b, OCCLUDE_ALL);
    }
    p.with_opacity(b.pad(-36), s.keyboard.config.opacity * alpha.clamp(0.0, 1.0), |p| {
        p.shadow_soft(b, 10, 8, 32, 0.38, c.dark);
        p.panel(b, 10, border, panel);
        p.round(r(b.x + 1, b.y + 1, b.w - 2, 30), 9, surface);
        p.fill(r(b.x + 1, b.y + 14, b.w - 2, 17), surface);
        p.fill(r(b.x + 1, b.y + 30, b.w - 2, 1), border);
        p.fill(r(b.x + 1, b.y + 60, b.w - 2, 1), c.line);
        ui::link(s, r(b.x, b.y, b.w, 31), OskDrag(false));
        let mut right = b.right() - 7;
        for (action, icon) in [(OpenOsk, "x"), (OskKey("clear", ' '), "eraser"), (OskKey("backspace", ' '), "backspace")] {
            key(p, s, c, r(right - 28, b.y + 5, 28, 22), action, "", Some(icon));
            right -= 32;
        }
        key(p, s, c, r(right - 28, b.y + 5, 28, 22), OskKey("mode", ' '), if zh { tr("v3.osk.zhShort") } else if de { "DE" } else { "EN" }, None);
        right -= 32;
        if zh {
            let label = match s.keyboard.config.schema.as_str() {
                "xiaohe" => tr("v3.ui.308a2c62"), "zrm" => tr("v3.ui.b7a04b12"), "ms" => tr("v3.ui.4d2f8c7f"), _ => tr("v3.ui.8dbae6e6"),
            };
            let width = (p.width_of(label, 11, SEMIBOLD) + 15).min(94);
            key(p, s, c, r(right - width, b.y + 5, width, 22), OskKey("schema", ' '), label, None);
            right -= width + 4;
        }
        p.text(r(b.x + 11, b.y, (right - b.x - 14).max(1), 31), tr("v3.ui.6f29d85a"), 12, MEDIUM, c.sub, LEFT);
        let mut x = b.x + 9;
        let candidates = std::mem::take(&mut s.keyboard.candidates);
        let y = b.y + 31;
        if !s.keyboard.error.is_empty() {
            p.text(r(x, y, b.w - 18, 29), tr(&s.keyboard.error), 12, NORMAL, c.danger, LEFT);
        } else {
            if !candidates.preedit.is_empty() {
                let pw = (p.width_of(&candidates.preedit, 13, MEDIUM) + 12).clamp(40, (b.w * 46 / 100).max(40));
                p.text(r(x, y, pw, 29), &candidates.preedit, 13, MEDIUM, c.accent, LEFT);
                x += pw;
            }
            let pages = !candidates.words.is_empty();
            let end = b.right() - if pages { 105 } else { 9 };
            let count = candidates.words.len() as i32;
            // Divide the remaining space among all candidates, so a long sentence
            // can never cover the next word or either paging control.
            for (index, word) in candidates.words.iter().enumerate() {
                let idx = if zh { format!("{} ", index + 1) } else { String::new() };
                let label = format!("{idx}{word}");
                let width = ((end - x) / (count - index as i32)).min(p.width_of(&label, 13, NORMAL) + 12).max(1);
                let slot = r(x, y + 3, width, 23);
                let hot = ui::link(s, slot, OskCandidate(index));
                let selected = index == candidates.selected;
                if hot || selected { p.round(slot, 4, if selected { 0x4f8cff } else { c.hover }); }
                p.text(slot, if width < 32 { word } else { &label }, 13, NORMAL, if selected { 0xffffff } else { c.ink }, CENTER);
                x += width;
            }
            if pages {
                let nav = r(b.right() - 101, y + 2, 94, 26);
                p.round(nav, 7, c.raised);
                let page = format!("{}/{}", candidates.page + 1, candidates.pages.max(1));
                p.mono_text(r(nav.x + 23, nav.y, 48, nav.h), &page, 11, MEDIUM, c.sub, CENTER);
                for (i, (act, icon, enabled)) in [("previous", "chevron-left", candidates.prev), ("next", "chevron-right", candidates.next)].into_iter().enumerate() {
                    let slot = r(nav.x + 2 + 68 * i as i32, nav.y + 1, 24, 24);
                    if enabled { key(p, s, c, slot, OskKey(act, ' '), "", Some(icon)); }
                    else { p.icon(icon, slot.center(12), c.muted); }
                }
            }
        }
        s.keyboard.candidates = candidates;
        let rows = match s.keyboard.pad {
            1 => NUMBERS, 2 => SYMBOLS, _ if de => GERMAN, _ => LETTERS,
        };
        let area = r(b.x + 9, b.y + 67, b.w - 18, b.h - 76);
        let base_h = (area.h - 22).max(4);
        for (i, row) in rows.into_iter().enumerate() {
            let count = row.chars().count() as i32;
            let top = base_h * i as i32 / 4;
            let height = base_h * (i as i32 + 1) / 4 - top;
            for (j, ch) in row.chars().enumerate() {
                let left = (area.w + 6) * j as i32 / count;
                let width = (area.w + 6) * (j as i32 + 1) / count - left - 6;
                let slot = r(area.x + left, area.y + top + i as i32 * 6, width, height);
                let label = if ch == 'ß' { "ẞ".into() } else { ch.to_uppercase().collect::<String>() };
                key(p, s, c, slot, OskKey("key", ch), &label, None);
            }
        }
        let y = area.y + base_h * 3 / 4 + 18;
        let height = area.bottom() - y;
        let mut x = area.x;
        let pad = match s.keyboard.pad { 1 => "=\\<", 2 => "ABC", _ => "?123" };
        for (act, icon, label, pct) in [
            ("pad", None, pad, 15), ("shift", Some("arrow-up"), "", 14), ("key", None, "'", 9),
            ("space", None, tr("v3.ui.816bea70"), 0), ("enter", Some("corner-down-left"), "", 16),
        ] {
            if act == "key" && !zh { continue; }
            let width = if pct == 0 { area.right() - x - area.w * 16 / 100 - 6 } else { area.w * pct / 100 };
            key(p, s, c, r(x, y, width, height), OskKey(act, if act == "key" { '\'' } else { ' ' }), label, icon);
            x += width + 6;
        }
        let handle = r(b.right() - 18, b.bottom() - 18, 18, 18);
        ui::link(s, handle, OskDrag(true));
        for i in 0..5 { p.round(r(handle.x + 6 + i * 2, handle.y + 14 - i * 2, 2, 2), 1, c.muted); }
    });
    if !interactive {
        s.hits.truncate(hit_start);
    }
}
