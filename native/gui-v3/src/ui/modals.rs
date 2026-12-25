// SPDX-License-Identifier: GPL-3.0-or-later
//! Exact V2 centered modals: Terminal (real-time xterm-256color), Downloads, Add Download,
//! Message Manager, Remote Connect, and Command Palette.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

fn format_bytes(bytes: u64) -> String {
    if bytes == 0 {
        return "0 B".into();
    }
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut val = bytes as f64;
    let mut idx = 0usize;
    while val >= 1024.0 && idx < UNITS.len() - 1 {
        val /= 1024.0;
        idx += 1;
    }
    if idx > 1 {
        format!("{val:.1} {}", UNITS[idx])
    } else {
        format!("{val:.0} {}", UNITS[idx])
    }
}

fn dl_status_label(st: &str) -> &str {
    match st {
        "active" => tr("v3.ui.327d59b5"),
        "waiting" => tr("v3.ui.25d23b92"),
        "paused" => tr("panel.walletStatus.paused"),
        "complete" => tr("panel.quantEvent.qeComplete"),
        "error" => tr("ui.error"),
        "removed" => tr("panel.quantEvent.qeCancelled"),
        "complete_meta" => tr("v3.ui.964b3e22"),
        other => other,
    }
}

fn dl_status_color(st: &str, c: Colors) -> Ink {
    match st {
        "active" => c.accent,
        "waiting" => 0xf59e0b,
        "paused" => 0x6b7280,
        "complete" => 0x10b981,
        "error" => 0xef4444,
        "removed" => 0x9ca3af,
        _ => c.muted,
    }
}

fn modal_card_bounds(which: Modal, w: i32, h: i32, lift: i32, s: &State) -> R {
    let (mw, mh) = match which {
        Modal::QuantSub => ((w - 40).clamp(400, 920), (h - 56).clamp(320, 680)),
        Modal::Attachments | Modal::Windows => ((w - 48).clamp(280, 620), (h - 76).clamp(250, 520)),
        Modal::Terminal => ((w * 92 / 100).clamp(480, 1000), (h * 80 / 100).clamp(320, 640)),
        Modal::Downloads => ((w * 92 / 100).clamp(400, 720), (h * 80 / 100).clamp(360, 520)),
        Modal::AddDownload => (520.min(w - 32), 320),
        Modal::MessageManager => ((w * 92 / 100).clamp(460, 760), (h * 84 / 100).clamp(420, 640)),
        Modal::Remote => (400.min(w - 32), 348),
        Modal::Palette => (560.min(w - 32), 440.min(h - 80)),
        Modal::TaskManager => ((w * 94 / 100).min(740), (h * 86 / 100)),
        Modal::ResourceMonitor => ((w * 94 / 100).min(860), (h * 86 / 100).min(580)),
        Modal::SettingsAssistant => ((w - 44).clamp(300, 670), (h - 76).clamp(280, 650)),
        Modal::ToolsGroup => ((w - 48).min(780), (h - 64).min(620)),
        Modal::RecordEditor => ((w - 48).clamp(300, 680), (h - 80).clamp(280, 540)),
        Modal::Form => ((w - 48).clamp(320, 680), (h - 72).clamp(280, 620)),
        Modal::Interaction => ((w - 48).clamp(340, 620), (h - 72).clamp(260, 560)),
        Modal::QuickDelete => (440.min(w - 32), 250),
        Modal::Tarot => ((w - 48).clamp(360, 680), (h - 72).clamp(300, 480)),
        Modal::ImagePreview => ((w - 48).clamp(380, 980), (h - 60).clamp(300, 720)),
        Modal::SubAgent => ((w - 48).clamp(380, 740), (h - 72).clamp(300, 580)),
        Modal::Camera => ((w - 32).clamp(380, 620), (h - 48).clamp(390, 520)),
        Modal::Onboarding => (540.min(w - 32), 420),
        Modal::PendingRecovery => (480.min(w - 32), 300),
        Modal::CloseToTray => (420.min(w - 32), 190),
        Modal::QuickOpen => (520.min(w - 32), 360),
        Modal::ContextMenu => {
            let mw = 196;
            let total_h: i32 = s.context_menu.items.iter().map(|it| 32 + if it.separator_before { 9 } else { 0 }).sum::<i32>() + 12;
            let mx = s.context_menu.x.clamp(8, (w - mw - 8).max(8));
            let my = s.context_menu.y.clamp(8, (h - total_h - 8).max(8));
            return r(mx, my, mw, total_h).pad(-36);
        }
        Modal::AvatarStudio | Modal::None => return r(0, 0, w, h),
    };
    r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh).pad(-28)
}

pub fn render_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, which: Modal, t: f32) {
    let t = t.clamp(0.0, 1.0);
    if which == Modal::None || t <= 0.01 {
        s.term_viewport = R::default();
        return;
    }
    let closing = s.modal == Modal::None;
    let hit_start = s.hits.len();
    let saved_search = s.search;
    let saved_inline = s.inline_rect;
    let saved_record = s.record.rect;
    let saved_bgs = s.edit_bgs;
    if which == Modal::ContextMenu {
        if !closing {
            ui::link(s, r(0, 0, w, h), CloseModal);
        }
        let area = modal_card_bounds(which, w, h, 0, s);
        p.with_opacity(area, t, |p| {
            ui::interaction::render_context_menu(p, s, c, w, h);
        });
        if closing {
            s.hits.truncate(hit_start);
        }
        return;
    }
    // Backdrop (palette uses V2 rgba(9,11,16,0.45); others use rgba(0,0,0,0.40))
    let (bk_col, bk_max) = if which == Modal::Palette {
        (0x090b10u32, 115.0f32)
    } else if which == Modal::AvatarStudio {
        (0x101828u32, 102.0f32)
    } else if matches!(which, Modal::TaskManager | Modal::ResourceMonitor) {
        (0x0c1017u32, 112.0f32)
    } else {
        (0x000000u32, 102.0f32)
    };
    let bk_alpha = (bk_max * t).round().clamp(0.0, 255.0) as u8;
    p.layer(r(0, 0, w, h), 0, bk_col, bk_alpha);
    // Clicking backdrop closes modal; modal card registers Noop to swallow clicks
    if !closing {
        ui::link(s, r(0, 0, w, h), CloseModal);
    }

    let y_lift = ((1.0 - t) * 10.0).round() as i32;
    if which != Modal::Terminal {
        s.term_viewport = R::default();
    }
    let bounds = modal_card_bounds(which, w, h, y_lift, s);
    p.with_opacity(bounds, t, |p| match which {
        Modal::Terminal => render_terminal_modal(p, s, c, w, h, y_lift),
        Modal::Downloads => render_downloads_modal(p, s, c, w, h, y_lift),
        Modal::AddDownload => render_add_download_modal(p, s, c, w, h, y_lift),
        Modal::MessageManager => render_message_manager_modal(p, s, c, w, h, y_lift),
        Modal::Remote => render_remote_modal(p, s, c, w, h, y_lift),
        Modal::Palette => render_palette_modal(p, s, c, w, h, y_lift),
        Modal::TaskManager | Modal::ResourceMonitor => ui::diagnostics::render_modal(p, s, c, w, h, which, y_lift),
        Modal::SettingsAssistant => ui::settings::render_assistant(p, s, c, w, h, y_lift),
        Modal::ToolsGroup => ui::panels::render_tool_group(p, s, c, w, h, y_lift),
        Modal::AvatarStudio => ui::avatars::studio(p, s, c, w, h, y_lift),
        Modal::RecordEditor => ui::panels::render_record_editor(p, s, c, w, h, y_lift),
        Modal::Attachments | Modal::Windows => render_attachment_windows(p, s, c, w, h, y_lift, which),
        Modal::Form => ui::form::render(p, s, c, w, h, y_lift),
        Modal::Interaction => ui::interaction::render_interaction(p, s, c, w, h, y_lift),
        Modal::QuickDelete => ui::interaction::render_quick_delete(p, s, c, w, h, y_lift),
        Modal::ContextMenu => {}
        Modal::Tarot => ui::dock::render_tarot(p, s, c, w, h, y_lift),
        Modal::ImagePreview => ui::dock::render_image_preview(p, s, c, w, h, y_lift),
        Modal::SubAgent => ui::dock::render_sub_agent(p, s, c, w, h, y_lift),
        Modal::Camera => ui::dock::render_camera(p, s, c, w, h, y_lift),
        Modal::Onboarding => ui::dock::render_onboarding(p, s, c, w, h, y_lift),
        Modal::PendingRecovery => ui::dock::render_pending_recovery(p, s, c, w, h, y_lift),
        Modal::CloseToTray => ui::dock::render_close_to_tray(p, s, c, w, h, y_lift),
        Modal::QuickOpen => ui::dock::render_quick_open(p, s, c, w, h, y_lift),
        Modal::QuantSub => render_quant_sub_modal(p, s, c, w, h, y_lift),
        Modal::None => {}
    });
    if closing {
        s.hits.truncate(hit_start);
        s.search = saved_search;
        s.inline_rect = saved_inline;
        s.record.rect = saved_record;
        s.edit_bgs = saved_bgs;
    }
}

fn render_quant_sub_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 40).clamp(400, 920);
    let mh = (h - 56).clamp(320, 680);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    let title = match s.quant_ext.sub_modal {
        "risk" => tr("v3.ui.5077c9b9"),
        "native-paper" => tr("v3.ui.85b2dc3a"),
        "strategies" => tr("v3.ui.34a45885"),
        "events" => tr("v3.ui.9162bc21"),
        "exchange" => tr("v3.ui.f2266cf3"),
        "execution" => tr("v3.ui.1398d8d9"),
        _ => tr("v3.ui.9c2d807f"),
    };
    p.text(r(card.x + 20, card.y + 12, mw - 80, 30), title, 16, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);
    p.fill(r(card.x + 1, card.y + 48, mw - 2, 1), c.line_light);
    let body = r(card.x + 18, card.y + 56, mw - 36, mh - 70);
    let section = s.quant_ext.sub_section.clone();
    let owner_key = format!("quant:{}", s.quant_ext.sub_modal);
    let start = s.hits.len();
    let mut end_y = body.y;
    p.with_clip(body, |p| {
        end_y = ui::rich_section::render_into(p, s, c, body, body.y - s.modal_scroll, &section, &owner_key);
    });
    ui::clip_hits(s, start, body);
    let content_h = end_y - (body.y - s.modal_scroll);
    s.modal_scroll = s.modal_scroll.clamp(0, (content_h - body.h).max(0));
}

fn render_attachment_windows(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32, which: Modal) {
    let mw = (w - 48).clamp(280, 620);
    let mh = (h - 76).clamp(250, 520);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    let files = which == Modal::Attachments;
    p.text(r(card.x + 18, card.y + 9, card.w - 80, 34), if files { tr("v3.ui.2a8f8010") } else { tr("v3.ui.875986be") }, 16, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);
    if files { ui::pill_btn(p, s, c, r(card.right() - 144, card.y + 12, 94, 28), File, Some("plus"), tr("v3.ui.dba9e822"), false); }
    let list = r(card.x + 18, card.y + 52, card.w - 36, card.h - 68);
    let count = if files { s.draft.files.len() } else { ui::WINDOW_TOOLS.len() + 3 };
    s.modal_scroll = s.modal_scroll.clamp(0, (count as i32 * 48 - list.h).max(0));
    let start = s.hits.len();
    p.with_clip(list, |p| {
        if files {
            let paths = s.draft.files.clone();
            if paths.is_empty() { p.text(list, tr("v3.ui.3fcf0c3c"), 12, NORMAL, c.muted, CENTER); }
            for (i, path) in paths.iter().enumerate() {
                let b = r(list.x, list.y + i as i32 * 48 - s.modal_scroll, list.w, 42);
                if b.bottom() <= list.y || b.y >= list.bottom() { continue; }
                p.panel(b, 6, c.line_light, c.surface);
                p.icon("file-text", r(b.x + 10, b.y + 13, 14, 14), c.muted);
                p.text(r(b.x + 32, b.y, b.w - 70, b.h), path, 12, NORMAL, c.ink, LEFT);
                ui::icon_btn(p, s, c, r(b.right() - 32, b.y + 8, 26, 26), RemoveFile(i), "x", 13);
            }
        } else {
            let entries: Vec<_> = ui::WINDOW_TOOLS.iter().map(|(page,label,icon)| (OpenSurface((*page).into()), tr(label), *icon)).chain([(OpenModal(Modal::Terminal), tr("ui.frontend.openTerminal"), "terminal"), (OpenModal(Modal::TaskManager), tr("v3.ui.b188278f"), "list"), (OpenModal(Modal::ResourceMonitor), tr("v3.ui.fd49b9cd"), "chart-line")]).collect();
            for (i,(action,label,icon)) in entries.into_iter().enumerate() {
                let b = r(list.x, list.y + i as i32 * 48 - s.modal_scroll, list.w, 42);
                if b.bottom() <= list.y || b.y >= list.bottom() { continue; }
                ui::pill_btn(p, s, c, b, action, Some(icon), label, false);
            }
        }
    });
    ui::clip_hits(s, start, list);
}

fn render_terminal_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, y_lift: i32) {
    let mw = (w * 92 / 100).clamp(480, 1000);
    let mh = (h * 80 / 100).clamp(320, 640);
    let box_r = r((w - mw) / 2, (h - mh) / 2 + y_lift, mw, mh);
    p.shadow_modal(box_r, 12, c.dark);
    p.panel(box_r, 12, c.line, c.bg);
    ui::link(s, box_r, Noop);

    // Header (50px)
    p.icon("terminal", r(box_r.x + 18, box_r.y + 17, 16, 16), c.ink);
    p.text(r(box_r.x + 42, box_r.y, 160, 50), tr("ui.frontend.openTerminal"), 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 72, box_r.y + 11, 28, 28), TerminalMake, "plus", 15);
    ui::icon_btn(p, s, c, r(box_r.right() - 40, box_r.y + 11, 28, 28), CloseModal, "x", 15);
    p.fill(r(box_r.x + 1, box_r.y + 50, box_r.w - 2, 1), c.line_light);

    // Tabs strip (36px)
    let tabs_r = r(box_r.x + 1, box_r.y + 51, box_r.w - 2, 36);
    p.fill(tabs_r, c.raised);
    p.fill(r(tabs_r.x, tabs_r.bottom() - 1, tabs_r.w, 1), c.line_light);
    let total = s.terminals.len();
    let selected = s.terminals.iter().position(|t| t.id == s.terminal_selected).unwrap_or(0);
    let overflow = total > (tabs_r.w / 142).max(1) as usize;
    let width = tabs_r.w - if overflow { 112 } else { 0 };
    let per_page = (width / 142).max(1) as usize;
    let first = selected / per_page * per_page;
    let tab_width = (width / (total.min(per_page).max(1) as i32)).min(228);
    if overflow {
        let x = tabs_r.x + width;
        let page = selected / per_page + 1;
        let pages = total.div_ceil(per_page);
        p.fill(r(x, tabs_r.y + 6, 1, 24), c.line);
        p.mono_text(r(x + 30, tabs_r.y, 52, 35), &format!("{page}/{pages}"), 11, MEDIUM, c.sub, CENTER);
        for (dx, icon, to) in [
            (3, "chevron-left", first.checked_sub(per_page)),
            (82, "chevron-right", (first + per_page < total).then_some(first + per_page)),
        ] {
            let rect = r(x + dx, tabs_r.y + 4, 27, 27);
            if let Some(index) = to {
                let target = s.terminals[index].id.clone();
                ui::icon_btn(p, s, c, rect, TerminalSelect(target), icon, 15);
            } else {
                p.icon(icon, rect.center(15), c.line);
            }
        }
    }
    for i in first..(first + per_page).min(total) {
        let t = &s.terminals[i];
        let id = t.id.clone();
        let cwd_name = std::path::Path::new(&t.cwd)
            .file_name().and_then(|n| n.to_str()).unwrap_or("").to_owned();
        let lbl = if t.title.is_empty() {
            crate::i18n::tf("v3.fmt.f14cff47", &[("p0", &id)])
        } else { t.title.clone() };
        let tx = tabs_r.x + (i - first) as i32 * tab_width;
        let tw = tab_width;
        let active = i == selected;
        let name_space = (tw - 54).max(20);
        let cw_badge = if cwd_name.is_empty() || name_space < 99 { 0 } else {
            (p.width_of(&cwd_name, 10, NORMAL) + 14).min(name_space / 2).min(84)
        };
        let lw = name_space - cw_badge;
        let tb = r(tx, tabs_r.y, tw, tabs_r.h - 1);
        let hot = ui::link(s, r(tb.x, tb.y, tb.w - 24, tb.h), TerminalSelect(id.clone()));
        if active {
            p.fill(tb, c.bg);
            p.fill(r(tb.x, tb.bottom() - 2, tb.w, 2), c.accent);
        } else if hot {
            p.fill(tb, c.hover);
        }
        p.fill(r(tb.right() - 1, tb.y + 6, 1, tb.h - 12), c.line_light);
        p.icon("terminal", r(tb.x + 10, tb.y + 11, 12, 12), if active { c.accent } else { c.muted });
        p.text(
            r(tb.x + 26, tb.y, lw + 4, tb.h),
            &lbl,
            12,
            if active { SEMIBOLD } else { NORMAL },
            if active { c.ink } else { c.sub },
            LEFT,
        );
        if cw_badge > 0 {
            let br = r(tb.x + 32 + lw, tb.y + 9, cw_badge - 4, 17);
            p.round(br, 3, c.surface);
            p.text(br, &cwd_name, 10, NORMAL, c.muted, CENTER);
        }
        let xb = r(tb.right() - 22, tb.y + 8, 18, 18);
        let xhot = ui::link(s, xb, TerminalKill(id));
        if xhot {
            p.round(xb, 4, 0xe74c3c);
        }
        p.icon("x", xb.center(11), if xhot { 0xffffff } else { c.muted });
    }

    // Viewport (exact V2 xterm background #1e1e2e dark / #ffffff light)
    let term_bg = if c.dark { 0x1e1e2e } else { 0xffffff };
    let vp = r(box_r.x + 1, tabs_r.bottom(), box_r.w - 2, box_r.bottom() - tabs_r.bottom() - 1);
    s.term_viewport = vp;
    p.fill(vp, term_bg);

    if s.terminals.is_empty() {
        let cy = vp.y + vp.h / 2 - 48;
        p.icon("terminal", r(vp.x + vp.w / 2 - 24, cy, 48, 48), mix_color(c.muted, term_bg, 0.55));
        p.text(r(vp.x, cy + 60, vp.w, 24), tr("v3.ui.d90fa395"), 16, MEDIUM, if c.dark { 0xcdd6f4 } else { c.ink }, CENTER);
        p.text(
            r(vp.x, cy + 88, vp.w, 20),
            tr("v3.ui.e71861a7"),
            12,
            NORMAL,
            c.muted,
            CENTER,
        );
        return;
    }

    let pad_x = 10;
    let pad_y = 8;
    let inner = r(vp.x + pad_x, vp.y + pad_y, (vp.w - pad_x * 2).max(40), (vp.h - pad_y * 2).max(40));
    let (cw, ch) = p.term_font_metrics(13);
    s.term_cols = (inner.w / cw).max(20) as usize;
    s.term_rows = (inner.h / ch).max(6) as usize;

    let selected = s.terminal_selected.clone();
    let Some(scr) = s.term_screens.get(&selected) else {
        return;
    };
    let dark = c.dark;
    let cursor_on = s.anim.term_cursor_on && scr.cursor_visible && scr.scroll_offset == 0 && !scr.exited;
    let cursor_pos = (scr.row, scr.col);
    let accent = c.accent;
    let rows = scr.visible_rows();
    let sb_len = scr.scrollback.len();
    let sb_off = scr.scroll_offset;

    p.with_clip(vp, |p| {
        for (ri, row) in rows.iter().enumerate() {
            let ry = inner.y + ri as i32 * ch;
            if ry >= vp.bottom() {
                break;
            }
            let mut ci = 0usize;
            while ci < row.len() {
                let cell = row[ci];
                if cell.wide_cont {
                    ci += 1;
                    continue;
                }
                let is_cur = cursor_on && ri == cursor_pos.0 && ci == cursor_pos.1;
                let mut fg = cell.fg.resolve(dark);
                let mut bg = cell.bg.resolve(dark);
                if cell.inverse {
                    std::mem::swap(&mut fg, &mut bg);
                }
                if cell.dim {
                    fg = mix_color(fg, bg, 0.45);
                }
                if is_cur {
                    bg = accent;
                    fg = if dark { 0x1e1e2e } else { 0xffffff };
                }
                // Batch contiguous non-cursor cells with identical (fg, bg, bold)
                let start_col = ci;
                let mut text = String::new();
                let mut width_cols = 0usize;
                loop {
                    let cc = row[ci];
                    if cc.wide_cont {
                        ci += 1;
                        if ci >= row.len() {
                            break;
                        }
                        continue;
                    }
                    let cc_cur = cursor_on && ri == cursor_pos.0 && ci == cursor_pos.1;
                    let mut cfg = cc.fg.resolve(dark);
                    let mut cbg = cc.bg.resolve(dark);
                    if cc.inverse {
                        std::mem::swap(&mut cfg, &mut cbg);
                    }
                    if cc.dim {
                        cfg = mix_color(cfg, cbg, 0.45);
                    }
                    if cc_cur {
                        cbg = accent;
                        cfg = if dark { 0x1e1e2e } else { 0xffffff };
                    }
                    if ci > start_col && (cc_cur != is_cur || cfg != fg || cbg != bg || cc.bold != cell.bold) {
                        break;
                    }
                    text.push(cc.ch);
                    width_cols += if cc.wide { 2 } else { 1 };
                    ci += 1;
                    if cc_cur || ci >= row.len() {
                        break;
                    }
                }
                let rx = inner.x + start_col as i32 * cw;
                let rw = width_cols as i32 * cw;
                if bg != term_bg {
                    let px_r = p.rect(r(rx, ry, rw, ch));
                    p.cell_rect_raw(px_r.left, px_r.top, px_r.right - px_r.left, px_r.bottom - px_r.top, bg);
                }
                if text.bytes().any(|b| b != b' ') || is_cur {
                    p.term_run_text(rx, ry, rw, ch, &text, 13, cell.bold, fg);
                }
                if cell.underline && !is_cur {
                    p.fill(r(rx, ry + ch - 2, rw, 1), fg);
                }
            }
        }
        // Subtle scrollback indicator
        if sb_len > 0 {
            let track_h = vp.h - 12;
            let total = (sb_len + rows.len()).max(1);
            let thumb_h = ((rows.len() as f32 / total as f32) * track_h as f32).max(24.0) as i32;
            let frac = 1.0 - (sb_off as f32 / sb_len as f32).clamp(0.0, 1.0);
            let thumb_y = vp.y + 6 + ((track_h - thumb_h) as f32 * frac).round() as i32;
            p.round(r(vp.right() - 7, thumb_y, 4, thumb_h), 2, if dark { 0x585b70 } else { 0xc0c6d4 });
        }
    });
}

fn render_downloads_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, y_lift: i32) {
    let mw = (w * 92 / 100).clamp(400, 720);
    let mh = (h * 80 / 100).clamp(360, 520);
    let box_r = r((w - mw) / 2, (h - mh) / 2 + y_lift, mw, mh);
    p.shadow_modal(box_r, 12, c.dark);
    p.panel(box_r, 12, c.line, c.bg);
    ui::link(s, box_r, Noop);

    // Header (52px)
    p.icon("download", r(box_r.x + 20, box_r.y + 18, 16, 16), c.ink);
    p.text(r(box_r.x + 44, box_r.y, 180, 52), tr("v3.ui.18df1a67"), 16, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 136, box_r.y + 12, 28, 28), OpenModal(Modal::AddDownload), "plus", 15);
    ui::icon_btn(p, s, c, r(box_r.right() - 104, box_r.y + 12, 28, 28), DownloadRefresh, "refresh", 14);
    ui::icon_btn(p, s, c, r(box_r.right() - 72, box_r.y + 12, 28, 28), DownloadClearDone, "trash-x", 15);
    ui::icon_btn(p, s, c, r(box_r.right() - 40, box_r.y + 12, 28, 28), CloseModal, "x", 15);
    p.fill(r(box_r.x + 1, box_r.y + 52, box_r.w - 2, 1), c.line_light);

    // Status bar (34px)
    let st_r = r(box_r.x + 1, box_r.y + 53, box_r.w - 2, 34);
    p.fill(st_r, c.surface);
    let st_txt = if s.aria2_ready {
        crate::i18n::tf("v3.fmt.4c0c1be6", &[("p0", &format!("{}", s.aria2_port))])
    } else {
        tr("v3.ui.9f86c8bc").to_owned()
    };
    p.text(r(st_r.x + 16, st_r.y, 260, st_r.h), &st_txt, 12, NORMAL, c.muted, LEFT);
    if s.dl_global_speed > 0 {
        p.text(
            r(st_r.right() - 180, st_r.y, 164, st_r.h),
            &crate::i18n::tf("v3.fmt.e7d5b05a", &[("p0", &format_bytes(s.dl_global_speed).to_string())]),
            12,
            SEMIBOLD,
            c.accent,
            RIGHT,
        );
    }
    p.fill(r(st_r.x, st_r.bottom() - 1, st_r.w, 1), c.line_light);

    // List body
    let body = r(box_r.x + 16, st_r.bottom() + 12, box_r.w - 32, box_r.h - 53 - 34 - 44 - 24);
    let total = (s.downloads.len() as i32 * 80 - 8).max(0);
    s.modal_scroll = s.modal_scroll.clamp(0, (total - body.h).max(0));
    let hits = s.hits.len();
    p.with_clip(body, |p| {
        if s.downloads.is_empty() {
            p.text(body, tr("v3.ui.6c25c679"), 13, NORMAL, c.muted, CENTER);
            return;
        }
        let dls = s.downloads.clone();
        let mut y = body.y - s.modal_scroll;
        for d in &dls {
            let card = r(body.x, y, body.w, 72);
            if card.bottom() > body.y && card.y < body.bottom() {
                p.panel(card, 8, c.line_light, c.surface);
                let col = dl_status_color(&d.status, c);
                p.text(r(card.x + 12, card.y + 8, card.w - 110, 18), &d.name, 12, MEDIUM, c.ink, LEFT);
                p.text(r(card.right() - 96, card.y + 8, 84, 18), dl_status_label(&d.status), 11, MEDIUM, col, RIGHT);
                p.progress_bar(r(card.x + 12, card.y + 32, card.w - 24, 5), d.progress / 100.0, c.raised, col);
                let sz = if d.total > 0 {
                    format!("{} / {}", format_bytes(d.completed), format_bytes(d.total))
                } else {
                    format_bytes(d.completed)
                };
                p.mono_text(r(card.x + 12, card.y + 44, 180, 18), &sz, 11, NORMAL, c.muted, LEFT);
                if d.status == "active" && d.speed > 0 {
                    p.mono_text(r(card.x + 196, card.y + 44, 120, 18), &format!("{}/s", format_bytes(d.speed)), 11, NORMAL, c.sub, LEFT);
                }
                p.mono_text(r(card.right() - 140, card.y + 44, 42, 18), &format!("{}%", d.progress.round() as i32), 11, NORMAL, c.muted, RIGHT);
                let mut ax = card.right() - 34;
                if matches!(d.status.as_str(), "complete" | "error" | "removed") {
                    ui::icon_btn(p, s, c, r(ax, card.y + 42, 24, 24), DownloadAction(d.id.clone(), "remove"), "trash", 13);
                    ax -= 26;
                }
                if d.status != "removed" {
                    ui::icon_btn(p, s, c, r(ax, card.y + 42, 24, 24), DownloadAction(d.id.clone(), "cancel"), "player-stop", 13);
                    ax -= 26;
                }
                if d.status == "active" {
                    ui::icon_btn(p, s, c, r(ax, card.y + 42, 24, 24), DownloadAction(d.id.clone(), "pause"), "player-pause", 13);
                } else if matches!(d.status.as_str(), "paused" | "waiting") {
                    ui::icon_btn(p, s, c, r(ax, card.y + 42, 24, 24), DownloadAction(d.id.clone(), "resume"), "player-play", 13);
                }
            }
            y += 80;
        }
    });
    ui::clip_hits(s, hits, body);

    // Footer (44px)
    let ft = r(box_r.x + 1, box_r.bottom() - 44, box_r.w - 2, 43);
    p.fill(r(ft.x, ft.y, ft.w, 1), c.line_light);
    p.text(r(ft.x + 20, ft.y, ft.w - 40, ft.h), tr("v3.ui.8af1536b"), 12, NORMAL, c.muted, RIGHT);
}

fn render_add_download_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, y_lift: i32) {
    let mw = 520.min(w - 32);
    let mh = 320;
    let box_r = r((w - mw) / 2, (h - mh) / 2 + y_lift, mw, mh);
    p.shadow_modal(box_r, 12, c.dark);
    p.panel(box_r, 12, c.line, c.bg);
    ui::link(s, box_r, Noop);

    p.icon("plus", r(box_r.x + 20, box_r.y + 18, 15, 15), c.ink);
    p.text(r(box_r.x + 42, box_r.y, mw - 90, 50), tr("v3.ui.8fad33ae"), 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 40, box_r.y + 11, 28, 28), OpenModal(Modal::Downloads), "x", 14);
    p.fill(r(box_r.x + 1, box_r.y + 50, mw - 2, 1), c.line_light);

    let mut y = box_r.y + 66;
    for (lbl, target, ph, val) in [
        (tr("v3.ui.35dad03d"), InlineTarget::AddDlUrl, tr("v3.ui.c13b982c"), s.add_dl_url.clone()),
        (tr("v3.ui.d947e17c"), InlineTarget::AddDlFilename, tr("v3.ui.4c060c92"), s.add_dl_filename.clone()),
        (tr("v3.ui.64414db6"), InlineTarget::AddDlDir, tr("v3.ui.fe94fb37"), s.add_dl_dir.clone()),
    ] {
        p.text(r(box_r.x + 20, y, mw - 40, 18), lbl, 12, MEDIUM, c.sub, LEFT);
        let ib = r(box_r.x + 20, y + 22, mw - 40, 34);
        let focused = s.inline_target.as_ref() == Some(&target);
        p.panel(ib, 7, if focused { c.accent } else { c.line }, c.surface);
        ui::link(s, ib, InlineFocus(target, val.clone()));
        if focused {
            s.set_inline(r(ib.x + 10, ib.y + 8, ib.w - 20, 18), c.surface);
        } else {
            p.text(r(ib.x + 10, ib.y, ib.w - 20, ib.h), if val.is_empty() { ph } else { &val }, 12, NORMAL, if val.is_empty() { c.muted } else { c.ink }, LEFT);
        }
        y += 66;
    }

    p.fill(r(box_r.x + 1, box_r.bottom() - 56, mw - 2, 1), c.line_light);
    ui::pill_btn(p, s, c, r(box_r.right() - 184, box_r.bottom() - 42, 76, 30), OpenModal(Modal::Downloads), None, tr("ui.tui.cancel"), false);
    ui::pill_btn(p, s, c, r(box_r.right() - 100, box_r.bottom() - 42, 80, 30), DownloadAddSubmit, None, tr("v3.ui.1cd13dc0"), true);
}

fn render_message_manager_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, y_lift: i32) {
    let mw = (w * 92 / 100).clamp(460, 760);
    let mh = (h * 84 / 100).clamp(420, 640);
    let box_r = r((w - mw) / 2, (h - mh) / 2 + y_lift, mw, mh);
    p.shadow_modal(box_r, 14, c.dark);
    p.panel(box_r, 14, c.line, c.bg);
    ui::link(s, box_r, Noop);

    // Header
    p.text(r(box_r.x + 24, box_r.y + 18, 220, 26), tr("ui.frontend.manageMessages"), 18, BOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 44, box_r.y + 16, 28, 28), CloseModal, "x", 15);
    p.text(
        r(box_r.x + 24, box_r.y + 48, mw - 48, 20),
        tr("v3.ui.11bcfd2b"),
        12,
        NORMAL,
        c.sub,
        LEFT,
    );

    // Toolbar: search + 选择筛选结果 | 取消选择 | 刷新
    let ty = box_r.y + 78;
    let sw = (mw - 48 - 252).max(120);
    let sb = r(box_r.x + 24, ty, sw, 34);
    let focused = s.inline_target == Some(InlineTarget::MsgMgrFilter);
    p.panel(sb, 7, if focused { c.accent } else { c.line }, c.bg);
    ui::link(s, sb, InlineFocus(InlineTarget::MsgMgrFilter, s.mm_filter.clone()));
    if focused {
        s.set_inline(r(sb.x + 10, sb.y + 8, sb.w - 20, 18), c.bg);
    } else {
        let shown = if s.mm_filter.is_empty() { tr("v3.ui.2fe27dc6") } else { &s.mm_filter };
        p.text(r(sb.x + 10, sb.y, sb.w - 20, sb.h), shown, 12, NORMAL, if s.mm_filter.is_empty() { c.muted } else { c.ink }, LEFT);
    }
    let mut bx = sb.right() + 8;
    ui::pill_btn(p, s, c, r(bx, ty, 96, 34), MsgMgrSelectFiltered, None, tr("v3.ui.c8fbaa0d"), false);
    bx += 102;
    ui::pill_btn(p, s, c, r(bx, ty, 78, 34), MsgMgrClearSelection, None, tr("ui.archive.clear"), false);
    bx += 84;
    ui::pill_btn(p, s, c, r(bx, ty, 58, 34), MsgMgrRefresh, None, tr("ui.vmFiles.refresh"), false);

    // Message list box
    let list_r = r(box_r.x + 24, ty + 46, mw - 48, mh - 78 - 46 - 148);
    p.panel(list_r, 9, c.line, c.bg);
    let q = s.mm_filter.to_lowercase();
    let filtered: Vec<usize> = s
        .mm_items
        .iter()
        .enumerate()
        .filter_map(|(i, m)| (q.is_empty() || m.content.to_lowercase().contains(&q) || m.role.to_lowercase().contains(&q)).then_some(i))
        .collect();
    let total = if s.mm_loading { 0 } else { filtered.len() as i32 * 66 + 4 };
    s.bound_modal_scroll(total, list_r.h);
    let hits = s.hits.len();
    p.with_clip(list_r.pad(2), |p| {
        if s.mm_loading {
            p.text(list_r, tr("v3.ui.acbb1ca7"), 12, NORMAL, c.muted, CENTER);
            return;
        }
        if filtered.is_empty() {
            p.text(list_r, tr("v3.ui.483ebeed"), 12, NORMAL, c.muted, CENTER);
            return;
        }
        let first = (s.modal_scroll / 66).max(0) as usize;
        let mut y = list_r.y + 4 + first as i32 * 66 - s.modal_scroll;
        for &idx in filtered.iter().skip(first) {
            if y >= list_r.bottom() { break; }
            let m = s.mm_items[idx].clone();
            let row_h = 62;
            let row = r(list_r.x + 4, y, list_r.w - 8, row_h);
            if row.bottom() > list_r.y && row.y < list_r.bottom() {
                let checked = s.mm_selected.iter().any(|id| id == &m.id);
                let hot = ui::link(s, row, MsgMgrToggle(m.id.clone())) && list_r.hit(s.mouse.0, s.mouse.1);
                if checked {
                    p.panel(row, 8, c.line, c.raised);
                } else if hot {
                    p.round(row, 8, c.hover);
                }
                let chk = r(row.x + 12, row.y + 12, 16, 16);
                p.panel(chk, 4, c.line, if checked { c.surface } else { c.bg });
                if checked {
                    p.icon("check", chk.center(11), c.muted);
                }
                let role_lbl = match m.role.as_str() {
                    "user" => tr("v3.ui.34f201bc"),
                    "assistant" => "AI",
                    _ => tr("ui.sidebar.tools"),
                };
                p.text(r(row.x + 38, row.y + 9, 100, 18), role_lbl, 12, SEMIBOLD, c.ink, LEFT);
                if m.excluded {
                    let ex = r(row.x + 76, row.y + 9, 76, 17);
                    p.round(ex, 4, c.raised);
                    p.text(ex, tr("ui.messageEdit.excluded"), 9, NORMAL, c.warn, CENTER);
                }
                let snippet = m.content.replace('\n', " ");
                p.text(r(row.x + 38, row.y + 30, row.w - 52, 22), &snippet, 12, NORMAL, c.sub, LEFT);
            }
            y += row_h + 4;
        }
    });
    ui::clip_hits(s, hits, list_r.pad(2));
    ui::panels::list_scrollbar(p, c, list_r.pad(2), total - 4, s.modal_scroll);

    // Scope dropdown
    let sc_y = list_r.bottom() + 12;
    let sc_b = r(box_r.x + 24, sc_y, mw - 48, 36);
    ui::interaction::removal_controls(p, s, c, sc_b, box_r.bottom() - 50, false);
}

fn render_remote_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, y_lift: i32) {
    let mw = 400.min(w - 32);
    let mh = 348;
    let box_r = r((w - mw) / 2, (h - mh) / 2 + y_lift, mw, mh);
    p.shadow_modal(box_r, 12, c.dark);
    p.panel(box_r, 12, c.line, c.bg);
    ui::link(s, box_r, Noop);

    p.icon("world", r(box_r.x + 20, box_r.y + 18, 16, 16), c.ink);
    p.text(r(box_r.x + 44, box_r.y, mw - 90, 50), tr("v3.ui.5c5c8ec4"), 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 40, box_r.y + 11, 28, 28), CloseModal, "x", 14);
    p.fill(r(box_r.x + 1, box_r.y + 50, mw - 2, 1), c.line_light);

    let mut y = box_r.y + 64;
    for (lbl, target, ph, val, secret) in [
        (tr("v3.ui.1e620e20"), InlineTarget::RemoteUrl, "http://192.168.1.100:3456", s.remote_input_url.clone(), false),
        (tr("v3.ui.c737b784"), InlineTarget::RemotePassword, tr("v3.ui.f56f7f50"), s.remote_input_pw.clone(), true),
        (tr("v3.ui.8c9a18a4"), InlineTarget::RemoteTotp, tr("v3.ui.53e32830"), s.remote_input_totp.clone(), false),
    ] {
        p.text(r(box_r.x + 20, y, mw - 40, 18), lbl, 12, MEDIUM, c.sub, LEFT);
        let ib = r(box_r.x + 20, y + 22, mw - 40, 34);
        let focused = s.inline_target.as_ref() == Some(&target);
        p.panel(ib, 7, if focused { c.accent } else { c.line }, c.surface);
        ui::link(s, ib, InlineFocus(target, val.clone()));
        if focused {
            s.set_inline(r(ib.x + 10, ib.y + 8, ib.w - 20, 18), c.surface);
        } else {
            let shown = if val.is_empty() {
                ph
            } else if secret {
                "••••••"
            } else {
                &val
            };
            p.text(r(ib.x + 10, ib.y, ib.w - 20, ib.h), shown, 12, NORMAL, if val.is_empty() { c.muted } else { c.ink }, LEFT);
        }
        y += 66;
    }
    p.text(r(box_r.x + 20, y - 2, mw - 40, 32), tr("v3.ui.564f2781"), 11, NORMAL, c.muted, WRAP);

    p.fill(r(box_r.x + 1, box_r.bottom() - 56, mw - 2, 1), c.line_light);
    ui::pill_btn(p, s, c, r(box_r.right() - 178, box_r.bottom() - 42, 72, 30), CloseModal, None, tr("ui.tui.cancel"), false);
    if s.remote_url.is_empty() {
        ui::pill_btn(p, s, c, r(box_r.right() - 98, box_r.bottom() - 42, 78, 30), RemoteConnectSubmit, Some("plug"), tr("ui.mcp.connect"), true);
    } else {
        ui::pill_btn(p, s, c, r(box_r.right() - 98, box_r.bottom() - 42, 78, 30), RemoteDisconnect, None, tr("ui.mcp.disconnect"), false);
    }
}

pub fn palette_entries(s: &State) -> Vec<(&'static str, String, &'static str, &'static str, Action)> {
    let q = s.filter.to_lowercase();
    let quick: [(&str, &str, &str, Action); 8] = [
        (tr("ui.frontend.new"), "plus", "", New),
        (tr("v3.ui.3080ac23"), "messages", "/temp", Temp),
        (tr("ui.frontend.openWorkspace"), "folder", "", OpenWorkspaceFolder),
        (tr("ui.frontend.switchWorkspace"), "folder-symlink", "", WorkspacePick),
        (tr("v3.ui.14a84866"), "stack-2", "/compact", CompactNow),
        (tr("ui.frontend.toggle"), "layout-sidebar", "Ctrl+B", Fold),
        (tr("ui.frontend.inspector"), "layout-sidebar-right", "Ctrl+I", ToggleInspector),
        (tr("v3.ui.c989580e"), "logout", "", QuitApp),
    ];
    let mut entries = Vec::new();
    for (lbl, ic, hint, act) in quick {
        if q.is_empty() || lbl.to_lowercase().contains(&q) || hint.to_lowercase().contains(&q) {
            entries.push((tr("ui.frontend.commands"), lbl.to_owned(), ic, hint, act));
        }
    }
    for (idx, (lbl, ic, _)) in ui::PALETTE_ITEMS.iter().enumerate() {
        let lbl = tr(lbl);
        if q.is_empty() || lbl.to_lowercase().contains(&q) {
            entries.push((tr("ui.frontend.pageNav"), lbl.to_owned(), ic, "", PaletteRun(idx)));
        }
    }
    for &idx in s.visible_sessions().iter().take(8) {
        let title = s.sessions[idx].title.clone();
        entries.push((tr("ui.frontend.sessionNav"), title, "history", "", Pick(idx)));
    }
    entries
}

fn render_palette_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, y_lift: i32) {
    let pw = 560.min(w - 32);
    let ph = 440.min(h - 80);
    let box_r = r((w - pw) / 2, (h - ph) / 2 + y_lift, pw, ph);
    p.shadow_modal(box_r, 12, c.dark);
    let border_c = if s.focus_outlines { c.accent } else { c.line };
    p.panel(box_r, 12, border_c, c.bg);
    ui::link(s, box_r, Noop);

    p.icon("search", r(box_r.x + 14, box_r.y + 15, 16, 16), if s.focus_outlines { c.accent } else { c.muted });
    s.set_search(r(box_r.x + 40, box_r.y + 12, pw - 96, 22), c.bg);
    let kbd = r(box_r.right() - 48, box_r.y + 12, 34, 20);
    p.panel(kbd, 4, c.line, c.surface);
    p.mono_text(kbd, "ESC", 10, NORMAL, c.muted, CENTER);
    p.fill(r(box_r.x + 1, box_r.y + 45, pw - 2, 1), c.line_light);

    let entries = palette_entries(s);
    let list = r(box_r.x + 1, box_r.y + 46, pw - 2, (ph - 52).max(1));
    let hits = s.hits.len();
    s.cmd_selected = s.cmd_selected.min(entries.len().saturating_sub(1));
    let mut total = 6;
    let mut previous = "";
    let mut selected = 0;
    for (index, (group, ..)) in entries.iter().enumerate() {
        if *group != previous {
            total += 22;
            previous = group;
        }
        if index == s.cmd_selected { selected = total; }
        total += 33;
    }
    if std::mem::take(&mut s.palette_reveal) {
        if selected < s.modal_scroll { s.modal_scroll = (selected - 22).max(0); }
        if selected + 33 > s.modal_scroll + list.h { s.modal_scroll = selected + 33 - list.h; }
    }
    s.bound_modal_scroll(total, list.h);
    if entries.is_empty() {
        p.text(r(box_r.x, box_r.y + 46, pw, 80), tr("ui.frontend.commandEmpty"), 12, NORMAL, c.muted, CENTER);
        return;
    }
    let mut y = list.y + 6 - s.modal_scroll;
    let mut last_group = "";
    p.with_clip(list, |p| {
        for (i, (grp, lbl, ic, hint, _)) in entries.into_iter().enumerate() {
            if y >= list.bottom() { break; }
            if grp != last_group {
                if y + 22 > list.y {
                    p.text(r(box_r.x + 16, y + 4, pw - 32, 16), grp, 10, SEMIBOLD, c.muted, LEFT);
                }
                y += 22;
                last_group = grp;
            }
            let rb = r(box_r.x + 6, y, pw - 16, 32);
            y += 33;
            if rb.bottom() <= list.y || rb.y >= list.bottom() { continue; }
            let hot = ui::link(s, rb, PaletteActivate(i)) && list.hit(s.mouse.0, s.mouse.1);
            let active = i == s.cmd_selected || hot;
            if active { p.round(rb, 7, if i == s.cmd_selected { c.tint } else { c.hover }); }
            p.icon(ic, r(rb.x + 10, rb.y + 9, 14, 14), if active { c.ink } else { c.sub });
            p.text(r(rb.x + 33, rb.y, rb.w - 110, rb.h), &lbl, 12, NORMAL, if active { c.ink } else { c.sub }, LEFT);
            if !hint.is_empty() {
                let hw = p.width_of_face(hint, 10, NORMAL, true) + 12;
                let hr = r(rb.right() - 10 - hw, rb.y + 6, hw, 20);
                p.panel(hr, 4, c.line, c.surface);
                p.mono_text(hr, hint, 10, NORMAL, c.muted, CENTER);
            }
        }
    });
    ui::clip_hits(s, hits, list);
    ui::panels::list_scrollbar(p, c, list, total, s.modal_scroll);
}
