// SPDX-License-Identifier: GPL-3.0-or-later
//! Universal native scrollable form modal (`Modal::Form`) supporting text, password,
//! number, multiline/JSON, select pills, boolean switches, file/dir pickers, QR codes,
//! readonly copyable secrets, and info blocks. Zero WebView2.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

pub fn render(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 48).clamp(320, 680);
    let mh = (h - 72).clamp(280, 620);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);

    let title = s.form.title.clone();
    let subtitle = s.form.subtitle.clone();
    p.text(r(card.x + 20, card.y + 12, card.w - 64, 28), &title, 16, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);
    let mut header_end = card.y + 46;
    if !subtitle.is_empty() {
        p.text(r(card.x + 20, card.y + 40, card.w - 40, 22), &subtitle, 11, NORMAL, c.muted, LEFT);
        header_end = card.y + 66;
    }
    p.fill(r(card.x + 1, header_end, card.w - 2, 1), c.line_light);

    let foot_h = 56;
    let body = r(card.x + 18, header_end + 10, card.w - 36, (card.bottom() - foot_h - header_end - 18).max(60));
    let fields = s.form.fields.clone();
    let mut total_h = 0i32;
    let start = s.hits.len();
    let mut y = body.y - s.form.scroll;
    let mut shown_inline = false;

    p.with_clip(body, |p| {
        for (idx, f) in fields.iter().enumerate() {
            let fh = field_height(p, f, body.w);
            if y + fh > body.y && y < body.bottom() {
                draw_field(p, s, c, r(body.x, y, body.w, fh), idx, f, &mut shown_inline);
            }
            y += fh + 10;
            total_h += fh + 10;
        }
    });
    ui::clip_hits(s, start, body);
    let max_scroll = (total_h - body.h + 8).max(0);
    s.form.scroll = s.form.scroll.clamp(0, max_scroll);
    if !shown_inline && matches!(s.inline_target, Some(InlineTarget::FormField(_))) {
        s.inline_rect = R::default();
    } else if shown_inline {
        let top = s.inline_rect.y.max(body.y);
        let bottom = s.inline_rect.bottom().min(body.bottom());
        s.inline_rect.y = top;
        s.inline_rect.h = (bottom - top).max(0);
        if s.inline_rect.h < 14 { s.inline_rect = R::default(); }
    }

    // Scrollbar
    if max_scroll > 0 {
        let track = r(body.right() + 3, body.y, 5, body.h);
        let thumb_h = (body.h * body.h / (body.h + max_scroll).max(1)).max(24);
        let ty = track.y + (body.h - thumb_h) * s.form.scroll / max_scroll;
        p.round(track, 2, c.raised);
        p.round(r(track.x, ty, track.w, thumb_h), 2, c.line);
    }

    // Footer
    let fy = card.bottom() - foot_h;
    p.fill(r(card.x + 1, fy, card.w - 2, 1), c.line_light);
    let msg = if !s.form.error.is_empty() {
        (s.form.error.clone(), c.danger)
    } else if s.form.busy {
        (tr("v3.ui.ce9fd54c").to_owned(), c.accent)
    } else {
        (s.form.status.clone(), c.muted)
    };
    let mut rx = card.right() - 18;
    let submit_lbl = if s.form.submit_label.is_empty() { tr("v3.ui.f526c899").to_owned() } else { s.form.submit_label.clone() };
    let sw = (p.width_of(&submit_lbl, 12, MEDIUM) + 28).clamp(76, 160);
    rx -= sw;
    if !s.form.busy {
        let sb = r(rx, fy + 12, sw, 32);
        if s.form.danger {
            let hot = ui::link(s, sb, FormSubmit);
            p.round(sb, 7, if hot { mix_color(c.danger, 0x000000, 0.14) } else { c.danger });
            p.text(sb, &submit_lbl, 12, MEDIUM, 0xffffff, CENTER);
        } else {
            ui::pill_btn(p, s, c, sb, FormSubmit, None, &submit_lbl, true);
        }
    }
    rx -= 80;
    ui::pill_btn(p, s, c, r(rx, fy + 12, 72, 32), CloseModal, None, tr("ui.tui.cancel"), false);
    if !s.form.secondary_label.is_empty() && !s.form.secondary_action.is_empty() {
        let sec_w = (p.width_of(&s.form.secondary_label, 12, MEDIUM) + 24).clamp(72, 160);
        rx -= sec_w + 8;
        let sec_act = s.form.secondary_action.clone();
        let sec_lbl = s.form.secondary_label.clone();
        ui::pill_btn(p, s, c, r(rx, fy + 12, sec_w, 32), FormSecondary(sec_act), None, &sec_lbl, false);
    }
    let msg_w = (rx - card.x - 28).max(40);
    if !msg.0.is_empty() {
        p.text(r(card.x + 18, fy + 8, msg_w, 40), &msg.0, 11, NORMAL, msg.1, LEFT);
    }
}

fn field_height(p: &mut Canvas, f: &crate::ui_types::FormField, w: i32) -> i32 {
    let help_h = if f.help.is_empty() { 0 } else { 20 };
    match f.kind.as_str() {
        "bool" => 42 + help_h,
        "info" => {
            let h = p.text(r(0, 0, (w - 24).max(40), 10000), &f.value, 12, NORMAL, 0, windows_sys::Win32::Graphics::Gdi::DT_CALCRECT | WRAP);
            h.max(22) + 18
        }
        "qr" => 196 + help_h,
        "textarea" | "json" => 116 + help_h,
        "select" => {
            let mut ox = 0;
            let mut oy = 0;
            for opt in &f.options {
                let ow = (p.width_of(&opt.label, 11, NORMAL) + 20).clamp(50, w.max(60));
                if ox > 0 && ox + ow > w {
                    ox = 0;
                    oy += 32;
                }
                ox += ow + 6;
            }
            60 + oy + help_h
        }
        _ => 60 + help_h,
    }
}

fn draw_field(
    p: &mut Canvas,
    s: &mut State,
    c: Colors,
    b: R,
    idx: usize,
    f: &crate::ui_types::FormField,
    shown_inline: &mut bool,
) {
    match f.kind.as_str() {
        "info" => {
            p.panel(b, 7, c.line_light, c.surface);
            p.text(b.pad(10), &f.value, 12, NORMAL, c.sub, WRAP);
            return;
        }
        "bool" => {
            let on = f.value == "true" || f.value == "1";
            p.text(r(b.x, b.y + 4, b.w - 52, 24), &f.label, 12, MEDIUM, c.ink, LEFT);
            let sw = r(b.right() - 42, b.y + 6, 40, 22);
            ui::link(s, r(b.x, b.y, b.w, 32), FormToggle(idx));
            ui::toggle_switch(p, s, c, sw, crate::anim::anim_key_str_i("form_sw", &f.name, idx as i64), on);
            if !f.help.is_empty() {
                p.text(r(b.x, b.y + 34, b.w, 18), &f.help, 10, NORMAL, c.muted, LEFT);
            }
            return;
        }
        _ => {}
    }
    let lbl = if f.required { format!("{} *", f.label) } else { f.label.clone() };
    p.text(r(b.x, b.y, b.w, 20), &lbl, 12, MEDIUM, c.sub, LEFT);
    let ctrl_y = b.y + 24;
    match f.kind.as_str() {
        "qr" => {
            p.qr_matrix(r(b.x, ctrl_y, 136, 136), &f.qr_rows, c);
            let side = r(b.x + 150, ctrl_y + 12, (b.w - 150).max(80), 112);
            p.text(r(side.x, side.y, side.w, 20), tr("v3.ui.22541ecf"), 11, NORMAL, c.sub, LEFT);
            let sec = r(side.x, side.y + 26, side.w, 32);
            p.panel(sec, 6, c.line, c.surface);
            p.mono_text(sec.pad(8), &f.value, 11, NORMAL, c.ink, LEFT);
            if !f.value.is_empty() {
                ui::pill_btn(p, s, c, r(side.x, side.y + 68, 96, 28), FormCopy(idx), Some("copy"), tr("v3.ui.c00294f6"), false);
            }
        }
        "select" => {
            let mut ox = 0;
            let mut oy = 0;
            for opt in &f.options {
                let ow = (p.width_of(&opt.label, 11, NORMAL) + 20).clamp(50, b.w.max(60));
                if ox > 0 && ox + ow > b.w {
                    ox = 0;
                    oy += 32;
                }
                ui::pill_btn(
                    p,
                    s,
                    c,
                    r(b.x + ox, ctrl_y + oy, ow, 27),
                    FormSelect(idx, opt.value.clone()),
                    None,
                    &opt.label,
                    f.value == opt.value,
                );
                ox += ow + 6;
            }
        }
        "readonly" => {
            let box_r = r(b.x, ctrl_y, (b.w - 86).max(60), 32);
            p.panel(box_r, 6, c.line_light, c.surface);
            p.mono_text(box_r.pad(8), &f.value, 11, NORMAL, c.ink, LEFT);
            ui::pill_btn(p, s, c, r(box_r.right() + 6, ctrl_y, 80, 32), FormCopy(idx), Some("copy"), tr("v3.ui.4edd1d00"), false);
        }
        "file" | "dir" => {
            let box_r = r(b.x, ctrl_y, (b.w - 94).max(60), 32);
            let target = InlineTarget::FormField(idx);
            let focused = s.inline_target == Some(target.clone());
            p.panel(box_r, 6, if focused { c.accent } else { c.line }, c.surface);
            ui::link(s, box_r, InlineFocus(target, f.value.clone()));
            if focused {
                s.set_inline(r(box_r.x + 8, box_r.y + 7, box_r.w - 16, 18), c.surface);
                *shown_inline = true;
            } else {
                let shown = if f.value.is_empty() { &f.placeholder } else { &f.value };
                p.text(box_r.pad(8), shown, 12, NORMAL, if f.value.is_empty() { c.muted } else { c.ink }, LEFT);
            }
            let dir = f.kind == "dir";
            ui::pill_btn(p, s, c, r(box_r.right() + 6, ctrl_y, 88, 32), FormBrowse(idx, dir), Some(if dir { "folder-open" } else { "file-text" }), if dir { tr("v3.ui.d7776cca") } else { tr("v3.ui.5153c2d3") }, false);
        }
        "textarea" | "json" => {
            let box_r = r(b.x, ctrl_y, b.w, 84);
            let target = InlineTarget::FormField(idx);
            let focused = s.inline_target == Some(target.clone());
            p.panel(box_r, 6, if focused { c.accent } else { c.line }, c.surface);
            ui::link(s, box_r, InlineFocus(target, f.value.clone()));
            if focused {
                s.set_inline(box_r.pad(7), c.surface);
                *shown_inline = true;
            } else if f.value.is_empty() {
                p.text(box_r.pad(8), &f.placeholder, 11, NORMAL, c.muted, WRAP);
            } else if f.kind == "json" {
                p.mono_text(box_r.pad(8), &f.value, 11, NORMAL, c.ink, WRAP);
            } else {
                p.text(box_r.pad(8), &f.value, 11, NORMAL, c.ink, WRAP);
            }
        }
        _ => {
            let box_r = r(b.x, ctrl_y, b.w, 32);
            let target = InlineTarget::FormField(idx);
            let focused = s.inline_target == Some(target.clone());
            p.panel(box_r, 6, if focused { c.accent } else { c.line }, c.surface);
            ui::link(s, box_r, InlineFocus(target, f.value.clone()));
            if focused {
                s.set_inline(r(box_r.x + 8, box_r.y + 7, box_r.w - 16, 18), c.surface);
                *shown_inline = true;
            } else {
                let shown = if f.value.is_empty() {
                    f.placeholder.as_str()
                } else if f.secret || f.kind == "password" {
                    "••••••"
                } else {
                    f.value.as_str()
                };
                p.text(box_r.pad(8), shown, 12, NORMAL, if f.value.is_empty() { c.muted } else { c.ink }, LEFT);
            }
        }
    }
    if !f.help.is_empty() {
        p.text(r(b.x, b.bottom() - 18, b.w, 16), &f.help, 10, NORMAL, c.muted, LEFT);
    }
}
