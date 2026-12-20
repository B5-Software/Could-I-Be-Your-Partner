// SPDX-License-Identifier: GPL-3.0-or-later
//! 1:1 V2 Secondary pages (Tools, Skills, Knowledge, Memory, Automation, History, About)
//! and right drawers (Todo, Terminal, Downloads, Windows).
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

fn page_header(p: &mut Canvas, c: Colors, area: R, ic: &'static str, title: &str, desc: &str) -> R {
    let pad = 32;
    p.icon(ic, r(area.x + pad, area.y + 26, 18, 18), c.muted);
    p.text(r(area.x + pad + 26, area.y + 20, 320, 28), title, 19, SEMIBOLD, c.ink, LEFT);
    p.text(r(area.x + pad, area.y + 52, area.w - pad * 2, 20), desc, 12, NORMAL, c.muted, LEFT);
    p.fill(r(area.x + pad, area.y + 84, area.w - pad * 2, 1), c.line_light);
    r(area.x + pad, area.y + 100, area.w - pad * 2, (area.h - 116).max(60))
}

pub fn render_tools(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let list_r = page_header(p, c, area, "briefcase-2", tr("工具管理"), tr("启用或禁用AI Agent可以使用的工具"));

    // Mode switcher bar matching index.html:653-658
    p.text(r(list_r.x, list_r.y, 70, 28), tr("显示模式："), 12, NORMAL, c.muted, LEFT);
    for (i, (m, lbl)) in [("chat", tr("Chat 模式工具")), ("code", tr("Code 模式工具")), ("babe", tr("Babe 模式工具"))].into_iter().enumerate() {
        let mb = r(list_r.x + 74 + i as i32 * 108, list_r.y, 100, 28);
        ui::pill_btn(p, s, c, mb, ToolMode(m), None, lbl, s.tools_mode == m);
    }

    let total = s.tools.len();
    let enabled = s.tools.iter().filter(|t| t.enabled).count();
    let stats_line = if s.tools_ext.schema_tokens > 0 || s.tools_ext.mcp_count > 0 || !s.tools_ext.optimization_summary.is_empty() {
        crate::i18n::ui_format!("已启用 {enabled} / {total} 个工具 · Schema ~{} tok · MCP {} {}", "{enabled} / {total} tools enabled · Schema ~{} tok · MCP {} {}", "{enabled} / {total} Tools aktiv · Schema ~{} tok · MCP {} {}", s.tools_ext.schema_tokens, s.tools_ext.mcp_count, s.tools_ext.optimization_summary)
    } else {
        crate::i18n::ui_format!("已启用 {enabled} / {total} 个工具", "{enabled} / {total} tools enabled", "{enabled} / {total} Tools aktiv")
    };
    p.text(r(list_r.x, list_r.y + 34, list_r.w - 180, 28), &stats_line, 12, MEDIUM, c.sub, LEFT);
    ui::pill_btn(p, s, c, r(list_r.right() - 156, list_r.y + 34, 156, 27), ToolAutoToggle, None, if s.tool_auto_optimize { tr("自动工具选择：开") } else { tr("自动工具选择：关") }, s.tool_auto_optimize);
    let grid_r = r(list_r.x, list_r.y + 70, list_r.w, (list_r.h - 70).max(60));
    p.with_clip(grid_r, |p| {
        if s.tools.is_empty() {
            p.text(grid_r, tr("正在加载工具定义…"), 12, NORMAL, c.muted, CENTER);
            return;
        }
        let mut by_cat: Vec<(String, usize, usize)> = Vec::new();
        for t in &s.tools {
            let cat = if t.category.is_empty() { tr("其他") } else { t.category.as_str() };
            if let Some(entry) = by_cat.iter_mut().find(|(k, _, _)| k == cat) {
                entry.1 += 1;
                if t.enabled { entry.2 += 1; }
            } else {
                by_cat.push((cat.to_owned(), 1, usize::from(t.enabled)));
            }
        }
        s.page_scroll = s.page_scroll.clamp(0, (by_cat.len() as i32 * 60 + 210 - grid_r.h).max(0));
        let mut y = grid_r.y - s.page_scroll;
        for (cat, total, enabled) in by_cat {
            let row = r(grid_r.x, y, grid_r.w, 50);
            if row.bottom() > grid_r.y && row.y < grid_r.bottom() {
                let hit = r(row.x, row.y.max(grid_r.y), row.w - 64, row.bottom().min(grid_r.bottom()) - row.y.max(grid_r.y));
                let hot = ui::link(s, hit, ToolGroup(cat.clone()));
                p.panel(row, 8, c.line_light, if hot { c.hover } else { c.surface });
                let is_ds = s.tools_ext.ds_categories.iter().any(|d| d == &cat);
                let title = if is_ds { crate::i18n::ui_format!("{cat} · DeepSeek 插件", "{cat} · DeepSeek plugins", "{cat} · DeepSeek-Plugins") } else { cat.clone() };
                p.text(r(row.x + 16, row.y, 260, row.h), &title, 13, SEMIBOLD, c.ink, LEFT);
                p.mono_text(r(row.right() - 180, row.y, 90, row.h), &format!("{enabled} / {total}"), 12, NORMAL, c.muted, RIGHT);
                let sw = r(row.right() - 78, row.y + 14, 40, 22);
                if sw.y >= grid_r.y && sw.bottom() <= grid_r.bottom() {
                    ui::link(s, sw, ToolGroup(cat));
                    p.toggle_switch(sw, enabled > 0, c);
                }
                p.icon("chevron-right", r(row.right() - 26, row.y + 18, 14, 14), c.muted);
            }
            y += 60;
        }
        p.text(r(grid_r.x, y, grid_r.w, 25), tr("工具授权状态"), 14, SEMIBOLD, c.ink, LEFT); y += 32;
        for (i, (label, category)) in [(tr("浏览器自动化"), "playwright"), (tr("电脑控制"), "computerUse")].into_iter().enumerate() {
            let row = r(grid_r.x, y, grid_r.w, 34);
            p.text(r(row.x + 4, row.y, row.w - 110, row.h), &format!("{label} · {}", if s.tool_auth[i] { tr("已授权") } else { tr("等待首次授权") }), 12, NORMAL, c.sub, LEFT);
            if s.tool_auth[i] && row.y >= grid_r.y && row.bottom() <= grid_r.bottom() { ui::pill_btn(p, s, c, r(row.right() - 88, row.y + 2, 88, 30), ToolRevoke(category), None, tr("撤销授权"), false); }
            y += 38;
        }
        p.text(r(grid_r.x, y, grid_r.w - 100, 34), &s.tool_permissions, 11, NORMAL, c.muted, LEFT);
        if y >= grid_r.y && y + 34 <= grid_r.bottom() { ui::pill_btn(p, s, c, r(grid_r.right() - 88, y + 2, 88, 30), ToolsRefresh, None, tr("重新检测"), false); }
    });
}

pub fn render_tool_group(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let card = r((w - (w - 48).min(780)) / 2, (h - (h - 64).min(620)) / 2 + lift, (w - 48).min(780), (h - 64).min(620));
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 18, card.y + 10, card.w - 260, 32), &s.tool_group, 16, SEMIBOLD, c.ink, LEFT);
    ui::pill_btn(p, s, c, r(card.right() - 230, card.y + 12, 70, 28), ToolGroupToggle(true), None, tr("全部开"), false);
    ui::pill_btn(p, s, c, r(card.right() - 152, card.y + 12, 70, 28), ToolGroupToggle(false), None, tr("全部关"), false);
    ui::icon_btn(p, s, c, r(card.right() - 76, card.y + 12, 28, 28), ToolsRefresh, "refresh", 13);
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);
    let rows: Vec<_> = s.tools.iter().filter(|t| t.category == s.tool_group).cloned().collect();
    let list = r(card.x + 18, card.y + 52, card.w - 36, card.h - 70);
    s.page_scroll = s.page_scroll.clamp(0, (rows.len() as i32 * 70 - list.h).max(0));
    p.with_clip(list, |p| {
        for (i, t) in rows.iter().enumerate() {
            let b = r(list.x, list.y + i as i32 * 70 - s.page_scroll, list.w, 64);
            if b.bottom() <= list.y || b.y >= list.bottom() { continue; }
            p.panel(b, 8, c.line_light, c.surface);
            p.text(r(b.x + 12, b.y + 6, b.w - 220, 20), &t.name, 12, MEDIUM, c.ink, LEFT);
            let mut bx = b.right() - 70;
            if !t.compat_tier.is_empty() {
                let tw = p.width_of(&t.compat_tier, 9, MEDIUM) + 12;
                bx -= tw + 4;
                p.round(r(bx, b.y + 7, tw, 17), 4, c.raised);
                p.text(r(bx, b.y + 7, tw, 17), &t.compat_tier, 9, MEDIUM, c.sub, CENTER);
            }
            if t.optimized {
                let tw = p.width_of(tr("已优化"), 9, MEDIUM) + 12;
                bx -= tw + 4;
                p.round(r(bx, b.y + 7, tw, 17), 4, mix_color(c.green, c.surface, 0.82));
                p.text(r(bx, b.y + 7, tw, 17), tr("已优化"), 9, MEDIUM, c.green, CENTER);
            }
            p.text(r(b.x + 12, b.y + 28, b.w - 88, 30), &t.desc, 11, NORMAL, c.sub, WRAP);
            let sw = r(b.right() - 52, b.y + 21, 40, 22);
            if !t.locked && sw.y >= list.y && sw.bottom() <= list.bottom() { ui::link(s, sw, ToolToggle(t.name.clone(), !t.enabled)); }
            p.toggle_switch(sw, t.enabled, c);
            if t.locked { p.text(r(b.right() - 66, b.y + 44, 60, 15), tr("配置决定"), 10, NORMAL, c.muted, CENTER); }
        }
    });
}

pub fn render_skills(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let list_r = page_header(p, c, area, "bulb", tr("技能管理"), tr("管理AI Agent的技能，也可以让Agent自动生成"));
    ui::pill_btn(p, s, c, r(area.right() - 252, area.y + 22, 118, 32), SkillImport, Some("file-import"), tr("导入 SKILL.md"), false);
    ui::pill_btn(p, s, c, r(area.right() - 126, area.y + 22, 94, 32), OpenSurface("skill-editor".into()), Some("plus"), tr("添加技能"), true);

    p.with_clip(list_r, |p| {
        if s.skills.is_empty() {
            let cy = list_r.y + 84;
            p.icon("bulb", r(list_r.x + list_r.w / 2 - 22, cy, 44, 44), c.muted);
            p.text(r(list_r.x, cy + 56, list_r.w, 22), tr("暂无技能，点击上方按钮添加"), 13, NORMAL, c.muted, CENTER);
            return;
        }
        let mut y = list_r.y - s.page_scroll;
        let skills = s.skills.clone();
        for sk in &skills {
            let cb = r(list_r.x, y, list_r.w, 64);
            if cb.bottom() > list_r.y && cb.y < list_r.bottom() {
                p.panel(cb, 8, c.line_light, c.surface);
                p.icon("bulb", r(cb.x + 14, cb.y + 22, 18, 18), c.sub);
                let badge = if sk.overrides_bundled {
                    tr("覆盖内置")
                } else if sk.bundled {
                    tr("内置")
                } else {
                    tr("自定义")
                };
                let name = if sk.scripts_count > 0 {
                    crate::i18n::ui_format!("{} · {badge} · 脚本 {}", "{} · {badge} · {} scripts", "{} · {badge} · {} Skripte", sk.name, sk.scripts_count)
                } else {
                    format!("{} · {badge}", sk.name)
                };
                p.text(r(cb.x + 42, cb.y + 10, cb.w - 130, 20), &name, 13, SEMIBOLD, c.ink, LEFT);
                p.text(r(cb.x + 42, cb.y + 32, cb.w - 130, 20), &sk.desc, 11, NORMAL, c.muted, LEFT);
                ui::icon_btn(p, s, c, r(cb.right() - if sk.bundled { 40 } else { 74 }, cb.y + 18, 28, 28), SkillOpen(sk.id.clone(), sk.bundled), if sk.bundled { "eye" } else { "edit" }, 15);
                if !sk.bundled { ui::icon_btn(p, s, c, r(cb.right() - 40, cb.y + 18, 28, 28), SkillDelete(sk.id.clone()), "trash", 15); }
            }
            y += 72;
        }
    });
}

pub fn render_knowledge(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let list_r = page_header(p, c, area, "database", tr("知识库"), tr("AI Agent的知识存储，支持搜索和管理"));
    let sb = r(area.right() - 420, area.y + 22, 186, 32);
    p.panel(sb, 7, c.line, c.surface);
    p.icon("search", r(sb.x + 10, sb.y + 9, 14, 14), c.muted);
    ui::link(s, sb, InlineFocus(InlineTarget::KnowledgeSearch, s.knowledge_query.clone()));
    if s.inline_target == Some(InlineTarget::KnowledgeSearch) { s.inline_rect = r(sb.x + 30, sb.y + 7, sb.w - 38, 18); }
    else { p.text(r(sb.x + 30, sb.y, sb.w - 38, sb.h), if s.knowledge_query.is_empty() { tr("搜索知识库...") } else { &s.knowledge_query }, 12, NORMAL, c.muted, LEFT); }
    ui::pill_btn(p, s, c, r(area.right() - 226, area.y + 22, 92, 32), KnowledgeNew, Some("plus"), tr("新建笔记"), false);
    ui::pill_btn(p, s, c, r(area.right() - 126, area.y + 22, 94, 32), KnowledgeImport, Some("file-import"), tr("导入文件"), true);

    p.with_clip(list_r, |p| {
        if s.knowledge.is_empty() {
            let cy = list_r.y + 84;
            p.icon("database", r(list_r.x + list_r.w / 2 - 22, cy, 44, 44), c.muted);
            p.text(r(list_r.x, cy + 56, list_r.w, 22), tr("知识库为空，AI Agent会在工作中自动积累知识"), 13, NORMAL, c.muted, CENTER);
            return;
        }
        let mut y = list_r.y - s.page_scroll;
        let knowledge = s.knowledge.clone();
        for k in &knowledge {
            let cb = r(list_r.x, y, list_r.w, 66);
            if cb.bottom() > list_r.y && cb.y < list_r.bottom() {
                p.panel(cb, 8, c.line_light, c.surface);
                p.text(r(cb.x + 14, cb.y + 10, cb.w - 120, 20), &k.title, 13, SEMIBOLD, c.ink, LEFT);
                p.text(r(cb.x + 14, cb.y + 34, cb.w - 120, 22), &k.content, 11, NORMAL, c.sub, LEFT);
                ui::icon_btn(p, s, c, r(cb.right() - 106, cb.y + 19, 28, 28), KnowledgeEdit(k.id.clone()), "edit", 15);
                ui::icon_btn(p, s, c, r(cb.right() - 74, cb.y + 19, 28, 28), KnowledgeDetails(k.id.clone()), "eye", 15);
                ui::icon_btn(p, s, c, r(cb.right() - 40, cb.y + 19, 28, 28), KnowledgeDelete(k.id.clone()), "trash", 15);
            }
            y += 74;
        }
    });
}

pub fn render_memory(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let list_r = page_header(p, c, area, "brain", tr("长期记忆"), tr("AI Agent的持久化记忆，帮助它记住重要信息"));
    let t1 = r(area.right() - 216, area.y + 22, 86, 28);
    let t2 = r(area.right() - 122, area.y + 22, 86, 28);
    ui::pill_btn(p, s, c, t1, MemoryTab(false), None, tr("手动记忆"), !s.memory_auto_tab);
    ui::pill_btn(p, s, c, t2, MemoryTab(true), None, tr("自动记忆"), s.memory_auto_tab);

    let sb = r(list_r.x, list_r.y, (list_r.w - 230).clamp(140, 360), 32);
    p.panel(sb, 7, c.line, c.surface);
    p.icon("search", r(sb.x + 10, sb.y + 9, 14, 14), c.muted);
    ui::link(s, sb, InlineFocus(InlineTarget::MemorySearch, s.memory_query.clone()));
    if s.inline_target == Some(InlineTarget::MemorySearch) { s.inline_rect = r(sb.x + 30, sb.y + 7, sb.w - 38, 18); }
    else { p.text(r(sb.x + 30, sb.y, sb.w - 38, sb.h), if s.memory_query.is_empty() { tr("搜索记忆...") } else { &s.memory_query }, 12, NORMAL, c.muted, LEFT); }
    ui::icon_btn(p, s, c, r(list_r.right() - 32, list_r.y + 2, 28, 28), MemoryRefresh, "refresh", 14);
    if !s.memory_auto_tab {
        ui::pill_btn(p, s, c, r(list_r.right() - 134, list_r.y, 94, 32), MemoryAdd, Some("plus"), tr("添加记忆"), true);
    } else {
        ui::pill_btn(p, s, c, r(list_r.right() - 146, list_r.y, 108, 32), MemoryClearAuto, Some("trash"), tr("清空自动记忆"), false);
    }
    let mut top_y = list_r.y + 42;
    if s.memory_ext.busy || !s.memory_ext.error.is_empty() || !s.memory_ext.conflict_notice.is_empty() {
        let msg = if !s.memory_ext.conflict_notice.is_empty() {
            s.memory_ext.conflict_notice.as_str()
        } else if !s.memory_ext.error.is_empty() {
            s.memory_ext.error.as_str()
        } else {
            tr("正在同步自动记忆…")
        };
        let col = if !s.memory_ext.error.is_empty() || !s.memory_ext.conflict_notice.is_empty() { c.danger } else { c.accent };
        p.panel(r(list_r.x, top_y, list_r.w, 26), 6, c.line_light, c.surface);
        p.text(r(list_r.x + 10, top_y, list_r.w - 20, 26), msg, 11, NORMAL, col, LEFT);
        top_y += 32;
    }
    let list_r = r(list_r.x, top_y, list_r.w, (list_r.bottom() - top_y).max(40));

    let items = if s.memory_auto_tab { s.memory_auto.clone() } else { s.memory_manual.clone() };
    p.with_clip(list_r, |p| {
        if items.is_empty() {
            let cy = list_r.y + 84;
            p.icon("brain", r(list_r.x + list_r.w / 2 - 22, cy, 44, 44), c.muted);
            p.text(r(list_r.x, cy + 56, list_r.w, 22), tr("暂无长期记忆，AI Agent会在工作中自动记录"), 13, NORMAL, c.muted, CENTER);
            return;
        }
        let mut y = list_r.y - s.page_scroll;
        for m in &items {
            let cb = r(list_r.x, y, list_r.w, 62);
            if cb.bottom() > list_r.y && cb.y < list_r.bottom() {
                p.panel(cb, 8, c.line_light, c.surface);
                p.text(r(cb.x + 14, cb.y + 8, cb.w - 100, 33), &m.content, 12, NORMAL, c.ink, WRAP);
                p.text(r(cb.x + 14, cb.y + 42, cb.w - 100, 15), if s.memory_auto_tab { &m.kind } else { &m.tags }, 10, NORMAL, c.muted, LEFT);
                ui::icon_btn(p, s, c, r(cb.right() - 74, cb.y + 17, 28, 28), MemoryEdit(m.id.clone(), s.memory_auto_tab), "edit", 15);
                ui::icon_btn(p, s, c, r(cb.right() - 40, cb.y + 17, 28, 28), MemoryDelete(m.id.clone(), s.memory_auto_tab), "trash", 15);
            }
            y += 70;
        }
    });
}

pub fn render_automation(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let list_r = page_header(
        p,
        c,
        area,
        "bolt",
        tr("触发"),
        tr("自动化任务：定时、系统通知或 HTTP 信号触发后，用 DSL 构造提示词并新建一个 Chat 会话发送。"),
    );
    ui::pill_btn(p, s, c, r(area.right() - 126, area.y + 22, 94, 32), OpenSurface("automation-editor".into()), Some("plus"), tr("新建任务"), true);

    let mut body_y = list_r.y;
    if !s.automation_server.state.is_empty() || !s.automation_server.url.is_empty() {
        let srv_b = r(list_r.x, body_y, list_r.w, 34);
        p.panel(srv_b, 7, c.line_light, c.surface);
        let st_txt = if s.automation_server.running {
            crate::i18n::ui_format!("HTTP 信号服务运行中 · {} · {} 个令牌", "HTTP signal service · {} · {} tokens", "HTTP-Signaldienst · {} · {} Token", s.automation_server.url, s.automation_server.token_count)
        } else {
            crate::i18n::ui_format!("HTTP 信号服务：{}", "HTTP signal service · {}", "HTTP-Signaldienst · {}", if s.automation_server.state.is_empty() { tr("未启动") } else { &s.automation_server.state })
        };
        p.text(r(srv_b.x + 12, srv_b.y, srv_b.w - 24, 34), &st_txt, 11, NORMAL, if s.automation_server.running { c.green } else { c.muted }, LEFT);
        body_y += 42;
    }
    let list_r = r(list_r.x, body_y, list_r.w, (list_r.bottom() - body_y).max(40));

    p.with_clip(list_r, |p| {
        if s.automations.is_empty() {
            let cy = list_r.y + 84;
            p.icon("bolt", r(list_r.x + list_r.w / 2 - 22, cy, 44, 44), c.muted);
            p.text(r(list_r.x, cy + 56, list_r.w, 22), tr("暂无自动化任务"), 13, NORMAL, c.muted, CENTER);
            return;
        }
        let mut y = list_r.y - s.page_scroll;
        let automations = s.automations.clone();
        for a in &automations {
            let cb = r(list_r.x, y, list_r.w, 76);
            if cb.bottom() > list_r.y && cb.y < list_r.bottom() {
                p.panel(cb, 8, c.line_light, c.surface);
                p.icon("bolt", r(cb.x + 14, cb.y + 28, 18, 18), if a.enabled { c.accent } else { c.muted });
                let mode_tag = if a.delivery_mode.is_empty() { "new" } else { &a.delivery_mode };
                p.text(r(cb.x + 42, cb.y + 8, cb.w - 280, 20), &format!("{}  [{}]", a.name, mode_tag), 13, SEMIBOLD, c.ink, LEFT);
                let trig = if a.trigger_summary.is_empty() { &a.trigger } else { &a.trigger_summary };
                p.text(r(cb.x + 42, cb.y + 30, cb.w - 280, 18), &crate::i18n::ui_format!("触发器：{trig}", "Trigger · {trig}", "Auslöser · {trig}"), 11, NORMAL, c.muted, LEFT);
                let stats = if !a.last_error.is_empty() {
                    crate::i18n::ui_format!("运行 {} 次 · 最近错误: {}", "{} runs · Last error: {}", "{} Läufe · Letzter Fehler: {}", a.run_count, a.last_error)
                } else {
                    crate::i18n::ui_format!("运行 {} 次 · 上次: {}", "{} runs · Last: {}", "{} Läufe · Zuletzt: {}", a.run_count, if a.last_run.is_empty() { tr("从未") } else { &a.last_run })
                };
                p.text(r(cb.x + 42, cb.y + 49, cb.w - 280, 16), &stats, 10, NORMAL, if a.last_error.is_empty() { c.sub } else { c.danger }, LEFT);
                ui::icon_btn(p, s, c, r(cb.right() - 216, cb.y + 24, 28, 28), AutoCopyId(a.id.clone()), "copy", 14);
                ui::icon_btn(p, s, c, r(cb.right() - 184, cb.y + 24, 28, 28), AutoOpen(a.id.clone()), "edit", 15);
                ui::pill_btn(p, s, c, r(cb.right() - 150, cb.y + 24, 56, 26), AutoRun(a.id.clone()), None, tr("运行"), false);
                let sw = r(cb.right() - 82, cb.y + 27, 40, 22);
                ui::link(s, sw, AutoToggle(a.id.clone(), !a.enabled));
                p.toggle_switch(sw, a.enabled, c);
                ui::icon_btn(p, s, c, r(cb.right() - 38, cb.y + 24, 28, 28), AutoDelete(a.id.clone()), "trash", 15);
            }
            y += 84;
        }
    });
}

pub fn render_record_editor(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 48).clamp(300, 680);
    let mh = (h - 80).clamp(280, 540);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 18, card.y + 10, card.w - 64, 32), &s.record.title, 16, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 42, card.y + 12, 28, 28), CloseModal, "x", 15);
    let tags = s.record.kind == "memory";
    let quant = s.record.kind == "quant";
    let editor = r(card.x + 18, card.y + 52, card.w - 36, if quant { 72 } else { card.h - if tags { 164 } else { 110 } });
    p.panel(editor, 7, c.line, c.surface);
    s.record.rect = editor.pad(8);
    if tags {
        p.text(r(editor.x, editor.bottom() + 10, editor.w, 18), tr("标签（逗号分隔）"), 12, NORMAL, c.sub, LEFT);
        let tb = r(editor.x, editor.bottom() + 34, editor.w, 30);
        p.panel(tb, 6, c.line, c.surface);
        s.inline_rect = tb.pad(6);
    }
    if quant {
        p.text(r(editor.x, editor.bottom() + 12, editor.w, 22), tr("交易场所"), 12, MEDIUM, c.ink, LEFT);
        let venues = if s.quant_venues.is_empty() { vec!["base".into(), "coinbase".into(), "kraken".into()] } else { s.quant_venues.clone() };
        let mut x = editor.x;
        let mut y = editor.bottom() + 40;
        for venue in venues {
            let w = (p.width_of(&venue, 12, NORMAL) + 22).max(70);
            if x + w > editor.right() { x = editor.x; y += 36; }
            ui::pill_btn(p, s, c, r(x, y, w, 30), QuantVenue(venue.clone()), None, &venue, s.record.tags == venue);
            x += w + 6;
        }
    }
    p.text(r(card.x + 18, card.bottom() - 42, card.w - 225, 32), if s.record.saving { tr("正在保存…") } else { &s.note }, 11, NORMAL, c.muted, LEFT);
    ui::pill_btn(p, s, c, r(card.right() - 184, card.bottom() - 42, 75, 30), CloseModal, None, if s.record.readonly { tr("关闭") } else { tr("取消") }, false);
    if !s.record.readonly && !s.record.saving { ui::pill_btn(p, s, c, r(card.right() - 98, card.bottom() - 42, 80, 30), RecordSave, None, tr("保存"), true); }
}

pub fn render_history(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let list_r = page_header(p, c, area, "history", tr("对话历史"), tr("查看和继续以前的对话，或在话题集中按 #话题 检索"));
    ui::pill_btn(p, s, c, r(area.right() - 216, area.y + 22, 88, 30), HistoryView("all"), Some("list"), tr("全部对话"), s.history_view == "all");
    ui::pill_btn(p, s, c, r(area.right() - 120, area.y + 22, 88, 30), HistoryView("topics"), Some("hash"), tr("话题集"), s.history_view == "topics");

    for (i, (mode, title)) in [("chat", "Chat"), ("code", "Code"), ("babe", "Babe")].into_iter().enumerate() {
        ui::pill_btn(p, s, c, r(list_r.x + i as i32 * 64, list_r.y, 60, 30), HistoryMode(mode), None, title, s.history_mode == mode);
    }
    ui::pill_btn(p, s, c, r(list_r.x + 200, list_r.y, 52, 30), HistoryField("title"), None, tr("标题"), s.history_ext.field != "content");
    ui::pill_btn(p, s, c, r(list_r.x + 256, list_r.y, 52, 30), HistoryField("content"), None, tr("内容"), s.history_ext.field == "content");
    let sb = r(list_r.x + 314, list_r.y, (list_r.w - 314).max(96), 30);
    p.panel(sb, 7, c.line, c.surface);
    p.icon("search", r(sb.x + 9, sb.y + 8, 14, 14), c.muted);
    ui::link(s, sb, InlineFocus(InlineTarget::HistorySearch, s.history_query.clone()));
    if s.inline_target == Some(InlineTarget::HistorySearch) { s.inline_rect = r(sb.x + 28, sb.y + 6, sb.w - 36, 18); }
    else { p.text(r(sb.x + 28, sb.y, sb.w - 36, sb.h), if s.history_query.is_empty() { tr("搜索标题、内容或 #话题") } else { &s.history_query }, 12, NORMAL, c.muted, LEFT); }
    let body_r = r(list_r.x, list_r.y + 42, list_r.w, (list_r.h - 78).max(60));
    let footer_r = r(list_r.x, body_r.bottom() + 6, list_r.w, 30);

    // Optional left topic rail for Topics view
    let main_r = if s.history_view == "topics" && body_r.w > 460 {
        let tw = 168;
        let rail = r(body_r.x, body_r.y, tw, body_r.h);
        p.panel(rail, 8, c.line_light, c.surface);
        let tf = r(rail.x + 8, rail.y + 8, rail.w - 16, 26);
        let tf_focused = s.inline_target == Some(InlineTarget::HistoryTopicFilter);
        p.panel(tf, 6, if tf_focused { c.accent } else { c.line }, c.bg);
        ui::link(s, tf, InlineFocus(InlineTarget::HistoryTopicFilter, s.history_ext.topic_filter.clone()));
        if tf_focused { s.inline_rect = tf.pad(5); }
        else { p.text(tf.pad(6), if s.history_ext.topic_filter.is_empty() { tr("过滤话题…") } else { &s.history_ext.topic_filter }, 10, NORMAL, c.muted, LEFT); }
        let mut counts: Vec<(String, usize)> = Vec::new();
        for row in &s.history_rows {
            for t in &row.topics {
                if let Some(e) = counts.iter_mut().find(|(k, _)| k == t) { e.1 += 1; }
                else { counts.push((t.clone(), 1)); }
            }
        }
        let tfq = s.history_ext.topic_filter.to_lowercase();
        let mut ty = tf.bottom() + 8;
        ui::pill_btn(p, s, c, r(rail.x + 8, ty, rail.w - 16, 24), HistoryTopicPick(String::new()), None, tr("全部话题"), s.history_ext.selected_topic.is_empty());
        ty += 28;
        for (topic, cnt) in counts {
            if !tfq.is_empty() && !topic.to_lowercase().contains(&tfq) { continue; }
            if ty + 24 > rail.bottom() - 6 { break; }
            ui::pill_btn(p, s, c, r(rail.x + 8, ty, rail.w - 16, 24), HistoryTopicPick(topic.clone()), None, &format!("#{topic} ({cnt})"), s.history_ext.selected_topic == topic);
            ty += 28;
        }
        r(rail.right() + 10, body_r.y, (body_r.w - tw - 10).max(120), body_r.h)
    } else {
        body_r
    };

    let rows: Vec<_> = s.history_rows.iter().filter(|row| {
        if s.history_view != "topics" { return true; }
        if row.topics.is_empty() { return false; }
        s.history_ext.selected_topic.is_empty() || row.topics.iter().any(|t| t == &s.history_ext.selected_topic)
    }).cloned().collect();

    p.with_clip(main_r, |p| {
        if rows.is_empty() {
            let cy = main_r.y + 84;
            p.icon("history", r(main_r.x + main_r.w / 2 - 22, cy, 44, 44), c.muted);
            p.text(r(main_r.x, cy + 56, main_r.w, 22), tr("暂无对话历史"), 13, NORMAL, c.muted, CENTER);
            return;
        }
        s.page_scroll = s.page_scroll.clamp(0, (rows.len() as i32 * 82 - main_r.h).max(0));
        let mut y = main_r.y - s.page_scroll;
        for h in &rows {
            let cb = r(main_r.x, y, main_r.w, 74);
            if cb.bottom() > main_r.y && cb.y < main_r.bottom() {
                let hot = ui::link(s, r(cb.x, cb.y.max(main_r.y), cb.w - 178, cb.bottom().min(main_r.bottom()) - cb.y.max(main_r.y)), HistoryOpen(h.id.clone()));
                p.panel(cb, 8, c.line_light, if hot { c.hover } else { c.surface });
                let title_target = InlineTarget::HistoryTitle(h.id.clone());
                if s.inline_target.as_ref() == Some(&title_target) { s.inline_rect = r(cb.x + 14, cb.y + 8, cb.w - 200, 20); }
                else { p.text(r(cb.x + 14, cb.y + 8, cb.w - 200, 20), &h.title, 13, MEDIUM, c.ink, LEFT); }
                let snip = s.history_ext.snippets.get(&h.id).map(String::as_str).unwrap_or("");
                let sub_line = if snip.is_empty() {
                    crate::i18n::ui_format!("{} · {} 条消息", "{} · {} messages", "{} · {} Nachrichten", h.updated_at, h.count)
                } else {
                    crate::i18n::ui_format!("{} · {} 条 · {}", "{} · {} messages · {}", "{} · {} Nachrichten · {}", h.updated_at, h.count, snip)
                };
                p.text(r(cb.x + 14, cb.y + 30, cb.w - 200, 16), &sub_line, 10, NORMAL, c.muted, LEFT);
                let topic_target = InlineTarget::HistoryTopics(h.id.clone());
                let topics = h.topics.iter().map(|topic| format!("#{topic}")).collect::<Vec<_>>().join("  ");
                if s.inline_target.as_ref() == Some(&topic_target) { s.inline_rect = r(cb.x + 14, cb.y + 49, cb.w - 200, 18); }
                else { p.text(r(cb.x + 14, cb.y + 49, cb.w - 200, 16), &topics, 11, MEDIUM, c.accent, LEFT); }
                if !h.workspace.is_empty() {
                    ui::icon_btn(p, s, c, r(cb.right() - 168, cb.y + 22, 26, 26), HistoryOpenFolder(h.workspace.clone()), "folder-open", 13);
                }
                ui::icon_btn(p, s, c, r(cb.right() - 138, cb.y + 22, 26, 26), HistoryExport(h.id.clone(), "md"), "file-export", 13);
                ui::icon_btn(p, s, c, r(cb.right() - 106, cb.y + 22, 26, 26), InlineFocus(topic_target, h.topics.join(", ")), "hash", 13);
                ui::icon_btn(p, s, c, r(cb.right() - 72, cb.y + 22, 26, 26), InlineFocus(title_target, h.title.clone()), "edit", 13);
                ui::icon_btn(p, s, c, r(cb.right() - 38, cb.y + 22, 26, 26), HistoryDelete(h.id.clone()), "trash", 14);
            }
            y += 82;
        }
    });

    // Pagination bar
    p.text(r(footer_r.x, footer_r.y, 200, 28), &crate::i18n::ui_format!("第 {} 页 · 共 {} 条", "Page {} · {} entries", "Seite {} · {} Einträge", s.history_ext.page + 1, s.history_ext.total.max(s.history_rows.len())), 11, NORMAL, c.muted, LEFT);
    if s.history_ext.page > 0 {
        ui::pill_btn(p, s, c, r(footer_r.right() - 148, footer_r.y + 2, 68, 26), HistoryPage(-1), None, tr("上一页"), false);
    }
    if s.history_ext.has_more {
        ui::pill_btn(p, s, c, r(footer_r.right() - 72, footer_r.y + 2, 72, 26), HistoryPage(1), None, tr("下一页"), false);
    }
}

/// Exact 1:1 V2 About page (main.css:615-696 & index.html:3645-3688). Zero extra cards!
pub fn render_about(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let mid = area.x + area.w / 2;
    let total_h = 510;
    let y0 = area.y + ((area.h - total_h) / 2).max(24);

    // 80x80 gradient rounded-14 tile with real 48x48 icon.png
    let tile = r(mid - 40, y0, 80, 80);
    p.shadow_popover(tile, 14, c.dark);
    p.gradient_round(tile, 14, c.accent, mix_color(c.accent, 0x1e293b, 0.28));
    p.draw_app_logo(tile.center(48), 0);

    p.text(r(area.x, y0 + 100, area.w, 30), "Could I Be Your Partner", 22, BOLD, c.ink, CENTER);
    let ver = if s.app_version.is_empty() { "v-".to_owned() } else { format!("v{}", s.app_version) };
    p.text(r(area.x, y0 + 134, area.w, 18), &ver, 13, NORMAL, c.muted, CENTER);
    let code_ver = format!("Code-OSS {}", if s.codeoss_version.is_empty() { "—" } else { &s.codeoss_version });
    p.text(r(area.x, y0 + 156, area.w, 18), &code_ver, 13, NORMAL, c.muted, CENTER);
    p.text(r(area.x, y0 + 182, area.w, 22), tr("全自动AI Agent，帮助完成一切任务"), 15, NORMAL, c.sub, CENTER);

    p.round(r(mid - 30, y0 + 218, 60, 2), 1, c.line);
    let a_pre = tr("由 ");
    let a_name = "B5-Software";
    let a_suf = tr(" 开发");
    let w_pre = p.width_of(a_pre, 13, NORMAL);
    let w_name = p.width_of(a_name, 13, SEMIBOLD);
    let w_suf = p.width_of(a_suf, 13, NORMAL);
    let ax = mid - (14 + 5 + w_pre + w_name + w_suf) / 2;
    p.icon("code", r(ax, y0 + 237, 13, 13), c.sub);
    p.text(r(ax + 18, y0 + 234, w_pre + 2, 20), a_pre, 13, NORMAL, c.sub, LEFT);
    p.text(r(ax + 18 + w_pre, y0 + 234, w_name + 2, 20), a_name, 13, SEMIBOLD, c.accent, LEFT);
    p.text(r(ax + 18 + w_pre + w_name, y0 + 234, w_suf + 4, 20), a_suf, 13, NORMAL, c.sub, LEFT);

    let lic = "License: GPL-3.0-or-later";
    let lw = p.width_of(lic, 13, NORMAL);
    let lx = mid - (14 + 5 + lw) / 2;
    p.icon("scale", r(lx, y0 + 261, 13, 13), c.sub);
    p.text(r(lx + 18, y0 + 258, lw + 4, 20), lic, 13, NORMAL, c.sub, LEFT);

    // Exact 3x2 .about-features grid (max-width 420px)
    let builtins = if s.builtins_count > 0 {
        crate::i18n::ui_format!("{}内置工具", "{} built-in tools", "{} integrierte Tools", s.builtins_count)
    } else {
        tr("-内置工具").to_owned()
    };
    let feats: [(&'static str, String); 6] = [
        ("cpu", tr("智能AI Agent").into()),
        ("briefcase-2", builtins),
        ("brain", tr("长期记忆").into()),
        ("database", tr("知识库").into()),
        ("bulb", tr("技能系统").into()),
        ("app-window", tr("上下文管理").into()),
    ];
    let gw = 420.min(area.w - 48);
    let gap = 16;
    let fw = (gw - gap * 2) / 3;
    let gx = mid - gw / 2;
    let gy = y0 + 300;
    for (i, (ic, lbl)) in feats.iter().enumerate() {
        let col = i as i32 % 3;
        let row = i as i32 / 3;
        let fb = r(gx + col * (fw + gap), gy + row * 82, fw, 66);
        p.panel(fb, 10, c.line, c.surface);
        p.icon(ic, r(fb.x + fb.w / 2 - 9, fb.y + 15, 18, 18), c.accent);
        p.text(r(fb.x + 6, fb.y + 39, fb.w - 12, 18), lbl, 12, NORMAL, c.ink, CENTER);
    }
    let diagnostic_y = y0 + 458;
    if diagnostic_y + 32 <= area.bottom() {
        let bw = (gw - 8) / 2;
        ui::pill_btn(p, s, c, r(gx, diagnostic_y, bw, 32), OpenModal(Modal::TaskManager), Some("list-check"), tr("应用任务管理器"), false);
        ui::pill_btn(p, s, c, r(gx + bw + 8, diagnostic_y, bw, 32), OpenModal(Modal::ResourceMonitor), Some("chart-line"), tr("资源监视器"), false);
    }
}

pub fn render_drawer(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    if s.drawer != Drawer::Todo && s.anim.todo_t <= 0.01 {
        return;
    }
    p.fill(area, c.bg);
    p.fill(r(area.x, area.y, 1, area.h), c.line);
    p.icon("list-check", r(area.x + 14, area.y + 15, 14, 14), c.sub);
    p.text(r(area.x + 34, area.y + 10, area.w - 70, 26), tr("待办事项"), 13, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(area.right() - 34, area.y + 9, 26, 26), ToggleDrawer(Drawer::None), "x", 14);
    p.fill(r(area.x, area.y + 44, area.w, 1), c.line_light);

    let body = r(area.x + 12, area.y + 52, area.w - 24, area.h - 64);
    let done_cnt = s.todos.iter().filter(|t| t.done).count();
    let total_cnt = s.todos.len();
    p.text(r(body.x, body.y, 140, 18), &crate::i18n::ui_format!("{done_cnt} / {total_cnt} 已完成", "{done_cnt} / {total_cnt} done", "{done_cnt} / {total_cnt} erledigt"), 11, NORMAL, c.sub, LEFT);
    let clr = r(body.right() - 72, body.y - 2, 72, 22);
    if ui::link(s, clr, TodoClearDone) {
        p.round(clr, 5, c.hover);
    }
    p.text(clr, tr("清除已完成"), 11, NORMAL, c.muted, CENTER);
    let ratio = if total_cnt > 0 { done_cnt as f32 / total_cnt as f32 } else { 0.0 };
    p.progress_bar(r(body.x, body.y + 24, body.w, 4), ratio, c.raised, c.accent);

    // 3 filter tabs: 全部 | 未完成 | 已完成
    let tw = (body.w - 8) / 3;
    for (i, (k, lbl)) in [("all", tr("全部")), ("pending", tr("未完成")), ("done", tr("已完成"))].into_iter().enumerate() {
        let fb = r(body.x + i as i32 * (tw + 4), body.y + 38, tw, 26);
        let active = s.todo_filter == k;
        let hot = ui::link(s, fb, TodoFilter(k));
        p.panel(fb, 6, if active { c.line } else { c.line_light }, if active { c.active } else if hot { c.hover } else { c.surface });
        p.text(fb, lbl, 11, if active { MEDIUM } else { NORMAL }, if active { c.ink } else { c.sub }, CENTER);
    }

    let todos: Vec<TodoItem> = s
        .todos
        .iter()
        .filter(|t| match s.todo_filter {
            "pending" => !t.done,
            "done" => t.done,
            _ => true,
        })
        .cloned()
        .collect();
    for (i, t) in todos.iter().enumerate() {
        let yb = body.y + 74 + i as i32 * 36;
        if yb + 32 > body.bottom() - 44 {
            break;
        }
        let row = r(body.x, yb, body.w, 32);
        p.panel(row, 7, c.line_light, c.surface);
        let chk = r(row.x + 7, row.y + 7, 18, 18);
        ui::link(s, chk, TodoToggle(t.id.clone()));
        p.panel(chk, 4, if t.done { c.primary } else { c.line }, if t.done { c.primary } else { c.bg });
        if t.done {
            p.icon("check", chk.center(11), c.primary_fg);
        }
        let target = InlineTarget::TodoEdit(t.id.clone());
        if s.inline_target.as_ref() == Some(&target) {
            s.inline_rect = r(row.x + 31, row.y + 7, row.w - 86, 18);
        } else {
            p.text(r(row.x + 31, row.y, row.w - 86, 32), &t.text, 12, NORMAL, if t.done { c.muted } else { c.ink }, LEFT);
        }
        ui::icon_btn(p, s, c, r(row.right() - 50, row.y + 4, 22, 24), TodoEditStart(t.id.clone(), t.text.clone()), "edit", 12);
        ui::icon_btn(p, s, c, r(row.right() - 26, row.y + 4, 24, 24), TodoDelete(t.id.clone()), "x", 12);
    }

    // Bottom input form
    let inp = r(body.x, body.bottom() - 32, body.w - 38, 32);
    p.panel(inp, 7, c.line, c.bg);
    ui::link(s, inp, InlineFocus(InlineTarget::TodoAdd, String::new()));
    if s.inline_target == Some(InlineTarget::TodoAdd) {
        s.inline_rect = r(inp.x + 8, inp.y + 7, inp.w - 16, 18);
    } else {
        p.text(r(inp.x + 8, inp.y, inp.w - 16, 32), tr("添加一个小目标…"), 11, NORMAL, c.muted, LEFT);
    }
    ui::pill_btn(p, s, c, r(inp.right() + 6, body.bottom() - 32, 32, 32), InlineFocus(InlineTarget::TodoAdd, String::new()), Some("plus"), "", true);
}
