// SPDX-License-Identifier: GPL-3.0-or-later
//! Universal native renderer for rich structured sections (tabs, KPIs, toolbar,
//! charts, QR codes, avatar grids, multi-action cards, log viewers, pagination).
use crate::i18n::tr;
use crate::{paint::*, state::*, ui, ui_types::*};
use Action::*;

pub fn render_into(
    p: &mut Canvas,
    s: &mut State,
    c: Colors,
    clip: R,
    y0: i32,
    section: &RichSection,
    owner_key: &str,
) -> i32 {
    let mut y = y0;
    let w = clip.w;
    let x = clip.x;
    let visible = |top: i32, h: i32| top + h > clip.y && top < clip.bottom();

    // Header / Refresh
    if !section.title.is_empty() {
        if visible(y, 28) {
            p.text(r(x + 2, y, (w - 108).max(40), 28), &section.title, 13, SEMIBOLD, c.ink, LEFT);
            if !section.loading {
                ui::pill_btn(
                    p,
                    s,
                    c,
                    r(x + w - 96, y, 96, 26),
                    SettingsSectionLoad(owner_key.into()),
                    Some("refresh"),
                    tr("刷新"),
                    false,
                );
            }
        }
        y += 34;
    }

    // Sub-tabs
    if !section.tabs.is_empty() {
        let mut tx = x;
        let mut ty = y;
        for tab in &section.tabs {
            let tw = (p.width_of(&tab.label, 11, MEDIUM) + 22).clamp(56, w.max(60));
            if tx > x && tx + tw > x + w {
                tx = x;
                ty += 32;
            }
            if visible(ty, 27) {
                ui::pill_btn(
                    p,
                    s,
                    c,
                    r(tx, ty, tw, 27),
                    SectionTab(owner_key.into(), tab.id.clone()),
                    None,
                    &tab.label,
                    section.active_tab == tab.id,
                );
            }
            tx += tw + 5;
        }
        y = ty + 35;
    }

    // Status or error banner
    let banner = if !section.error.is_empty() {
        (section.error.as_str(), c.danger)
    } else if section.loading {
        (tr("正在加载…"), c.accent)
    } else if !section.status.is_empty() {
        (section.status.as_str(), c.sub)
    } else {
        ("", c.muted)
    };
    if !banner.0.is_empty() {
        if visible(y, 26) {
            p.panel(r(x, y, w, 26), 6, c.line_light, c.surface);
            p.text(r(x + 10, y, w - 20, 26), banner.0, 11, NORMAL, banner.1, LEFT);
        }
        y += 32;
    }

    // Search + toolbar row
    if section.searchable || !section.toolbar.is_empty() {
        let mut bx = x;
        let mut by = y;
        if section.searchable {
            let sw = (w / 2).clamp(130, 260);
            let sb = r(bx, by, sw, 28);
            let target = InlineTarget::SectionSearch(owner_key.into());
            let focused = s.inline_target.as_ref() == Some(&target);
            if visible(by, 28) {
                p.panel(sb, 6, if focused { c.accent } else { c.line }, c.bg);
                p.icon("search", r(sb.x + 8, sb.y + 7, 13, 13), c.muted);
                ui::link(s, sb, InlineFocus(target, section.query.clone()));
                if focused {
                    s.inline_rect = r(sb.x + 26, sb.y + 6, sb.w - 32, 16);
                } else {
                    let shown = if section.query.is_empty() { tr("搜索筛选…") } else { &section.query };
                    p.text(r(sb.x + 26, sb.y, sb.w - 32, sb.h), shown, 11, NORMAL, if section.query.is_empty() { c.muted } else { c.ink }, LEFT);
                }
            }
            bx += sw + 6;
        }
        for btn in &section.toolbar {
            let bw = (p.width_of(&btn.label, 11, MEDIUM) + if btn.icon.is_empty() { 20 } else { 36 }).clamp(54, w.max(60));
            if bx > x && bx + bw > x + w {
                bx = x;
                by += 33;
            }
            if visible(by, 28) {
                let bb = r(bx, by, bw, 28);
                let act = if btn.disabled {
                    Noop
                } else {
                    SettingsSectionAction(owner_key.into(), btn.action.clone(), btn.target.clone())
                };
                if btn.danger {
                    let hot = ui::link(s, bb, act);
                    p.round(bb, 7, if hot { mix_color(c.danger, 0x000000, 0.14) } else { c.danger });
                    p.text(bb, &btn.label, 11, MEDIUM, 0xffffff, CENTER);
                } else {
                    ui::pill_btn(p, s, c, bb, act, None, &btn.label, btn.primary || btn.active);
                }
            }
            bx += bw + 6;
        }
        y = by + 36;
    }

    // KPI grid
    if !section.kpis.is_empty() {
        let cols = if w >= 600 { 4 } else if w >= 380 { 2 } else { 1 };
        let kw = (w - (cols - 1) * 8) / cols;
        for (i, kpi) in section.kpis.iter().enumerate() {
            let col = i as i32 % cols;
            let row = i as i32 / cols;
            let kh = if kpi.progress.is_some() { 68 } else { 58 };
            let ky = y + row * (kh + 8);
            if visible(ky, kh) {
                let kb = r(x + col * (kw + 8), ky, kw, kh);
                p.panel(kb, 7, c.line_light, c.surface);
                p.text(r(kb.x + 10, kb.y + 6, kb.w - 20, 16), &kpi.label, 10, NORMAL, c.muted, LEFT);
                let vc = if kpi.tone.is_empty() { c.ink } else { tone_color(&kpi.tone, c) };
                p.mono_text(r(kb.x + 10, kb.y + 23, kb.w - 20, 20), &kpi.value, 13, SEMIBOLD, vc, LEFT);
                if !kpi.sub.is_empty() {
                    p.text(r(kb.x + 10, kb.y + 42, kb.w - 20, 14), &kpi.sub, 9, NORMAL, c.muted, LEFT);
                }
                if let Some(pct) = kpi.progress {
                    p.progress_bar(r(kb.x + 10, kb.bottom() - 9, kb.w - 20, 4), pct, c.raised, vc);
                }
            }
        }
        let rows_n = (section.kpis.len() as i32 + cols - 1) / cols;
        let kh = if section.kpis.iter().any(|k| k.progress.is_some()) { 68 } else { 58 };
        y += rows_n * (kh + 8) + 2;
    }

    // Visual chart widget
    if let Some(chart) = &section.chart {
        y = draw_chart(p, s, c, clip, x, y, w, chart, owner_key);
    }

    // Markdown block (e.g., update changelog)
    if !section.markdown.is_empty() {
        let mh = measure_markdown(p, &section.markdown, w - 20) + 18;
        if visible(y, mh) {
            p.panel(r(x, y, w, mh), 8, c.line_light, c.surface);
            draw_markdown(p, x + 10, y + 9, w - 20, &section.markdown, c);
        }
        y += mh + 10;
    }

    // Log / monospace viewer
    if let Some(viewer) = &section.viewer {
        y = draw_viewer(p, s, c, clip, x, y, w, viewer, owner_key);
    }

    // Rows
    if section.rows.is_empty() && !section.loading && section.kpis.is_empty() && section.chart.is_none() && section.viewer.is_none() && section.markdown.is_empty() {
        if visible(y, 28) {
            p.text(r(x + 2, y, w - 4, 28), tr("暂无记录"), 12, NORMAL, c.muted, LEFT);
        }
        y += 32;
    }
    for row in &section.rows {
        let has_prog = row.progress.is_some();
        let rh = if has_prog { 68 } else { 58 };
        if visible(y, rh) {
            let b = r(x, y, w, rh);
            p.panel(b, 7, if row.selected { c.accent } else { c.line_light }, if row.selected { c.tint } else { c.surface });
            let mut lx = b.x + 12;
            if section.multi_select {
                let chk = r(lx, b.y + 20, 16, 16);
                ui::link(s, chk, SectionRowSelect(owner_key.into(), row.id.clone()));
                p.panel(chk, 4, if row.selected { c.accent } else { c.line }, if row.selected { c.accent } else { c.bg });
                if row.selected {
                    p.icon("check", chk.center(11), 0xffffff);
                }
                lx += 24;
            }
            let mut rx = b.right() - 10;
            if let Some(on) = row.toggle {
                rx -= 44;
                let sw = r(rx, b.y + (b.h - 22) / 2, 40, 22);
                ui::link(s, sw, SettingsSectionAction(owner_key.into(), row.toggle_action.clone(), row.id.clone()));
                p.toggle_switch(sw, on, c);
                rx -= 6;
            }
            for btn in row.actions.iter().rev() {
                let bw = (p.width_of(&btn.label, 11, MEDIUM) + 18).clamp(48, 120);
                rx -= bw + 5;
                let bb = r(rx, b.y + (b.h - 26) / 2, bw, 26);
                let act = if btn.disabled {
                    Noop
                } else {
                    SettingsSectionAction(owner_key.into(), btn.action.clone(), btn.target.clone())
                };
                if btn.danger {
                    let hot = ui::link(s, bb, act);
                    p.round(bb, 6, if hot { mix_color(c.danger, 0x000000, 0.14) } else { c.danger });
                    p.text(bb, &btn.label, 11, MEDIUM, 0xffffff, CENTER);
                } else {
                    ui::pill_btn(p, s, c, bb, act, None, &btn.label, btn.primary || btn.active);
                }
            }
            let tw = (rx - lx - 8).max(40);
            let mut title_w = tw;
            if !row.badge.is_empty() {
                let bgw = (p.width_of(&row.badge, 10, MEDIUM) + 12).min(120);
                title_w = (tw - bgw - 8).max(20);
                let badge_r = r(lx + p.width_of(&row.label, 12, MEDIUM).min(title_w) + 6, b.y + 9, bgw, 17);
                if badge_r.right() <= rx - 4 {
                    let tc = if row.tone.is_empty() { c.sub } else { tone_color(&row.tone, c) };
                    p.round(badge_r, 4, mix_color(tc, c.surface, 0.85));
                    p.text(badge_r, &row.badge, 10, MEDIUM, tc, CENTER);
                }
            }
            p.text(r(lx, b.y + 7, title_w, 20), &row.label, 12, MEDIUM, c.ink, LEFT);
            p.text(r(lx, b.y + 29, tw, 18), &row.detail, 11, NORMAL, c.muted, LEFT);
            if let Some(pct) = row.progress {
                let tc = if row.tone.is_empty() { c.accent } else { tone_color(&row.tone, c) };
                p.progress_bar(r(lx, b.bottom() - 11, tw, 4), pct, c.raised, tc);
            }
        }
        y += rh + 6;
    }

    if section.has_more {
        if visible(y, 32) {
            ui::pill_btn(
                p,
                s,
                c,
                r(x + (w - 132) / 2, y + 2, 132, 28),
                SettingsSectionAction(owner_key.into(), "load-more".into(), section.next_cursor.clone()),
                None,
                tr("加载更多"),
                false,
            );
        }
        y += 38;
    }
    y + 6
}

#[allow(clippy::too_many_arguments)]
fn draw_chart(
    p: &mut Canvas,
    s: &mut State,
    c: Colors,
    clip: R,
    x: i32,
    y: i32,
    w: i32,
    chart: &RichChart,
    owner_key: &str,
) -> i32 {
    let vis = |top: i32, h: i32| top + h > clip.y && top < clip.bottom();
    match chart.kind.as_str() {
        "bars" => {
            let h = 156;
            if vis(y, h) {
                p.bar_chart(r(x, y, w, h), &chart.labels, &chart.values, &chart.unit, c);
            }
            y + h + 10
        }
        "rings" => {
            let n = chart.rings.len().max(1) as i32;
            let rw = (w - (n - 1) * 8) / n;
            let h = 128;
            if vis(y, h) {
                for (i, rg) in chart.rings.iter().enumerate() {
                    let col = if rg.tone.is_empty() { c.accent } else { tone_color(&rg.tone, c) };
                    p.ring_gauge(r(x + i as i32 * (rw + 8), y, rw, h), rg.pct, &rg.title, &rg.sub, col, c);
                }
            }
            y + h + 10
        }
        "stacked" => {
            let h = 48;
            if vis(y, h) {
                let segs: Vec<(f32, Ink)> = chart.segments.iter().map(|sg| (sg.value, parse_hex_or_accent(&sg.color, c.accent))).collect();
                p.stacked_bar(r(x, y, w, 14), &segs, c);
                let mut lx = x;
                for sg in chart.segments.iter().take(6) {
                    let col = parse_hex_or_accent(&sg.color, c.accent);
                    let lw = p.width_of(&sg.label, 10, NORMAL) + 18;
                    if lx + lw > x + w { break; }
                    p.round(r(lx, y + 24, 8, 8), 2, col);
                    p.text(r(lx + 12, y + 20, lw - 12, 16), &sg.label, 10, NORMAL, c.sub, LEFT);
                    lx += lw + 8;
                }
            }
            y + h + 6
        }
        "activity" => {
            let h = 92;
            if vis(y, h) {
                let cells: Vec<(String, Ink)> = chart.cells.iter().map(|sg| (sg.label.clone(), parse_hex_or_accent(&sg.color, c.accent))).collect();
                p.activity_grid(r(x, y, w, h), &cells, c);
            }
            y + h + 10
        }
        "observatory" => {
            let h = 152;
            if vis(y, h) {
                p.draw_entropy_observatory(r(x, y, w, h), chart.bits_ratio, chart.shannon, &chart.source, chart.seed, c);
            }
            y + h + 10
        }
        "qr" => {
            let h = 154;
            if vis(y, h) {
                p.qr_matrix(r(x, y, 144, 144), &chart.qr_rows, c);
                p.text(r(x + 158, y + 18, (w - 158).max(40), 22), &chart.title, 12, MEDIUM, c.ink, LEFT);
                p.mono_text(r(x + 158, y + 48, (w - 158).max(40), 24), &chart.secret, 11, NORMAL, c.sub, LEFT);
            }
            y + h + 6
        }
        "avatar_grid" => {
            let cols = (w / 92).max(3) as usize;
            let cw = (w - (cols - 1) as i32 * 8) / cols as i32;
            for (i, av) in chart.avatars.iter().enumerate() {
                let col = (i % cols) as i32;
                let row = (i / cols) as i32;
                let cy = y + row * 72;
                if vis(cy, 64) {
                    let b = r(x + col * (cw + 8), cy, cw, 64);
                    let hot = ui::link(s, b, SettingsSectionAction(owner_key.into(), "avatar-frame".into(), av.id.clone()));
                    p.panel(b, 7, if av.active { c.accent } else { c.line_light }, if av.active { c.tint } else if hot { c.hover } else { c.surface });
                    if !av.svg.is_empty() {
                        p.draw_svg_doc(&av.id, &av.svg, r(b.x + (b.w - 30) / 2, b.y + 6, 30, 30));
                    } else {
                        p.icon("sparkles", r(b.x + (b.w - 22) / 2, b.y + 10, 22, 22), if av.active { c.accent } else { c.muted });
                    }
                    p.text(r(b.x + 4, b.y + 42, b.w - 8, 16), &av.label, 10, NORMAL, c.ink, CENTER);
                }
            }
            let rows_n = chart.avatars.len().div_ceil(cols);
            y + rows_n as i32 * 72 + 8
        }
        _ => y,
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_viewer(
    p: &mut Canvas,
    s: &mut State,
    c: Colors,
    clip: R,
    x: i32,
    y: i32,
    w: i32,
    viewer: &LogViewerState,
    owner_key: &str,
) -> i32 {
    let mut yy = y;
    // File selector pills
    if !viewer.files.is_empty() {
        let mut fx = x;
        for f in &viewer.files {
            let label = if f.is_empty() { tr("最近日志") } else { f };
            let fw = (p.width_of(label, 10, NORMAL) + 20).clamp(64, 180);
            if fx + fw > x + w { fx = x; yy += 29; }
            if yy + 24 > clip.y && yy < clip.bottom() {
                ui::pill_btn(p, s, c, r(fx, yy, fw, 24), SettingsSectionAction(owner_key.into(), "log-file".into(), f.clone()), None, label, viewer.selected_file == *f);
            }
            fx += fw + 5;
        }
        yy += 30;
    }
    // Level filters + search
    let mut lx = x;
    for (lvl, label) in [("all", tr("全部")), ("debug", tr("调试")), ("info", tr("信息")), ("warn", tr("警告")), ("error", tr("错误"))] {
        let lw = (p.width_of(label, 12, MEDIUM) + 18).max(48);
        if lx + lw > x + w { lx = x; yy += 29; }
        if yy + 24 > clip.y && yy < clip.bottom() {
            ui::pill_btn(p, s, c, r(lx, yy, lw, 24), SettingsSectionAction(owner_key.into(), "log-level".into(), lvl.into()), None, label, viewer.level == lvl);
        }
        lx += lw + 4;
    }
    if lx + 92 > x + w { lx = x; yy += 29; }
    let sb = r(lx + 4, yy, (x + w - lx - 4).max(70), 24);
    if yy + 24 > clip.y && yy < clip.bottom() {
        let focused = s.inline_target == Some(InlineTarget::ViewerSearch);
        p.panel(sb, 5, if focused { c.accent } else { c.line }, c.bg);
        ui::link(s, sb, InlineFocus(InlineTarget::ViewerSearch, viewer.search.clone()));
        if focused {
            s.inline_rect = r(sb.x + 6, sb.y + 4, sb.w - 12, 16);
        } else {
            p.text(sb.pad(6), if viewer.search.is_empty() { tr("关键词过滤") } else { &viewer.search }, 10, NORMAL, c.muted, LEFT);
        }
    }
    yy += 30;
    let vh = 220;
    if yy + vh > clip.y && yy < clip.bottom() {
        let box_r = r(x, yy, w, vh);
        p.panel(box_r, 7, c.line, if c.dark { 0x0f1219 } else { 0xf8fafc });
        if viewer.lines.is_empty() {
            p.text(box_r, tr("暂无匹配的日志行"), 11, NORMAL, c.muted, CENTER);
        } else {
            let mut ly = box_r.y + 6;
            for line in viewer.lines.iter().rev().take(12).rev() {
                if ly + 17 > box_r.bottom() { break; }
                let col = match line.level.as_str() {
                    "error" => c.danger,
                    "warn" => c.warn,
                    "debug" => c.muted,
                    _ => c.sub,
                };
                p.mono_text(r(box_r.x + 8, ly, box_r.w - 16, 16), &line.text, 10, NORMAL, col, LEFT);
                ly += 17;
            }
        }
    }
    yy + vh + 10
}
