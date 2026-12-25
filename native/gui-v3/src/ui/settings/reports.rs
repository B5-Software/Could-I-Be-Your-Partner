// SPDX-License-Identifier: GPL-3.0-or-later
//! Live sections of Settings with their V2-specific layouts.
use super::*;
use crate::ui_types::RichSection;

pub(super) fn heading(p: &mut Canvas, c: Colors, b: R, icon: &'static str, title: &str) {
    p.icon(icon, r(b.x, b.y + 2, 15, 15), c.sub);
    p.text(r(b.x + 23, b.y, b.w - 23, 19), title, 14, SEMIBOLD, c.ink, LEFT);
}

pub(super) fn small_button(p: &mut Canvas, s: &mut State, c: Colors, b: R, action: Action, icon: Option<&'static str>, label: &str) {
    let hot = ui::link(s, b, action);
    let fill = if hot { c.hover } else if c.dark { c.raised } else { 0xe3e4e6 };
    p.panel(b, 5, if c.dark { c.line } else { 0xd4d5d9 }, fill);
    if let Some(icon) = icon {
        p.icon(icon, r(b.x + 9, b.y + (b.h - 13) / 2, 13, 13), c.ink);
        p.text(r(b.x + 28, b.y, b.w - 32, b.h), label, 13, NORMAL, c.ink, LEFT);
    } else {
        p.text(b.pad(2), label, 13, NORMAL, c.ink, CENTER);
    }
}

pub(super) fn usage(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32, section: &RichSection) -> i32 {
    let refresh = tr("ui.vmFiles.refresh");
    let bw = p.width_of(refresh, 13, NORMAL) + 38;
    small_button(p, s, c, r(a.right() - bw, y, bw, 24), SettingsSectionLoad("usage".into()), Some("refresh"), refresh);
    let (x, w, top) = (a.x + 21, a.w - 42, y + 46);
    let hint = tr("v3.ui.6f8e78e7");
    let hint_h = p.prose(r(0, 0, w, 19), hint, 12, NORMAL, None);
    let mut tab_rects = Vec::with_capacity(section.tabs.len());
    let (mut tx, mut ty) = (x, top + 21 + 35 + hint_h + 12);
    for tab in &section.tabs {
        let width = (p.width_of(&tab.label, 14, NORMAL) + 26).min(w);
        if tx != x && tx + width > x + w { tx = x; ty += 35; }
        tab_rects.push(r(tx, ty, width, 27));
        tx += width + 8;
    }
    let cards_top = ty + 43;
    let count = section.kpis.len() as i32;
    let columns = ((w + 12) / 172).clamp(1, count.max(1));
    let rows = (count + columns - 1) / columns;
    let trend_top = cards_top + 87 * rows + 8;
    let graph = r(x, trend_top + 30, w, 160);
    let models_top = graph.bottom() + 20;
    let bottom = models_top + 30 + 34 * (section.rows.len() as i32).max(1) + 21;
    p.panel(r(a.x, top, a.w, bottom - top), 9, c.line_light, c.surface);
    heading(p, c, r(x, top + 21, w, 19), "chart-bar", &section.title);
    p.prose(r(x, top + 56, w, 19), hint, 12, NORMAL, Some(c.sub));
    for (tab, b) in section.tabs.iter().zip(tab_rects) {
        let selected = tab.id == section.active_tab;
        let hover = ui::link(s, b, SectionTab("usage".into(), tab.id.clone()));
        if selected { p.round(b, 6, c.accent); }
        else { p.panel(b, 6, c.line, if hover { c.hover } else { c.surface }); }
        p.text(b.pad(2), &tab.label, 14, if selected { SEMIBOLD } else { NORMAL }, if selected { 0xffffff } else { c.sub }, CENTER);
    }
    for (i, kpi) in section.kpis.iter().enumerate() {
        let col = i as i32 % columns;
        let left = (w + 12) * col / columns;
        let b = r(x + left, cards_top + 87 * (i as i32 / columns), (w + 12) * (col + 1) / columns - left - 12, 75);
        let bg = if c.dark { c.raised } else { 0xe3e4e6 };
        let (ink, label) = match kpi.tone.as_str() {
            "accent" => { p.round(b, 8, c.accent); (0xffffff, mix_color(c.accent, 0xffffff, 0.7)) }
            "green" => { p.gradient_round(b, 8, 0x16a34a, 0x22c55e); (0xffffff, 0xe5ffed) }
            _ => {
                if kpi.tone == "cost" { p.panel(b, 8, c.accent, mix_color(c.surface, 0x6366f1, 0.08)); }
                else { p.panel(b, 8, c.line, bg); }
                (c.ink, c.sub)
            }
        };
        p.text(r(b.x + 13, b.y + 13, b.w - 26, 16), &kpi.label, 12, NORMAL, label, LEFT);
        let size = if p.width_of(&kpi.value, 22, SEMIBOLD) > b.w - 26 { 16 } else { 22 };
        p.text(r(b.x + 13, b.y + 33, b.w - 26, 30), &kpi.value, size, SEMIBOLD, ink, LEFT);
    }
    if let Some(chart) = &section.chart {
        p.text(r(x, trend_top, w, 22), tr(&chart.title), 16, BOLD, c.ink, LEFT);
        let max = chart.values.iter().copied().fold(1.0, f64::max);
        let bars = chart.values.len() as i32;
        let mut tooltip = None;
        if bars == 0 { p.text(graph, tr("v3.ui.6ffa7e6d"), 12, NORMAL, c.muted, CENTER); }
        p.fill(r(graph.x, graph.bottom() - 1, graph.w, 1), c.line);
        let stride = if chart.labels.first().is_some_and(|v| v.contains('-')) { 26 } else { 15 };
        let step = ((bars * stride + w - 1) / w.max(1)).max(1);
        for (i, value) in chart.values.iter().enumerate() {
            let left = (w + 2) * i as i32 / bars;
            let width = (w + 2) * (i as i32 + 1) / bars - left - 2;
            let height = (value / max * 140.).round().max(2.) as i32;
            let bar = r(x + left, graph.bottom() - 5 - height, width.max(1), height);
            let hot = graph.hit(s.mouse.0, s.mouse.1) && s.mouse.0 >= bar.x && s.mouse.0 < bar.right();
            p.round(bar, 2, if hot { mix_color(c.accent, c.sub, 0.45) } else { c.accent });
            if i as i32 % step == 0 && let Some(label) = chart.labels.get(i) {
                p.text(r(bar.x + width / 2 - 18, bar.bottom() + 4, 36, 13), label, 9, NORMAL, c.muted, CENTER);
            }
            if hot { tooltip = chart.hints.get(i); }
        }
        if let Some(label) = tooltip {
            let width = (p.width_of(label, 12, NORMAL) + 22).min(w);
            let b = r((s.mouse.0 - width / 2).clamp(x, x + w - width), (s.mouse.1 - 36).max(graph.y), width, 28);
            p.round(b, 6, c.ink);
            p.text(b.pad(4), label, 12, NORMAL, c.bg, CENTER);
        }
    }
    p.text(r(x, models_top, w, 22), tr("v3.ui.68d933f7"), 16, BOLD, c.ink, LEFT);
    if section.rows.is_empty() {
        p.text(r(x, models_top + 30, w, 23), tr("v3.ui.6ffa7e6d"), 12, NORMAL, c.muted, LEFT);
    }
    for (i, row) in section.rows.iter().enumerate() {
        let yy = models_top + 30 + i as i32 * 34;
        if yy + 34 < a.y || yy >= a.bottom() { continue; }
        let count = &row.detail;
        let calls = crate::i18n::tf("v3.fmt.81911c3f", &[("count", &count.to_string())]);
        let cost = if row.badge.is_empty() { String::new() } else { format!(" · {}", row.badge) };
        let mut right = x + w;
        for (text, weight, ink) in [(cost.as_str(), NORMAL, c.accent), (&calls, NORMAL, c.ink),
                                    (" tokens", NORMAL, c.ink), (&row.value, BOLD, c.ink)] {
            let width = p.width_of(text, 16, weight).min((right - x - 50).max(0));
            if width > 0 { p.text(r(right - width - 2, yy, width + 2, 34), text, 16, weight, ink, RIGHT); }
            right -= width;
        }
        p.mono_text(r(x, yy, (right - x - 8).max(0), 34), &row.label, 12, NORMAL, c.ink, LEFT);
        p.fill(r(x, yy + 33, w, 1), c.line);
    }
    bottom + 20
}

pub(super) fn primary(p: &mut Canvas, s: &mut State, c: Colors, b: R, action: Action, label: &str) {
    let disabled = action == Noop;
    let hover = !disabled && ui::link(s, b, action);
    p.round(b, 5, if disabled { c.muted } else if hover { c.accent } else { c.primary });
    p.text(b.pad(2), label, if b.h <= 26 { 13 } else { 14 }, MEDIUM, c.primary_fg, CENTER);
}

pub(super) fn environment(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32, section: &RichSection) -> i32 {
    let (x, w) = (a.x + 21, a.w - 42);
    let intro = tr("v3.ui.e934a356");
    let intro_h = p.prose(r(0, 0, w, 19), intro, 12, NORMAL, None);
    let title_h = 139 + intro_h;
    p.panel(r(a.x, y, a.w, title_h), 9, c.line_light, c.surface);
    heading(p, c, r(x, y + 21, w, 19), "stethoscope", &section.title);
    p.prose(r(x, y + 56, w, 19), intro, 12, NORMAL, Some(c.sub));
    let refresh = tr("v3.ui.7bdecac3");
    let bw = p.width_of(refresh, 13, NORMAL) + 38;
    small_button(p, s, c, r(x, y + 64 + intro_h, bw, 24), SettingsSectionLoad("environment".into()), Some("refresh"), refresh);
    let checking = s.setting_sections.get("environment").is_some_and(|item| item.loading);
    let platform = &section.status;
    let status = if checking { tr("v3.ui.f2f55d74").to_owned() }
        else if platform.is_empty() { tr("v3.ui.e231bfdb").to_owned() }
        else { crate::i18n::tf("v3.fmt.6f8d805d", &[("platform", &platform.to_string())]) };
    p.text(r(x, y + title_h - 42, w, 18), &status, 12, NORMAL, c.sub, LEFT);
    let top = y + title_h + 20;
    let compact = |row: &crate::ui_types::RichRow| w < 530 && !row.actions.is_empty();
    let row_h = |row: &crate::ui_types::RichRow| if compact(row) { 92 } else { 58 };
    let height = 79 + section.rows.iter().map(|row| row_h(row) + 10).sum::<i32>()
        + if section.toolbar.is_empty() { 0 } else { 36 };
    p.panel(r(a.x, top, a.w, height), 9, c.line_light, c.surface);
    heading(p, c, r(x, top + 21, w, 19), "list-check", tr("v3.ui.1554a822"));
    let mut yy = top + 56;
    for row in &section.rows {
        let b = r(x, yy, w, row_h(row));
        yy += b.h + 10;
        if b.bottom() < a.y || b.y > a.bottom() { continue; }
        let fill = if c.dark { c.raised } else { 0xedeef0 };
        p.panel(b, 10, c.line, fill);
        let icon = match row.id.as_str() {
            "python" => "brand-python", "git" => "brand-git", "lean4" => "shield-half",
            _ if row.label.starts_with("Node") => "brand-nodejs",
            _ if row.label.starts_with("Bun") => "bolt", _ => "brand-javascript",
        };
        let symbol = r(b.x + 13, b.y + 11, 36, 36);
        p.round(symbol, 8, c.hover);
        p.icon(icon, symbol.center(19), c.accent);
        let mut right = b.right() - 13;
        for button in row.actions.iter().rev() {
            let width = (p.width_of(&button.label, 13, NORMAL) + 18).min((w - 32) / row.actions.len() as i32);
            let rect = r(right - width, if compact(row) { b.y + 57 } else { b.y + 17 }, width, 24);
            if button.action == "env-lean4" {
                small_button(p, s, c, rect, SettingCategory("resources".into()), None, &button.label);
            } else {
                let action = if button.disabled { Noop } else { SettingsSectionAction("environment".into(), button.action.clone(), button.target.clone()) };
                primary(p, s, c, rect, action, &button.label);
            }
            right = rect.x - 8;
        }
        if compact(row) { right = b.right() - 13; }
        let ok = row.tone == "green";
        let ink = if ok { 0x22c55e } else { c.danger };
        let bw = (p.width_of(&row.badge, 12, NORMAL) + 36).min(w / 2);
        let badge = r(right - bw, b.y + 18, bw, 22);
        p.round(badge, 11, mix_color(fill, ink, 0.12));
        p.icon(if ok { "circle-check" } else { "alert-triangle" }, r(badge.x + 9, badge.y + 5, 12, 12), ink);
        p.text(r(badge.x + 26, badge.y, bw - 30, 22), &row.badge, 12, NORMAL, ink, LEFT);
        let left = symbol.right() + 12;
        let width = (badge.x - left - 12).max(1);
        let name = tr(&row.label);
        let label_w = (p.width_of(name, 13, SEMIBOLD) + 3).min(width);
        let line = b.y + if row.value.is_empty() { 20 } else { 12 };
        p.text(r(left, line, label_w, 18), name, 13, SEMIBOLD, c.ink, LEFT);
        if label_w + 14 < width {
            p.text(r(left + label_w + 6, line, width - label_w - 6, 18), tr(&row.detail), 11, NORMAL, c.muted, LEFT);
        }
        if !row.value.is_empty() { p.text(r(left, line + 19, width, 16), &row.value, 11, NORMAL, c.muted, LEFT); }
    }
    if let Some(all) = section.toolbar.first() {
        let count = all.target.split(',').count();
        let text = crate::i18n::tf("v3.fmt.8b7a4d0f", &[("count", &format!("{count}"))]);
        let width = (p.width_of(&text, 13, MEDIUM) + 26).min(w);
        primary(p, s, c, r(x, yy + 2, width, 26), SettingsSectionAction("environment".into(), all.action.clone(), all.target.clone()), &text);
    }
    top + height + 20
}

pub(super) fn storage(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32, section: &RichSection) -> i32 {
    let mut cur = ui::rich_section::render_into(p, s, c, a, y, section, "app-data");
    if !section.locations.is_empty() {
        let (x, w) = (a.x + 21, a.w - 42);
        for loc in &section.locations {
            if cur + 108 >= a.y && cur <= a.bottom() {
                let card = r(a.x, cur, a.w, 108);
                p.panel(card, 9, c.line_light, c.surface);
                let mut badge_w = 0;
                if !loc.badge.is_empty() {
                    let ink = match loc.tone.as_str() {
                        "warn" => c.warn,
                        "green" => 0x22c55e,
                        _ => c.sub,
                    };
                    badge_w = (p.width_of(&loc.badge, 12, NORMAL) + 20).min(w / 2);
                    let badge = r(x + w - badge_w, cur + 14, badge_w, 22);
                    p.round(badge, 11, mix_color(c.surface, ink, 0.14));
                    p.text(badge, &loc.badge, 12, NORMAL, ink, CENTER);
                }
                let title_w = (w - badge_w - if badge_w > 0 { 10 } else { 0 }).max(1);
                p.text(r(x, cur + 15, title_w, 20), &loc.label, 13, SEMIBOLD, c.ink, LEFT);
                if !loc.detail.is_empty() {
                    let half = (w / 2).max(1);
                    p.mono_text(r(x, cur + 41, half, 18), &loc.value, 11, NORMAL, c.sub, LEFT);
                    p.text(r(x + half + 8, cur + 41, (w - half - 8).max(1), 18), &loc.detail, 11, NORMAL, c.muted, LEFT);
                } else {
                    p.mono_text(r(x, cur + 41, w, 18), &loc.value, 11, NORMAL, c.sub, LEFT);
                }
                let mut bx = x;
                for btn in &loc.actions {
                    let bw = (p.width_of(&btn.label, 13, NORMAL) + 20).min(w);
                    if bx + bw > x + w && bx > x {
                        break;
                    }
                    let rect = r(bx, cur + 69, bw, 25);
                    let action = if btn.disabled {
                        Noop
                    } else {
                        SettingsSectionAction("app-data".into(), btn.action.clone(), btn.target.clone())
                    };
                    if btn.primary {
                        primary(p, s, c, rect, action, &btn.label);
                    } else {
                        small_button(p, s, c, rect, action, None, &btn.label);
                    }
                    bx += bw + 8;
                }
            }
            cur += 120;
        }
    }
    cur
}
