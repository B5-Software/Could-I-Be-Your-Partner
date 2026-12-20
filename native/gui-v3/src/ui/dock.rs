// SPDX-License-Identifier: GPL-3.0-or-later
//! Native dock panels (CAS math, SVG Canvas, Spreadsheet) and utility modals
//! (Tarot 3D/Spread view, Image Lightbox, SubAgent detail, Camera/Screen capture,
//! Onboarding wizard, Pending Session Recovery, Close-to-Tray). Zero WebView2.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui, ui_types::*};
use Action::*;

pub fn render_dock_panel(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    p.fill(area, c.bg);
    p.fill(r(area.x, area.y, 1, area.h), c.line);
    let title = match s.dock.active {
        DockPanel::Cas => tr("CAS 数学计算"),
        DockPanel::Canvas => tr("SVG 画布"),
        DockPanel::Spreadsheet => tr("电子表格"),
        DockPanel::None => return,
    };
    p.text(r(area.x + 14, area.y + 8, area.w - 100, 26), title, 13, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(area.right() - 62, area.y + 7, 26, 26), DockMinimize, "minus", 13);
    ui::icon_btn(p, s, c, r(area.right() - 34, area.y + 7, 26, 26), DockClose, "x", 13);
    p.fill(r(area.x, area.y + 40, area.w, 1), c.line_light);
    let body = r(area.x + 10, area.y + 48, area.w - 20, area.h - 56);
    match s.dock.active {
        DockPanel::Cas => render_cas(p, s, c, body),
        DockPanel::Canvas => render_canvas_panel(p, s, c, body),
        DockPanel::Spreadsheet => render_spreadsheet(p, s, c, body),
        DockPanel::None => {}
    }
}

fn render_cas(p: &mut Canvas, s: &mut State, c: Colors, b: R) {
    let tw = (b.w - 8) / 3;
    for (i, lbl) in [tr("笔记本"), tr("2D 绘图"), tr("3D 曲面")].into_iter().enumerate() {
        ui::pill_btn(p, s, c, r(b.x + i as i32 * (tw + 4), b.y, tw, 26), CasTab(i as u8), None, lbl, s.dock.cas_tab == i as u8);
    }
    let y = b.y + 34;
    let target = match s.dock.cas_tab {
        1 => InlineTarget::CasPlot2d,
        2 => InlineTarget::CasPlot3d,
        _ => InlineTarget::CasExpr,
    };
    let val = if s.dock.cas_tab == 0 { s.dock.cas_expr.clone() } else { s.dock.cas_plot_expr.clone() };
    let inp = r(b.x, y, b.w - 66, 30);
    let focused = s.inline_target.as_ref() == Some(&target);
    p.panel(inp, 6, if focused { c.accent } else { c.line }, c.surface);
    ui::link(s, inp, InlineFocus(target, val.clone()));
    if focused {
        s.inline_rect = r(inp.x + 8, inp.y + 6, inp.w - 16, 18);
    } else {
        let ph = match s.dock.cas_tab { 1 => "sin(x), x^2", 2 => "sin(x)*cos(y)", _ => tr("diff(x^3, x) 或 solve(...)") };
        p.mono_text(inp.pad(6), if val.is_empty() { ph } else { &val }, 11, NORMAL, if val.is_empty() { c.muted } else { c.ink }, LEFT);
    }
    ui::pill_btn(p, s, c, r(inp.right() + 6, y, 60, 30), CasEval, None, if s.dock.cas_tab == 0 { tr("计算") } else { tr("绘制") }, true);
    let cy = y + 38;
    if s.dock.cas_tab == 0 {
        let chips = ["simplify", "diff", "integrate", "solve", "factor", "limit", "series"];
        let mut cx = b.x;
        for chip in chips {
            let cw = p.width_of(chip, 10, NORMAL) + 14;
            if cx + cw > b.right() { break; }
            ui::pill_btn(p, s, c, r(cx, cy, cw, 22), CasQuick(chip.into()), None, chip, false);
            cx += cw + 4;
        }
        let out_r = r(b.x, cy + 30, b.w, (b.bottom() - cy - 68).max(80));
        p.panel(out_r, 8, c.line_light, c.surface);
        p.mono_text(out_r.pad(10), if s.dock.cas_output.is_empty() { tr("输入数学表达式并点击计算") } else { &s.dock.cas_output }, 12, NORMAL, c.ink, WRAP);
        ui::pill_btn(p, s, c, r(b.x, b.bottom() - 30, 88, 28), CasClear, None, tr("清空场景"), false);
        if !s.dock.cas_steps.is_empty() {
            ui::pill_btn(p, s, c, r(b.x + 96, b.bottom() - 30, 96, 28), CasToggleSteps, None, if s.dock.cas_steps_open { tr("隐藏步骤") } else { tr("查看步骤") }, false);
        }
    } else {
        let plot_r = r(b.x, cy, b.w, (b.h - 160).max(160));
        let series: Vec<PlotSeries> = s
            .dock
            .cas_objects
            .iter()
            .filter(|o| !o.points.is_empty())
            .map(|o| PlotSeries {
                color: parse_hex_or_accent(&o.color, c.accent),
                points: o.points.clone(),
            })
            .collect();
        p.draw_polyline_plot(plot_r, &series, s.dock.cas_x_bounds, s.dock.cas_y_bounds, c);
        let mut oy = plot_r.bottom() + 8;
        ui::pill_btn(p, s, c, r(b.x, oy, 70, 24), CasZoom(75), Some("zoom-in"), tr("放大"), false);
        ui::pill_btn(p, s, c, r(b.x + 76, oy, 70, 24), CasZoom(135), Some("zoom-out"), tr("缩小"), false);
        ui::pill_btn(p, s, c, r(b.x + 152, oy, 70, 24), CasResetView, None, tr("复位"), false);
        ui::pill_btn(p, s, c, r(b.right() - 70, oy, 70, 24), CasClear, None, tr("清空"), false);
        oy += 32;
        let objs = s.dock.cas_objects.clone();
        for obj in objs.iter().take(4) {
            if oy + 26 > b.bottom() { break; }
            p.panel(r(b.x, oy, b.w, 24), 5, c.line_light, c.surface);
            p.mono_text(r(b.x + 8, oy, b.w - 40, 24), &obj.expr, 11, NORMAL, c.ink, LEFT);
            ui::icon_btn(p, s, c, r(b.right() - 24, oy + 2, 20, 20), CasDelete(obj.id.clone()), "x", 11);
            oy += 28;
        }
    }
}

fn render_canvas_panel(p: &mut Canvas, s: &mut State, c: Colors, b: R) {
    let view = r(b.x, b.y, b.w, (b.h - 42).max(120));
    p.panel(view, 8, c.line, 0xffffff);
    if s.dock.canvas_svg.is_empty() {
        p.text(view, tr("画布为空，Agent 绘制的 SVG 图形将在此实时显示"), 12, NORMAL, c.muted, CENTER_WRAP);
    } else {
        p.draw_svg_doc("dock-canvas", &s.dock.canvas_svg, view.pad(6));
    }
    let fy = b.bottom() - 32;
    p.text(r(b.x, fy, b.w - 170, 28), &crate::i18n::ui_format!("{} 个图形对象", "{} objects", "{} Objekte", s.dock.canvas_count), 11, NORMAL, c.muted, LEFT);
    ui::pill_btn(p, s, c, r(b.right() - 160, fy, 76, 28), CanvasClear, None, tr("清空"), false);
    ui::pill_btn(p, s, c, r(b.right() - 78, fy, 78, 28), CanvasExport, Some("file-export"), tr("导出"), true);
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
        s.inline_rect = fx.pad(5);
    } else {
        p.mono_text(fx.pad(6), if s.dock.ss_formula.is_empty() { tr("输入数值或公式…") } else { &s.dock.ss_formula }, 11, NORMAL, c.ink, LEFT);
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
    ui::pill_btn(p, s, c, r(b.x, fy, 88, 28), SsImport, Some("file-import"), tr("导入表格"), false);
    ui::pill_btn(p, s, c, r(b.x + 96, fy, 88, 28), SsExport, Some("file-export"), tr("导出表格"), true);
}

pub fn render_tarot(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 48).clamp(360, 680);
    let mh = (h - 72).clamp(300, 480);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 14, c.dark);
    p.panel(card, 14, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 20, card.y + 12, mw - 160, 32), tr("命运塔罗牌"), 16, SEMIBOLD, c.ink, LEFT);
    ui::pill_btn(p, s, c, r(card.right() - 140, card.y + 14, 92, 28), TarotDraw, Some("sparkles"), tr("重新抽牌"), true);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 14, 28, 28), CloseModal, "x", 15);
    p.fill(r(card.x + 1, card.y + 52, mw - 2, 1), c.line_light);
    if s.chat_ext.tarot_cards.is_empty() {
        p.text(r(card.x + 24, card.y + 120, mw - 48, 30), if s.tarot.is_empty() { tr("点击右上角抽取一张塔罗牌") } else { &s.tarot }, 14, NORMAL, c.muted, CENTER);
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
            p.text(r(cb.x + 12, cb.y + cb.h / 2 + 12, cw - 24, 24), tr("点击翻开牌面"), 12, MEDIUM, c.sub, CENTER);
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
    ui::pill_btn(p, s, c, r(card.right() - 122, card.y + 11, 74, 28), ImageAction("save"), Some("download"), tr("保存"), false);
    ui::pill_btn(p, s, c, r(card.right() - 196, card.y + 11, 68, 28), ImageAction("zoom-reset"), Some("zoom-reset"), tr("适应"), false);
    ui::icon_btn(p, s, c, r(card.right() - 228, card.y + 11, 28, 28), ImageAction("zoom-in"), "zoom-in", 14);
    ui::icon_btn(p, s, c, r(card.right() - 258, card.y + 11, 28, 28), ImageAction("zoom-out"), "zoom-out", 14);
    let vp = r(card.x + 12, card.y + 48, mw - 24, mh - 82);
    s.media.viewport = vp;
    p.fill(vp, if c.dark { 0x0b0e14 } else { 0xf1f5f9 });
    if let Some(preview) = &s.media.preview {
        let image = &preview.bitmap;
        p.draw_bitmap(image, vp, 6, s.media.zoom, (s.media.pan_x, s.media.pan_y));
        let details = format!("{} × {} px    ·    {:.1} KiB    ·    {:.0}%    ·    {}", image.width(), image.height(),
            preview.original.len() as f32 / 1024., s.media.zoom * 100., tr("滚轮缩放，拖动平移"));
        p.text(r(vp.x, vp.bottom() + 5, vp.w, 22), &details, 12, NORMAL, c.sub, CENTER);
    } else if s.media.loading {
        p.text(vp, tr("正在加载…"), 12, NORMAL, c.muted, CENTER);
    } else {
        p.text(vp, tr("无法预览该图片格式"), 12, NORMAL, c.muted, CENTER);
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
    p.with_clip(log_r.pad(8), |p| {
        draw_markdown(p, log_r.x + 10, log_r.y + 10 - s.page_scroll, log_r.w - 20, &s.chat_ext.sub_agent_log, c);
    });
}

pub fn render_camera(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = 460.min(w - 32);
    let mh = 270;
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.icon("camera", r(card.x + 20, card.y + 16, 16, 16), c.ink);
    p.text(r(card.x + 44, card.y + 10, mw - 90, 28), tr("添加图片 / 屏幕截图"), 15, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);
    p.text(r(card.x + 20, card.y + 52, mw - 40, 36), tr("纯 Rust 原生捕获，不启动浏览器引擎。可直接截取屏幕、粘贴剪贴板图片或选择本地图像文件。"), 12, NORMAL, c.sub, WRAP);
    let bw = (mw - 48) / 3;
    ui::pill_btn(p, s, c, r(card.x + 20, card.y + 114, bw, 68), CameraCapture("screen"), Some("scan"), tr("截取屏幕"), true);
    ui::pill_btn(p, s, c, r(card.x + 24 + bw, card.y + 114, bw, 68), CameraCapture("clipboard"), Some("clipboard"), tr("粘贴图片"), false);
    ui::pill_btn(p, s, c, r(card.x + 28 + bw * 2, card.y + 114, bw, 68), CameraCapture("file"), Some("photo-plus"), tr("选择图片"), false);
    ui::pill_btn(p, s, c, r(card.right() - 92, card.bottom() - 44, 72, 30), CloseModal, None, tr("关闭"), false);
}

pub fn render_onboarding(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = 540.min(w - 32);
    let mh = 420;
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 14, c.dark);
    p.panel(card, 14, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 24, card.y + 18, mw - 120, 28), tr("欢迎使用 CIBYP · 快速配置"), 17, BOLD, c.ink, LEFT);
    p.text(r(card.x + 24, card.y + 48, mw - 48, 20), &crate::i18n::ui_format!("第 {} / 3 步", "Step {} / 3", "Schritt {} / 3", s.onboarding.step + 1), 12, NORMAL, c.muted, LEFT);
    let by = card.y + 84;
    match s.onboarding.step {
        0 => {
            p.text(r(card.x + 24, by, mw - 48, 20), tr("AI 助手名称"), 12, MEDIUM, c.sub, LEFT);
            let b = r(card.x + 24, by + 26, mw - 48, 34);
            p.panel(b, 7, c.line, c.surface);
            ui::link(s, b, OnboardingField("ai_name"));
            p.text(b.pad(8), if s.onboarding.ai_name.is_empty() { "Partner" } else { &s.onboarding.ai_name }, 12, NORMAL, c.ink, LEFT);
            p.text(r(card.x + 24, by + 74, mw - 48, 20), tr("个性说明"), 12, MEDIUM, c.sub, LEFT);
            let b2 = r(card.x + 24, by + 100, mw - 48, 34);
            p.panel(b2, 7, c.line, c.surface);
            ui::link(s, b2, OnboardingField("ai_personality"));
            p.text(b2.pad(8), if s.onboarding.ai_personality.is_empty() { tr("温暖、专业、高效") } else { &s.onboarding.ai_personality }, 12, NORMAL, c.ink, LEFT);
        }
        1 => {
            p.text(r(card.x + 24, by, mw - 48, 20), tr("你的称呼"), 12, MEDIUM, c.sub, LEFT);
            let b = r(card.x + 24, by + 26, mw - 48, 34);
            p.panel(b, 7, c.line, c.surface);
            ui::link(s, b, OnboardingField("user_name"));
            p.text(b.pad(8), if s.onboarding.user_name.is_empty() { tr("请输入你的名字") } else { &s.onboarding.user_name }, 12, NORMAL, c.ink, LEFT);
        }
        _ => {
            p.text(r(card.x + 24, by, mw - 48, 20), tr("模型提供方"), 12, MEDIUM, c.sub, LEFT);
            let provs = ["openai-compat", "anthropic-compat", "opencode-zen"];
            let pw = (mw - 60) / 3;
            for (i, pr) in provs.into_iter().enumerate() {
                ui::pill_btn(p, s, c, r(card.x + 24 + i as i32 * (pw + 6), by + 24, pw, 28), OnboardingProvider(pr.into()), None, pr, s.onboarding.provider == pr);
            }
            p.text(r(card.x + 24, by + 68, mw - 48, 20), tr("API 地址"), 12, MEDIUM, c.sub, LEFT);
            let b1 = r(card.x + 24, by + 92, mw - 48, 32);
            p.panel(b1, 6, c.line, c.surface);
            ui::link(s, b1, OnboardingField("api_url"));
            p.text(b1.pad(8), &s.onboarding.api_url, 12, NORMAL, c.ink, LEFT);
            p.text(r(card.x + 24, by + 136, mw - 48, 20), tr("API 密钥"), 12, MEDIUM, c.sub, LEFT);
            let b2 = r(card.x + 24, by + 160, mw - 48, 32);
            p.panel(b2, 6, c.line, c.surface);
            ui::link(s, b2, OnboardingField("api_key"));
            p.text(b2.pad(8), if s.onboarding.api_key.is_empty() { tr("点击输入密钥") } else { "••••••" }, 12, NORMAL, c.ink, LEFT);
            p.text(r(card.x + 24, by + 204, mw - 48, 20), tr("模型 ID"), 12, MEDIUM, c.sub, LEFT);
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
    ui::pill_btn(p, s, c, r(card.x + 24, fy + 10, 72, 32), OnboardingAction("skip"), None, tr("跳过"), false);
    if s.onboarding.step > 0 {
        ui::pill_btn(p, s, c, r(card.right() - 196, fy + 10, 76, 32), OnboardingAction("prev"), None, tr("上一步"), false);
    }
    if s.onboarding.step < 2 {
        ui::pill_btn(p, s, c, r(card.right() - 110, fy + 10, 86, 32), OnboardingAction("next"), None, tr("下一步"), true);
    } else {
        ui::pill_btn(p, s, c, r(card.right() - 110, fy + 10, 86, 32), OnboardingAction("finish"), None, tr("完成"), true);
    }
}

pub fn render_pending_recovery(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = 480.min(w - 32);
    let mh = 300;
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 20, card.y + 14, mw - 40, 28), tr("恢复未完成的会话"), 16, SEMIBOLD, c.ink, LEFT);
    p.text(r(card.x + 20, card.y + 46, mw - 40, 20), tr("检测到上次异常退出前的活跃会话："), 12, NORMAL, c.sub, LEFT);
    let list = r(card.x + 20, card.y + 74, mw - 40, 152);
    p.panel(list, 8, c.line_light, c.surface);
    for (i, item) in s.pending_recovery.iter().take(4).enumerate() {
        p.text(r(list.x + 12, list.y + 8 + i as i32 * 34, list.w - 24, 24), &format!("[{}] {}", item.mode, item.title), 12, NORMAL, c.ink, LEFT);
    }
    let fy = card.bottom() - 52;
    ui::pill_btn(p, s, c, r(card.right() - 190, fy + 10, 76, 32), PendingRecoveryAction("clear"), None, tr("忽略"), false);
    ui::pill_btn(p, s, c, r(card.right() - 106, fy + 10, 86, 32), PendingRecoveryAction("resume"), None, tr("全部恢复"), true);
}

pub fn render_close_to_tray(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = 420.min(w - 32);
    let mh = 190;
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 20, card.y + 16, mw - 40, 28), tr("关闭窗口"), 16, SEMIBOLD, c.ink, LEFT);
    p.text(r(card.x + 20, card.y + 52, mw - 40, 42), tr("是否将窗口隐藏到系统托盘继续在后台运行？"), 12, NORMAL, c.sub, WRAP);
    let bw = (mw - 60) / 4;
    for (i, (act, lbl, prim)) in [("cancel", tr("取消"), false), ("never", tr("直接退出"), false), ("once", tr("隐藏一次"), false), ("always", tr("总是隐藏"), true)].into_iter().enumerate() {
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
        s.inline_rect = r(sb.x + 30, sb.y + 8, sb.w - 40, 18);
    } else {
        p.text(r(sb.x + 30, sb.y, sb.w - 40, sb.h), if s.code_ext.quick_query.is_empty() { tr("输入文件名快速打开…") } else { &s.code_ext.quick_query }, 12, NORMAL, c.muted, LEFT);
    }
    let list = r(card.x + 12, card.y + 54, mw - 24, mh - 66);
    if s.code_ext.quick_results.is_empty() {
        p.text(list, tr("输入关键词搜索工作区文件"), 12, NORMAL, c.muted, CENTER);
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
