// SPDX-License-Identifier: GPL-3.0-or-later
//! Shared approval controls for the conversation toolbar and Security settings.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;
use windows_sys::Win32::Graphics::Gdi::DT_CALCRECT;

const POLICIES: [(&str, &str, &str); 3] = [
    ("ask", "ui.approval.ask", "ui.approval.askHelp"),
    ("assist", "ui.approval.assist", "ui.approval.assistHelp"),
    ("full", "ui.approval.full", "ui.approval.fullHelp"),
];

fn label(policy: &str) -> &'static str {
    match policy {
        "full" => tr("ui.approval.fullShort"),
        "assist" => tr("ui.approval.assist"),
        _ => tr("ui.approval.ask"),
    }
}

fn color(c: Colors, policy: &str) -> Ink {
    if policy != "full" { c.ink } else if c.dark { 0xff9967 } else { 0xb6410e }
}

/// Returns the remaining space for the model picker.
pub(super) fn toolbar(p: &mut Canvas, s: &mut State, c: Colors, area: R) -> R {
    let attach = r(area.x, area.y, 28, area.h);
    ui::icon_btn(p, s, c, attach, File, "plus", 17);
    let text = label(s.approval_policy());
    let size = if area.w < 250 { 11 } else { 13 };
    let width = (p.width_of(text, size, NORMAL) + 20).min((area.w - 32).max(40) / 2);
    let pill = r(attach.right() + 4, area.y, width, area.h);
    let hot = ui::link(s, pill, OpenApproval) || s.popover == Popover::Approval;
    p.round(pill, area.h / 2, if hot { c.raised } else { c.surface });
    p.text(pill, text, size, NORMAL, color(c, s.approval_policy()), CENTER);
    r(pill.right() + 4, area.y, (area.right() - pill.right() - 4).max(0), area.h)
}

fn row_heights(p: &mut Canvas, width: i32) -> [i32; 3] {
    POLICIES.map(|(_, _, help)| {
        let h = p.text(r(0, 0, (width - 46).max(50), 2048), tr(help), 13, NORMAL, 0, WRAP | DT_CALCRECT);
        34 + h.max(18)
    })
}

pub(super) fn settings_height(p: &mut Canvas, width: i32) -> i32 {
    row_heights(p, width - 8).iter().sum::<i32>() + 8
}

fn draw_rows(p: &mut Canvas, s: &mut State, c: Colors, b: R, selected: &str, settings: bool) {
    let mut y = b.y;
    for ((id, name, help), height) in POLICIES.iter().zip(row_heights(p, b.w)) {
        let row = r(b.x, y, b.w, height);
        let active = *id == selected;
        let action = if settings {
            SettingOption("approval.defaultPolicy".into(), (*id).into())
        } else {
            SetApproval((*id != s.approval_default).then(|| (*id).into()))
        };
        let hot = ui::link(s, row, action);
        if hot || (active && settings) { p.round(row, 11, if hot { c.raised } else { c.surface }); }
        let ink = if active { color(c, id) } else { c.ink };
        let secondary = if active && *id == "full" { ink } else { c.muted };
        p.text(r(row.x + 10, y + 6, row.w - 46, 20), tr(name), 14, NORMAL, ink, LEFT);
        p.text(r(row.x + 10, y + 27, row.w - 46, height - 32), tr(help), 13, NORMAL, secondary, WRAP);
        if active { p.icon("check", r(row.right() - 27, y + (height - 16) / 2, 16, 16), ink); }
        y += height;
    }
}

pub(super) fn settings(p: &mut Canvas, s: &mut State, c: Colors, b: R, selected: &str) {
    p.panel(b, 14, c.line, c.surface);
    draw_rows(p, s, c, b.pad(4), selected, true);
}

pub(super) fn menu(p: &mut Canvas, s: &mut State, c: Colors, area: R, lift: i32, alpha: f32) {
    let Some((anchor, _)) = s.hits.iter().rev().find(|(_, action)| *action == OpenApproval) else { return; };
    let width = (area.w - 16).clamp(196, 368);
    let rows_h = row_heights(p, width - 12).iter().sum::<i32>();
    let reset = s.approval_override.is_some();
    let extra = if reset { 29 } else { 0 };
    let header_h = if p.width_of(tr("ui.approval.title"), 13, NORMAL) +
        p.width_of(tr("ui.approval.more"), 13, NORMAL) + 46 > width { 51 } else { 33 };
    let height = rows_h + header_h + extra + 6;
    let x = anchor.x.min(area.right() - width - 8).max(area.x + 8);
    let y = (anchor.y - 6 - height + lift).max(area.y + 8);
    let panel = r(x, y, width, height);
    ui::link(s, panel, Noop);
    if alpha > 0.15 { ui::occlude(s, panel, OCCLUDE_ALL); }
    p.with_opacity(panel.pad(-42), alpha, |p| {
        p.shadow_popover(panel, 18, c.dark);
        p.panel(panel, 18, c.line_light, c.bg);
        let more = tr("ui.approval.more");
        let more_w = p.width_of(more, 13, NORMAL) + 4;
        let link = r(panel.right() - more_w - 16, y + header_h - 25, more_w, 20);
        let hot = ui::link(s, link, SettingCategory("security".into()));
        let ink = if hot { c.ink } else { c.muted };
        let title_w = width - 32 - if header_h == 33 { more_w + 10 } else { 0 };
        p.text(r(x + 16, y + 8, title_w, 20), tr("ui.approval.title"), 13, NORMAL, c.muted, LEFT);
        p.text(link, more, 13, NORMAL, ink, RIGHT);
        p.fill(r(link.x, link.bottom() - 2, link.w, 1), ink);
        let selected = s.approval_policy().to_owned();
        draw_rows(p, s, c, r(x + 6, y + header_h, width - 12, rows_h), &selected, false);
        if reset {
            let b = r(x + 16, panel.bottom() - extra - 6, width - 32, extra);
            let hot = ui::link(s, b, SetApproval(None));
            let text = format!("{} · {}", tr("ui.approval.reset"), label(&s.approval_default));
            p.text(b, &text, 12, NORMAL, if hot { c.ink } else { c.sub }, LEFT);
        }
    });
}
