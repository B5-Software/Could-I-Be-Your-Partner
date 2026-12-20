// SPDX-License-Identifier: GPL-3.0-or-later
//! Native SuperAgent mission control and Quant workbench (full V2 parity).
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

const SUPER_TEMPLATES: &[(&str, &str, &str)] = &[
    ("CODE", "代码审查与测试修复", "全面检查当前项目的潜在缺陷、边界条件与测试覆盖，定位并修复发现的问题，运行测试验证修改。"),
    ("CHAT", "多源技术调研报告", "检索并核对一手技术资料，对比主流方案的架构权衡、性能数据与适用边界，提供带来源的报告。"),
    ("CODE", "模块重构与架构清理", "分析目标模块的耦合与技术债，制定最小侵入的重构方案并分步实施，确保原有功能和测试通过。"),
    ("CHAT", "自动化巡检与排查", "检查运行日志、依赖安全与配置一致性，梳理异常根因并给出可验证的修复方案。"),
];

const QUANT_PROMPTS: &[&str] = &[
    "分析当前 BTC-USD 行情结构与波动率",
    "回测双均线策略并评估最大回撤",
    "检查当前风控限额是否合理",
];

fn super_status(status: &str) -> &str {
    match status {
        "running" => tr("执行中"),
        "queued" => tr("排队中"),
        "waiting" => tr("等待中"),
        "needs_attention" => tr("需要处理"),
        "completed" => tr("已交付"),
        "stopped" => tr("已停止"),
        "pending" => tr("待路由"),
        "routing" => tr("路由中"),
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
        &crate::i18n::ui_format!("{} · {}/{} 并发", "{} · {}/{} concurrent", "{} · {}/{} parallel", if s.super_paused { tr("已暂停") } else { tr("运行中") }, s.super_counts[2], s.super_max_concurrency),
        11,
        NORMAL,
        c.muted,
        LEFT,
    );

    // Clickable status count chips in topbar when wide enough
    if tb.w > 780 {
        let mut cx = tb.x + 228;
        for (i, (key, label)) in [("needs_attention", tr("待处理")), ("running", tr("运行")), ("queued", tr("排队")), ("completed", tr("交付"))].into_iter().enumerate() {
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
    let insp_lbl = if unread > 0 { crate::i18n::ui_format!("控制面板 ({unread})", "Controls ({unread})", "Steuerung ({unread})") } else { tr("控制面板").into() };
    let mut rx = tb.right() - 8;
    for (label, act, primary, w) in [
        (insp_lbl.as_str(), SuperInspectorToggle, false, if unread > 0 { 104 } else { 80 }),
        (if s.super_paused { tr("恢复接单") } else { tr("暂停接单") }, SuperTogglePause, false, 80),
        (tr("新任务"), SuperNewTask, true, 76),
    ] {
        rx -= w + 6;
        ui::pill_btn(p, s, c, r(rx, tb.y + 13, w, 30), act, None, label, primary);
    }

    let mut body_y = tb.bottom();
    if !s.super_enabled || s.super_paused {
        let banner = r(area.x, body_y, area.w, 28);
        p.fill(banner, mix_color(c.warn, c.bg, 0.86));
        let msg = if !s.super_enabled { tr("SuperAgent 调度已禁用，可在右侧控制面板重新开启") } else { tr("SuperAgent 当前已暂停接单，现有任务继续运行") };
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
        s.inline_rect = r(search.x + 25, search.y + 6, search.w - 31, 18);
    } else {
        p.text(
            r(search.x + 25, search.y, search.w - 31, search.h),
            if s.super_query.is_empty() { tr("搜索任务…") } else { &s.super_query },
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
        if s.super_sort == "priority" { tr("优先级") } else { tr("更新时间") },
        false,
    );
    let mut x = a.x + 8;
    let mut y = search.bottom() + 10;
    for (i, (key, label)) in [
        ("all", tr("全部")),
        ("needs_attention", tr("需要你")),
        ("running", tr("执行中")),
        ("queued", tr("排队中")),
        ("completed", tr("已交付")),
        ("stopped", tr("已停止")),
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
        p.text(viewport, if query.is_empty() { tr("暂无匹配任务") } else { tr("没有搜索结果") }, 12, NORMAL, c.muted, CENTER);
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
        p.text(r(b.x + 10, b.y + 27, b.w - 20, 17), &crate::i18n::ui_format!("{} · {} 次 · {} tokens", "{} · {} attempts · {} tokens", "{} · {} Versuche · {} Token", super_status(&t.status), t.attempts, t.tokens), 10, NORMAL, if t.status == "needs_attention" { c.warn } else { c.muted }, LEFT);
        p.text(r(b.x + 10, b.y + 46, b.w - 20, 18), &t.summary, 10, NORMAL, c.sub, LEFT);
    }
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
    s.input = r(b.x + 12, b.y + 10, b.w - 24, b.h - 52);
    if snap {
        p.text(s.input, if followup { tr("追加任务说明…") } else { tr("描述目标、约束与验收标准…") }, 12, NORMAL, c.muted, LEFT);
    }
    let y = b.bottom() - 36;
    if !followup {
        ui::pill_btn(p, s, c, r(b.x + 10, y, 64, 28), SuperMode, None, if s.super_mode == "code" { "Code" } else { "Chat" }, false);
        if s.super_mode == "code" {
            let ws_lbl = if s.super_workspace.is_empty() {
                tr("选择工作区").to_owned()
            } else {
                std::path::Path::new(&s.super_workspace)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(tr("已选工作区"))
                    .to_owned()
            };
            ui::pill_btn(p, s, c, r(b.x + 80, y, (b.w - 186).clamp(80, 190), 28), SuperWorkspace, Some("folder"), &ws_lbl, false);
        }
    }
    ui::pill_btn(p, s, c, r(b.right() - 94, y, 84, 28), Send, Some("arrow-up"), if followup { tr("追加") } else { tr("派发任务") }, true);
}

fn render_super_dispatch(p: &mut Canvas, s: &mut State, c: Colors, a: R, snap: bool) {
    let w = (a.w - 28).clamp(150, 640);
    let x = a.x + (a.w - w) / 2;
    let y = a.y + 32;
    p.text(r(x, y, w, 32), tr("新任务"), 22, BOLD, c.ink, LEFT);
    p.text(r(x, y + 38, w, 31), tr("描述任务目标、约束和验收标准，后台会分派并跟踪执行。"), 12, NORMAL, c.sub, WRAP);
    let b = r(x, y + 78, w, 152);
    render_super_composer(p, s, c, b, snap, false);
    let sy = b.bottom() + 26;
    p.text(r(x, sy, w, 22), tr("快速任务模板"), 12, SEMIBOLD, c.muted, LEFT);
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
        &crate::i18n::ui_format!("{} · {} · {} 次 · {} Token", "{} · {} · {} attempts · {} tokens", "{} · {} · {} Versuche · {} Token", super_status(&task.status), task.mode.to_uppercase(), task.attempts, task.tokens),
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
        if active { tr("停止") } else { tr("重试") },
        false,
    );
    if !active {
        ui::pill_btn(p, s, c, r(body.right() - 70, body.y + 32, 70, 28), SuperDelete(task.id.clone()), None, tr("删除"), false);
    }
    let composer = r(body.x, body.bottom() - 118, body.w, 116);
    let prompt_h = if s.super_detail_prompt.is_some() { 44 } else { 0 };
    let list = r(body.x, body.y + 66, body.w, (composer.y - body.y - 76 - prompt_h).max(30));
    s.super_detail_rect = list;
    let mut text = Vec::new();
    if !s.super_detail_summary.is_empty() {
        text.push((tr("任务报告 / 摘要").to_string(), s.super_detail_summary.clone()));
    }
    text.extend(s.super_detail_rows.iter().map(|m| {
        let lbl = if m.role == "user" {
            tr("任务输入")
        } else if m.role == "tool" {
            if m.tool_name.is_empty() { tr("工具调用") } else { m.tool_name.as_str() }
        } else {
            tr("执行 Agent")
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
        p.text(r(b.x + 8, b.y, b.w - 148, b.h), tr("任务需要你的确认"), 12, MEDIUM, c.ink, LEFT);
        if prompt.kind == "questions" {
            ui::pill_btn(p, s, c, r(b.right() - 98, b.y + 4, 90, 28), SuperRespond(true), None, tr("回答问题"), true);
        } else {
            ui::pill_btn(p, s, c, r(b.right() - 138, b.y + 4, 60, 28), SuperRespond(false), None, tr("拒绝"), false);
            ui::pill_btn(p, s, c, r(b.right() - 72, b.y + 4, 64, 28), SuperRespond(true), None, tr("确认"), true);
        }
    }
    render_super_composer(p, s, c, composer, snap, true);
}

fn render_super_inspector(p: &mut Canvas, s: &mut State, c: Colors, a: R) {
    p.fill(a, c.side);
    p.fill(r(a.x, a.y, 1, a.h), c.line_light);
    let tw = a.w / 3;
    for (i, label) in [tr("运行偏好"), tr("交付动态"), tr("待路由")].into_iter().enumerate() {
        let b = r(a.x + i as i32 * tw, a.y, tw, 40);
        let hot = ui::link(s, b, SuperInspectorTab(i as u8));
        if hot || s.super_inspector_tab == i as u8 {
            p.fill(b, c.hover);
        }
        p.text(b, label, 12, MEDIUM, c.ink, CENTER);
        if s.super_inspector_tab == i as u8 {
            p.fill(r(b.x + 6, b.bottom() - 2, b.w - 12, 2), c.accent);
        }
    }
    let viewport = r(a.x + 10, a.y + 48, a.w - 20, a.h - 58);
    s.super_inspector_rect = viewport;
    let mut y = viewport.y - s.super_inspector_scroll;
    let start = s.hits.len();
    p.with_clip(viewport, |p| {
        if s.super_inspector_tab == 0 {
            for (i, (label, on)) in [
                (tr("启用 SuperAgent"), s.super_enabled),
                (tr("独立进展检查"), s.super_independent),
                (tr("主动观察"), s.super_observe),
            ]
            .into_iter()
            .enumerate()
            {
                let b = r(viewport.x, y, viewport.w, 34);
                p.text(r(b.x, b.y, b.w - 48, b.h), label, 12, NORMAL, c.ink, LEFT);
                let sw = r(b.right() - 40, b.y + 6, 40, 22);
                ui::link(s, sw, SuperConfigToggle(i as u8));
                p.toggle_switch(sw, on, c);
                y += 38;
            }
            for (key, label, value) in [
                ("router", tr("协调模型 ID"), s.super_router_model.clone()),
                ("worker", tr("执行模型 ID"), s.super_worker_model.clone()),
                ("workers", tr("并发任务"), s.super_max_concurrency.to_string()),
                ("attempts", tr("每任务最多执行轮次"), s.super_max_turns.to_string()),
                ("tokens", tr("每任务 Token 上限"), s.super_max_tokens.to_string()),
                ("rules", tr("观察策略"), s.super_rules.clone()),
            ] {
                p.text(r(viewport.x, y, viewport.w, 20), label, 11, MEDIUM, c.sub, LEFT);
                y += 22;
                let b = r(viewport.x, y, viewport.w, 31);
                p.panel(b, 6, c.line, c.bg);
                let target = InlineTarget::SuperConfig(key);
                ui::link(s, b, InlineFocus(target.clone(), value.clone()));
                if s.inline_target == Some(target) {
                    s.inline_rect = b.pad(6);
                } else {
                    p.text(b.pad(6), if value.is_empty() { tr("沿用默认 / 点击输入") } else { &value }, 12, NORMAL, c.ink, LEFT);
                }
                y += 43;
            }
            p.text(r(viewport.x, y, viewport.w, 20), tr("允许的事件来源"), 11, MEDIUM, c.muted, LEFT);
            y += 26;
            for source in ["github", "automation", "notification"] {
                let b = r(viewport.x, y, viewport.w, 28);
                ui::pill_btn(p, s, c, b, SuperSourceToggle(source), None, source, s.super_sources.iter().any(|v| v == source));
                y += 33;
            }
            ui::pill_btn(p, s, c, r(viewport.x, y, viewport.w, 32), SuperSaveConfig, None, tr("保存偏好"), true);
            y += 42;
        } else {
            let deliveries = if s.super_inspector_tab == 1 {
                s.super_deliveries.clone()
            } else {
                s.super_events.clone()
            };
            if deliveries.is_empty() {
                p.text(r(viewport.x, y, viewport.w, 40), tr("暂无记录"), 12, NORMAL, c.muted, CENTER);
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
                            ui::pill_btn(p, s, c, r(b.x + 8, b.y + 54, (b.w / 2 - 10).max(50), 22), SuperSelect(d.task_id), None, tr("查看"), false);
                        }
                        if !d.read {
                            ui::pill_btn(p, s, c, r(b.x + b.w / 2, b.y + 54, b.w / 2 - 8, 22), SuperMarkRead(d.id), None, tr("标记已读"), false);
                        }
                    } else if d.status == "needs_attention" {
                        ui::pill_btn(p, s, c, r(b.x + 8, b.y + 54, b.w - 16, 22), SuperRetryEvent(d.id), None, tr("重新路由"), false);
                    }
                }
                y += 90;
            }
        }
    });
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
    p.text(r(icon_box.right() + 10, tb.y, 110, 52), tr("量化工作台"), 15, BOLD, c.ink, LEFT);
    let paper_badge = r(icon_box.right() + 120, tb.y + 16, 48, 20);
    p.round(paper_badge, 4, mix_color(c.green, c.bg, 0.85));
    p.text(paper_badge, "Paper", 10, SEMIBOLD, c.green, CENTER);

    if s.quant_projects.is_empty() {
        let cy = area.y + area.h / 2 - 48;
        let mark = r(area.x + area.w / 2 - 28, cy, 56, 56);
        p.panel(mark, 14, c.line_light, c.surface);
        p.icon("chart-line", mark.center(24), c.muted);
        p.text(r(area.x, cy + 72, area.w, 28), tr("暂无量化项目"), 18, BOLD, c.ink, CENTER);
        p.text(r(area.x, cy + 104, area.w, 22), tr("新建项目以查看行情、执行模拟交易和回测策略"), 13, NORMAL, c.muted, CENTER);
        ui::pill_btn(p, s, c, r(area.x + area.w / 2 - 58, cy + 140, 116, 34), QuantNew, Some("plus"), tr("新建项目"), true);
        return;
    }

    let mut rx = tb.right() - 12;
    rx -= 88;
    ui::pill_btn(p, s, c, r(rx, tb.y + 11, 88, 30), QuantNew, Some("plus"), tr("新建"), true);
    rx -= 82;
    ui::pill_btn(p, s, c, r(rx, tb.y + 11, 76, 30), QuantRefresh, Some("refresh"), tr("刷新"), false);
    rx -= 86;
    ui::pill_btn(
        p,
        s,
        c,
        r(rx, tb.y + 11, 80, 30),
        QuantLayoutToggle,
        Some(if s.quant_ext.layout_immersive { "minimize" } else { "maximize" }),
        if s.quant_ext.layout_immersive { tr("显示 AI") } else { tr("专注图表") },
        false,
    );
    rx -= 88;
    ui::pill_btn(p, s, c, r(rx, tb.y + 11, 82, 30), QuantImportDataset, Some("file-import"), tr("导入数据"), false);

    // Tools dock strip (all 6 sub-workbenches + wallet + settings)
    let dock_h = 34;
    let dock = r(area.x, tb.bottom(), area.w, dock_h);
    p.fill(dock, c.surface);
    p.fill(r(dock.x, dock.bottom() - 1, dock.w, 1), c.line_light);
    let venue_lower = s.quant_ext.venue.to_lowercase();
    let is_kraken = venue_lower == "kraken";
    let mut dx = dock.x + 12;
    let tools: &[(&str, &str)] = &[
        ("events", tr("事件录制")),
        ("strategies", tr("原生策略")),
        ("native-paper", tr("原生模拟")),
        ("execution", tr("Base 执行")),
        ("exchange", tr("Coinbase 实盘")),
        ("risk", tr("风控预算")),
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
    ui::pill_btn(p, s, c, r(dock.right() - 166, dock.y + 5, 72, 24), QuantOpenWallet, Some("key"), tr("钱包"), false);
    ui::pill_btn(p, s, c, r(dock.right() - 88, dock.y + 5, 76, 24), QuantSettingsOpen, Some("settings"), tr("设置"), false);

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
    p.text(r(list_r.x + 10, list_r.y + 8, list_w - 20, 20), tr("项目"), 12, SEMIBOLD, c.ink, LEFT);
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
        (tr("模拟权益"), if s.quant_ext.equity.is_empty() { sel.map_or("0", |p| p.cash.as_str()) } else { s.quant_ext.equity.as_str() }),
        (tr("模拟现金"), sel.map_or("0", |p| p.cash.as_str())),
        (tr("当前持仓"), sel.map_or("0", |p| p.position.as_str())),
        (tr("手续费"), sel.map_or("0", |p| p.fees.as_str())),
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
        if s.quant_ext.paper_running { tr("暂停模拟") } else { tr("启动模拟") },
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
    let price = if s.quant_quote.is_empty() { tr("等待行情").into() } else { format!("{} · {}", s.quant_ext.product, s.quant_quote) };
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
    for (i, lbl) in [tr("实验回测"), tr("委托单"), tr("研究文档"), tr("风控"), tr("审计日志"), tr("盘口")].into_iter().enumerate() {
        let tw = (p.width_of(lbl, 11, MEDIUM) + 18).min(96);
        ui::pill_btn(p, s, c, r(tx, tab_bar.y, tw, 24), QuantSubTab(i as u8), None, lbl, s.quant_ext.sub_tab == i as u8);
        tx += tw + 5;
    }
    let body = r(bot.x + 10, tab_bar.bottom() + 6, bot.w - 20, (bot.bottom() - tab_bar.bottom() - 12).max(40));
    p.with_clip(body, |p| match s.quant_ext.sub_tab {
        0 => {
            ui::pill_btn(p, s, c, r(body.x, body.y, 76, 24), QuantStrategy("sma-cross"), None, tr("双均线"), s.quant_ext.strategy == "sma-cross");
            ui::pill_btn(p, s, c, r(body.x + 82, body.y, 82, 24), QuantStrategy("walk-forward"), None, tr("滚动验证"), s.quant_ext.strategy == "walk-forward");
            ui::pill_btn(p, s, c, r(body.x + 170, body.y, 72, 24), QuantStrategy("amm"), None, tr("AMM 池"), s.quant_ext.strategy == "amm");
            ui::pill_btn(p, s, c, r(body.right() - 88, body.y, 88, 24), QuantBacktestRun, Some("player-play"), tr("运行回测"), true);
            let mut ry = body.y + 32;
            let runs = s.quant_ext.runs.clone();
            if runs.is_empty() {
                p.text(r(body.x, ry + 12, body.w, 28), tr("点击运行回测生成实验报告与净值曲线"), 11, NORMAL, c.muted, LEFT);
            } else {
                for run in runs.iter().take(4) {
                    if ry + 42 > body.bottom() { break; }
                    let rb = r(body.x, ry, body.w, 38);
                    p.panel(rb, 6, c.line_light, c.bg);
                    p.text(r(rb.x + 8, rb.y + 4, 190, 16), &format!("{} · {}", run.strategy, run.return_pct), 11, SEMIBOLD, c.ink, LEFT);
                    p.text(r(rb.x + 8, rb.y + 20, 210, 14), &crate::i18n::ui_format!("夏普 {} · 回撤 {} · {} 笔", "Sharpe {} · Drawdown {} · {} trades", "Sharpe {} · Drawdown {} · {} Trades", run.sharpe, run.drawdown, run.trades), 9, NORMAL, c.muted, LEFT);
                    if run.equity.len() >= 2 {
                        p.sparkline_chart(r(rb.right() - 180, rb.y + 4, 110, 30), &run.equity, c.accent, mix_color(c.accent, c.bg, 0.85));
                    }
                    ui::pill_btn(p, s, c, r(rb.right() - 62, rb.y + 8, 56, 22), QuantExportRun(run.id.clone()), None, tr("导出"), false);
                    ry += 44;
                }
            }
        }
        1 => {
            ui::pill_btn(p, s, c, r(body.x, body.y, 48, 24), QuantOrderSide("buy"), None, tr("买入"), s.quant_ext.order_side == "buy");
            ui::pill_btn(p, s, c, r(body.x + 52, body.y, 48, 24), QuantOrderSide("sell"), None, tr("卖出"), s.quant_ext.order_side == "sell");
            ui::pill_btn(p, s, c, r(body.x + 108, body.y, 50, 24), QuantOrderType("market"), None, tr("市价"), s.quant_ext.order_type == "market");
            ui::pill_btn(p, s, c, r(body.x + 162, body.y, 50, 24), QuantOrderType("limit"), None, tr("限价"), s.quant_ext.order_type == "limit");
            let qb = r(body.x + 220, body.y, 76, 24);
            let qf = s.inline_target == Some(InlineTarget::QuantOrderQty);
            p.panel(qb, 5, if qf { c.accent } else { c.line }, c.bg);
            ui::link(s, qb, InlineFocus(InlineTarget::QuantOrderQty, s.quant_ext.order_qty.clone()));
            if qf { s.inline_rect = qb.pad(4); } else { p.mono_text(qb.pad(5), &s.quant_ext.order_qty, 10, NORMAL, c.ink, LEFT); }
            if s.quant_ext.order_type == "limit" {
                let pb = r(qb.right() + 6, body.y, 82, 24);
                let pf = s.inline_target == Some(InlineTarget::QuantOrderPrice);
                p.panel(pb, 5, if pf { c.accent } else { c.line }, c.bg);
                ui::link(s, pb, InlineFocus(InlineTarget::QuantOrderPrice, s.quant_ext.order_price.clone()));
                if pf { s.inline_rect = pb.pad(4); } else { p.mono_text(pb.pad(5), if s.quant_ext.order_price.is_empty() { tr("价格") } else { &s.quant_ext.order_price }, 10, NORMAL, c.ink, LEFT); }
            }
            ui::pill_btn(p, s, c, r(body.right() - 144, body.y, 68, 24), QuantOrderSubmit, None, tr("下单"), true);
            ui::pill_btn(p, s, c, r(body.right() - 70, body.y, 70, 24), QuantOrderCancelAll, None, tr("全撤"), false);
            let mut ry = body.y + 32;
            let orders = s.quant_ext.orders.clone();
            for ord in orders.iter().take(5) {
                if ry + 26 > body.bottom() { break; }
                let rb = r(body.x, ry, body.w, 24);
                p.text(r(rb.x + 6, rb.y, rb.w - 76, 24), &format!("{} · {} · {}", ord.title, ord.detail, ord.status), 10, NORMAL, c.sub, LEFT);
                if ord.cancellable {
                    ui::pill_btn(p, s, c, r(rb.right() - 56, rb.y + 1, 52, 22), QuantOrderCancel(ord.id.clone()), None, tr("撤单"), false);
                }
                ry += 26;
            }
        }
        2 => {
            let mut ry = body.y;
            let docs = s.quant_ext.research.clone();
            if docs.is_empty() {
                p.text(body, tr("暂无研究文档"), 11, NORMAL, c.muted, LEFT);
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
                ("maxOrder", tr("单笔上限"), s.quant_ext.max_order.clone()),
                ("maxExposure", tr("总敞口"), s.quant_ext.max_exposure.clone()),
                ("maxPosition", tr("最大持仓"), s.quant_ext.max_position.clone()),
                ("feeBps", tr("费率 bps"), s.quant_ext.risk_fee_bps.clone()),
                ("slippageBps", tr("滑点 bps"), s.quant_ext.risk_slippage_bps.clone()),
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
                if foc { s.inline_rect = ib.pad(4); } else { p.mono_text(ib.pad(5), if val.is_empty() { "—" } else { &val }, 10, NORMAL, c.ink, LEFT); }
            }
            ui::pill_btn(p, s, c, r(body.right() - 88, body.y + 60, 88, 26), QuantRiskSave, None, tr("保存风控"), true);
        }
        4 => {
            let mut ry = body.y;
            if s.quant_ext.audit.is_empty() {
                p.text(body, tr("暂无审计日志"), 11, NORMAL, c.muted, LEFT);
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
            p.text(r(body.x, body.y, hw, 18), tr("买盘 (Bids)"), 10, SEMIBOLD, c.green, LEFT);
            p.text(r(body.x + hw + 12, body.y, hw, 18), tr("卖盘 (Asks)"), 10, SEMIBOLD, c.danger, LEFT);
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
}

fn render_quant_ai(p: &mut Canvas, s: &mut State, c: Colors, a: R) {
    p.panel(a, 9, c.line_light, c.surface);
    p.icon("wand", r(a.x + 12, a.y + 11, 14, 14), c.accent);
    p.text(r(a.x + 32, a.y + 6, a.w - 120, 24), tr("量化 AI 助手"), 12, SEMIBOLD, c.ink, LEFT);
    ui::pill_btn(
        p,
        s,
        c,
        r(a.right() - 78, a.y + 7, 68, 22),
        QuantChatAutonomousToggle,
        None,
        if s.quant_ext.chat_autonomous { tr("自主:开") } else { tr("自主:关") },
        s.quant_ext.chat_autonomous,
    );
    p.fill(r(a.x, a.y + 36, a.w, 1), c.line_light);

    let comp_h = 90;
    let list = r(a.x + 10, a.y + 44, a.w - 20, (a.h - comp_h - 54).max(60));
    if s.quant_ext.chat_messages.is_empty() {
        let mut py = list.y + 12;
        p.text(r(list.x, py, list.w, 22), tr("快速提问"), 11, SEMIBOLD, c.muted, LEFT);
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
                let lbl = if m.role == "user" { tr("你") } else { "Quant AI" };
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
        s.inline_rect = r(cb.x + 8, cb.y + 8, cb.w - 16, 18);
    } else {
        p.text(cb.pad(8), tr("询问行情、回测或策略…"), 11, NORMAL, c.muted, LEFT);
    }
    ui::pill_btn(
        p,
        s,
        c,
        r(a.right() - 78, a.bottom() - 34, 68, 26),
        if s.quant_ext.chat_busy { QuantChatStop } else { QuantChatSend },
        None,
        if s.quant_ext.chat_busy { tr("停止") } else { tr("发送") },
        true,
    );
    p.text(r(a.x + 12, a.bottom() - 34, a.w - 98, 26), if s.quant_ext.chat_model.is_empty() { tr("默认模型") } else { &s.quant_ext.chat_model }, 10, NORMAL, c.muted, LEFT);
}
