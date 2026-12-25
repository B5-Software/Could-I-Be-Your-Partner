// SPDX-License-Identifier: GPL-3.0-or-later
//! Native dock panels (CAS math, SVG Canvas, Spreadsheet) and utility modals
//! (Tarot 3D/Spread view, Image Lightbox, SubAgent detail, Camera/Screen capture,
//! Onboarding wizard, Pending Session Recovery, Close-to-Tray). Zero WebView2.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui, ui_types::*};
use Action::*;

pub fn render_dock_panel(p: &mut Canvas, s: &mut State, c: Colors, area: R, panel: DockPanel) {
    p.fill(area, c.bg);
    p.fill(r(area.x, area.y, 1, area.h), c.line);
    let title = match panel {
        DockPanel::Cas => tr("v3.ui.e2e67282"),
        DockPanel::Canvas => tr("v3.ui.ac67cb43"),
        DockPanel::Spreadsheet => tr("v3.ui.f96957c3"),
        DockPanel::None => return,
    };
    p.text(r(area.x + 14, area.y + 8, area.w - 100, 26), title, 13, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(area.right() - 62, area.y + 7, 26, 26), DockMinimize, "minus", 13);
    ui::icon_btn(p, s, c, r(area.right() - 34, area.y + 7, 26, 26), DockClose, "x", 13);
    p.fill(r(area.x, area.y + 40, area.w, 1), c.line_light);
    let body = r(area.x + 10, area.y + 48, area.w - 20, area.h - 56);
    match panel {
        DockPanel::Cas => ui::cas::render(p, s, c, body),
        DockPanel::Canvas => render_canvas_panel(p, s, c, body),
        DockPanel::Spreadsheet => render_spreadsheet(p, s, c, body),
        DockPanel::None => {}
    }
}

fn render_canvas_panel(p: &mut Canvas, s: &mut State, c: Colors, b: R) {
    let view = r(b.x, b.y, b.w, (b.h - 42).max(120));
    p.panel(view, 8, c.line, 0xffffff);
    if s.dock.canvas_svg.is_empty() {
        p.text(view, tr("v3.ui.12ab4f6f"), 12, NORMAL, c.muted, CENTER_WRAP);
    } else {
        p.draw_svg_doc("dock-canvas", &s.dock.canvas_svg, view.pad(6));
    }
    let fy = b.bottom() - 32;
    p.text(r(b.x, fy, b.w - 170, 28), &crate::i18n::tf("v3.fmt.5ff4277c", &[("p0", &format!("{}", s.dock.canvas_count))]), 11, NORMAL, c.muted, LEFT);
    ui::pill_btn(p, s, c, r(b.right() - 160, fy, 76, 28), CanvasClear, None, tr("oskey.clear"), false);
    ui::pill_btn(p, s, c, r(b.right() - 78, fy, 78, 28), CanvasExport, Some("file-export"), tr("eda.btn.exportLabel"), true);
}

fn render_spreadsheet(p: &mut Canvas, s: &mut State, c: Colors, b: R) {
    let (sr, sc) = s.dock.ss_selected;
    let addr = format!("{}{}", (b'A' + (sc.min(25) as u8)) as char, sr + 1);
    let bar = r(b.x, b.y, b.w, 28);
    p.panel(r(bar.x, bar.y, 44, 28), 5, c.line, c.raised);
    p.mono_text(r(bar.x, bar.y, 44, 28), &addr, 11, SEMIBOLD, c.ink, CENTER);
    let fx = r(bar.x + 50, bar.y, bar.w - 50, 28);
    let focused = s.inline_target == Some(InlineTarget::SsFormula);
    p.panel(fx, 5, if focused { c.accent } else { c.line }, c.surface);
    ui::link(s, fx, InlineFocus(InlineTarget::SsFormula, s.dock.ss_formula.clone()));
    if focused {
        s.set_inline(fx.pad(5), c.surface);
    } else {
        p.mono_text(fx.pad(6), if s.dock.ss_formula.is_empty() { tr("v3.ui.bcf2c3cc") } else { &s.dock.ss_formula }, 11, NORMAL, c.ink, LEFT);
    }
    let grid = r(b.x, b.y + 36, b.w, (b.h - 76).max(100));
    p.panel(grid, 6, c.line, c.bg);
    let col_w = 72;
    let row_h = 24;
    let hdr_w = 34;
    let cols = ((grid.w - hdr_w) / col_w).max(1) as usize;
    let rows = ((grid.h - row_h) / row_h).max(1) as usize;
    p.with_clip(grid, |p| {
        for ci in 0..cols {
            let cx = grid.x + hdr_w + ci as i32 * col_w;
            let ch = r(cx, grid.y, col_w, row_h);
            p.fill(ch, c.raised);
            p.fill(r(cx + col_w - 1, grid.y, 1, row_h), c.line_light);
            p.mono_text(ch, &((b'A' + ((ci + s.dock.ss_scroll.1).min(25) as u8)) as char).to_string(), 10, SEMIBOLD, c.muted, CENTER);
        }
        for ri in 0..rows {
            let rr = ri + s.dock.ss_scroll.0;
            let ry = grid.y + row_h + ri as i32 * row_h;
            let rh = r(grid.x, ry, hdr_w, row_h);
            p.fill(rh, c.raised);
            p.mono_text(rh, &(rr + 1).to_string(), 10, NORMAL, c.muted, CENTER);
            for ci in 0..cols {
                let cc = ci + s.dock.ss_scroll.1;
                let cell_r = r(grid.x + hdr_w + ci as i32 * col_w, ry, col_w, row_h);
                let active = rr == sr && cc == sc;
                ui::link(s, cell_r, SsSelect(rr, cc));
                p.fill(cell_r, if active { c.tint } else { c.bg });
                p.fill(r(cell_r.right() - 1, cell_r.y, 1, row_h), c.line_light);
                p.fill(r(cell_r.x, cell_r.bottom() - 1, col_w, 1), c.line_light);
                if let Some(val) = s.dock.ss_cells.get(rr).and_then(|row| row.get(cc)) {
                    p.text(cell_r.pad(3), val, 10, NORMAL, c.ink, LEFT);
                }
            }
        }
    });
    let fy = b.bottom() - 32;
    ui::pill_btn(p, s, c, r(b.x, fy, 88, 28), SsImport, Some("file-import"), tr("v3.ui.91b7ed22"), false);
    ui::pill_btn(p, s, c, r(b.x + 96, fy, 88, 28), SsExport, Some("file-export"), tr("v3.ui.b3f8fb04"), true);
}

pub fn render_tarot(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 48).clamp(360, 680);
    let mh = (h - 72).clamp(300, 480);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 14, c.dark);
    p.panel(card, 14, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 20, card.y + 12, mw - 160, 32), tr("v3.ui.4ac81f76"), 16, SEMIBOLD, c.ink, LEFT);
    ui::pill_btn(p, s, c, r(card.right() - 140, card.y + 14, 92, 28), TarotDraw, Some("sparkles"), tr("v3.ui.6dcc8ccf"), true);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 14, 28, 28), CloseModal, "x", 15);
    p.fill(r(card.x + 1, card.y + 52, mw - 2, 1), c.line_light);
    if s.chat_ext.tarot_cards.is_empty() {
        p.text(r(card.x + 24, card.y + 120, mw - 48, 30), if s.tarot.is_empty() { tr("v3.ui.468b6ee8") } else { &s.tarot }, 14, NORMAL, c.muted, CENTER);
        return;
    }
    let cards = s.chat_ext.tarot_cards.clone();
    let n = cards.len().min(3) as i32;
    let cw = ((mw - 48 - (n - 1) * 14) / n).min(260);
    let ox = card.x + (mw - (cw * n + (n - 1) * 14)) / 2;
    for (i, t) in cards.iter().take(3).enumerate() {
        let cb = r(ox + i as i32 * (cw + 14), card.y + 72, cw, mh - 96);
        let hot = ui::link(s, cb, TarotFlip(i));
        p.panel(cb, 12, if t.flipped { c.accent } else { c.line }, if hot { c.raised } else { c.surface });
        if t.flipped {
            p.icon("sparkles", r(cb.x + (cw - 24) / 2, cb.y + 18, 24, 24), c.accent);
            p.text(r(cb.x + 12, cb.y + 50, cw - 24, 26), &t.name, 15, BOLD, c.ink, CENTER);
            p.text(r(cb.x + 12, cb.y + 78, cw - 24, 20), &t.orientation, 11, MEDIUM, c.accent, CENTER);
            p.text(r(cb.x + 14, cb.y + 108, cw - 28, 38), &t.keywords, 11, NORMAL, c.sub, CENTER_WRAP);
            p.text(r(cb.x + 14, cb.y + 154, cw - 28, cb.h - 170), &t.meaning, 12, NORMAL, c.ink, WRAP);
        } else {
            p.icon("diamond", r(cb.x + (cw - 32) / 2, cb.y + cb.h / 2 - 28, 32, 32), c.accent);
            p.text(r(cb.x + 12, cb.y + cb.h / 2 + 12, cw - 24, 24), tr("v3.ui.9de46c95"), 12, MEDIUM, c.sub, CENTER);
        }
    }
}

pub fn render_image_preview(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 48).clamp(380, 980);
    let mh = (h - 60).clamp(300, 720);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 18, card.y + 10, mw - 310, 30), &s.media.title, 14, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 11, 28, 28), CloseModal, "x", 15);
    ui::pill_btn(p, s, c, r(card.right() - 122, card.y + 11, 74, 28), ImageAction("save"), Some("download"), tr("ui.modal.save"), false);
    ui::pill_btn(p, s, c, r(card.right() - 196, card.y + 11, 68, 28), ImageAction("zoom-reset"), Some("zoom-reset"), tr("v3.ui.a4fe5926"), false);
    ui::icon_btn(p, s, c, r(card.right() - 228, card.y + 11, 28, 28), ImageAction("zoom-in"), "zoom-in", 14);
    ui::icon_btn(p, s, c, r(card.right() - 258, card.y + 11, 28, 28), ImageAction("zoom-out"), "zoom-out", 14);
    let vp = r(card.x + 12, card.y + 48, mw - 24, mh - 82);
    s.media.viewport = vp;
    p.fill(vp, if c.dark { 0x0b0e14 } else { 0xf1f5f9 });
    if let Some(preview) = &s.media.preview {
        let image = &preview.bitmap;
        p.draw_bitmap(image, vp, 6, s.media.zoom, (s.media.pan_x, s.media.pan_y));
        let details = format!("{} × {} px    ·    {:.1} KiB    ·    {:.0}%    ·    {}", image.width(), image.height(),
            preview.original.len() as f32 / 1024., s.media.zoom * 100., tr("v3.ui.45f35488"));
        p.text(r(vp.x, vp.bottom() + 5, vp.w, 22), &details, 12, NORMAL, c.sub, CENTER);
    } else if s.media.loading {
        p.text(vp, tr("v3.ui.1d08846f"), 12, NORMAL, c.muted, CENTER);
    } else {
        p.text(vp, tr("v3.ui.1f9efa83"), 12, NORMAL, c.muted, CENTER);
    }
}

pub fn render_sub_agent(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 48).clamp(380, 740);
    let mh = (h - 72).clamp(300, 580);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 20, card.y + 12, mw - 80, 28), &s.chat_ext.sub_agent_title, 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);
    p.text(r(card.x + 20, card.y + 44, mw - 40, 20), &format!("{} · {}", s.chat_ext.sub_agent_status, s.chat_ext.sub_agent_stats), 11, NORMAL, c.muted, LEFT);
    let log_r = r(card.x + 18, card.y + 72, mw - 36, mh - 90);
    p.panel(log_r, 8, c.line_light, c.surface);
    let total = measure_markdown(p, &s.chat_ext.sub_agent_log, log_r.w - 20) + 20;
    s.modal_scroll = s.modal_scroll.clamp(0, (total - log_r.h).max(0));
    p.with_clip(log_r.pad(8), |p| {
        draw_markdown(p, log_r.x + 10, log_r.y + 10 - s.modal_scroll, log_r.w - 20, &s.chat_ext.sub_agent_log, c);
    });
}

pub fn render_camera(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 32).clamp(380, 620);
    let mh = (h - 48).clamp(390, 520);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);

    p.icon("camera", r(card.x + 20, card.y + 16, 16, 16), c.ink);
    p.text(r(card.x + 44, card.y + 11, mw - 92, 24), tr("ui.camera.title"), 15, SEMIBOLD, c.ink, LEFT);
    p.text(r(card.x + 20, card.y + 38, mw - 72, 18), tr("ui.camera.subtitle"), 11, NORMAL, c.muted, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);

    let vf_h = (mh - 186).max(160);
    let vf = r(card.x + 20, card.y + 66, mw - 40, vf_h);
    p.round(vf, 10, 0x0d0f14);
    let preview = s.camera.captured.as_ref().or(s.camera.frame.as_ref());
    if let Some(frame) = preview {
        p.draw_bgra_fit(vf.pad(2), frame.width, frame.height, &frame.bgra);
        let res = format!("{} × {}", frame.width, frame.height);
        let rw = p.width_of_face(&res, 10, NORMAL, true) + 14;
        let rb = r(vf.right() - rw - 10, vf.y + 10, rw, 20);
        p.round(rb, 5, 0x16181e);
        p.mono_text(rb, &res, 10, NORMAL, 0xeceef2, CENTER);
    } else {
        let msg = if s.camera.status.is_empty() {
            tr("ui.camera.starting")
        } else {
            &s.camera.status
        };
        p.icon("camera", r(vf.x + vf.w / 2 - 14, vf.y + vf.h / 2 - 30, 28, 28), 0x6b7280);
        p.text(r(vf.x + 24, vf.y + vf.h / 2 + 8, vf.w - 48, 36), msg, 12, NORMAL, 0xc9ced8, CENTER_WRAP);
    }
    if s.camera.captured.is_none() {
        let g = 18;
        let t = 2;
        let gc = 0x9ca3af;
        let ix = vf.x + 16;
        let iy = vf.y + 16;
        let ir = vf.right() - 16;
        let ib = vf.bottom() - 16;
        p.fill(r(ix, iy, g, t), gc);
        p.fill(r(ix, iy, t, g), gc);
        p.fill(r(ir - g, iy, g, t), gc);
        p.fill(r(ir - t, iy, t, g), gc);
        p.fill(r(ix, ib - t, g, t), gc);
        p.fill(r(ix, ib - g, t, g), gc);
        p.fill(r(ir - g, ib - t, g, t), gc);
        p.fill(r(ir - t, ib - g, t, g), gc);
    }

    let dev_y = vf.bottom() + 10;
    p.icon("camera", r(card.x + 22, dev_y + 9, 14, 14), c.muted);
    p.text(r(card.x + 42, dev_y, 52, 32), tr("ui.camera.device"), 12, NORMAL, c.sub, LEFT);
    let can_switch = s.camera.devices.len() > 1 && s.camera.captured.is_none();
    let sel_r = r(card.x + 96, dev_y + 2, (mw - 156).max(120), 28);
    let dev_label = s
        .camera
        .devices
        .get(s.camera.device_index)
        .map(String::as_str)
        .unwrap_or_else(|| tr("v3.ui.a851df0e"))
        .to_owned();
    let hot_sel = can_switch && ui::link(s, sel_r, CameraCapture("switch"));
    p.panel(sel_r, 6, if hot_sel { c.line } else { c.line_light }, c.surface);
    p.text(r(sel_r.x + 10, sel_r.y, sel_r.w - 20, sel_r.h), &dev_label, 11, NORMAL, c.ink, LEFT);
    let sw_r = r(card.right() - 48, dev_y + 2, 28, 28);
    if can_switch {
        ui::icon_btn(p, s, c, sw_r, CameraCapture("switch"), "rotate", 14);
    } else {
        p.icon("rotate", sw_r.center(14), mix_color(c.muted, c.bg, 0.5));
    }

    let foot_y = card.bottom() - 48;
    p.fill(r(card.x + 20, foot_y - 12, mw - 40, 1), c.line_light);

    let mut rx = card.right() - 20;
    let has_captured = s.camera.captured.is_some();
    let has_live = s.camera.frame.is_some();
    if has_captured {
        let uw = (p.width_of(tr("ui.camera.use"), 11, MEDIUM) + 28).clamp(84, 128);
        rx -= uw;
        ui::pill_btn(p, s, c, r(rx, foot_y, uw, 30), CameraCapture("use"), None, tr("ui.camera.use"), true);
        rx -= 8;
        let rw = (p.width_of(tr("ui.camera.retake"), 11, NORMAL) + 24).clamp(62, 96);
        rx -= rw;
        ui::pill_btn(p, s, c, r(rx, foot_y, rw, 30), CameraCapture("retake"), None, tr("ui.camera.retake"), false);
        rx -= 8;
    } else if has_live {
        let cw = (p.width_of(tr("ui.camera.title"), 11, MEDIUM) + 42).clamp(82, 120);
        rx -= cw;
        ui::pill_btn(p, s, c, r(rx, foot_y, cw, 30), CameraCapture("snap"), Some("camera"), tr("ui.camera.title"), true);
        rx -= 8;
    } else {
        let rw = (p.width_of(tr("ui.camera.retry"), 11, NORMAL) + 24).clamp(62, 96);
        rx -= rw;
        ui::pill_btn(p, s, c, r(rx, foot_y, rw, 30), CameraCapture("retake"), None, tr("ui.camera.retry"), false);
        rx -= 8;
    }
    let cancel_w = (p.width_of(tr("ui.tui.cancel"), 11, NORMAL) + 22).clamp(58, 92);
    rx -= cancel_w;
    ui::pill_btn(p, s, c, r(rx, foot_y, cancel_w, 30), CloseModal, None, tr("ui.tui.cancel"), false);

    let mut lx = card.x + 20;
    let limit = rx - 10;
    for (kind, icon, label) in [
        ("screen", "scan", tr("v3.ui.514f0e57")),
        ("clipboard", "clipboard", tr("v3.ui.dcf7642a")),
        ("file", "photo-plus", tr("v3.ui.18104edf")),
    ] {
        let bw = (p.width_of(label, 11, NORMAL) + 36).clamp(72, 108);
        if lx + bw > limit {
            let compact = 30;
            if lx + compact <= limit {
                ui::icon_btn(p, s, c, r(lx, foot_y, compact, 30), CameraCapture(kind), icon, 14);
                lx += compact + 6;
            }
            continue;
        }
        ui::pill_btn(p, s, c, r(lx, foot_y, bw, 30), CameraCapture(kind), Some(icon), label, false);
        lx += bw + 6;
    }
}

pub fn render_onboarding(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = 540.min(w - 32);
    let mh = 420;
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 14, c.dark);
    p.panel(card, 14, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 24, card.y + 18, mw - 120, 28), tr("v3.ui.94838a01"), 17, BOLD, c.ink, LEFT);
    p.text(r(card.x + 24, card.y + 48, mw - 48, 20), &crate::i18n::tf("v3.fmt.66d800bb", &[("p0", &format!("{}", s.onboarding.step + 1))]), 12, NORMAL, c.muted, LEFT);
    let by = card.y + 84;
    match s.onboarding.step {
        0 => {
            p.text(r(card.x + 24, by, mw - 48, 20), tr("v3.ui.80619f15"), 12, MEDIUM, c.sub, LEFT);
            let b = r(card.x + 24, by + 26, mw - 48, 34);
            p.panel(b, 7, c.line, c.surface);
            ui::link(s, b, OnboardingField("ai_name"));
            p.text(b.pad(8), if s.onboarding.ai_name.is_empty() { "Partner" } else { &s.onboarding.ai_name }, 12, NORMAL, c.ink, LEFT);
            p.text(r(card.x + 24, by + 74, mw - 48, 20), tr("v3.ui.9d65809d"), 12, MEDIUM, c.sub, LEFT);
            let b2 = r(card.x + 24, by + 100, mw - 48, 34);
            p.panel(b2, 7, c.line, c.surface);
            ui::link(s, b2, OnboardingField("ai_personality"));
            p.text(b2.pad(8), if s.onboarding.ai_personality.is_empty() { tr("v3.ui.29811810") } else { &s.onboarding.ai_personality }, 12, NORMAL, c.ink, LEFT);
        }
        1 => {
            p.text(r(card.x + 24, by, mw - 48, 20), tr("v3.ui.98ebe7a0"), 12, MEDIUM, c.sub, LEFT);
            let b = r(card.x + 24, by + 26, mw - 48, 34);
            p.panel(b, 7, c.line, c.surface);
            ui::link(s, b, OnboardingField("user_name"));
            p.text(b.pad(8), if s.onboarding.user_name.is_empty() { tr("v3.ui.b12f22c0") } else { &s.onboarding.user_name }, 12, NORMAL, c.ink, LEFT);
        }
        _ => {
            p.text(r(card.x + 24, by, mw - 48, 20), tr("v3.ui.0af77a2e"), 12, MEDIUM, c.sub, LEFT);
            let provs = ["openai-compat", "anthropic-compat", "opencode-zen"];
            let pw = (mw - 60) / 3;
            for (i, pr) in provs.into_iter().enumerate() {
                ui::pill_btn(p, s, c, r(card.x + 24 + i as i32 * (pw + 6), by + 24, pw, 28), OnboardingProvider(pr.into()), None, pr, s.onboarding.provider == pr);
            }
            p.text(r(card.x + 24, by + 68, mw - 48, 20), tr("v3.ui.acd8a504"), 12, MEDIUM, c.sub, LEFT);
            let b1 = r(card.x + 24, by + 92, mw - 48, 32);
            p.panel(b1, 6, c.line, c.surface);
            ui::link(s, b1, OnboardingField("api_url"));
            p.text(b1.pad(8), &s.onboarding.api_url, 12, NORMAL, c.ink, LEFT);
            p.text(r(card.x + 24, by + 136, mw - 48, 20), tr("v3.ui.5df1d83e"), 12, MEDIUM, c.sub, LEFT);
            let b2 = r(card.x + 24, by + 160, mw - 48, 32);
            p.panel(b2, 6, c.line, c.surface);
            ui::link(s, b2, OnboardingField("api_key"));
            p.text(b2.pad(8), if s.onboarding.api_key.is_empty() { tr("v3.ui.efc016d1") } else { "••••••" }, 12, NORMAL, c.ink, LEFT);
            p.text(r(card.x + 24, by + 204, mw - 48, 20), tr("v3.ui.2b7c96b2"), 12, MEDIUM, c.sub, LEFT);
            let b3 = r(card.x + 24, by + 228, mw - 48, 32);
            p.panel(b3, 6, c.line, c.surface);
            ui::link(s, b3, OnboardingField("model"));
            p.text(b3.pad(8), &s.onboarding.model, 12, NORMAL, c.ink, LEFT);
        }
    }
    if !s.onboarding.status.is_empty() {
        p.text(r(card.x + 24, card.bottom() - 82, mw - 48, 20), &s.onboarding.status, 11, NORMAL, c.sub, LEFT);
    }
    let fy = card.bottom() - 52;
    p.fill(r(card.x + 1, fy, mw - 2, 1), c.line_light);
    ui::pill_btn(p, s, c, r(card.x + 24, fy + 10, 72, 32), OnboardingAction("skip"), None, tr("v3.ui.31a98593"), false);
    if s.onboarding.step > 0 {
        ui::pill_btn(p, s, c, r(card.right() - 196, fy + 10, 76, 32), OnboardingAction("prev"), None, tr("ui.onboarding.previous"), false);
    }
    if s.onboarding.step < 2 {
        ui::pill_btn(p, s, c, r(card.right() - 110, fy + 10, 86, 32), OnboardingAction("next"), None, tr("ui.onboarding.next"), true);
    } else {
        ui::pill_btn(p, s, c, r(card.right() - 110, fy + 10, 86, 32), OnboardingAction("finish"), None, tr("ui.tools.completed"), true);
    }
}

pub fn render_pending_recovery(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = 480.min(w - 32);
    let mh = 300;
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 20, card.y + 14, mw - 40, 28), tr("v3.ui.40d6647d"), 16, SEMIBOLD, c.ink, LEFT);
    p.text(r(card.x + 20, card.y + 46, mw - 40, 20), tr("v3.ui.63e21ed3"), 12, NORMAL, c.sub, LEFT);
    let list = r(card.x + 20, card.y + 74, mw - 40, 152);
    p.panel(list, 8, c.line_light, c.surface);
    for (i, item) in s.pending_recovery.iter().take(4).enumerate() {
        p.text(r(list.x + 12, list.y + 8 + i as i32 * 34, list.w - 24, 24), &format!("[{}] {}", item.mode, item.title), 12, NORMAL, c.ink, LEFT);
    }
    let fy = card.bottom() - 52;
    ui::pill_btn(p, s, c, r(card.right() - 190, fy + 10, 76, 32), PendingRecoveryAction("clear"), None, tr("eda.restore.ignore"), false);
    ui::pill_btn(p, s, c, r(card.right() - 106, fy + 10, 86, 32), PendingRecoveryAction("resume"), None, tr("v3.ui.56c7ab71"), true);
}

pub fn render_close_to_tray(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = 420.min(w - 32);
    let mh = 190;
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 20, card.y + 16, mw - 40, 28), tr("ui.vmFiles.closeWindow"), 16, SEMIBOLD, c.ink, LEFT);
    p.text(r(card.x + 20, card.y + 52, mw - 40, 42), tr("v3.ui.c8a9b19f"), 12, NORMAL, c.sub, WRAP);
    let bw = (mw - 60) / 4;
    for (i, (act, lbl, prim)) in [("cancel", tr("ui.tui.cancel"), false), ("never", tr("v3.ui.0dd68a51"), false), ("once", tr("v3.ui.be23078e"), false), ("always", tr("v3.ui.cf4eef56"), true)].into_iter().enumerate() {
        ui::pill_btn(p, s, c, r(card.x + 18 + i as i32 * (bw + 8), card.bottom() - 50, bw, 32), TrayCloseDecision(act), None, lbl, prim);
    }
}

pub fn render_quick_open(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = 520.min(w - 32);
    let mh = 360;
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.accent, c.bg);
    ui::link(s, card, Noop);
    let sb = r(card.x + 12, card.y + 12, mw - 24, 34);
    p.panel(sb, 7, c.line, c.surface);
    p.icon("search", r(sb.x + 10, sb.y + 10, 14, 14), c.muted);
    let focused = s.inline_target == Some(InlineTarget::QuickOpenQuery);
    ui::link(s, sb, InlineFocus(InlineTarget::QuickOpenQuery, s.code_ext.quick_query.clone()));
    if focused {
        s.set_inline(r(sb.x + 30, sb.y + 8, sb.w - 40, 18), c.surface);
    } else {
        p.text(r(sb.x + 30, sb.y, sb.w - 40, sb.h), if s.code_ext.quick_query.is_empty() { tr("v3.ui.591286be") } else { &s.code_ext.quick_query }, 12, NORMAL, c.muted, LEFT);
    }
    let list = r(card.x + 12, card.y + 54, mw - 24, mh - 66);
    if s.code_ext.quick_results.is_empty() {
        p.text(list, tr("v3.ui.34a2318c"), 12, NORMAL, c.muted, CENTER);
    } else {
        let items = s.code_ext.quick_results.clone();
        for (i, path) in items.iter().take(10).enumerate() {
            let rb = r(list.x, list.y + i as i32 * 29, list.w, 27);
            let hot = ui::link(s, rb, CodeOpenPath(path.clone()));
            if hot { p.round(rb, 5, c.hover); }
            p.mono_text(rb.pad(6), path, 11, NORMAL, c.ink, LEFT);
        }
    }
}
