// SPDX-License-Identifier: GPL-3.0-or-later
//! Native SuperAgent mission control and Quant workbench (full V2 parity).
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

const SUPER_TEMPLATES: &[(&str, &str, &str)] = &[
    ("CODE", "v3.super.tpl0.title", "v3.super.tpl0.desc"),
    ("CHAT", "v3.super.tpl1.title", "v3.super.tpl1.desc"),
    ("CODE", "v3.super.tpl2.title", "v3.super.tpl2.desc"),
    ("CHAT", "v3.super.tpl3.title", "v3.super.tpl3.desc"),
];

const QUANT_PROMPTS: &[&str] = &[
    "v3.quant.prompt0",
    "v3.quant.prompt1",
    "v3.quant.prompt2",
];

fn super_status(status: &str) -> &str {
    match status {
        "running" => tr("ui.tui.toolRunning"),
        "queued" => tr("panel.superAgent.queued"),
        "waiting" => tr("v3.ui.bd3488d0"),
        "needs_attention" => tr("v3.ui.8036f192"),
        "completed" => tr("panel.superAgent.completed"),
        "stopped" => tr("panel.superAgent.stopped"),
        "pending" => tr("panel.superAgent.pending"),
        "routing" => tr("v3.ui.05496dec"),
        _ => status,
    }
}

pub fn render_superagent(p: &mut Canvas, s: &mut State, c: Colors, area: R, snap: bool) {
    s.super_detail_rect = R::default();
    s.super_inspector_rect = R::default();
    let tb = r(area.x, area.y, area.w, 56);
    p.fill(tb, c.side);
    p.fill(r(tb.x, tb.bottom() - 1, tb.w, 1), c.line_light);
    p.icon("sitemap", r(tb.x + 15, tb.y + 19, 19, 19), c.ink);
    p.text(r(tb.x + 44, tb.y + 7, 130, 25), "SuperAgent", 15, BOLD, c.ink, LEFT);
    p.text(
        r(tb.x + 44, tb.y + 29, 180, 22),
        &crate::i18n::tf("v3.fmt.79d80068", &[("p0", (if s.super_paused { tr("panel.walletStatus.paused") } else { tr("ui.tui.running") })), ("p1", &format!("{}", s.super_counts[2])), ("p2", &format!("{}", s.super_max_concurrency))]),
        11,
        NORMAL,
        c.muted,
        LEFT,
    );

    // Clickable status count chips in topbar when wide enough
    if tb.w > 780 {
        let mut cx = tb.x + 228;
        for (i, (key, label)) in [("needs_attention", tr("v3.ui.59a9eb4e")), ("running", tr("v3.ui.0c3acd44")), ("queued", tr("v3.ui.cfb281f6")), ("completed", tr("v3.ui.7dda5677"))].into_iter().enumerate() {
            let txt = format!("{label} {}", s.super_counts[i + 1]);
            let cw = p.width_of(&txt, 10, MEDIUM) + 16;
            if cx + cw > tb.right() - 280 {
                break;
            }
            let cb = r(cx, tb.y + 16, cw, 24);
            let active = s.super_filter == key;
            let hot = ui::link(s, cb, SuperFilter(key));
            p.panel(cb, 12, if active { c.accent } else { c.line_light }, if active { c.tint } else if hot { c.hover } else { c.bg });
            p.text(cb, &txt, 10, MEDIUM, if active { c.accent } else { c.sub }, CENTER);
            cx += cw + 6;
        }
    }

    let unread = s.super_deliveries.iter().filter(|d| !d.read).count() + s.super_pending;
    let insp_lbl = if unread > 0 { crate::i18n::tf("v3.fmt.c9bda7f0", &[("unread", &format!("{unread}"))]) } else { tr("panel.superAgent.inspector").into() };
    let mut rx = tb.right() - 8;
    for (label, act, primary, w) in [
        (insp_lbl.as_str(), SuperInspectorToggle, false, if unread > 0 { 104 } else { 80 }),
        (if s.super_paused { tr("panel.superAgent.resume") } else { tr("panel.superAgent.pause") }, SuperTogglePause, false, 80),
        (tr("panel.superAgent.new"), SuperNewTask, true, 76),
    ] {
        rx -= w + 6;
        ui::pill_btn(p, s, c, r(rx, tb.y + 13, w, 30), act, None, label, primary);
    }

    let mut body_y = tb.bottom();
    if !s.super_enabled || s.super_paused {
        let banner = r(area.x, body_y, area.w, 28);
        p.fill(banner, mix_color(c.warn, c.bg, 0.86));
        let msg = if !s.super_enabled { tr("v3.ui.dec88dc4") } else { tr("v3.ui.ca1f0a27") };
        p.text(r(banner.x + 14, banner.y, banner.w - 28, banner.h), msg, 11, MEDIUM, c.warn, LEFT);
        body_y += 28;
    }

    let body = r(area.x, body_y, area.w, area.bottom() - body_y);
    let lw = (body.w / 3).clamp(160, 268);
    let iw = if s.super_inspector_open && body.w > 650 { (body.w / 3).min(276) } else { 0 };
    let list = r(body.x, body.y, lw, body.h);
    let stage = r(list.right(), body.y, (body.w - lw - iw).max(180), body.h);
    let inspector = r(stage.right(), body.y, iw, body.h);
    render_super_list(p, s, c, list);
    let selected = s.super_tasks.iter().find(|t| t.id == s.super_selected).cloned();
    if let Some(task) = selected {
        render_super_detail(p, s, c, stage, &task, snap);
    } else {
        render_super_dispatch(p, s, c, stage, snap);
    }
    if iw > 0 {
        render_super_inspector(p, s, c, inspector);
    }
}

fn render_super_list(p: &mut Canvas, s: &mut State, c: Colors, a: R) {
    p.fill(a, c.side);
    p.fill(r(a.right() - 1, a.y, 1, a.h), c.line_light);
    let search = r(a.x + 8, a.y + 10, (a.w - 82).max(56), 30);
    p.panel(search, 6, c.line, c.bg);
    p.icon("search", r(search.x + 8, search.y + 8, 14, 14), c.muted);
    ui::link(s, search, InlineFocus(InlineTarget::SuperSearch, s.super_query.clone()));
    if s.inline_target == Some(InlineTarget::SuperSearch) {
        s.set_inline(r(search.x + 25, search.y + 6, search.w - 31, 18), c.bg);
    } else {
        p.text(
            r(search.x + 25, search.y, search.w - 31, search.h),
            if s.super_query.is_empty() { tr("v3.ui.4baed444") } else { &s.super_query },
            11,
            NORMAL,
            c.muted,
            LEFT,
        );
    }
    ui::pill_btn(
        p,
        s,
        c,
        r(search.right() + 5, search.y, 61, 30),
        SuperSortToggle,
        None,
        if s.super_sort == "priority" { tr("v3.ui.7cabe771") } else { tr("v3.ui.093dea88") },
        false,
    );
    let mut x = a.x + 8;
    let mut y = search.bottom() + 10;
    for (i, (key, label)) in [
        ("all", tr("panel.superAgent.all")),
        ("needs_attention", tr("panel.superAgent.needs_attention")),
        ("running", tr("ui.tui.toolRunning")),
        ("queued", tr("panel.superAgent.queued")),
        ("completed", tr("panel.superAgent.completed")),
        ("stopped", tr("panel.superAgent.stopped")),
    ]
    .into_iter()
    .enumerate()
    {
        let text = format!("{} {}", label, s.super_counts[i]);
        let w = p.width_of(&text, 11, MEDIUM) + 15;
        if x + w > a.right() - 7 {
            x = a.x + 8;
            y += 26;
        }
        let b = r(x, y, w, 23);
        let hot = ui::link(s, b, SuperFilter(key));
        let active = key == s.super_filter;
        if hot || active {
            p.round(b, 10, if active { c.active } else { c.hover });
        }
        p.text(b, &text, 11, MEDIUM, c.sub, CENTER);
        x += w + 4;
    }
    let viewport = r(a.x + 8, y + 33, a.w - 16, (a.bottom() - y - 77).max(46));
    let query = s.super_query.to_lowercase();
    let mut tasks: Vec<_> = s
        .super_tasks
        .iter()
        .filter(|t| {
            (s.super_filter == "all" || t.status == s.super_filter)
                && (query.is_empty()
                    || t.title.to_lowercase().contains(&query)
                    || t.summary.to_lowercase().contains(&query))
        })
        .cloned()
        .collect();
    let priority = |status: &str| match status {
        "needs_attention" => 0,
        "running" => 1,
        "waiting" => 2,
        "queued" => 3,
        "completed" => 4,
        _ => 5,
    };
    tasks.sort_by(|a, b| {
        (if s.super_sort == "priority" {
            priority(&a.status).cmp(&priority(&b.status))
        } else {
            std::cmp::Ordering::Equal
        })
        .then(b.updated_at.cmp(&a.updated_at))
    });
    let visible = (viewport.h / 78).max(1) as usize;
    let max_offset = tasks.len().saturating_sub(1) / visible * visible;
    s.super_offset = s.super_offset.min(max_offset);
    if tasks.is_empty() {
        p.text(viewport, if query.is_empty() { tr("v3.ui.a8aff7b5") } else { tr("v3.ui.8c4e8c45") }, 12, NORMAL, c.muted, CENTER);
    }
    for (i, t) in tasks.iter().skip(s.super_offset).take(visible).enumerate() {
        let b = r(viewport.x, viewport.y + i as i32 * 78, viewport.w, 72);
        let active = t.id == s.super_selected;
        let hot = ui::link(s, b, SuperSelect(t.id.clone()));
        p.panel(b, 7, if active { c.accent } else { c.line_light }, if active { c.active } else if hot { c.hover } else { c.bg });
        let mode_lbl = if t.mode.is_empty() { "CHAT" } else { t.mode.as_str() };
        p.text(r(b.x + 10, b.y + 6, b.w - 64, 19), &t.title, 12, SEMIBOLD, c.ink, LEFT);
        let badge = r(b.right() - 48, b.y + 6, 40, 16);
        p.round(badge, 4, c.raised);
        p.text(badge, &mode_lbl.to_uppercase(), 9, MEDIUM, c.sub, CENTER);
        p.text(r(b.x + 10, b.y + 27, b.w - 20, 17), &crate::i18n::tf("v3.fmt.1b059ee4", &[("p0", super_status(&t.status)), ("p1", &format!("{}", t.attempts)), ("p2", &format!("{}", t.tokens))]), 10, NORMAL, if t.status == "needs_attention" { c.warn } else { c.muted }, LEFT);
        p.text(r(b.x + 10, b.y + 46, b.w - 20, 18), &t.summary, 10, NORMAL, c.sub, LEFT);
    }
    ui::fade_veil(
        p,
        s,
        viewport,
        c.bg,
        crate::anim::anim_key("super_list_fade"),
        crate::anim::anim_key_str_i("sf", s.super_filter, s.super_offset as i64),
        160.0,
    );
    let footer = r(a.x + 7, a.bottom() - 35, a.w - 14, 30);
    p.text(r(footer.x, footer.y, footer.w - 88, 30), &format!("{} / {}", (s.super_offset + visible).min(tasks.len()), tasks.len()), 11, NORMAL, c.muted, LEFT);
    if s.super_offset > 0 {
        ui::icon_btn(p, s, c, r(footer.right() - 62, footer.y + 2, 28, 28), SuperPage(-(visible as i32)), "chevron-left", 14);
    }
    if s.super_offset + visible < tasks.len() {
        ui::icon_btn(p, s, c, r(footer.right() - 30, footer.y + 2, 28, 28), SuperPage(visible as i32), "chevron-right", 14);
    }
}

fn render_super_composer(p: &mut Canvas, s: &mut State, c: Colors, b: R, snap: bool, followup: bool) {
    p.panel(b, 11, if s.focused && s.focus_outlines { c.accent } else { c.line }, c.surface);
    s.set_input(r(b.x + 12, b.y + 10, b.w - 24, b.h - 52), c.surface);
    if snap {
        p.text(s.input, if followup { tr("v3.ui.2aa39b19") } else { tr("v3.ui.11244176") }, 12, NORMAL, c.muted, LEFT);
    }
    let y = b.bottom() - 36;
    if !followup {
        ui::pill_btn(p, s, c, r(b.x + 10, y, 64, 28), SuperMode, None, if s.super_mode == "code" { "Code" } else { "Chat" }, false);
        if s.super_mode == "code" {
            let ws_lbl = if s.super_workspace.is_empty() {
                tr("v3.ui.b6eef2b9").to_owned()
            } else {
                std::path::Path::new(&s.super_workspace)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(tr("v3.ui.0b46e2a4"))
                    .to_owned()
            };
            ui::pill_btn(p, s, c, r(b.x + 80, y, (b.w - 186).clamp(80, 190), 28), SuperWorkspace, Some("folder"), &ws_lbl, false);
        }
    }
    ui::pill_btn(p, s, c, r(b.right() - 94, y, 84, 28), Send, Some("arrow-up"), if followup { tr("panel.superAgent.add") } else { tr("panel.superAgent.send") }, true);
}

fn render_super_dispatch(p: &mut Canvas, s: &mut State, c: Colors, a: R, snap: bool) {
    let w = (a.w - 28).clamp(150, 640);
    let x = a.x + (a.w - w) / 2;
    let y = a.y + 32;
    p.text(r(x, y, w, 32), tr("panel.superAgent.new"), 22, BOLD, c.ink, LEFT);
    p.text(r(x, y + 38, w, 31), tr("v3.ui.49104b8d"), 12, NORMAL, c.sub, WRAP);
    let b = r(x, y + 78, w, 152);
    render_super_composer(p, s, c, b, snap, false);
    let sy = b.bottom() + 26;
    p.text(r(x, sy, w, 22), tr("panel.superAgent.templatesTitle"), 12, SEMIBOLD, c.muted, LEFT);
    let tw = (w - 8) / 2;
    for (i, (tag, title, desc)) in SUPER_TEMPLATES.iter().enumerate() {
        let (title, desc) = (tr(title), tr(desc));
        let b = r(x + i as i32 % 2 * (tw + 8), sy + 30 + i as i32 / 2 * 110, tw, 102);
        let hot = ui::link(s, b, SuperTemplate(desc));
        p.panel(b, 8, c.line_light, if hot { c.hover } else { c.surface });
        p.text(r(b.x + 10, b.y + 5, b.w - 20, 18), tag, 10, MEDIUM, c.muted, LEFT);
        p.text(r(b.x + 10, b.y + 26, b.w - 20, 20), title, 12, SEMIBOLD, c.ink, LEFT);
        p.text(r(b.x + 10, b.y + 49, b.w - 20, 48), desc, 11, NORMAL, c.sub, WRAP);
    }
}

fn render_super_detail(p: &mut Canvas, s: &mut State, c: Colors, a: R, task: &SuperTask, snap: bool) {
    let body = r(a.x + 12, a.y + 12, a.w - 24, a.h - 24);
    p.text(r(body.x, body.y, body.w, 30), &task.title, 17, SEMIBOLD, c.ink, LEFT);
    p.text(
        r(body.x, body.y + 34, body.w - 156, 24),
        &crate::i18n::tf("v3.fmt.e038c9af", &[("p0", super_status(&task.status)), ("p1", &task.mode.to_uppercase().to_string()), ("p2", &format!("{}", task.attempts)), ("p3", &format!("{}", task.tokens))]),
        12,
        NORMAL,
        c.muted,
        LEFT,
    );
    let active = ["running", "queued", "waiting"].contains(&task.status.as_str());
    ui::pill_btn(
        p,
        s,
        c,
        r(body.right() - 146, body.y + 32, 68, 28),
        if active { SuperStop(task.id.clone()) } else { SuperRetry(task.id.clone()) },
        None,
        if active { tr("ui.chat.stop") } else { tr("ui.camera.retry") },
        false,
    );
    if !active {
        ui::pill_btn(p, s, c, r(body.right() - 70, body.y + 32, 70, 28), SuperDelete(task.id.clone()), None, tr("ui.mcp.remove"), false);
    }
    let composer = r(body.x, body.bottom() - 118, body.w, 116);
    let prompt_h = if s.super_detail_prompt.is_some() { 44 } else { 0 };
    let list = r(body.x, body.y + 66, body.w, (composer.y - body.y - 76 - prompt_h).max(30));
    s.super_detail_rect = list;
    let mut text = Vec::new();
    if !s.super_detail_summary.is_empty() {
        text.push((tr("v3.ui.6914469c").to_string(), s.super_detail_summary.clone()));
    }
    text.extend(s.super_detail_rows.iter().map(|m| {
        let lbl = if m.role == "user" {
            tr("v3.ui.ccf5314c")
        } else if m.role == "tool" {
            if m.tool_name.is_empty() { tr("v3.ui.3d4d1075") } else { m.tool_name.as_str() }
        } else {
            tr("v3.ui.b47dee4a")
        };
        (lbl.to_string(), m.text.clone())
    }));
    let heights: Vec<_> = text.iter().map(|(_, t)| measure_markdown(p, t, list.w - 12) + 30).collect();
    let total: i32 = heights.iter().sum();
    s.super_detail_scroll = s.super_detail_scroll.clamp(0, (total - list.h).max(0));
    let mut y = list.y - (total - list.h).max(0) + s.super_detail_scroll;
    p.with_clip(list, |p| {
        for ((label, text), height) in text.iter().zip(heights) {
            if y + height > list.y && y < list.bottom() {
                p.text(r(list.x, y, list.w, 22), label, 11, SEMIBOLD, c.muted, LEFT);
                draw_markdown(p, list.x + 4, y + 23, list.w - 12, text, c);
            }
            y += height;
        }
    });
    if let Some(prompt) = &s.super_detail_prompt {
        let b = r(body.x, composer.y - 42, body.w, 36);
        p.panel(b, 7, c.accent, c.surface);
        p.text(r(b.x + 8, b.y, b.w - 148, b.h), tr("v3.ui.dce505db"), 12, MEDIUM, c.ink, LEFT);
        if prompt.kind == "questions" {
            ui::pill_btn(p, s, c, r(b.right() - 98, b.y + 4, 90, 28), SuperRespond(true), None, tr("v3.ui.4df841e3"), true);
        } else {
            ui::pill_btn(p, s, c, r(b.right() - 138, b.y + 4, 60, 28), SuperRespond(false), None, tr("ui.tui.deny"), false);
            ui::pill_btn(p, s, c, r(b.right() - 72, b.y + 4, 64, 28), SuperRespond(true), None, tr("ui.modal.confirm"), true);
        }
    }
    render_super_composer(p, s, c, composer, snap, true);
}

fn render_super_inspector(p: &mut Canvas, s: &mut State, c: Colors, a: R) {
    p.fill(a, c.side);
    p.fill(r(a.x, a.y, 1, a.h), c.line_light);
    let tw = a.w / 3;
    let bar_target_x = a.x + s.super_inspector_tab.min(2) as i32 * tw + 6;
    let bar_x = s.anim.tween_px(crate::anim::anim_key("super_insp_x"), bar_target_x as f32, 160.0);
    for (i, label) in [tr("panel.superAgent.settings"), tr("panel.superAgent.deliveries"), tr("panel.superAgent.pending")].into_iter().enumerate() {
        let b = r(a.x + i as i32 * tw, a.y, tw, 40);
        let active = s.super_inspector_tab == i as u8;
        let hot = ui::link(s, b, SuperInspectorTab(i as u8));
        let ht = s.anim.tween_hover(crate::anim::anim_key_i("super_insp_h", i as i64, 0), hot && !active, 120.0);
        let at = s.anim.tween_active(crate::anim::anim_key_i("super_insp_a", i as i64, 0), active, 140.0);
        if at.max(ht) > 0.01 {
            p.layer(b, 0, c.hover, (at.max(ht) * 255.0).round() as u8);
        }
        p.text(b, label, 12, MEDIUM, c.ink, CENTER);
    }
    p.fill(r(bar_x.round() as i32, a.y + 38, (tw - 12).max(12), 2), c.accent);
    let viewport = r(a.x + 10, a.y + 48, a.w - 20, a.h - 58);
    s.super_inspector_rect = viewport;
    let mut y = viewport.y - s.super_inspector_scroll;
    let start = s.hits.len();
    p.with_clip(viewport, |p| {
        if s.super_inspector_tab == 0 {
            for (i, (label, on)) in [
                (tr("panel.superAgent.enabled"), s.super_enabled),
                (tr("panel.superAgent.watchdog"), s.super_independent),
                (tr("v3.ui.b3e1bf5b"), s.super_observe),
            ]
            .into_iter()
            .enumerate()
            {
                let b = r(viewport.x, y, viewport.w, 34);
                p.text(r(b.x, b.y, b.w - 48, b.h), label, 12, NORMAL, c.ink, LEFT);
                let sw = r(b.right() - 40, b.y + 6, 40, 22);
                ui::link(s, sw, SuperConfigToggle(i as u8));
                ui::toggle_switch(p, s, c, sw, crate::anim::anim_key_i("super_cfg_sw", i as i64, 0), on);
                y += 38;
            }
            for (key, label, value) in [
                ("router", tr("v3.ui.e68b08a1"), s.super_router_model.clone()),
                ("worker", tr("v3.ui.8a4848ef"), s.super_worker_model.clone()),
                ("workers", tr("panel.superAgent.maxWorkers"), s.super_max_concurrency.to_string()),
                ("attempts", tr("panel.superAgent.maxAttempts"), s.super_max_turns.to_string()),
                ("tokens", tr("v3.ui.8ad07121"), s.super_max_tokens.to_string()),
                ("rules", tr("panel.superAgent.rules"), s.super_rules.clone()),
            ] {
                p.text(r(viewport.x, y, viewport.w, 20), label, 11, MEDIUM, c.sub, LEFT);
                y += 22;
                let b = r(viewport.x, y, viewport.w, 31);
                p.panel(b, 6, c.line, c.bg);
                let target = InlineTarget::SuperConfig(key);
                ui::link(s, b, InlineFocus(target.clone(), value.clone()));
                if s.inline_target == Some(target) {
                    s.set_inline(b.pad(6), c.bg);
                } else {
                    p.text(b.pad(6), if value.is_empty() { tr("v3.ui.d8d0a7c1") } else { &value }, 12, NORMAL, c.ink, LEFT);
                }
                y += 43;
            }
            p.text(r(viewport.x, y, viewport.w, 20), tr("panel.superAgent.sources"), 11, MEDIUM, c.muted, LEFT);
            y += 26;
            for source in ["github", "automation", "notification"] {
                let b = r(viewport.x, y, viewport.w, 28);
                ui::pill_btn(p, s, c, b, SuperSourceToggle(source), None, source, s.super_sources.iter().any(|v| v == source));
                y += 33;
            }
            ui::pill_btn(p, s, c, r(viewport.x, y, viewport.w, 32), SuperSaveConfig, None, tr("panel.superAgent.save"), true);
            y += 42;
        } else {
            let deliveries = if s.super_inspector_tab == 1 {
                s.super_deliveries.clone()
            } else {
                s.super_events.clone()
            };
            if deliveries.is_empty() {
                p.text(r(viewport.x, y, viewport.w, 40), tr("panel.walletMessage.msgNone"), 12, NORMAL, c.muted, CENTER);
                y += 40;
            }
            for d in deliveries {
                let b = r(viewport.x, y, viewport.w, 82);
                if b.bottom() > viewport.y && b.y < viewport.bottom() {
                    p.panel(b, 7, c.line_light, c.surface);
                    p.text(r(b.x + 8, b.y + 5, b.w - 16, 20), super_status(&d.status), 11, SEMIBOLD, c.sub, LEFT);
                    p.text(r(b.x + 8, b.y + 26, b.w - 16, 24), &d.summary, 11, NORMAL, c.ink, WRAP);
                    if s.super_inspector_tab == 1 {
                        if !d.task_id.is_empty() {
                            ui::pill_btn(p, s, c, r(b.x + 8, b.y + 54, (b.w / 2 - 10).max(50), 22), SuperSelect(d.task_id), None, tr("panel.quantEvent.qeView"), false);
                        }
                        if !d.read {
                            ui::pill_btn(p, s, c, r(b.x + b.w / 2, b.y + 54, b.w / 2 - 8, 22), SuperMarkRead(d.id), None, tr("v3.ui.504ecf73"), false);
                        }
                    } else if d.status == "needs_attention" {
                        ui::pill_btn(p, s, c, r(b.x + 8, b.y + 54, b.w - 16, 22), SuperRetryEvent(d.id), None, tr("panel.superAgent.retryEvent"), false);
                    }
                }
                y += 90;
            }
        }
    });
    ui::fade_veil(
        p,
        s,
        viewport,
        c.side,
        crate::anim::anim_key("super_insp_fade"),
        crate::anim::anim_key_str_i("si", &s.super_selected, s.super_inspector_tab as i64),
        160.0,
    );
    ui::clip_hits(s, start, viewport);
    if matches!(s.inline_target, Some(InlineTarget::SuperConfig(_)))
        && (s.inline_rect.y < viewport.y || s.inline_rect.bottom() > viewport.bottom())
    {
        s.inline_rect = R::default();
    }
    s.super_inspector_scroll = s.super_inspector_scroll.clamp(0, (y - viewport.y + s.super_inspector_scroll - viewport.h).max(0));
}

/// Complete V2-parity Quant Workbench: topbar, tools dock, interactive candlestick chart
/// (volume, MA(9/21), crosshair), 6 bottom sub-tabs, and right Quant AI pane.
pub fn render_quant(p: &mut Canvas, s: &mut State, c: Colors, area: R, _snap: bool) {
    let tb = r(area.x, area.y, area.w, 52);
    p.fill(tb, c.bg);
    p.fill(r(tb.x, tb.bottom() - 1, tb.w, 1), c.line_light);
    let icon_box = r(tb.x + 14, tb.y + 11, 30, 30);
    p.panel(icon_box, 8, c.line_light, c.surface);
    p.icon("chart-line", icon_box.center(16), c.ink);
    p.text(r(icon_box.right() + 10, tb.y, 110, 52), tr("ui.quant.title"), 15, BOLD, c.ink, LEFT);
    let paper_badge = r(icon_box.right() + 120, tb.y + 16, 48, 20);
    p.round(paper_badge, 4, mix_color(c.green, c.bg, 0.85));
    p.text(paper_badge, "Paper", 10, SEMIBOLD, c.green, CENTER);

    if s.quant_projects.is_empty() {
        let cy = area.y + area.h / 2 - 48;
        let mark = r(area.x + area.w / 2 - 28, cy, 56, 56);
        p.panel(mark, 14, c.line_light, c.surface);
        p.icon("chart-line", mark.center(24), c.muted);
        p.text(r(area.x, cy + 72, area.w, 28), tr("v3.ui.4bda877c"), 18, BOLD, c.ink, CENTER);
        p.text(r(area.x, cy + 104, area.w, 22), tr("v3.ui.509a4a7b"), 13, NORMAL, c.muted, CENTER);
        ui::pill_btn(p, s, c, r(area.x + area.w / 2 - 58, cy + 140, 116, 34), QuantNew, Some("plus"), tr("v3.ui.32b98c60"), true);
        return;
    }

    let mut rx = tb.right() - 12;
    rx -= 88;
    ui::pill_btn(p, s, c, r(rx, tb.y + 11, 88, 30), QuantNew, Some("plus"), tr("v3.ui.0cda8d1c"), true);
    rx -= 82;
    ui::pill_btn(p, s, c, r(rx, tb.y + 11, 76, 30), QuantRefresh, Some("refresh"), tr("ui.vmFiles.refresh"), false);
    rx -= 86;
    ui::pill_btn(
        p,
        s,
        c,
        r(rx, tb.y + 11, 80, 30),
        QuantLayoutToggle,
        Some(if s.quant_ext.layout_immersive { "minimize" } else { "maximize" }),
        if s.quant_ext.layout_immersive { tr("v3.ui.6a508060") } else { tr("v3.ui.29111db2") },
        false,
    );
    rx -= 88;
    ui::pill_btn(p, s, c, r(rx, tb.y + 11, 82, 30), QuantImportDataset, Some("file-import"), tr("v3.ui.5e1024da"), false);

    // Tools dock strip (all 6 sub-workbenches + wallet + settings)
    let dock_h = 34;
    let dock = r(area.x, tb.bottom(), area.w, dock_h);
    p.fill(dock, c.surface);
    p.fill(r(dock.x, dock.bottom() - 1, dock.w, 1), c.line_light);
    let venue_lower = s.quant_ext.venue.to_lowercase();
    let is_kraken = venue_lower == "kraken";
    let mut dx = dock.x + 12;
    let tools: &[(&str, &str)] = &[
        ("events", tr("v3.ui.a12406b1")),
        ("strategies", tr("v3.ui.5902cebe")),
        ("native-paper", tr("v3.ui.9d3df0cc")),
        ("execution", tr("v3.ui.ec06a92f")),
        ("exchange", tr("v3.ui.d1c4ee1a")),
        ("risk", tr("v3.ui.d332b3c3")),
    ];
    for &(id, lbl) in tools {
        if is_kraken && (id == "execution" || id == "exchange") {
            continue;
        }
        let bw = p.width_of(lbl, 11, MEDIUM) + 18;
        if dx + bw > dock.right() - 180 {
            break;
        }
        ui::pill_btn(p, s, c, r(dx, dock.y + 5, bw, 24), QuantOpenSub(id), None, lbl, s.quant_ext.sub_modal == id);
        dx += bw + 6;
    }
    ui::pill_btn(p, s, c, r(dock.right() - 166, dock.y + 5, 72, 24), QuantOpenWallet, Some("key"), tr("ui.wallet.title"), false);
    ui::pill_btn(p, s, c, r(dock.right() - 88, dock.y + 5, 76, 24), QuantSettingsOpen, Some("settings"), tr("ui.tui.configTitle"), false);

    let body = r(area.x + 10, dock.bottom() + 10, area.w - 20, area.bottom() - dock.bottom() - 20);
    if s.quant_ext.chart_fullscreen {
        render_quant_chart(p, s, c, body);
        return;
    }

    let list_w = 196.min(body.w / 5).max(140);
    let ai_w = if !s.quant_ext.layout_immersive && body.w > 900 { 296 } else { 0 };
    let list_r = r(body.x, body.y, list_w, body.h);
    let mid_x = list_r.right() + 10;
    let mid_w = (body.right() - ai_w - if ai_w > 0 { 10 } else { 0 } - mid_x).max(200);

    // Project selector list
    p.panel(list_r, 9, c.line_light, c.surface);
    p.text(r(list_r.x + 10, list_r.y + 8, list_w - 20, 20), tr("v3.ui.22336e6b"), 12, SEMIBOLD, c.ink, LEFT);
    let projects = s.quant_projects.clone();
    let project_list = r(list_r.x + 5, list_r.y + 32, list_w - 10, list_r.h - 40);
    s.page_scroll = s.page_scroll.clamp(0, (projects.len() as i32 * 48 - project_list.h).max(0));
    let hit_start = s.hits.len();
    p.with_clip(project_list, |p| {
        for (i, proj) in projects.iter().enumerate() {
            let pb = r(list_r.x + 6, list_r.y + 34 + i as i32 * 48 - s.page_scroll, list_w - 12, 42);
            if pb.bottom() <= project_list.y || pb.y >= project_list.bottom() {
                continue;
            }
            let active = i == s.quant_selected;
            let hot = ui::link(s, pb, QuantSelect(i));
            if active {
                p.round(pb, 6, c.active);
            } else if hot {
                p.round(pb, 6, c.hover);
            }
            p.text(r(pb.x + 8, pb.y + 5, pb.w - 16, 18), &proj.name, 11, SEMIBOLD, c.ink, LEFT);
            p.text(r(pb.x + 8, pb.y + 23, pb.w - 16, 14), &format!("{} · {}", proj.symbol, proj.venue), 9, NORMAL, c.muted, LEFT);
        }
    });
    ui::clip_hits(s, hit_start, project_list);

    // Center: chart + KPI strip + 6 bottom tabs
    let chart_h = (body.h * 46 / 100).max(180);
    render_quant_chart(p, s, c, r(mid_x, body.y, mid_w, chart_h));

    // Paper KPI bar
    let kpi_y = body.y + chart_h + 8;
    let sel = s.quant_projects.get(s.quant_selected);
    let kpi_r = r(mid_x, kpi_y, mid_w, 54);
    p.panel(kpi_r, 8, c.line_light, c.surface);
    let kw = (mid_w - 118) / 4;
    let metrics = [
        (tr("v3.ui.1285bae0"), if s.quant_ext.equity.is_empty() { sel.map_or("0", |p| p.cash.as_str()) } else { s.quant_ext.equity.as_str() }),
        (tr("v3.ui.2bb704d9"), sel.map_or("0", |p| p.cash.as_str())),
        (tr("v3.ui.724084b5"), sel.map_or("0", |p| p.position.as_str())),
        (tr("v3.ui.307d6667"), sel.map_or("0", |p| p.fees.as_str())),
    ];
    for (i, (lbl, val)) in metrics.into_iter().enumerate() {
        let x = kpi_r.x + 10 + i as i32 * kw;
        p.text(r(x, kpi_r.y + 7, kw - 6, 15), lbl, 10, NORMAL, c.muted, LEFT);
        p.mono_text(r(x, kpi_r.y + 24, kw - 6, 22), val, 13, BOLD, c.ink, LEFT);
    }
    ui::pill_btn(
        p,
        s,
        c,
        r(kpi_r.right() - 100, kpi_r.y + 12, 90, 30),
        QuantPaperToggle,
        Some(if s.quant_ext.paper_running { "player-pause" } else { "player-play" }),
        if s.quant_ext.paper_running { tr("v3.ui.510219ce") } else { tr("v3.ui.730af63c") },
        !s.quant_ext.paper_running,
    );

    // Bottom 6-tab panel
    let bot_y = kpi_r.bottom() + 8;
    let bot = r(mid_x, bot_y, mid_w, (body.bottom() - bot_y).max(120));
    render_quant_bottom(p, s, c, bot);

    // Right Quant AI pane
    if ai_w > 0 {
        render_quant_ai(p, s, c, r(body.right() - ai_w, body.y, ai_w, body.h));
    }
}

fn render_quant_chart(p: &mut Canvas, s: &mut State, c: Colors, a: R) {
    let hdr = r(a.x, a.y, a.w, 28);
    let price = if s.quant_quote.is_empty() { tr("v3.ui.844f7826").into() } else { format!("{} · {}", s.quant_ext.product, s.quant_quote) };
    p.mono_text(r(hdr.x + 4, hdr.y, 200, 28), &price, 12, SEMIBOLD, c.ink, LEFT);
    let mut tx = hdr.x + 206;
    let ivs = if s.quant_ext.intervals.is_empty() { vec![60, 300, 900, 3600, 86400] } else { s.quant_ext.intervals.clone() };
    for iv in ivs.iter().take(6) {
        let lbl = match iv {
            60 => "1m",
            300 => "5m",
            900 => "15m",
            3600 => "1h",
            21600 => "6h",
            86400 => "1d",
            _ => "K",
        };
        if tx + 38 > hdr.right() - 120 {
            break;
        }
        ui::pill_btn(p, s, c, r(tx, hdr.y + 2, 34, 22), QuantInterval(*iv), None, lbl, s.quant_ext.interval == *iv);
        tx += 38;
    }
    ui::icon_btn(p, s, c, r(hdr.right() - 86, hdr.y + 2, 24, 24), QuantZoom(-1), "zoom-in", 13);
    ui::icon_btn(p, s, c, r(hdr.right() - 60, hdr.y + 2, 24, 24), QuantZoom(1), "zoom-out", 13);
    ui::icon_btn(p, s, c, r(hdr.right() - 32, hdr.y + 2, 24, 24), QuantFullscreenToggle, if s.quant_ext.chart_fullscreen { "minimize" } else { "maximize" }, 13);

    let cr = r(a.x, hdr.bottom() + 4, a.w, (a.h - 32).max(80));
    let total = s.quant_candles.len();
    let view_n = if s.quant_ext.zoom_count == 0 { total } else { s.quant_ext.zoom_count.min(total) };
    let start_i = total.saturating_sub(view_n + s.quant_ext.pan_offset);
    let end_i = (start_i + view_n).min(total);
    let slice = if total > 0 { &s.quant_candles[start_i..end_i] } else { &[] };
    let vslice = if s.quant_ext.volumes.len() >= end_i { &s.quant_ext.volumes[start_i..end_i] } else { &[] };
    p.candle_chart_ex(
        cr,
        slice,
        vslice,
        CandleOptions { show_volume: true, show_ma: true, mouse: s.mouse },
        c,
    );
    if slice.is_empty() && !s.quant_market_status.is_empty() {
        p.text(r(cr.x, cr.y + cr.h / 2 - 14, cr.w, 28), &s.quant_market_status, 11, NORMAL, c.muted, CENTER);
    }
}

fn render_quant_bottom(p: &mut Canvas, s: &mut State, c: Colors, bot: R) {
    p.panel(bot, 9, c.line_light, c.surface);
    let tab_bar = r(bot.x + 8, bot.y + 6, bot.w - 16, 28);
    let mut tx = tab_bar.x;
    for (i, lbl) in [tr("v3.ui.76173a2e"), tr("v3.ui.1e6a5c0a"), tr("v3.ui.27e295f3"), tr("v3.ui.5bb13399"), tr("v3.ui.7666cd43"), tr("v3.ui.8ccb70ab")].into_iter().enumerate() {
        let tw = (p.width_of(lbl, 11, MEDIUM) + 18).min(96);
        ui::pill_btn(p, s, c, r(tx, tab_bar.y, tw, 24), QuantSubTab(i as u8), None, lbl, s.quant_ext.sub_tab == i as u8);
        tx += tw + 5;
    }
    let body = r(bot.x + 10, tab_bar.bottom() + 6, bot.w - 20, (bot.bottom() - tab_bar.bottom() - 12).max(40));
    p.with_clip(body, |p| match s.quant_ext.sub_tab {
        0 => {
            ui::pill_btn(p, s, c, r(body.x, body.y, 76, 24), QuantStrategy("sma-cross"), None, tr("v3.ui.577b8d69"), s.quant_ext.strategy == "sma-cross");
            ui::pill_btn(p, s, c, r(body.x + 82, body.y, 82, 24), QuantStrategy("walk-forward"), None, tr("v3.ui.5f16d155"), s.quant_ext.strategy == "walk-forward");
            ui::pill_btn(p, s, c, r(body.x + 170, body.y, 72, 24), QuantStrategy("amm"), None, tr("v3.ui.0d2bb676"), s.quant_ext.strategy == "amm");
            ui::pill_btn(p, s, c, r(body.right() - 88, body.y, 88, 24), QuantBacktestRun, Some("player-play"), tr("v3.ui.283a7b05"), true);
            let mut ry = body.y + 32;
            let runs = s.quant_ext.runs.clone();
            if runs.is_empty() {
                p.text(r(body.x, ry + 12, body.w, 28), tr("v3.ui.e9328bc4"), 11, NORMAL, c.muted, LEFT);
            } else {
                for run in runs.iter().take(4) {
                    if ry + 42 > body.bottom() { break; }
                    let rb = r(body.x, ry, body.w, 38);
                    p.panel(rb, 6, c.line_light, c.bg);
                    p.text(r(rb.x + 8, rb.y + 4, 190, 16), &format!("{} · {}", run.strategy, run.return_pct), 11, SEMIBOLD, c.ink, LEFT);
                    p.text(r(rb.x + 8, rb.y + 20, 210, 14), &crate::i18n::tf("v3.fmt.dced69a1", &[("p0", &run.sharpe.to_string()), ("p1", &run.drawdown.to_string()), ("p2", &format!("{}", run.trades))]), 9, NORMAL, c.muted, LEFT);
                    if run.equity.len() >= 2 {
                        p.sparkline_chart(r(rb.right() - 180, rb.y + 4, 110, 30), &run.equity, c.accent, mix_color(c.accent, c.bg, 0.85));
                    }
                    ui::pill_btn(p, s, c, r(rb.right() - 62, rb.y + 8, 56, 22), QuantExportRun(run.id.clone()), None, tr("eda.btn.exportLabel"), false);
                    ry += 44;
                }
            }
        }
        1 => {
            ui::pill_btn(p, s, c, r(body.x, body.y, 48, 24), QuantOrderSide("buy"), None, tr("panel.quantEvent.qeBuy"), s.quant_ext.order_side == "buy");
            ui::pill_btn(p, s, c, r(body.x + 52, body.y, 48, 24), QuantOrderSide("sell"), None, tr("panel.quantEvent.qeSell"), s.quant_ext.order_side == "sell");
            ui::pill_btn(p, s, c, r(body.x + 108, body.y, 50, 24), QuantOrderType("market"), None, tr("v3.ui.7b4f88f8"), s.quant_ext.order_type == "market");
            ui::pill_btn(p, s, c, r(body.x + 162, body.y, 50, 24), QuantOrderType("limit"), None, tr("panel.quantExchange.price"), s.quant_ext.order_type == "limit");
            let qb = r(body.x + 220, body.y, 76, 24);
            let qf = s.inline_target == Some(InlineTarget::QuantOrderQty);
            p.panel(qb, 5, if qf { c.accent } else { c.line }, c.bg);
            ui::link(s, qb, InlineFocus(InlineTarget::QuantOrderQty, s.quant_ext.order_qty.clone()));
            if qf { s.set_inline(qb.pad(4), c.bg); } else { p.mono_text(qb.pad(5), &s.quant_ext.order_qty, 10, NORMAL, c.ink, LEFT); }
            if s.quant_ext.order_type == "limit" {
                let pb = r(qb.right() + 6, body.y, 82, 24);
                let pf = s.inline_target == Some(InlineTarget::QuantOrderPrice);
                p.panel(pb, 5, if pf { c.accent } else { c.line }, c.bg);
                ui::link(s, pb, InlineFocus(InlineTarget::QuantOrderPrice, s.quant_ext.order_price.clone()));
                if pf { s.set_inline(pb.pad(4), c.bg); } else { p.mono_text(pb.pad(5), if s.quant_ext.order_price.is_empty() { tr("v3.ui.b70c2d28") } else { &s.quant_ext.order_price }, 10, NORMAL, c.ink, LEFT); }
            }
            ui::pill_btn(p, s, c, r(body.right() - 144, body.y, 68, 24), QuantOrderSubmit, None, tr("v3.ui.fd6ce2a7"), true);
            ui::pill_btn(p, s, c, r(body.right() - 70, body.y, 70, 24), QuantOrderCancelAll, None, tr("v3.ui.c6efed81"), false);
            let mut ry = body.y + 32;
            let orders = s.quant_ext.orders.clone();
            for ord in orders.iter().take(5) {
                if ry + 26 > body.bottom() { break; }
                let rb = r(body.x, ry, body.w, 24);
                p.text(r(rb.x + 6, rb.y, rb.w - 76, 24), &format!("{} · {} · {}", ord.title, ord.detail, ord.status), 10, NORMAL, c.sub, LEFT);
                if ord.cancellable {
                    ui::pill_btn(p, s, c, r(rb.right() - 56, rb.y + 1, 52, 22), QuantOrderCancel(ord.id.clone()), None, tr("v3.ui.fc150cab"), false);
                }
                ry += 26;
            }
        }
        2 => {
            let mut ry = body.y;
            let docs = s.quant_ext.research.clone();
            if docs.is_empty() {
                p.text(body, tr("v3.ui.33715aad"), 11, NORMAL, c.muted, LEFT);
            } else {
                for doc in docs.iter().take(6) {
                    if ry + 30 > body.bottom() { break; }
                    let rb = r(body.x, ry, body.w, 28);
                    let hot = ui::link(s, rb, QuantResearchOpen(doc.id.clone()));
                    p.panel(rb, 6, c.line_light, if hot { c.hover } else { c.bg });
                    p.text(r(rb.x + 8, rb.y, rb.w - 100, 28), &doc.title, 11, MEDIUM, c.ink, LEFT);
                    p.text(r(rb.right() - 88, rb.y, 80, 28), &doc.ts, 9, NORMAL, c.muted, RIGHT);
                    ry += 32;
                }
            }
        }
        3 => {
            let fields = [
                ("maxOrder", tr("v3.ui.9f365c36"), s.quant_ext.max_order.clone()),
                ("maxExposure", tr("v3.ui.dee2185b"), s.quant_ext.max_exposure.clone()),
                ("maxPosition", tr("panel.quantNativePaper.npPositionLimit"), s.quant_ext.max_position.clone()),
                ("feeBps", tr("v3.ui.a64af8d9"), s.quant_ext.risk_fee_bps.clone()),
                ("slippageBps", tr("v3.ui.d78d9a87"), s.quant_ext.risk_slippage_bps.clone()),
            ];
            let fw = (body.w - 24) / 3;
            for (i, (k, lbl, val)) in fields.into_iter().enumerate() {
                let fx = body.x + (i as i32 % 3) * (fw + 10);
                let fy = body.y + (i as i32 / 3) * 44;
                p.text(r(fx, fy, fw, 14), lbl, 9, NORMAL, c.muted, LEFT);
                let ib = r(fx, fy + 16, fw, 24);
                let target = InlineTarget::QuantRisk(k.into());
                let foc = s.inline_target.as_ref() == Some(&target);
                p.panel(ib, 5, if foc { c.accent } else { c.line }, c.bg);
                ui::link(s, ib, InlineFocus(target, val.clone()));
                if foc { s.set_inline(ib.pad(4), c.bg); } else { p.mono_text(ib.pad(5), if val.is_empty() { "—" } else { &val }, 10, NORMAL, c.ink, LEFT); }
            }
            ui::pill_btn(p, s, c, r(body.right() - 88, body.y + 60, 88, 26), QuantRiskSave, None, tr("v3.ui.0c42ce7a"), true);
        }
        4 => {
            let mut ry = body.y;
            if s.quant_ext.audit.is_empty() {
                p.text(body, tr("v3.ui.4e953312"), 11, NORMAL, c.muted, LEFT);
            } else {
                for item in s.quant_ext.audit.iter().take(6) {
                    if ry + 22 > body.bottom() { break; }
                    p.mono_text(r(body.x, ry, body.w, 20), &format!("{} {} · {}", item.ts, item.title, item.detail), 10, NORMAL, c.sub, LEFT);
                    ry += 22;
                }
            }
        }
        _ => {
            let hw = (body.w - 12) / 2;
            p.text(r(body.x, body.y, hw, 18), tr("v3.ui.fdb8a59b"), 10, SEMIBOLD, c.green, LEFT);
            p.text(r(body.x + hw + 12, body.y, hw, 18), tr("v3.ui.f56fc462"), 10, SEMIBOLD, c.danger, LEFT);
            for (i, row) in s.quant_ext.bids.iter().take(6).enumerate() {
                let ry = body.y + 20 + i as i32 * 18;
                p.mono_text(r(body.x, ry, hw, 16), &format!("{}  {}", row.price, row.size), 10, NORMAL, c.green, LEFT);
            }
            for (i, row) in s.quant_ext.asks.iter().take(6).enumerate() {
                let ry = body.y + 20 + i as i32 * 18;
                p.mono_text(r(body.x + hw + 12, ry, hw, 16), &format!("{}  {}", row.price, row.size), 10, NORMAL, c.danger, LEFT);
            }
        }
    });
    ui::fade_veil(
        p,
        s,
        body,
        c.surface,
        crate::anim::anim_key("quant_tab_fade"),
        crate::anim::anim_key_i("qt", s.quant_selected as i64, s.quant_ext.sub_tab as i64),
        160.0,
    );
}

fn render_quant_ai(p: &mut Canvas, s: &mut State, c: Colors, a: R) {
    p.panel(a, 9, c.line_light, c.surface);
    p.icon("wand", r(a.x + 12, a.y + 11, 14, 14), c.accent);
    p.text(r(a.x + 32, a.y + 6, a.w - 120, 24), tr("v3.ui.5db2516b"), 12, SEMIBOLD, c.ink, LEFT);
    ui::pill_btn(
        p,
        s,
        c,
        r(a.right() - 78, a.y + 7, 68, 22),
        QuantChatAutonomousToggle,
        None,
        if s.quant_ext.chat_autonomous { tr("v3.ui.08cf5d18") } else { tr("v3.ui.cbb22526") },
        s.quant_ext.chat_autonomous,
    );
    p.fill(r(a.x, a.y + 36, a.w, 1), c.line_light);

    let comp_h = 90;
    let list = r(a.x + 10, a.y + 44, a.w - 20, (a.h - comp_h - 54).max(60));
    if s.quant_ext.chat_messages.is_empty() {
        let mut py = list.y + 12;
        p.text(r(list.x, py, list.w, 22), tr("v3.ui.2e1300a1"), 11, SEMIBOLD, c.muted, LEFT);
        py += 26;
        for prompt in QUANT_PROMPTS {
            let prompt = tr(prompt);
            let pb = r(list.x, py, list.w, 34);
            let hot = ui::link(s, pb, QuantChatPrompt(prompt));
            p.panel(pb, 6, c.line_light, if hot { c.hover } else { c.bg });
            p.text(pb.pad(8), prompt, 11, NORMAL, c.sub, LEFT);
            py += 40;
        }
    } else {
        p.with_clip(list, |p| {
            let mut y = list.y - s.quant_ext.chat_scroll;
            for m in &s.quant_ext.chat_messages {
                let lbl = if m.role == "user" { tr("game.common.you") } else { "Quant AI" };
                let mh = measure_markdown(p, &m.text, list.w - 8) + 24;
                if y + mh > list.y && y < list.bottom() {
                    p.text(r(list.x, y, list.w, 18), lbl, 10, SEMIBOLD, c.muted, LEFT);
                    draw_markdown(p, list.x + 2, y + 18, list.w - 8, &m.text, c);
                }
                y += mh;
            }
        });
    }

    let cb = r(a.x + 10, a.bottom() - comp_h + 6, a.w - 20, 44);
    let focused = s.inline_target == Some(InlineTarget::QuantChatInput);
    p.panel(cb, 7, if focused { c.accent } else { c.line }, c.bg);
    s.quant_ext.chat_input_rect = cb;
    ui::link(s, cb, InlineFocus(InlineTarget::QuantChatInput, String::new()));
    if focused {
        s.set_inline(r(cb.x + 8, cb.y + 8, cb.w - 16, 18), c.bg);
    } else {
        p.text(cb.pad(8), tr("v3.ui.bf33184f"), 11, NORMAL, c.muted, LEFT);
    }
    ui::pill_btn(
        p,
        s,
        c,
        r(a.right() - 78, a.bottom() - 34, 68, 26),
        if s.quant_ext.chat_busy { QuantChatStop } else { QuantChatSend },
        None,
        if s.quant_ext.chat_busy { tr("ui.chat.stop") } else { tr("ui.chat.send") },
        true,
    );
    p.text(r(a.x + 12, a.bottom() - 34, a.w - 98, 26), if s.quant_ext.chat_model.is_empty() { tr("v3.ui.b5bff31c") } else { &s.quant_ext.chat_model }, 10, NORMAL, c.muted, LEFT);
}
