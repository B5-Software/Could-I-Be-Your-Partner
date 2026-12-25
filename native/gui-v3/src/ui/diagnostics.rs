// SPDX-License-Identifier: GPL-3.0-or-later
//! Native process table, resource history and optional performance overlay.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

pub fn positions() -> [&'static str; 4] {
    [tr("v3.ui.88f9a10c"), tr("v3.ui.2acda7f9"), tr("v3.ui.0f1904a7"), tr("v3.ui.2ce9bcda")]
}

fn value(number: Option<f64>, suffix: &str) -> String {
    number.map_or_else(|| "—".into(), |v| format!("{v:.1}{suffix}"))
}

pub fn render_settings(p: &mut Canvas, s: &mut State, c: Colors, a: R) -> i32 {
    let x = a.x + 21;
    let w = (a.w - 42).max(1);
    let tools = [
        (tr("v3.ui.fd49b9cd"), "chart-line", Modal::ResourceMonitor),
        (tr("v3.ui.b188278f"), "list-check", Modal::TaskManager),
    ];
    let mut buttons = Vec::new();
    let mut bx = x;
    let mut by = a.y + 56;
    for (label, icon, modal) in tools {
        let width = (p.width_of(label, 14, NORMAL) + 58).min(w);
        if bx + width > x + w { bx = x; by += 49; }
        buttons.push((r(bx, by, width, 37), label, icon, modal));
        bx += width + 12;
    }
    let tools = r(a.x, a.y, a.w, by - a.y + 72);
    p.panel(tools, 9, c.line, c.surface);
    p.icon("tools", r(x, a.y + 23, 16, 16), c.accent);
    p.text(r(x + 24, a.y + 18, w - 24, 25), tr("v3.ui.957d8ef1"), 16, SEMIBOLD, c.ink, LEFT);
    for (b, label, icon, modal) in buttons {
        ui::settings::secondary(p, s, c, b, OpenModal(modal), Some(icon), label);
    }

    let top = tools.bottom() + 20;
    let labels = [tr("v3.ui.4f749aea"), tr("v3.ui.e2a8abdd"), tr("v3.ui.0ff50c52"), tr("v3.ui.56705c5e")];
    let label_w = (w - 56).max(1);
    let heights = labels.map(|label| (p.prose(r(0, 0, label_w, 19), label, 12, NORMAL, None) + 10).max(38));
    let options_y = top + 56 + heights.iter().sum::<i32>();
    let stacked = w < 312;
    let hint = tr("v3.ui.eee25b97");
    let hint_y = options_y + 79 + if stacked { 77 } else { 0 };
    let hint_h = p.prose(r(0, 0, w, 19), hint, 11, NORMAL, None);
    let card = r(a.x, top, a.w, hint_y - top + hint_h + 20);
    p.panel(card, 9, c.line, c.surface);
    p.icon("gauge", r(x, top + 23, 16, 16), c.accent);
    p.text(r(x + 24, top + 18, w - 24, 25), tr("v3.ui.6a6ef5ee"), 16, SEMIBOLD, c.ink, LEFT);
    let mut y = top + 49;
    for (i, (&label, height)) in labels.iter().zip(heights).enumerate() {
        let row = r(x, y, w, height);
        ui::link(s, row, MonitorStat(i));
        p.prose(r(x, y + if height == 38 { 9 } else { 5 }, label_w, 19), label, 12, NORMAL, Some(c.ink));
        ui::toggle_switch(
            p,
            s,
            c,
            r(row.right() - 44, y + (height - 24) / 2, 44, 24),
            crate::anim::anim_key_i("mon_stat", i as i64, 0),
            s.monitor_stats[i],
        );
        y += height;
    }
    let cw = if stacked { w } else { (w - 12) / 2 };
    let position = positions()[s.monitor_position.min(3)];
    let period = s.monitor_period.to_string();
    for (i, (label, text, action)) in [
        (tr("v3.ui.391fbec1"), position, MonitorPosition),
        (tr("v3.ui.5f2b1683"), period.as_str(), MonitorPeriod),
    ].into_iter().enumerate() {
        let x = if i == 0 || stacked { x } else { x + cw + 12 };
        let y = options_y + if i == 1 && stacked { 77 } else { 0 };
        p.text(r(x, y, cw, 19), label, 12, NORMAL, c.sub, LEFT);
        ui::settings::select_box(p, s, c, r(x, y + 23, cw, 41), action, text);
    }
    p.prose(r(x, hint_y, w, 19), hint, 11, NORMAL, Some(c.sub));
    card.bottom() + 20
}

const ROW: i32 = 38;

pub fn render_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, which: Modal, lift: i32) {
    let task = which == Modal::TaskManager;
    let monitor = s.monitor_frozen.as_deref().unwrap_or(&s.monitor);
    let count = monitor.processes.len();
    let cpu = value(monitor.cpu, "%");
    let ram = format!("RAM {:.1} MiB", monitor.private);
    let mw = (w * 94 / 100).min(if task { 740 } else { 860 });
    let table_h = ((count.max(1) as i32 + 1) * ROW + 2).min(h * 48 / 100);
    let mh = (h * 86 / 100).min(if task { table_h + 173 } else { 580 });
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 11, c.dark);
    p.panel(card, 11, c.line, c.surface);
    ui::link(s, card, Noop);
    let x = card.x + 21;
    let width = card.w - 42;
    let title = if task { tr("v3.ui.b188278f") } else { tr("v3.ui.fd49b9cd") };
    p.text(r(x, card.y + 16, width - 50, 38), title, 18, BOLD, c.ink, LEFT);
    let close = r(card.right() - 54, card.y + 18, 36, 36);
    let hot = ui::link(s, close, CloseModal);
    p.panel(close, 8, c.sub, if hot { c.hover } else { c.surface });
    p.icon("x", close.center(16), c.sub);
    let n = crate::i18n::tf("v3.fmt.b14f588e", &[("count", &format!("{count}"))]);
    let totals = r(x, card.y + 64, width, 22);
    p.text(totals, &n, 13, NORMAL, c.sub, LEFT);
    p.text(totals, &format!("CPU {cpu}    {ram}"), 13, SEMIBOLD, c.ink, RIGHT);
    let body = r(x, card.y + 99, width, (card.h - 173).max(1));
    if task {
        render_table(p, s, c, body);
    } else {
        render_graphs(p, s.monitor_frozen.as_deref().unwrap_or(&s.monitor), c, body);
    }
    let pause = if s.monitor_frozen.is_some() { tr("ui.debug.resume") } else { tr("ui.debug.pause") };
    let bw = (p.width_of(pause, 14, NORMAL) + 36).min(width);
    let footer = r(x, card.bottom() - 58, width, 37);
    let info = if task { tr("ui.debug.private") } else { tr("v3.ui.03ec6feb") };
    let available = (width - bw - 12).max(1);
    let height = p.prose(r(0, 0, available, 17), info, 12, NORMAL, None).min(34);
    p.with_clip(r(x, footer.y, available, 37), |p| {
        p.prose(r(x, footer.y + (37 - height) / 2, available, 17), info, 12, NORMAL, Some(c.sub));
    });
    ui::settings::secondary(p, s, c, r(footer.right() - bw, footer.y, bw, footer.h), MonitorPause, None, pause);
}

fn render_table(p: &mut Canvas, s: &mut State, c: Colors, a: R) {
    let mut rows = s.monitor_frozen.as_deref().unwrap_or(&s.monitor).processes.clone();
    rows.sort_by(|a, b| {
        let cmp = match s.monitor_sort {
            0 => a.name.cmp(&b.name),
            1 => a.pid.cmp(&b.pid),
            2 => a.cpu.partial_cmp(&b.cpu).unwrap_or(std::cmp::Ordering::Equal),
            4 => a.peak.partial_cmp(&b.peak).unwrap_or(std::cmp::Ordering::Equal),
            _ => a.private.partial_cmp(&b.private).unwrap_or(std::cmp::Ordering::Equal),
        };
        (if s.monitor_desc { cmp.reverse() } else { cmp }).then(a.pid.cmp(&b.pid))
    });
    let labels = [tr("v3.ui.4eb4768d"), "PID", "CPU", tr("ui.sidebar.memory"), tr("v3.ui.c35312d8")];
    let pad = if a.w < 560 { 4 } else { 10 };
    let mut widths = [0, a.w * 12 / 100, a.w * 11 / 100, a.w * 17 / 100, a.w * 20 / 100];
    for (j, width) in widths.iter_mut().enumerate().skip(1) {
        let want = (p.width_of(labels[j], 13, SEMIBOLD) + 2 * pad + 16).max(if j >= 3 { 90 + 2 * pad } else { 50 + 2 * pad });
        *width = (*width).max(want.min(a.w * 24 / 100));
    }
    widths[0] = a.w - 2 - widths.iter().sum::<i32>();
    p.panel(a, 8, c.line, c.raised);
    let mut x = a.x + 1;
    for (i, label) in labels.iter().enumerate() {
        let head = r(x, a.y + 1, widths[i], ROW);
        let hot = ui::link(s, head, MonitorSort(i));
        let label = if s.monitor_sort == i { format!("{label} {}", if s.monitor_desc { "↓" } else { "↑" }) } else { (*label).into() };
        p.text(r(x + pad, head.y, head.w - pad * 2, ROW), &label, 13, SEMIBOLD,
            if hot { c.ink } else { c.sub }, if i == 0 { LEFT } else { RIGHT });
        x += widths[i];
    }
    let area = r(a.x + 1, a.y + ROW + 1, a.w - 2, (a.h - ROW - 2).max(1));
    let total = rows.len() as i32 * ROW;
    s.monitor_scroll = s.monitor_scroll.clamp(0, (total - area.h).max(0));
    p.with_clip(area, |p| {
        p.fill(area, c.surface);
        for (i, row) in rows.iter().enumerate() {
            let y = area.y + i as i32 * ROW - s.monitor_scroll;
            if y + ROW <= area.y || y >= area.bottom() { continue; }
            let rect = r(area.x, y, area.w, ROW);
            if rect.hit(s.mouse.0, s.mouse.1) { p.fill(rect, c.tint); }
            p.fill(r(area.x, y, area.w, 1), c.line_light);
            let label = if row.pid == std::process::id() { tr("v3.ui.aabf06c5").into() }
                else if s.owner_pid == Some(row.pid) { crate::i18n::tf("v3.fmt.9670574f", &[("p0", &row.name.to_string())]) }
                else { row.name.clone() };
            let vals = [label, row.pid.to_string(), value(row.cpu, "%"), value(row.private, " MiB"), value(row.peak, " MiB")];
            let mut x = area.x;
            for (j, v) in vals.iter().enumerate() {
                p.text(r(x + pad, y, widths[j] - pad * 2, ROW), v, 13, NORMAL, c.ink, if j == 0 { LEFT } else { RIGHT });
                x += widths[j];
            }
        }
        if total > area.h {
            let thumb = (area.h * area.h / total).max(20);
            let y = (area.h - thumb) * s.monitor_scroll / (total - area.h);
            p.round(r(area.right() - 5, area.y + y, 4, thumb), 2, c.muted);
        }
    });
    if rows.is_empty() { p.text(area, tr("v3.ui.cff31470"), 12, NORMAL, c.muted, CENTER); }
}

fn render_graphs(p: &mut Canvas, metrics: &crate::desktop_metrics::Monitor, c: Colors, a: R) {
    let high = metrics.history.iter().map(|(_, mem)| *mem).fold(1.0, f64::max).max(metrics.private);
    let gap = 12;
    let gh = ((a.h - 48 - gap) / 2).max(50);
    for (i, (title, max, color)) in [(tr("v3.ui.8f834bde"), 100.0, c.accent), (tr("v3.ui.53606652"), high, c.green)].into_iter().enumerate() {
        let g = r(a.x, a.y + i as i32 * (gh + gap), a.w, gh);
        p.panel(g, 7, c.line_light, c.surface);
        p.text(r(g.x + 12, g.y + 4, g.w - 24, 22), title, 12, MEDIUM, c.ink, LEFT);
        let plot = r(g.x + 12, g.y + 28, g.w - 24, (g.h - 34).max(1));
        let bw = (plot.w / 60).max(1);
        for (j, (cpu, mem)) in metrics.history.iter().enumerate() {
            let sample = if i == 0 { *cpu } else { Some(*mem) };
            if let Some(v) = sample {
                let height = ((v / max).clamp(0.0, 1.0) * plot.h as f64).round() as i32;
                p.fill(r(plot.x + j as i32 * bw, plot.bottom() - height, (bw - 1).max(1), height), color);
            }
        }
    }
    if let Some((used, total)) = metrics.system_memory {
        p.text(r(a.x, a.bottom() - 34, a.w, 28), &crate::i18n::tf("v3.fmt.b6359ef4", &[("p0", &value(metrics.system_cpu, "%").to_string()), ("used", &format!("{used:.1}")), ("total", &format!("{total:.1}"))]), 12, NORMAL, c.sub, LEFT);
    }
}

pub fn render_overlay(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32) {
    if !s.monitor_stats.iter().any(|&on| on) { return; }
    let stats = [
        ("FPS ", s.monitor_fps.map_or_else(|| "—".into(), |v| format!("{v:.0}")), ""),
        ("", value(s.monitor_fps.filter(|&fps| fps > 0.).map(|fps| 1000. / fps), ""), " ms"),
        ("CPU ", value(s.monitor.cpu, "%"), ""),
        ("RAM ", format!("{:.1} MiB", s.monitor.private), ""),
    ];
    let mut runs = Vec::new();
    let (mut x, mut y, mut width) = (12, 7, 0);
    for (index, (prefix, number, suffix)) in stats.iter().enumerate() {
        if !s.monitor_stats[index] { continue; }
        let parts = [(*prefix, NORMAL), (number.as_str(), SEMIBOLD), (*suffix, NORMAL)];
        let lengths = parts.map(|(str, weight)| p.width_of_face(str, 12, weight, true));
        let advance = lengths.iter().sum::<i32>();
        if x > 12 && x + advance > w - 36 { x = 12; y += 23; }
        for ((text, weight), length) in parts.into_iter().zip(lengths) {
            if text.is_empty() { continue; }
            runs.push((x, y, length, text, weight));
            x += length;
        }
        width = width.max(x + 12);
        x += 14;
    }
    let height = y + 24;
    let left = if s.monitor_position.is_multiple_of(2) { w - width - 12 } else { 12 };
    let top = if s.monitor_position < 2 { 40 } else { h - height - 12 };
    let b = r(left, top, width, height);
    ui::occlude(s, b, OCCLUDE_ALL);
    p.shadow_sm(b, 8, c.dark);
    p.layer(b, 8, 0x12151e, 235);
    for (x, y, len, text, weight) in runs {
        let color = if weight == NORMAL { 0xc4cbda } else { 0xffffff };
        p.mono_text(r(left + x, top + y, len + 2, 17), text, 12, weight, color, LEFT);
    }
}
