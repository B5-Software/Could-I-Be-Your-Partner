// SPDX-License-Identifier: GPL-3.0-or-later
//! Native process table, resource history and optional performance overlay.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

const STAT_LABELS: [&str; 4] = ["显示窗口绘制帧率 (FPS)", "显示每帧绘制耗时 (ms)", "显示应用 CPU 占用", "显示应用内存占用"];

fn value(number: Option<f64>, suffix: &str) -> String {
    number.map_or_else(|| "—".into(), |v| format!("{v:.1}{suffix}"))
}

pub fn render_settings(p: &mut Canvas, s: &mut State, c: Colors, a: R) {
    let first = r(a.x, a.y, a.w, 116);
    p.panel(first, 9, c.line_light, c.surface);
    p.text(r(first.x + 18, first.y + 12, first.w - 36, 22), tr("调试工具"), 14, SEMIBOLD, c.ink, LEFT);
    let bw = (first.w - 46) / 2;
    ui::pill_btn(p, s, c, r(first.x + 18, first.y + 48, bw, 34), OpenModal(Modal::TaskManager), Some("list-check"), tr("应用任务管理器"), false);
    ui::pill_btn(p, s, c, r(first.x + 28 + bw, first.y + 48, bw, 34), OpenModal(Modal::ResourceMonitor), Some("chart-line"), tr("资源监视器"), false);
    p.text(r(first.x + 18, first.y + 87, first.w - 36, 18), tr("使用 Windows 进程计数器查看本机应用和共享后台。"), 11, NORMAL, c.muted, LEFT);
    let card = r(a.x, first.bottom() + 12, a.w, 348);
    p.panel(card, 9, c.line_light, c.surface);
    p.text(r(card.x + 18, card.y + 12, card.w - 36, 22), tr("性能浮层"), 14, SEMIBOLD, c.ink, LEFT);
    let mut y = card.y + 46;
    for (i, label) in STAT_LABELS.iter().enumerate() {
        let row = r(card.x + 18, y, card.w - 36, 35);
        p.text(r(row.x, row.y, row.w - 50, row.h), tr(label), 12, NORMAL, c.ink, LEFT);
        let toggle = r(row.right() - 40, row.y + 7, 40, 22);
        ui::link(s, row, MonitorStat(i));
        p.toggle_switch(toggle, s.monitor_stats[i], c);
        y += 40;
    }
    p.text(r(card.x + 18, y, card.w - 36, 20), tr("浮层位置"), 12, MEDIUM, c.ink, LEFT);
    y += 24;
    let w = (card.w - 48) / 4;
    for (i, label) in [tr("右上角"), tr("左上角"), tr("右下角"), tr("左下角")].iter().enumerate() {
        ui::pill_btn(p, s, c, r(card.x + 18 + i as i32 * (w + 4), y, w, 29), MonitorPosition(i), None, label, s.monitor_position == i);
    }
    y += 37;
    p.text(r(card.x + 18, y, card.w - 36, 20), tr("刷新间隔（秒）"), 12, MEDIUM, c.ink, LEFT);
    y += 24;
    for (i, secs) in [1, 2, 5].into_iter().enumerate() {
        ui::pill_btn(p, s, c, r(card.x + 18 + i as i32 * (w + 4), y, w, 29), MonitorPeriod(secs), None, &secs.to_string(), s.monitor_period == secs);
    }
}

pub fn render_modal(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, which: Modal, lift: i32) {
    let mw = (w - 48).clamp(300, 860);
    let mh = (h - 64).clamp(280, 580);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    let task = which == Modal::TaskManager;
    p.text(r(card.x + 20, card.y + 10, card.w - 130, 36), if task { tr("应用任务管理器") } else { tr("资源监视器") }, 17, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 13, 28, 28), CloseModal, "x", 15);
    let body = r(card.x + 20, card.y + 56, card.w - 40, card.h - 110);
    let summary = crate::i18n::ui_format!("{} 个进程       CPU {}       RAM {:.1} MiB", "{} processes       CPU {}       RAM {:.1} MiB", "{} Prozesse       CPU {}       RAM {:.1} MiB", s.monitor.processes.len(), value(s.monitor.cpu, "%"), s.monitor.private);
    p.text(r(body.x, body.y, body.w, 28), &summary, 13, MEDIUM, c.ink, LEFT);
    let content = r(body.x, body.y + 36, body.w, body.h - 36);
    if task {
        render_table(p, s, c, content);
    } else {
        render_graphs(p, s, c, content);
    }
    let footer = r(card.x + 20, card.bottom() - 44, card.w - 40, 32);
    p.text(r(footer.x, footer.y, footer.w - 110, footer.h), tr("CPU 按整机逻辑核心归一化 · RAM 为进程私有内存 · 峰值为历史最高工作集"), 10, NORMAL, c.muted, LEFT);
    ui::pill_btn(p, s, c, r(footer.right() - 96, footer.y, 96, 30), MonitorPause, None, if s.monitor_paused { tr("继续刷新") } else { tr("暂停刷新") }, false);
}

fn render_table(p: &mut Canvas, s: &mut State, c: Colors, a: R) {
    let mut rows = s.monitor.processes.clone();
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
    let widths = [a.w * 36 / 100, a.w * 13 / 100, a.w * 15 / 100, a.w * 18 / 100, a.w * 18 / 100];
    let mut x = a.x;
    p.fill(r(a.x, a.y, a.w, 32), c.raised);
    for (i, label) in [tr("进程"), "PID", "CPU", tr("内存"), tr("峰值")].iter().enumerate() {
        let head = r(x, a.y, widths[i], 32);
        ui::link(s, head, MonitorSort(i));
        let label = if s.monitor_sort == i { format!("{label} {}", if s.monitor_desc { "↓" } else { "↑" }) } else { (*label).into() };
        p.text(head.pad(6), &label, 12, SEMIBOLD, c.ink, LEFT);
        x += widths[i];
    }
    let area = r(a.x, a.y + 32, a.w, a.h - 32);
    s.monitor_scroll = s.monitor_scroll.clamp(0, (rows.len() as i32 * 30 - area.h).max(0));
    p.with_clip(area, |p| {
        for (i, row) in rows.iter().enumerate() {
            let y = area.y + i as i32 * 30 - s.monitor_scroll;
            if y + 30 <= area.y || y >= area.bottom() { continue; }
            let label = if row.pid == std::process::id() { tr("主窗口 · Rust").into() } else if s.owner_pid == Some(row.pid) { crate::i18n::ui_format!("后台 · {}", "Backend · {}", "Dienst · {}", row.name) } else { row.name.clone() };
            let vals = [label, row.pid.to_string(), value(row.cpu, "%"), value(row.private, " MiB"), value(row.peak, " MiB")];
            let mut x = area.x;
            for (i, v) in vals.iter().enumerate() {
                p.text(r(x + 6, y, widths[i] - 12, 30), v, 12, NORMAL, c.sub, LEFT);
                x += widths[i];
            }
            p.fill(r(area.x, y + 29, area.w, 1), c.line_light);
        }
    });
    if rows.is_empty() { p.text(area, tr("正在读取进程数据…"), 12, NORMAL, c.muted, CENTER); }
}

fn render_graphs(p: &mut Canvas, s: &State, c: Colors, a: R) {
    let high = s.monitor.history.iter().map(|(_, mem)| *mem).fold(1.0, f64::max).max(s.monitor.private);
    let gap = 12;
    let gh = ((a.h - 48 - gap) / 2).max(50);
    for (i, (title, max, color)) in [(tr("应用 CPU (%)"), 100.0, c.accent), (tr("应用私有内存 (MiB)"), high, c.green)].into_iter().enumerate() {
        let g = r(a.x, a.y + i as i32 * (gh + gap), a.w, gh);
        p.panel(g, 7, c.line_light, c.surface);
        p.text(r(g.x + 12, g.y + 4, g.w - 24, 22), title, 12, MEDIUM, c.ink, LEFT);
        let plot = r(g.x + 12, g.y + 28, g.w - 24, (g.h - 34).max(1));
        let bw = (plot.w / 60).max(1);
        for (j, (cpu, mem)) in s.monitor.history.iter().enumerate() {
            let sample = if i == 0 { *cpu } else { Some(*mem) };
            if let Some(v) = sample {
                let height = ((v / max).clamp(0.0, 1.0) * plot.h as f64).round() as i32;
                p.fill(r(plot.x + j as i32 * bw, plot.bottom() - height, (bw - 1).max(1), height), color);
            }
        }
    }
    if let Some((used, total)) = s.monitor.system_memory {
        p.text(r(a.x, a.bottom() - 34, a.w, 28), &crate::i18n::ui_format!("系统 CPU {}    系统物理内存 {used:.1} / {total:.1} GiB", "System CPU {}    Physical memory {used:.1} / {total:.1} GiB", "System-CPU {}    Arbeitsspeicher {used:.1} / {total:.1} GiB", value(s.monitor.system_cpu, "%")), 12, NORMAL, c.sub, LEFT);
    }
}

pub fn render_overlay(p: &mut Canvas, s: &State, c: Colors, w: i32, h: i32) {
    let n = s.monitor_stats.iter().filter(|&&on| on).count();
    if n == 0 { return; }
    let ow = 164;
    let oh = n as i32 * 23 + 12;
    let x = if s.monitor_position.is_multiple_of(2) { w - ow - 12 } else { 12 };
    let y = if s.monitor_position < 2 { 46 } else { h - oh - 12 };
    let box_r = r(x, y, ow, oh);
    p.panel(box_r, 7, c.line, c.surface);
    let stats = [value(s.monitor_fps, " FPS"), value(s.monitor_paint_ms, " ms"), format!("CPU {}", value(s.monitor.cpu, "%")), format!("RAM {:.1} MiB", s.monitor.private)];
    let mut y = y + 6;
    for (i, stat) in stats.iter().enumerate() {
        if s.monitor_stats[i] { p.mono_text(r(x + 10, y, ow - 20, 23), stat, 11, MEDIUM, c.ink, LEFT); y += 23; }
    }
}
