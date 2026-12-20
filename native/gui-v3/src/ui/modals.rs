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
        "active" => tr("下载中"),
        "waiting" => tr("等待"),
        "paused" => tr("已暂停"),
        "complete" => tr("已完成"),
        "error" => tr("错误"),
        "removed" => tr("已取消"),
        "complete_meta" => tr("已完成(元数据)"),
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

pub fn render_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, which: Modal, t: f32) {
    let t = t.clamp(0.0, 1.0);
    if which == Modal::None || t <= 0.01 {
        s.term_viewport = R::default();
        return;
    }
    if which == Modal::ContextMenu {
        ui::link(s, r(0, 0, w, h), CloseModal);
        ui::interaction::render_context_menu(p, s, c, w, h);
        return;
    }
    // Backdrop (palette uses V2 rgba(9,11,16,0.45); others use rgba(0,0,0,0.40))
    let (bk_col, bk_max) = if which == Modal::Palette {
        (0x090b10u32, 115.0f32)
    } else {
        (0x000000u32, 102.0f32)
    };
    let bk_alpha = (bk_max * t).round().clamp(0.0, 255.0) as u8;
    p.layer(r(0, 0, w, h), 0, bk_col, bk_alpha);
    // Clicking backdrop closes modal; modal card registers Noop to swallow clicks
    ui::link(s, r(0, 0, w, h), CloseModal);

    let y_lift = ((1.0 - t) * 8.0).round() as i32;
    if which != Modal::Terminal {
        s.term_viewport = R::default();
    }
    match which {
        Modal::Terminal => render_terminal_modal(p, s, c, w, h, y_lift),
        Modal::Downloads => render_downloads_modal(p, s, c, w, h, y_lift),
        Modal::AddDownload => render_add_download_modal(p, s, c, w, h, y_lift),
        Modal::MessageManager => render_message_manager_modal(p, s, c, w, h, y_lift),
        Modal::Remote => render_remote_modal(p, s, c, w, h, y_lift),
        Modal::Palette => render_palette_modal(p, s, c, w, h, y_lift),
        Modal::TaskManager | Modal::ResourceMonitor => ui::diagnostics::render_modal(p, s, c, w, h, which, y_lift),
        Modal::SettingsAssistant => ui::settings::render_assistant(p, s, c, w, h, y_lift),
        Modal::ToolsGroup => ui::panels::render_tool_group(p, s, c, w, h, y_lift),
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
        "risk" => tr("全局交易风控预算"),
        "native-paper" => tr("原生 Rust 模拟引擎"),
        "strategies" => tr("原生 Rust 做市策略"),
        "events" => tr("市场事件录制与确定性回放"),
        "exchange" => tr("Coinbase 实盘 / 沙盒执行"),
        "execution" => tr("Base DEX 实盘执行计划"),
        _ => tr("量化子工作台"),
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
        end_y = ui::rich_section::render_into(p, s, c, body, body.y - s.page_scroll, &section, &owner_key);
    });
    ui::clip_hits(s, start, body);
    let content_h = end_y - (body.y - s.page_scroll);
    s.page_scroll = s.page_scroll.clamp(0, (content_h - body.h).max(0));
}

fn render_attachment_windows(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32, which: Modal) {
    let mw = (w - 48).clamp(280, 620);
    let mh = (h - 76).clamp(250, 520);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    let files = which == Modal::Attachments;
    p.text(r(card.x + 18, card.y + 9, card.w - 80, 34), if files { tr("对话附件") } else { tr("独立窗口与工具") }, 16, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);
    if files { ui::pill_btn(p, s, c, r(card.right() - 144, card.y + 12, 94, 28), File, Some("plus"), tr("添加附件"), false); }
    let list = r(card.x + 18, card.y + 52, card.w - 36, card.h - 68);
    let count = if files { s.draft.files.len() } else { ui::WINDOW_TOOLS.len() + 3 };
    s.page_scroll = s.page_scroll.clamp(0, (count as i32 * 48 - list.h).max(0));
    let start = s.hits.len();
    p.with_clip(list, |p| {
        if files {
            let paths = s.draft.files.clone();
            if paths.is_empty() { p.text(list, tr("暂无附件"), 12, NORMAL, c.muted, CENTER); }
            for (i, path) in paths.iter().enumerate() {
                let b = r(list.x, list.y + i as i32 * 48 - s.page_scroll, list.w, 42);
                if b.bottom() <= list.y || b.y >= list.bottom() { continue; }
                p.panel(b, 6, c.line_light, c.surface);
                p.icon("file-text", r(b.x + 10, b.y + 13, 14, 14), c.muted);
                p.text(r(b.x + 32, b.y, b.w - 70, b.h), path, 12, NORMAL, c.ink, LEFT);
                ui::icon_btn(p, s, c, r(b.right() - 32, b.y + 8, 26, 26), RemoveFile(i), "x", 13);
            }
        } else {
            let entries: Vec<_> = ui::WINDOW_TOOLS.iter().map(|(page,label,icon)| (OpenSurface((*page).into()), tr(label), *icon)).chain([(OpenModal(Modal::Terminal), tr("终端"), "terminal"), (OpenModal(Modal::TaskManager), tr("应用任务管理器"), "list"), (OpenModal(Modal::ResourceMonitor), tr("资源监视器"), "chart-line")]).collect();
            for (i,(action,label,icon)) in entries.into_iter().enumerate() {
                let b = r(list.x, list.y + i as i32 * 48 - s.page_scroll, list.w, 42);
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
    p.text(r(box_r.x + 42, box_r.y, 160, 50), tr("终端"), 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 72, box_r.y + 11, 28, 28), TerminalMake, "plus", 15);
    ui::icon_btn(p, s, c, r(box_r.right() - 40, box_r.y + 11, 28, 28), CloseModal, "x", 15);
    p.fill(r(box_r.x + 1, box_r.y + 50, box_r.w - 2, 1), c.line_light);

    // Tabs strip (36px)
    let tabs_r = r(box_r.x + 1, box_r.y + 51, box_r.w - 2, 36);
    p.fill(tabs_r, c.raised);
    p.fill(r(tabs_r.x, tabs_r.bottom() - 1, tabs_r.w, 1), c.line_light);
    let mut tx = tabs_r.x;
    let terms = s.terminals.clone();
    for t in &terms {
        let cwd_name = std::path::Path::new(&t.cwd)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        let lbl = if t.title.is_empty() {
            crate::i18n::ui_format!("终端 {}", "Terminal {}", "Terminal {}", t.id)
        } else {
            t.title.clone()
        };
        let lw = p.width_of(&lbl, 12, MEDIUM).min(130);
        let cw_badge = if cwd_name.is_empty() {
            0
        } else {
            p.width_of(cwd_name, 10, NORMAL).min(80) + 14
        };
        let tw = (28 + lw + cw_badge + 26).min(260);
        if tx + tw > tabs_r.right() {
            break;
        }
        let tb = r(tx, tabs_r.y, tw, tabs_r.h - 1);
        let active = s.terminal_selected == t.id;
        let hot = ui::link(s, r(tb.x, tb.y, tb.w - 24, tb.h), TerminalSelect(t.id.clone()));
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
            p.text(br, cwd_name, 10, NORMAL, c.muted, CENTER);
        }
        let xb = r(tb.right() - 22, tb.y + 8, 18, 18);
        let xhot = ui::link(s, xb, TerminalKill(t.id.clone()));
        if xhot {
            p.round(xb, 4, 0xe74c3c);
        }
        p.icon("x", xb.center(11), if xhot { 0xffffff } else { c.muted });
        tx += tw;
    }

    // Viewport (exact V2 xterm background #1e1e2e dark / #ffffff light)
    let term_bg = if c.dark { 0x1e1e2e } else { 0xffffff };
    let vp = r(box_r.x + 1, tabs_r.bottom(), box_r.w - 2, box_r.bottom() - tabs_r.bottom() - 1);
    s.term_viewport = vp;
    p.fill(vp, term_bg);

    if s.terminals.is_empty() {
        let cy = vp.y + vp.h / 2 - 48;
        p.icon("terminal", r(vp.x + vp.w / 2 - 24, cy, 48, 48), mix_color(c.muted, term_bg, 0.55));
        p.text(r(vp.x, cy + 60, vp.w, 24), tr("暂无终端"), 16, MEDIUM, if c.dark { 0xcdd6f4 } else { c.ink }, CENTER);
        p.text(
            r(vp.x, cy + 88, vp.w, 20),
            tr("点击右上角 + 新建终端，或 Agent 调用终端工具时会自动出现"),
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
    p.text(r(box_r.x + 44, box_r.y, 180, 52), tr("下载管理"), 16, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 136, box_r.y + 12, 28, 28), OpenModal(Modal::AddDownload), "plus", 15);
    ui::icon_btn(p, s, c, r(box_r.right() - 104, box_r.y + 12, 28, 28), DownloadRefresh, "refresh", 14);
    ui::icon_btn(p, s, c, r(box_r.right() - 72, box_r.y + 12, 28, 28), DownloadClearDone, "trash-x", 15);
    ui::icon_btn(p, s, c, r(box_r.right() - 40, box_r.y + 12, 28, 28), CloseModal, "x", 15);
    p.fill(r(box_r.x + 1, box_r.y + 52, box_r.w - 2, 1), c.line_light);

    // Status bar (34px)
    let st_r = r(box_r.x + 1, box_r.y + 53, box_r.w - 2, 34);
    p.fill(st_r, c.surface);
    let st_txt = if s.aria2_ready {
        crate::i18n::ui_format!("aria2 运行中 (端口 {})", "aria2 active (port {})", "aria2 aktiv (Port {})", s.aria2_port)
    } else {
        tr("aria2 未启动").to_owned()
    };
    p.text(r(st_r.x + 16, st_r.y, 260, st_r.h), &st_txt, 12, NORMAL, c.muted, LEFT);
    if s.dl_global_speed > 0 {
        p.text(
            r(st_r.right() - 180, st_r.y, 164, st_r.h),
            &crate::i18n::ui_format!("总速度: {}/s", "Total speed · {}/s", "Gesamt · {}/s", format_bytes(s.dl_global_speed)),
            12,
            SEMIBOLD,
            c.accent,
            RIGHT,
        );
    }
    p.fill(r(st_r.x, st_r.bottom() - 1, st_r.w, 1), c.line_light);

    // List body
    let body = r(box_r.x + 16, st_r.bottom() + 12, box_r.w - 32, box_r.h - 53 - 34 - 44 - 24);
    p.with_clip(body, |p| {
        if s.downloads.is_empty() {
            p.text(body, tr("暂无下载任务"), 13, NORMAL, c.muted, CENTER);
            return;
        }
        let dls = s.downloads.clone();
        let mut y = body.y - s.page_scroll;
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

    // Footer (44px)
    let ft = r(box_r.x + 1, box_r.bottom() - 44, box_r.w - 2, 43);
    p.fill(r(ft.x, ft.y, ft.w, 1), c.line_light);
    p.text(r(ft.x + 20, ft.y, ft.w - 40, ft.h), tr("支持 HTTP/HTTPS/FTP/BT/磁力链接，Agent 可异步下载"), 12, NORMAL, c.muted, RIGHT);
}

fn render_add_download_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, y_lift: i32) {
    let mw = 520.min(w - 32);
    let mh = 320;
    let box_r = r((w - mw) / 2, (h - mh) / 2 + y_lift, mw, mh);
    p.shadow_modal(box_r, 12, c.dark);
    p.panel(box_r, 12, c.line, c.bg);
    ui::link(s, box_r, Noop);

    p.icon("plus", r(box_r.x + 20, box_r.y + 18, 15, 15), c.ink);
    p.text(r(box_r.x + 42, box_r.y, mw - 90, 50), tr("添加下载任务"), 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 40, box_r.y + 11, 28, 28), OpenModal(Modal::Downloads), "x", 14);
    p.fill(r(box_r.x + 1, box_r.y + 50, mw - 2, 1), c.line_light);

    let mut y = box_r.y + 66;
    for (lbl, target, ph, val) in [
        (tr("下载链接"), InlineTarget::AddDlUrl, tr("HTTP/HTTPS/FTP/磁力链接 URL"), s.add_dl_url.clone()),
        (tr("文件名（可选）"), InlineTarget::AddDlFilename, tr("留空则从 URL 提取"), s.add_dl_filename.clone()),
        (tr("保存目录"), InlineTarget::AddDlDir, tr("下载保存目录"), s.add_dl_dir.clone()),
    ] {
        p.text(r(box_r.x + 20, y, mw - 40, 18), lbl, 12, MEDIUM, c.sub, LEFT);
        let ib = r(box_r.x + 20, y + 22, mw - 40, 34);
        let focused = s.inline_target.as_ref() == Some(&target);
        p.panel(ib, 7, if focused { c.accent } else { c.line }, c.surface);
        ui::link(s, ib, InlineFocus(target, val.clone()));
        if focused {
            s.inline_rect = r(ib.x + 10, ib.y + 8, ib.w - 20, 18);
        } else {
            p.text(r(ib.x + 10, ib.y, ib.w - 20, ib.h), if val.is_empty() { ph } else { &val }, 12, NORMAL, if val.is_empty() { c.muted } else { c.ink }, LEFT);
        }
        y += 66;
    }

    p.fill(r(box_r.x + 1, box_r.bottom() - 56, mw - 2, 1), c.line_light);
    ui::pill_btn(p, s, c, r(box_r.right() - 184, box_r.bottom() - 42, 76, 30), OpenModal(Modal::Downloads), None, tr("取消"), false);
    ui::pill_btn(p, s, c, r(box_r.right() - 100, box_r.bottom() - 42, 80, 30), DownloadAddSubmit, None, tr("添加下载"), true);
}

fn render_message_manager_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, y_lift: i32) {
    let mw = (w * 92 / 100).clamp(460, 760);
    let mh = (h * 84 / 100).clamp(420, 640);
    let box_r = r((w - mw) / 2, (h - mh) / 2 + y_lift, mw, mh);
    p.shadow_modal(box_r, 14, c.dark);
    p.panel(box_r, 14, c.line, c.bg);
    ui::link(s, box_r, Noop);

    // Header
    p.text(r(box_r.x + 24, box_r.y + 18, 220, 26), tr("管理消息"), 18, BOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 44, box_r.y + 16, 28, 28), CloseModal, "x", 15);
    p.text(
        r(box_r.x + 24, box_r.y + 48, mw - 48, 20),
        tr("多选要移除的消息。删除用户消息会连同本轮回复处理；工具调用与结果会保持成组，避免模型请求损坏。"),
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
        s.inline_rect = r(sb.x + 10, sb.y + 8, sb.w - 20, 18);
    } else {
        let shown = if s.mm_filter.is_empty() { tr("搜索消息...") } else { &s.mm_filter };
        p.text(r(sb.x + 10, sb.y, sb.w - 20, sb.h), shown, 12, NORMAL, if s.mm_filter.is_empty() { c.muted } else { c.ink }, LEFT);
    }
    let mut bx = sb.right() + 8;
    ui::pill_btn(p, s, c, r(bx, ty, 96, 34), MsgMgrSelectFiltered, None, tr("选择筛选结果"), false);
    bx += 102;
    ui::pill_btn(p, s, c, r(bx, ty, 78, 34), MsgMgrClearSelection, None, tr("取消选择"), false);
    bx += 84;
    ui::pill_btn(p, s, c, r(bx, ty, 58, 34), MsgMgrRefresh, None, tr("刷新"), false);

    // Message list box
    let list_r = r(box_r.x + 24, ty + 46, mw - 48, mh - 78 - 46 - 148);
    p.panel(list_r, 9, c.line, c.bg);
    let q = s.mm_filter.to_lowercase();
    let filtered: Vec<ManagedMsg> = s
        .mm_items
        .iter()
        .filter(|m| q.is_empty() || m.content.to_lowercase().contains(&q) || m.role.to_lowercase().contains(&q))
        .cloned()
        .collect();
    p.with_clip(list_r.pad(2), |p| {
        if s.mm_loading {
            p.text(list_r, tr("正在加载消息列表…"), 12, NORMAL, c.muted, CENTER);
            return;
        }
        if filtered.is_empty() {
            p.text(list_r, tr("暂无可管理的消息"), 12, NORMAL, c.muted, CENTER);
            return;
        }
        let mut y = list_r.y + 4 - s.page_scroll;
        for m in &filtered {
            let row_h = 62;
            let row = r(list_r.x + 4, y, list_r.w - 8, row_h);
            if row.bottom() > list_r.y && row.y < list_r.bottom() {
                let checked = s.mm_selected.iter().any(|id| id == &m.id);
                let hot = ui::link(s, row, MsgMgrToggle(m.id.clone()));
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
                    "user" => tr("我"),
                    "assistant" => "AI",
                    _ => tr("工具"),
                };
                p.text(r(row.x + 38, row.y + 9, 100, 18), role_lbl, 12, SEMIBOLD, c.ink, LEFT);
                if m.excluded {
                    let ex = r(row.x + 76, row.y + 9, 76, 17);
                    p.round(ex, 4, c.raised);
                    p.text(ex, tr("已移出上下文"), 9, NORMAL, c.warn, CENTER);
                }
                let snippet = m.content.replace('\n', " ");
                p.text(r(row.x + 38, row.y + 30, row.w - 52, 22), &snippet, 12, NORMAL, c.sub, LEFT);
            }
            y += row_h + 4;
        }
    });

    // Scope dropdown
    let sc_y = list_r.bottom() + 12;
    let sc_b = r(box_r.x + 24, sc_y, mw - 48, 36);
    let h_sc = ui::link(s, sc_b, MsgMgrScopeToggle);
    p.panel(sc_b, 8, if h_sc { mix_color(c.ink, c.line, 0.72) } else { c.line }, c.bg);
    let sc_lbl = if s.mm_scope == "context" {
        tr("仅从原始上下文移除（保留聊天记录展示）")
    } else {
        tr("同时删除聊天记录和原始上下文")
    };
    p.text(r(sc_b.x + 14, sc_b.y, sc_b.w - 40, sc_b.h), sc_lbl, 12, NORMAL, c.ink, LEFT);
    p.icon("chevron-down", r(sc_b.right() - 24, sc_b.y + 12, 12, 12), c.muted);

    // Summary lines
    let sum_txt = if !s.mm_summary.is_empty() {
        s.mm_summary.clone()
    } else if s.mm_selected.is_empty() {
        tr("请选择要删除的消息。").to_owned()
    } else {
        crate::i18n::ui_format!("已选中 {} 条消息。", "{} messages selected", "{} Nachrichten ausgewählt", s.mm_selected.len())
    };
    p.text(r(box_r.x + 24, sc_b.bottom() + 10, mw - 48, 38), &sum_txt, 11, NORMAL, c.sub, WRAP);

    // Footer buttons: [取消] [删除所选消息]
    let fy = box_r.bottom() - 50;
    let del_b = r(box_r.right() - 134, fy, 110, 34);
    let can_del = !s.mm_selected.is_empty();
    let h_del = if can_del { ui::link(s, del_b, MsgMgrDelete) } else { false };
    p.round(
        del_b,
        7,
        if !can_del {
            mix_color(0xef4444, c.bg, 0.55)
        } else if h_del {
            0xdc2626
        } else {
            0xef4444
        },
    );
    p.text(del_b, tr("删除所选消息"), 12, MEDIUM, 0xffffff, CENTER);
    ui::pill_btn(p, s, c, r(del_b.x - 74, fy, 64, 34), CloseModal, None, tr("取消"), false);
}

fn render_remote_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, y_lift: i32) {
    let mw = 400.min(w - 32);
    let mh = 348;
    let box_r = r((w - mw) / 2, (h - mh) / 2 + y_lift, mw, mh);
    p.shadow_modal(box_r, 12, c.dark);
    p.panel(box_r, 12, c.line, c.bg);
    ui::link(s, box_r, Noop);

    p.icon("world", r(box_r.x + 20, box_r.y + 18, 16, 16), c.ink);
    p.text(r(box_r.x + 44, box_r.y, mw - 90, 50), tr("连接远程 WebUI"), 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(box_r.right() - 40, box_r.y + 11, 28, 28), CloseModal, "x", 14);
    p.fill(r(box_r.x + 1, box_r.y + 50, mw - 2, 1), c.line_light);

    let mut y = box_r.y + 64;
    for (lbl, target, ph, val, secret) in [
        (tr("远程地址"), InlineTarget::RemoteUrl, "http://192.168.1.100:3456", s.remote_input_url.clone(), false),
        (tr("访问密码"), InlineTarget::RemotePassword, tr("远程 WebUI 的访问密码"), s.remote_input_pw.clone(), true),
        (tr("TOTP 验证码（如远程启用了 2FA）"), InlineTarget::RemoteTotp, tr("可选"), s.remote_input_totp.clone(), false),
    ] {
        p.text(r(box_r.x + 20, y, mw - 40, 18), lbl, 12, MEDIUM, c.sub, LEFT);
        let ib = r(box_r.x + 20, y + 22, mw - 40, 34);
        let focused = s.inline_target.as_ref() == Some(&target);
        p.panel(ib, 7, if focused { c.accent } else { c.line }, c.surface);
        ui::link(s, ib, InlineFocus(target, val.clone()));
        if focused {
            s.inline_rect = r(ib.x + 10, ib.y + 8, ib.w - 20, 18);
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
    p.text(r(box_r.x + 20, y - 2, mw - 40, 32), tr("输入远程 WebUI 的地址和密码，连接后可远程操作对方的 Agent。"), 11, NORMAL, c.muted, WRAP);

    p.fill(r(box_r.x + 1, box_r.bottom() - 56, mw - 2, 1), c.line_light);
    ui::pill_btn(p, s, c, r(box_r.right() - 178, box_r.bottom() - 42, 72, 30), CloseModal, None, tr("取消"), false);
    if s.remote_url.is_empty() {
        ui::pill_btn(p, s, c, r(box_r.right() - 98, box_r.bottom() - 42, 78, 30), RemoteConnectSubmit, Some("plug"), tr("连接"), true);
    } else {
        ui::pill_btn(p, s, c, r(box_r.right() - 98, box_r.bottom() - 42, 78, 30), RemoteDisconnect, None, tr("断开"), false);
    }
}

pub fn palette_entries(s: &State) -> Vec<(&'static str, String, &'static str, &'static str, Action)> {
    let q = s.filter.to_lowercase();
    let quick: [(&str, &str, &str, Action); 5] = [
        (tr("新对话"), "plus", "", New),
        (tr("临时对话模式（不保存历史与记忆）"), "messages", "/temp", Temp),
        (tr("打开工作区"), "folder", "", WorkspacePick),
        (tr("切换侧栏"), "layout-sidebar", "Ctrl+B", Fold),
        (tr("上下文检查器"), "layout-sidebar-right", "Ctrl+I", ToggleInspector),
    ];
    let mut entries = Vec::new();
    for (lbl, ic, hint, act) in quick {
        if q.is_empty() || lbl.to_lowercase().contains(&q) {
            entries.push((tr("快捷命令"), lbl.to_owned(), ic, hint, act));
        }
    }
    for (idx, (lbl, ic, _)) in ui::PALETTE_ITEMS.iter().enumerate() {
        let lbl = tr(lbl);
        if q.is_empty() || lbl.to_lowercase().contains(&q) {
            entries.push((tr("导航"), lbl.to_owned(), ic, "", PaletteRun(idx)));
        }
    }
    for &idx in s.visible_sessions().iter().take(8) {
        let title = s.sessions[idx].title.clone();
        entries.push((tr("会话"), title, "history", "", Pick(idx)));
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
    s.search = r(box_r.x + 40, box_r.y + 12, pw - 96, 22);
    let kbd = r(box_r.right() - 48, box_r.y + 12, 34, 20);
    p.panel(kbd, 4, c.line, c.surface);
    p.mono_text(kbd, "ESC", 10, NORMAL, c.muted, CENTER);
    p.fill(r(box_r.x + 1, box_r.y + 45, pw - 2, 1), c.line_light);

    let entries = palette_entries(s);

    if entries.is_empty() {
        p.text(r(box_r.x, box_r.y + 46, pw, 80), tr("没有匹配的命令"), 12, NORMAL, c.muted, CENTER);
        return;
    }
    if s.cmd_selected >= entries.len() {
        s.cmd_selected = entries.len() - 1;
    }
    let mut y = box_r.y + 52;
    let mut last_group = "";
    p.with_clip(r(box_r.x + 1, box_r.y + 46, pw - 2, ph - 52), |p| {
        for (i, (grp, lbl, ic, hint, act)) in entries.into_iter().enumerate() {
            if grp != last_group {
                if y + 22 > box_r.bottom() - 8 {
                    break;
                }
                p.text(r(box_r.x + 16, y + 4, pw - 32, 16), grp, 10, SEMIBOLD, c.muted, LEFT);
                y += 22;
                last_group = grp;
            }
            if y + 32 > box_r.bottom() - 8 {
                break;
            }
            let rb = r(box_r.x + 6, y, pw - 12, 32);
            let hot = ui::link(s, rb, act);
            let active = i == s.cmd_selected || hot;
            if active {
                p.round(rb, 7, c.hover);
            }
            p.icon(ic, r(rb.x + 10, rb.y + 9, 14, 14), if active { c.ink } else { c.sub });
            p.text(r(rb.x + 33, rb.y, rb.w - 110, rb.h), &lbl, 12, NORMAL, if active { c.ink } else { c.sub }, LEFT);
            if !hint.is_empty() {
                let hw = p.width_of_face(hint, 10, NORMAL, true) + 12;
                let hr = r(rb.right() - 10 - hw, rb.y + 6, hw, 20);
                p.panel(hr, 4, c.line, c.surface);
                p.mono_text(hr, hint, 10, NORMAL, c.muted, CENTER);
            }
            y += 33;
        }
    });
}
