// SPDX-License-Identifier: GPL-3.0-or-later
//! Native modals for Agent Interactions (approval, tool-auth, ds-approval,
//! multi-question questionnaires, game invites), Quick Delete Confirmation,
//! and floating Context Menus. Zero MessageBoxW stubs, zero WebView2.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

pub fn render_interaction(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 48).clamp(340, 620);
    let mh = (h - 72).clamp(260, 560);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);

    let title = match s.interaction.kind.as_str() {
        "approval" => tr("v3.ui.ee5c02da"),
        "tool-auth" => tr("v3.ui.e8b69c47"),
        "ds-approval" => tr("v3.ui.22ee7468"),
        "questions" => tr("v3.ui.7b4df4d4"),
        "game-invite" => tr("v3.ui.2b29ba2b"),
        _ => tr("v3.ui.2f371962"),
    };
    let head_title = if s.interaction.title.is_empty() { title } else { s.interaction.title.as_str() };
    p.icon("shield-check", r(card.x + 18, card.y + 15, 16, 16), c.accent);
    p.text(r(card.x + 42, card.y + 10, card.w - 84, 28), head_title, 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 10, 28, 28), InteractionCancel, "x", 15);
    p.fill(r(card.x + 1, card.y + 46, card.w - 2, 1), c.line_light);

    let body = r(card.x + 18, card.y + 56, card.w - 36, card.h - 118);
    let start = s.hits.len();
    let kind = s.interaction.kind.clone();
    match kind.as_str() {
        "questions" => {
            let qs = s.interaction.questions.clone();
            let mut y = body.y - s.interaction.scroll;
            let mut total = 0;
            p.with_clip(body, |p| {
                for (qi, q) in qs.iter().enumerate() {
                    let ph = p.text(r(body.x, y, body.w, 10000), &format!("{}. {}", qi + 1, q.prompt), 13, MEDIUM, c.ink, windows_sys::Win32::Graphics::Gdi::DT_CALCRECT | WRAP).max(20);
                    if y + ph > body.y && y < body.bottom() {
                        p.text(r(body.x, y, body.w, ph), &format!("{}. {}", qi + 1, q.prompt), 13, MEDIUM, c.ink, WRAP);
                    }
                    y += ph + 8;
                    total += ph + 8;
                    for opt in &q.options {
                        let ob = r(body.x, y, body.w, 32);
                        let chosen = q.selected.iter().any(|x| x == &opt.id);
                        if ob.bottom() > body.y && ob.y < body.bottom() {
                            let hot = ui::link(s, ob, QuestionToggle(qi, opt.id.clone()));
                            p.panel(ob, 7, if chosen { c.accent } else { c.line_light }, if chosen { c.tint } else if hot { c.hover } else { c.surface });
                            let mark = r(ob.x + 10, ob.y + 9, 14, 14);
                            p.panel(mark, if q.multi { 3 } else { 7 }, if chosen { c.accent } else { c.line }, if chosen { c.accent } else { c.bg });
                            if chosen { p.icon("check", mark.center(10), 0xffffff); }
                            p.text(r(ob.x + 32, ob.y, ob.w - 42, ob.h), &opt.label, 12, NORMAL, c.ink, LEFT);
                        }
                        y += 38;
                        total += 38;
                    }
                    let cb = r(body.x, y, body.w, 32);
                    if cb.bottom() > body.y && cb.y < body.bottom() {
                        let target = InlineTarget::QuestionCustom(qi);
                        let focused = s.inline_target == Some(target.clone());
                        p.panel(cb, 6, if focused { c.accent } else { c.line }, c.surface);
                        ui::link(s, cb, InlineFocus(target, q.custom.clone()));
                        if focused {
                            s.set_inline(r(cb.x + 8, cb.y + 7, cb.w - 16, 18), c.surface);
                        } else {
                            p.text(cb.pad(8), if q.custom.is_empty() { tr("v3.ui.89ccc204") } else { &q.custom }, 12, NORMAL, if q.custom.is_empty() { c.muted } else { c.ink }, LEFT);
                        }
                    }
                    y += 46;
                    total += 46;
                }
            });
            ui::clip_hits(s, start, body);
            s.interaction.scroll = s.interaction.scroll.clamp(0, (total - body.h).max(0));
        }
        "game-invite" => {
            p.text(r(body.x, body.y + 12, body.w, 48), &s.interaction.detail, 13, NORMAL, c.ink, WRAP);
            p.text(r(body.x, body.y + 74, 140, 28), tr("v3.ui.9a81cf3c"), 12, MEDIUM, c.sub, LEFT);
            ui::pill_btn(p, s, c, r(body.x + 140, body.y + 74, 34, 28), GameAiDelta(-1), None, "-", false);
            p.mono_text(r(body.x + 180, body.y + 74, 40, 28), &s.interaction.game_ai_count.to_string(), 14, BOLD, c.ink, CENTER);
            ui::pill_btn(p, s, c, r(body.x + 226, body.y + 74, 34, 28), GameAiDelta(1), None, "+", false);
        }
        _ => {
            let mut y = body.y;
            if !s.interaction.category.is_empty() {
                p.text(r(body.x, y, body.w, 22), &crate::i18n::tf("v3.fmt.0ce96806", &[("p0", &s.interaction.category.to_string())]), 12, MEDIUM, c.accent, LEFT);
                y += 28;
            }
            if !s.interaction.permissions_text.is_empty() {
                p.panel(r(body.x, y, body.w, 34), 6, c.line_light, c.surface);
                p.text(r(body.x + 10, y, body.w - 20, 34), &s.interaction.permissions_text, 11, NORMAL, c.sub, LEFT);
                y += 42;
            }
            let detail_box = r(body.x, y, body.w, (body.bottom() - y).max(60));
            p.panel(detail_box, 8, c.line_light, c.surface);
            p.with_clip(detail_box.pad(8), |p| {
                p.mono_text(detail_box.pad(10), &s.interaction.detail, 11, NORMAL, c.ink, WRAP);
            });
        }
    }

    let fy = card.bottom() - 52;
    p.fill(r(card.x + 1, fy, card.w - 2, 1), c.line_light);
    match kind.as_str() {
        "tool-auth" => {
            ui::pill_btn(p, s, c, r(card.right() - 106, fy + 10, 88, 32), InteractionRespond("allow-always".into()), None, tr("v3.ui.2c28b761"), true);
            ui::pill_btn(p, s, c, r(card.right() - 202, fy + 10, 88, 32), InteractionRespond("allow-once".into()), None, tr("v3.ui.cf7b6265"), false);
            ui::pill_btn(p, s, c, r(card.right() - 282, fy + 10, 72, 32), InteractionRespond("deny".into()), None, tr("ui.tui.deny"), false);
        }
        "ds-approval" => {
            ui::pill_btn(p, s, c, r(card.right() - 106, fy + 10, 88, 32), InteractionRespond("allowed-once".into()), None, tr("ui.tui.allowOnce"), true);
            ui::pill_btn(p, s, c, r(card.right() - 186, fy + 10, 72, 32), InteractionRespond("denied".into()), None, tr("ui.tui.deny"), false);
            ui::pill_btn(p, s, c, r(card.right() - 266, fy + 10, 72, 32), InteractionRespond("cancelled".into()), None, tr("ui.tui.cancel"), false);
        }
        "questions" => {
            ui::pill_btn(p, s, c, r(card.right() - 106, fy + 10, 88, 32), InteractionRespond("submit".into()), None, tr("ui.tui.askSubmit"), true);
            ui::pill_btn(p, s, c, r(card.right() - 186, fy + 10, 72, 32), InteractionRespond("skip".into()), None, tr("v3.ui.31a98593"), false);
        }
        "game-invite" => {
            ui::pill_btn(p, s, c, r(card.right() - 114, fy + 10, 96, 32), InteractionRespond("accept".into()), None, tr("v3.ui.656f14c7"), true);
            ui::pill_btn(p, s, c, r(card.right() - 194, fy + 10, 72, 32), InteractionRespond("ignore".into()), None, tr("eda.restore.ignore"), false);
        }
        _ => {
            ui::pill_btn(p, s, c, r(card.right() - 100, fy + 10, 82, 32), InteractionRespond("allow".into()), None, tr("v3.ui.4c0c0aed"), true);
            ui::pill_btn(p, s, c, r(card.right() - 180, fy + 10, 72, 32), InteractionRespond("deny".into()), None, tr("ui.tui.deny"), false);
        }
    }
}

pub fn render_quick_delete(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = 440.min(w - 32);
    let mh = 250;
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);

    let title = if s.quick_delete.all {
        tr("v3.ui.5d19a757")
    } else if s.quick_delete.from_here {
        tr("v3.ui.c6564150")
    } else {
        tr("v3.ui.cff714a0")
    };
    p.text(r(card.x + 20, card.y + 14, mw - 64, 26), title, 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);
    p.text(r(card.x + 20, card.y + 52, mw - 40, 38), &s.quick_delete.excerpt, 12, NORMAL, c.sub, WRAP);
    let fy = card.bottom() - 50;
    p.fill(r(card.x + 1, fy, mw - 2, 1), c.line_light);
    removal_controls(p, s, c, r(card.x + 20, card.y + 98, mw - 40, 32), fy + 9, true);
}

pub(super) fn removal_controls(p: &mut Canvas, s: &mut State, c: Colors, scope: R, footer: i32, quick: bool) {
    let context = s.mm_scope == "context";
    let hot = ui::link(s, scope, if quick { QuickDeleteScopeToggle } else { MsgMgrScopeToggle });
    p.panel(scope, 7, if hot { c.accent } else { c.line }, c.surface);
    p.text(r(scope.x + 12, scope.y, scope.w - 38, scope.h),
        tr(if context { "ui.messageEdit.contextOnly" } else { "ui.messageEdit.both" }), 12, NORMAL, c.ink, LEFT);
    p.icon("chevron-down", r(scope.right() - 24, scope.y + (scope.h - 14) / 2, 14, 14), c.sub);
    let info = if s.busy {
        tr("ui.messageEdit.busyDelete")
    } else if !s.mm_warning.is_empty() {
        &s.mm_warning
    } else if !s.mm_summary.is_empty() {
        &s.mm_summary
    } else {
        tr("ui.messageEdit.choose")
    };
    p.text(r(scope.x, scope.bottom() + 9, scope.w, footer - scope.bottom() - 16), info, 11, NORMAL,
        if s.busy || !s.mm_warning.is_empty() { c.warn } else { c.sub }, WRAP);
    let label = tr(if s.busy { "ui.messageEdit.stopBeforeDelete" } else if s.mm_saving {
        "ui.messageEdit.saving"
    } else if context { "ui.messageEdit.removeContext" }
      else if quick { "ui.messageEdit.confirmDelete" } else { "ui.messageEdit.delete" });
    let width = (p.width_of(label, 12, MEDIUM) + 30).clamp(94, (scope.w - 90).max(94));
    let button = r(scope.right() - width, footer, width, 32);
    if s.busy {
        ui::pill_btn(p, s, c, button, Stop, None, label, true);
    } else {
        let ready = s.mm_ready && !s.mm_saving;
        let hot = ready && ui::link(s, button, if quick { QuickDeleteConfirm } else { MsgMgrDelete });
        let color = if !ready { mix_color(c.danger, c.bg, 0.55) } else if hot {
            mix_color(c.danger, 0x000000, 0.14)
        } else { c.danger };
        p.round(button, 7, color);
        p.text(button, label, 12, MEDIUM, 0xffffff, CENTER);
    }
    ui::pill_btn(p, s, c, r(button.x - 80, footer, 72, 32), CloseModal, None, tr("ui.messageEdit.cancel"), false);
}

pub fn render_context_menu(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32) {
    let items = s.context_menu.items.clone();
    if items.is_empty() {
        return;
    }
    let mw = 196;
    let total_h: i32 = items.iter().map(|it| 32 + if it.separator_before { 9 } else { 0 }).sum::<i32>() + 12;
    let mx = s.context_menu.x.clamp(8, (w - mw - 8).max(8));
    let my = s.context_menu.y.clamp(8, (h - total_h - 8).max(8));
    let card = r(mx, my, mw, total_h);
    p.shadow_popover(card, 9, c.dark);
    p.panel(card, 9, c.line, c.bg);
    ui::link(s, card, Noop);
    ui::occlude(s, card, OCCLUDE_ALL);
    let mut y = card.y + 6;
    for it in items {
        if it.separator_before {
            p.fill(r(card.x + 10, y + 4, card.w - 20, 1), c.line_light);
            y += 9;
        }
        let rb = r(card.x + 5, y, card.w - 10, 30);
        let hot = ui::link(s, rb, ContextMenuRun(Box::new(it.action)));
        if hot {
            p.round(rb, 6, c.hover);
        }
        p.text(r(rb.x + 10, rb.y, rb.w - 20, rb.h), &it.label, 12, NORMAL, if it.danger { c.danger } else { c.ink }, LEFT);
        y += 32;
    }
}
