// SPDX-License-Identifier: GPL-3.0-or-later
//! 1:1 V2 Secondary pages (Tools, Skills, Knowledge, Memory, Automation, History, About)
//! and right drawers (Todo, Terminal, Downloads, Windows).
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

fn page_header(p: &mut Canvas, c: Colors, area: R, ic: &'static str, title: &str, desc: &str, actions: i32) -> R {
    let pad = if area.w < 620 { 16 } else { 32 };
    let x = area.x + pad + 1;
    let width = area.w - 2 * pad - 1;
    p.icon(ic, r(x + 1, area.y + 27, 18, 18), c.muted);
    p.text(r(x + 30, area.y + 24, width - 30, 25), title, 19, SEMIBOLD, c.ink, LEFT);
    let h = p.prose(r(x, area.y + 55, width, 19), desc, 12, NORMAL, Some(c.sub));
    let divider = area.y + 82 + h + actions;
    p.fill(r(x, divider, width, 1), c.line_light);
    r(x, divider + 21, width, (area.bottom() - divider - 40).max(40))
}

fn primary(p: &mut Canvas, s: &mut State, c: Colors, b: R, action: Action, icon: &'static str, label: &str) {
    let hot = ui::link(s, b, action);
    p.shadow_sm(b, 5, c.dark);
    p.round(b, 5, if hot { mix_color(c.primary, c.bg, 0.14) } else { c.primary });
    let x = b.x + ((b.w - p.width_of(label, 14, MEDIUM) - 22) / 2).max(6);
    p.icon(icon, r(x, b.y + (b.h - 14) / 2, 14, 14), c.primary_fg);
    p.text(r(x + 22, b.y, b.right() - x - 25, b.h), label, 14, MEDIUM, c.primary_fg, LEFT);
}

fn search_bar(p: &mut Canvas, s: &mut State, c: Colors, b: R, target: InlineTarget, value: String, hint: &str) {
    let fill = if c.dark { c.raised } else { 0xedeef0 };
    p.panel(b, 8, if s.inline_target.as_ref() == Some(&target) { c.accent } else { c.line }, fill);
    p.icon("search", r(b.x + 12, b.y + b.h / 2 - 7, 14, 14), c.muted);
    if s.inline_target.as_ref() == Some(&target) {
        s.set_inline(r(b.x + 36, b.y + (b.h - 22) / 2, b.w - 48, 22), fill);
    } else {
        p.text(r(b.x + 36, b.y, b.w - 48, b.h), if value.is_empty() { hint } else { &value },
            14, NORMAL, if value.is_empty() { c.muted } else { c.ink }, LEFT);
    }
    ui::link(s, b, InlineFocus(target, value));
}

fn empty_state(p: &mut Canvas, c: Colors, list: R, icon: &'static str, text: &str) {
    let y = list.y + 60.min((list.h - 80).max(0) / 2);
    let color = if c.dark { c.muted } else { 0xcdd2dc };
    p.icon(icon, r(list.x + list.w / 2 - 24, y, 48, 48), color);
    p.text(r(list.x, y + 64, list.w, 23), text, 14, NORMAL, c.muted, CENTER);
}

pub(super) fn list_scrollbar(p: &mut Canvas, c: Colors, list: R, total: i32, scroll: i32) {
    if total <= list.h || list.w < 9 || list.h < 8 { return; }
    let track = list.h - 4;
    let height = ((i64::from(track) * i64::from(list.h) / i64::from(total)) as i32).clamp(22.min(track), track);
    let max = total - list.h;
    let offset = (i64::from(scroll.clamp(0, max)) * i64::from(track - height) / i64::from(max)) as i32;
    p.round(r(list.right() - 7, list.y + 2 + offset, 5, height), 2, mix_color(c.line, c.muted, 0.28));
}

fn category_icon(cat: &str) -> &'static str {
    let is = |k| crate::i18n::zh_eq(cat, k);
    if is("v3.cat.file") { "folder-open" }
    else if is("v3.cat.terminal") { "terminal" }
    else if is("v3.cat.code") { "code" }
    else if cat == "CIBYP-CAS" || is("v3.cat.calc") { "math" }
    else if cat == "Lean 4" { "shield-half" }
    else if is("v3.cat.network") { "world" }
    else if is("v3.cat.networkTools") { "network" }
    else if is("v3.cat.knowledge") { "database" }
    else if is("v3.cat.memory") { "brain" }
    else if is("v3.cat.system") { "device-desktop" }
    else if is("v3.cat.skill") { "wand" }
    else if is("v3.cat.spreadsheet") { "table" }
    else if is("v3.cat.ffmpeg") { "player-play" }
    else if is("v3.cat.canvas") { "palette" }
    else if is("v3.cat.browser") { "app-window" }
    else if cat == "Office" { "file-text" }
    else if is("v3.cat.serial") { "plug" }
    else if is("v3.cat.efficiency") || is("v3.cat.automation") { "bolt" }
    else if is("v3.cat.entertainment") { "star" }
    else if is("v3.cat.creation") { "photo" }
    else if is("v3.cat.agent") { "users" }
    else if cat == "CIBYP-CAD" { "geometry" }
    else if cat == "PCB-EDA" { "cpu" }
    else if is("v3.cat.computerUse") { "device-desktop" }
    else { "stack-2" }
}

fn tool_label<'a>(cat: &'a str, tools: &'a [crate::state::ToolItem]) -> &'a str {
    if cat.is_empty() { return tr("v3.ui.1a26edf9"); }
    if let Some(name) = cat.strip_prefix("MCP:") { return name; }
    if let Some(id) = cat.strip_prefix("DS:") {
        return tools.iter().find(|t| t.category == cat && !t.plugin_name.is_empty())
            .map_or(id, |t| t.plugin_name.as_str());
    }
    if !crate::i18n::translated() { return cat; }
    crate::i18n::lookup(&format!("tool.category.{cat}"), cat)
}

pub fn render_tools(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let base = page_header(p, c, area, "briefcase-2", tr("v3.ui.dfe145f0"), tr("ui.tools.manageDesc"), 0);
    let label = tr("ui.tools.displayMode");
    let mut x = base.x;
    if base.w > 540 {
        let lw = p.width_of(label, 13, NORMAL) + 10;
        p.text(r(x, base.y, lw, 27), label, 13, NORMAL, c.sub, LEFT);
        x += lw;
    }
    let max = (base.right() - x - 16) / 3;
    for (mode, label) in [("chat", tr("ui.tools.chatModeTools")), ("code", tr("ui.tools.codeModeTools")), ("babe", tr("ui.tools.babeModeTools"))] {
        let width = (p.width_of(label, 13, MEDIUM) + 28).min(max);
        let button = r(x, base.y, width, 27);
        let active = s.tools_mode == mode;
        let hot = ui::link(s, button, ToolMode(mode));
        let at = s.anim.tween_active(crate::anim::anim_key_str("tool_mode_a", mode), active, 140.0);
        let ht = s.anim.tween_hover(crate::anim::anim_key_str("tool_mode_h", mode), hot && !active, 120.0);
        let off_bg = if c.dark { c.raised } else { 0xe3e4e6 };
        let fill = mix_color(mix_color(off_bg, c.hover, ht), c.accent, at);
        let border = mix_color(c.line, c.accent, at);
        p.panel(button, 4, border, fill);
        p.text(button, label, 13, if active { SEMIBOLD } else { NORMAL }, mix_color(c.ink, c.primary_fg, at), CENTER);
        x += width + 8;
    }
    let enabled = s.tools.iter().filter(|t| t.enabled).count();
    let total = s.tools.len();
    let count = crate::i18n::tf("v3.fmt.85780c52", &[("enabled", &format!("{enabled}")), ("total", &format!("{total}"))]);
    let schemas = s.tools_ext.schema_tokens;
    let tokens = if schemas >= 1000 {
        let sep = if crate::i18n::language() == "de" { "." } else { "," };
        format!("{}{sep}{:03}", schemas / 1000, schemas % 1000)
    } else { schemas.to_string() };
    let mut summary = crate::i18n::tf("v3.fmt.1518d05b", &[("tokens", &tokens.to_string())]);
    if s.tools_ext.mcp_count > 0 { summary.push_str(&format!("    ·    MCP {}", s.tools_ext.mcp_count)); }
    if !s.tools_ext.optimization_summary.is_empty() { summary.push_str(&format!("   {}", tr(&s.tools_ext.optimization_summary))); }
    let stats = r(base.x, base.y + 39, base.w - 6, 35);
    p.panel(stats, 5, c.line, if c.dark { c.raised } else { 0xedeef0 });
    p.icon("toggle-right", r(stats.x + 15, stats.y + 10, 14, 14), c.accent);
    let cw = (p.width_of(&count, 13, MEDIUM) + 16).min(stats.w - 50);
    p.text(r(stats.x + 35, stats.y, cw, stats.h), &count, 13, MEDIUM, c.ink, LEFT);
    if stats.w > cw + 102 {
        p.icon("stack-2", r(stats.x + 41 + cw, stats.y + 10, 14, 14), c.accent);
        p.text(r(stats.x + 61 + cw, stats.y, stats.w - 70 - cw, stats.h), &summary, 13, NORMAL, c.ink, LEFT);
    }

    let list = r(base.x, stats.bottom() + 16, base.w - 6, (base.h - 90).max(1));
    if s.tools.is_empty() { empty_state(p, c, list, "briefcase-2", tr("v3.ui.58162d88")); return; }
    let mut groups: Vec<(String, usize, usize, bool)> = Vec::new();
    for tool in &s.tools {
        if let Some(entry) = groups.iter_mut().find(|entry| entry.0 == tool.category) {
            entry.1 += 1;
            entry.2 += usize::from(tool.enabled);
            entry.3 |= !tool.locked;
        } else {
            groups.push((tool.category.clone(), 1, usize::from(tool.enabled), !tool.locked));
        }
    }
    let total_h = groups.len() as i32 * 64 + 190;
    s.page_scroll = s.page_scroll.clamp(0, (total_h - list.h).max(0));
    let hit_start = s.hits.len();
    p.with_clip(list, |p| {
        let mut y = list.y - s.page_scroll;
        for (cat, total, enabled, editable) in groups {
            let row = r(list.x, y, list.w, 54);
            y += 64;
            if row.bottom() <= list.y || row.y >= list.bottom() { continue; }
            let sw = r(row.right() - 59, row.y + 15, 44, 24);
            let hot = ui::link(s, row, ToolGroup(cat.clone()));
            p.panel(row, 8, if hot { c.accent } else { c.line }, c.surface);
            let icon = r(row.x + 15, row.y + 13, 28, 28);
            p.round(icon, 5, c.tint);
            p.icon(category_icon(&cat), icon.center(14), c.accent);
            let detail_x = row.x + 27 + ((row.w - 286) * 3 / 8).max(180);
            let show_detail = row.w >= 620;
            let name_right = if show_detail { detail_x - 12 } else { row.right() - 164 };
            p.text(r(row.x + 51, row.y, name_right - row.x - 51, row.h),
                tool_label(&cat, &s.tools), 14, BOLD, c.ink, LEFT);
            if show_detail && let Some(desc) = s.tools_ext.categories.get(&cat) {
                p.text(r(detail_x, row.y, row.right() - detail_x - 260, row.h), tr(desc), 12, NORMAL, c.muted, LEFT);
            }
            let count_x = row.right() - if show_detail { 246 } else { 170 };
            p.text(r(count_x, row.y, 75, row.h), &format!("{enabled} / {total}"), 12, MEDIUM, c.ink, CENTER);
            let cat_key = crate::anim::anim_key_str("tool_cat_sw", &cat);
            if editable {
                ui::link(s, r(sw.x - 36, row.y, 95, row.h), ToolCategoryToggle(cat, enabled != total));
            }
            if row.w > 520 {
                p.text(r(sw.x - 68, row.y, 58, row.h), if enabled == total { tr("v3.ui.b4217093") } else if enabled == 0 { tr("v3.ui.a3332f1c") } else { tr("v3.ui.cf9942df") }, 12, NORMAL, c.sub, RIGHT);
            }
            ui::toggle_switch(p, s, c, sw, cat_key, enabled == total);
        }
        ui::settings::secondary(p, s, c, r(list.x, y, list.w.min(250), 33), ToolAutoToggle, None,
            if s.tool_auto_optimize { tr("v3.ui.f344f6c7") } else { tr("v3.ui.20ecf933") });
        y += 44;
        p.text(r(list.x, y, list.w, 25), tr("v3.ui.4c939d60"), 14, SEMIBOLD, c.ink, LEFT);
        y += 32;
        for (i, (label, category)) in [(tr("v3.ui.a9090eea"), "playwright"), (tr("v3.cat.computerUse"), "computerUse")].into_iter().enumerate() {
            let row = r(list.x, y, list.w, 34);
            p.text(r(row.x + 4, row.y, row.w - 110, row.h), &format!("{label} · {}", if s.tool_auth[i] { tr("v3.ui.284cc0ba") } else { tr("v3.ui.b6c6eec3") }), 12, NORMAL, c.sub, LEFT);
            if s.tool_auth[i] { ui::pill_btn(p, s, c, r(row.right() - 88, row.y + 2, 88, 30), ToolRevoke(category), None, tr("v3.ui.b31883bd"), false); }
            y += 38;
        }
        p.text(r(list.x, y, list.w - 100, 34), &s.tool_permissions, 11, NORMAL, c.muted, LEFT);
        ui::pill_btn(p, s, c, r(list.right() - 88, y + 2, 88, 30), ToolsRefresh, None, tr("v3.ui.7bdecac3"), false);
    });
    ui::fade_veil(p, s, list, c.bg, crate::anim::anim_key("tools_tab_fade"), crate::anim::anim_key_str("tm", s.tools_mode), 180.0);
    ui::clip_hits(s, hit_start, list);
    list_scrollbar(p, c, list, total_h, s.page_scroll);
}

pub fn render_tool_group(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let card = r((w - (w - 48).min(780)) / 2, (h - (h - 64).min(620)) / 2 + lift, (w - 48).min(780), (h - 64).min(620));
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.icon(category_icon(&s.tool_group), r(card.x + 18, card.y + 17, 18, 18), c.sub);
    let is_mcp = s.tool_group.starts_with("MCP:");
    let end_x = card.right() - if is_mcp { 82 } else { 46 };
    let width = (p.width_of(tr("v3.ui.614af2d0"), 12, MEDIUM).max(p.width_of(tr("v3.ui.107ba2fc"), 12, MEDIUM)) + 24).max(70);
    p.text(r(card.x + 46, card.y + 10, end_x - card.x - 64 - width * 2, 32), tool_label(&s.tool_group, &s.tools), 16, SEMIBOLD, c.ink, LEFT);
    ui::pill_btn(p, s, c, r(end_x - 2 * width - 8, card.y + 12, width, 28), ToolGroupToggle(true), None, tr("v3.ui.614af2d0"), false);
    ui::pill_btn(p, s, c, r(end_x - width, card.y + 12, width, 28), ToolGroupToggle(false), None, tr("v3.ui.107ba2fc"), false);
    if is_mcp { ui::icon_btn(p, s, c, r(card.right() - 76, card.y + 12, 28, 28), ToolsRefresh, "refresh", 13); }
    ui::icon_btn(p, s, c, r(card.right() - 40, card.y + 12, 28, 28), CloseModal, "x", 15);
    let rows: Vec<_> = s.tools.iter().filter(|t| t.category == s.tool_group).cloned().collect();
    let list = r(card.x + 18, card.y + 52, card.w - 36, card.h - 70);
    s.modal_scroll = s.modal_scroll.clamp(0, (rows.len() as i32 * 70 - list.h).max(0));
    p.with_clip(list, |p| {
        for (i, t) in rows.iter().enumerate() {
            let b = r(list.x, list.y + i as i32 * 70 - s.modal_scroll, list.w, 64);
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
                let tw = p.width_of(tr("v3.ui.c7cecf06"), 9, MEDIUM) + 12;
                bx -= tw + 4;
                p.round(r(bx, b.y + 7, tw, 17), 4, mix_color(c.green, c.surface, 0.82));
                p.text(r(bx, b.y + 7, tw, 17), tr("v3.ui.c7cecf06"), 9, MEDIUM, c.green, CENTER);
            }
            let desc = if is_mcp || t.category.starts_with("DS:") || !crate::i18n::translated() { &t.desc }
                else { crate::i18n::lookup(&format!("tool.desc.{}", t.name), &t.desc) };
            p.text(r(b.x + 12, b.y + 28, b.w - 88, 30), desc, 11, NORMAL, c.sub, WRAP);
            let sw = r(b.right() - 52, b.y + 21, 40, 22);
            if !t.locked && sw.y >= list.y && sw.bottom() <= list.bottom() { ui::link(s, sw, ToolToggle(t.name.clone(), !t.enabled)); }
            ui::toggle_switch(p, s, c, sw, crate::anim::anim_key_str("tool_sw", &t.name), t.enabled);
            if t.locked { p.text(r(b.right() - 66, b.y + 44, 60, 15), tr("v3.ui.18871514"), 10, NORMAL, c.muted, CENTER); }
        }
    });
    list_scrollbar(p, c, list, rows.len() as i32 * 70, s.modal_scroll);
}

pub fn render_skills(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let list = page_header(p, c, area, "bulb", tr("v3.ui.5a96f99c"), tr("v3.ui.e42226b4"), 37);
    let y = list.y - 71;
    let import = tr("ui.skills.importSkillMd");
    let add = tr("ui.modal.addSkill");
    let w = (p.width_of(import, 14, NORMAL) + 58).min((list.w - 12) / 2);
    let add_w = (p.width_of(add, 14, MEDIUM) + 58).min(list.w - w - 12);
    ui::settings::secondary(p, s, c, r(list.x, y, w, 37), SkillImport, Some("file-import"), import);
    primary(p, s, c, r(list.x + w + 12, y + 1, add_w, 35), OpenSurface("skill-editor".into()), "plus", add);
    if s.skills.is_empty() {
        empty_state(p, c, list, "bulb", if s.skills_loading { tr("v3.ui.fcabadb2") } else { tr("v3.ui.eb8e63b1") });
        return;
    }
    let skills = std::mem::take(&mut s.skills);
    let heights: Vec<_> = skills.iter().map(|sk| {
        let w = list.w - if sk.bundled { 132 } else { 172 };
        let desc = p.prose(r(0, 0, w, 20), &sk.desc, 13, NORMAL, None);
        82 + desc
    }).collect();
    let total = heights.iter().sum::<i32>() + (skills.len() as i32 - 1) * 10;
    s.page_scroll = s.page_scroll.clamp(0, (total - list.h).max(0));
    let mut top = list.y - s.page_scroll;
    let hit_start = s.hits.len();
    p.with_clip(list, |p| {
        for (sk, height) in skills.iter().zip(heights) {
            if top >= list.bottom() { break; }
            let b = r(list.x, top, list.w - 6, height);
            top += height + 10;
            if b.bottom() <= list.y { continue; }
            let hot = b.hit(s.mouse.0, s.mouse.1);
            p.panel(b, 8, if hot { c.accent } else { c.line }, c.surface);
            let icon = r(b.x + 17, b.y + 17, 40, 40);
            p.round(icon, 6, c.tint);
            p.icon(if sk.bundled { "shield-half" } else { "bulb" }, icon.center(18), c.accent);
            let x = b.x + 69;
            let w = list.w - if sk.bundled { 132 } else { 172 };
            let badge = if sk.bundled { tr("v3.ui.09ceea76") } else if sk.overrides_bundled { tr("v3.ui.6e0cca98") } else { "" };
            let bw = if badge.is_empty() { 0 } else { p.width_of(badge, 10, SEMIBOLD) + 14 };
            let title_w = (w - bw - 10).max(1).min(p.width_of(&sk.name, 15, SEMIBOLD) + 2);
            p.text(r(x, b.y + 17, title_w, 20), &sk.name, 15, SEMIBOLD, c.ink, LEFT);
            if bw > 0 {
                let tag = r(x + title_w + 8, b.y + 19, bw, 16);
                p.panel(tag, 4, c.muted, c.active);
                p.text(tag, badge, 10, SEMIBOLD, c.ink, CENTER);
            }
            p.prose(r(x, b.y + 41, w, 20), &sk.desc, 13, NORMAL, Some(c.sub));
            let kind = if sk.bundled { tr("v3.ui.1ceedfb9") } else if sk.kind == "standard" { tr("v3.ui.0394ee12") } else { tr("ui.tui.customTag") };
            let meta = if sk.scripts_count > 0 {
                crate::i18n::tf("v3.fmt.d48636b4", &[("kind", kind), ("p0", &format!("{}", sk.scripts_count))])
            } else { kind.to_owned() };
            p.text(r(x, b.bottom() - 34, w, 17), &meta, 12, NORMAL, c.muted, LEFT);
            let open = r(b.right() - if sk.bundled { 51 } else { 91 }, b.y + 17, 34, 34);
            ui::icon_btn(p, s, c, open, SkillOpen(sk.id.clone(), sk.bundled), if sk.bundled { "eye" } else { "edit" }, 15);
            if !sk.bundled {
                ui::icon_btn(p, s, c, r(b.right() - 51, b.y + 17, 34, 34), SkillDelete(sk.id.clone()), "trash", 15);
            }
        }
    });
    ui::clip_hits(s, hit_start, list);
    list_scrollbar(p, c, list, total, s.page_scroll);
    s.skills = skills;
}

pub fn render_knowledge(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let list_r = page_header(p, c, area, "database", tr("ui.sidebar.knowledge"), tr("v3.ui.304d893a"), 40);
    let y = list_r.y - 75;
    let bw = (p.width_of(tr("ui.knowledge.importFile"), 14, MEDIUM) + 58).max(p.width_of(tr("v3.ui.14fd2fe5"), 14, MEDIUM) + 58).min(list_r.w / 3);
    let sb = r(list_r.x, y, (list_r.w - bw * 2 - 24).clamp(60, 520), 40);
    search_bar(p, s, c, sb, InlineTarget::KnowledgeSearch, s.knowledge_query.clone(), tr("ui.knowledge.searchPlaceholder"));
    primary(p, s, c, r(sb.right() + 12, y + 2, bw, 35), KnowledgeImport, "file-import", tr("ui.knowledge.importFile"));
    ui::settings::secondary(p, s, c, r(sb.right() + bw + 24, y + 2, bw, 35), KnowledgeNew, Some("plus"), tr("v3.ui.14fd2fe5"));
    if s.knowledge.is_empty() {
        empty_state(p, c, list_r, "database", tr("v3.ui.35d7c129"));
        return;
    }
    let hits = s.hits.len();
    let total = s.knowledge.len() as i32 * 74;
    s.page_scroll = s.page_scroll.clamp(0, (total - list_r.h).max(0));
    p.with_clip(list_r, |p| {
        let mut y = list_r.y - s.page_scroll;
        for index in 0..s.knowledge.len() {
            let cb = r(list_r.x, y, list_r.w, 66);
            if cb.bottom() > list_r.y && cb.y < list_r.bottom() {
                let k = s.knowledge[index].clone();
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
    ui::clip_hits(s, hits, list_r);
    list_scrollbar(p, c, list_r, total, s.page_scroll);
}

pub fn render_memory(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let narrow = area.w < 660;
    let list_r = page_header(p, c, area, "brain", tr("ui.about.longTermMemory"), tr("v3.ui.fab6a14d"), if narrow { 83 } else { 40 });
    let y = list_r.y - 75;
    let sb = r(list_r.x, y - if narrow { 43 } else { 0 }, if narrow { list_r.w } else { (list_r.w - 390).clamp(100, 520) }, 40);
    search_bar(p, s, c, sb, InlineTarget::MemorySearch, s.memory_query.clone(), tr("ui.memory.searchPlaceholder"));
    let w = ((list_r.w - 40) / 3).clamp(60, 112);
    let x = if narrow { list_r.x } else { sb.right() + 12 };
    for (i, label) in [tr("v3.ui.53269205"), tr("v3.ui.7098bed1")].into_iter().enumerate() {
        ui::pill_btn(p, s, c, r(x + i as i32 * w, y + 4, w - 4, 32), MemoryTab(i == 1), None, label, s.memory_auto_tab == (i == 1));
    }
    let action = r(x + w * 2, y + 4, w, 32);
    if s.memory_auto_tab {
        ui::pill_btn(p, s, c, action, MemoryClearAuto, Some("trash"), tr("v3.ui.7c55fdc6"), false);
    } else {
        ui::pill_btn(p, s, c, action, MemoryAdd, Some("plus"), tr("v3.ui.8a1012a1"), true);
    }
    ui::icon_btn(p, s, c, r(action.right() + 6, y + 6, 28, 28), MemoryRefresh, "refresh", 14);
    let mut top_y = list_r.y;
    if s.memory_ext.busy || !s.memory_ext.error.is_empty() || !s.memory_ext.conflict_notice.is_empty() {
        let msg = if !s.memory_ext.conflict_notice.is_empty() {
            s.memory_ext.conflict_notice.as_str()
        } else if !s.memory_ext.error.is_empty() {
            s.memory_ext.error.as_str()
        } else {
            tr("v3.ui.b7a4a3f4")
        };
        let col = if !s.memory_ext.error.is_empty() || !s.memory_ext.conflict_notice.is_empty() { c.danger } else { c.accent };
        p.panel(r(list_r.x, top_y, list_r.w, 26), 6, c.line_light, c.surface);
        p.text(r(list_r.x + 10, top_y, list_r.w - 20, 26), msg, 11, NORMAL, col, LEFT);
        top_y += 32;
    }
    let list_r = r(list_r.x, top_y, list_r.w, (list_r.bottom() - top_y).max(40));

    let count = if s.memory_auto_tab { s.memory_auto.len() } else { s.memory_manual.len() };
    if count == 0 {
        empty_state(p, c, list_r, "brain", tr("ui.memory.empty"));
        return;
    }
    let hits = s.hits.len();
    let total = count as i32 * 70;
    s.page_scroll = s.page_scroll.clamp(0, (total - list_r.h).max(0));
    p.with_clip(list_r, |p| {
        let mut y = list_r.y - s.page_scroll;
        for index in 0..count {
            let cb = r(list_r.x, y, list_r.w, 62);
            if cb.bottom() > list_r.y && cb.y < list_r.bottom() {
                p.panel(cb, 8, c.line_light, c.surface);
                let m = if s.memory_auto_tab { &s.memory_auto } else { &s.memory_manual }[index].clone();
                p.text(r(cb.x + 14, cb.y + 8, cb.w - 100, 33), &m.content, 12, NORMAL, c.ink, WRAP);
                p.text(r(cb.x + 14, cb.y + 42, cb.w - 100, 15), if s.memory_auto_tab { &m.kind } else { &m.tags }, 10, NORMAL, c.muted, LEFT);
                ui::icon_btn(p, s, c, r(cb.right() - 74, cb.y + 17, 28, 28), MemoryEdit(m.id.clone(), s.memory_auto_tab), "edit", 15);
                ui::icon_btn(p, s, c, r(cb.right() - 40, cb.y + 17, 28, 28), MemoryDelete(m.id.clone(), s.memory_auto_tab), "trash", 15);
            }
            y += 70;
        }
    });
    ui::fade_veil(p, s, list_r, c.bg, crate::anim::anim_key("mem_tab_fade"), u64::from(s.memory_auto_tab), 180.0);
    ui::clip_hits(s, hits, list_r);
    list_scrollbar(p, c, list_r, total, s.page_scroll);
}

pub fn render_automation(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let list_r = page_header(
        p,
        c,
        area,
        "bolt",
        tr("v3.ui.27eccf97"),
        tr("v3.ui.f41b1d29"),
        35,
    );
    let bw = (p.width_of(tr("panel.superAgent.back"), 14, MEDIUM) + 58).min(list_r.w);
    primary(p, s, c, r(list_r.x, list_r.y - 70, bw, 35), OpenSurface("automation-editor".into()), "plus", tr("panel.superAgent.back"));
    let desc = if s.automation_server.running {
        crate::i18n::tf("v3.fmt.aa3ebe64", &[("p0", &s.automation_server.url.to_string()), ("p1", &format!("{}", s.automation_server.token_count))])
    } else { tr("v3.ui.5ac758cb").to_owned() };
    let color = if s.automation_server.running { c.green } else { c.muted };
    let hot = ui::link(s, r(list_r.x, list_r.y, list_r.w, 24), SettingCategory("automation".into()));
    p.text(r(list_r.x, list_r.y, list_r.w, 24), &desc, 12, NORMAL, if hot { c.ink } else { color }, LEFT);
    let list_r = r(list_r.x, list_r.y + 28, list_r.w, (list_r.h - 28).max(40));
    if s.automations.is_empty() {
        empty_state(p, c, list_r, "bolt", tr("v3.ui.f85acc75"));
        return;
    }
    let hits = s.hits.len();
    let total = s.automations.len() as i32 * 84;
    s.page_scroll = s.page_scroll.clamp(0, (total - list_r.h).max(0));
    p.with_clip(list_r, |p| {
        let mut y = list_r.y - s.page_scroll;
        for index in 0..s.automations.len() {
            let cb = r(list_r.x, y, list_r.w, 76);
            if cb.bottom() > list_r.y && cb.y < list_r.bottom() {
                p.panel(cb, 8, c.line_light, c.surface);
                let a = s.automations[index].clone();
                p.icon("bolt", r(cb.x + 14, cb.y + 28, 18, 18), if a.enabled { c.accent } else { c.muted });
                let mode_tag = if a.delivery_mode.is_empty() { "new" } else { &a.delivery_mode };
                p.text(r(cb.x + 42, cb.y + 8, cb.w - 280, 20), &format!("{}  [{}]", a.name, mode_tag), 13, SEMIBOLD, c.ink, LEFT);
                let trig = if a.trigger_summary.is_empty() { &a.trigger } else { &a.trigger_summary };
                p.text(r(cb.x + 42, cb.y + 30, cb.w - 280, 18), &crate::i18n::tf("v3.fmt.6682ab4b", &[("trig", &trig.to_string())]), 11, NORMAL, c.muted, LEFT);
                let stats = if !a.last_error.is_empty() {
                    crate::i18n::tf("v3.fmt.92b7b843", &[("p0", &format!("{}", a.run_count)), ("p1", &a.last_error.to_string())])
                } else {
                    crate::i18n::tf("v3.fmt.f4e9189e", &[("p0", &format!("{}", a.run_count)), ("p1", (if a.last_run.is_empty() { tr("v3.ui.1979ff50") } else { &a.last_run }))])
                };
                p.text(r(cb.x + 42, cb.y + 49, cb.w - 280, 16), &stats, 10, NORMAL, if a.last_error.is_empty() { c.sub } else { c.danger }, LEFT);
                ui::icon_btn(p, s, c, r(cb.right() - 216, cb.y + 24, 28, 28), AutoCopyId(a.id.clone()), "copy", 14);
                ui::icon_btn(p, s, c, r(cb.right() - 184, cb.y + 24, 28, 28), AutoOpen(a.id.clone()), "edit", 15);
                ui::pill_btn(p, s, c, r(cb.right() - 150, cb.y + 24, 56, 26), AutoRun(a.id.clone()), None, tr("v3.ui.0c3acd44"), false);
                let sw = r(cb.right() - 82, cb.y + 27, 40, 22);
                ui::link(s, sw, AutoToggle(a.id.clone(), !a.enabled));
                ui::toggle_switch(p, s, c, sw, crate::anim::anim_key_str("auto_sw", &a.id), a.enabled);
                ui::icon_btn(p, s, c, r(cb.right() - 38, cb.y + 24, 28, 28), AutoDelete(a.id.clone()), "trash", 15);
            }
            y += 84;
        }
    });
    ui::clip_hits(s, hits, list_r);
    list_scrollbar(p, c, list_r, total, s.page_scroll);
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
    s.set_record_rect(editor.pad(8), c.surface);
    if tags {
        p.text(r(editor.x, editor.bottom() + 10, editor.w, 18), tr("v3.ui.7836a339"), 12, NORMAL, c.sub, LEFT);
        let tb = r(editor.x, editor.bottom() + 34, editor.w, 30);
        p.panel(tb, 6, c.line, c.surface);
        s.set_inline(tb.pad(6), c.surface);
    }
    if quant {
        p.text(r(editor.x, editor.bottom() + 12, editor.w, 22), tr("panel.quantSource.sourceVenue"), 12, MEDIUM, c.ink, LEFT);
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
    p.text(r(card.x + 18, card.bottom() - 42, card.w - 225, 32), if s.record.saving { tr("ui.messageEdit.saving") } else { &s.note }, 11, NORMAL, c.muted, LEFT);
    ui::pill_btn(p, s, c, r(card.right() - 184, card.bottom() - 42, 75, 30), CloseModal, None, if s.record.readonly { tr("ui.modal.close") } else { tr("ui.tui.cancel") }, false);
    if !s.record.readonly && !s.record.saving { ui::pill_btn(p, s, c, r(card.right() - 98, card.bottom() - 42, 80, 30), RecordSave, None, tr("ui.modal.save"), true); }
}

pub fn render_history(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let narrow = area.w < 830;
    let body = page_header(p, c, area, "history", tr("v3.ui.f8b27fa9"), tr("v3.ui.7a1cbf02"), if narrow { 82 } else { 38 });
    let y = body.y - 73;
    let view = r(body.x, y - if narrow { 44 } else { 0 }, 182, 38);
    p.panel(view, 10, c.line, if c.dark { c.raised } else { 0xedeef0 });
    let hv_pos = s.anim.tween(crate::anim::anim_key("seg_hist_view"), if s.history_view == "topics" { 1.0 } else { 0.0 }, 160.0);
    let hv_items = [("all", "list", tr("v3.ui.01c43cc6")), ("topics", "hash", tr("v3.ui.86417d35"))];
    for (i, (id, _, _)) in hv_items.into_iter().enumerate() {
        let tab = r(view.x + 4 + i as i32 * 88, view.y + 4, 86, 30);
        let active = id == s.history_view;
        let hot = ui::link(s, tab, HistoryView(id));
        let ht = s.anim.tween_hover(crate::anim::anim_key_str("hist_vh", id), hot && !active, 120.0);
        if ht > 0.01 {
            p.layer(tab, 7, c.hover, (ht * 255.0).round() as u8);
        }
    }
    let hv_pill = r(view.x + 4 + (88.0 * hv_pos).round() as i32, view.y + 4, 86, 30);
    p.round(hv_pill, 7, c.active);
    for (i, (_, icon, label)) in hv_items.into_iter().enumerate() {
        let tab = r(view.x + 4 + i as i32 * 88, view.y + 4, 86, 30);
        p.icon(icon, r(tab.x + 9, tab.y + 9, 12, 12), c.sub);
        p.text(r(tab.x + 25, tab.y, 60, tab.h), label, 12, MEDIUM, c.ink, CENTER);
    }
    let sx = if narrow { body.x } else { view.right() + 12 };
    let sw = if narrow { body.w - 122 } else { (body.right() - sx - 314).min(368) };
    let sb = r(sx, y, sw.max(90), 38);
    search_bar(p, s, c, sb, InlineTarget::HistorySearch, s.history_query.clone(), tr("v3.ui.593528b7"));
    for (i, (field, title)) in [("title", tr("v3.ui.748d7dc7")), ("content", tr("ui.modal.content"))].into_iter().enumerate() {
        let b = r(sb.right() + 10 + i as i32 * 54, y + 5, 52, 28);
        ui::pill_btn(p, s, c, b, HistoryField(field), None, title, s.history_ext.field == field);
    }
    let mode_y = if body.w < 379 { area.y + 22 } else { view.y + 4 };
    for (i, (mode, title)) in [("chat", "Chat"), ("code", "Code"), ("babe", "Babe")].into_iter().enumerate() {
        ui::pill_btn(p, s, c, r(body.right() - 185 + i as i32 * 63, mode_y, 59, 30), HistoryMode(mode), None, title, s.history_mode == mode);
    }
    let paged = s.history_ext.has_more || s.history_ext.page > 0;
    let body_r = r(body.x, body.y, body.w, (body.h - if paged { 36 } else { 0 }).max(40));
    let footer_r = r(body_r.x, body_r.bottom() + 6, body_r.w, 30);

    // Optional left topic rail for Topics view
    let main_r = if s.history_view == "topics" && body_r.w > 460 {
        let tw = 168;
        let rail = r(body_r.x, body_r.y, tw, body_r.h);
        p.panel(rail, 8, c.line_light, c.surface);
        let tf = r(rail.x + 8, rail.y + 8, rail.w - 16, 26);
        let tf_focused = s.inline_target == Some(InlineTarget::HistoryTopicFilter);
        p.panel(tf, 6, if tf_focused { c.accent } else { c.line }, c.bg);
        ui::link(s, tf, InlineFocus(InlineTarget::HistoryTopicFilter, s.history_ext.topic_filter.clone()));
        if tf_focused { s.set_inline(tf.pad(5), c.bg); }
        else { p.text(tf.pad(6), if s.history_ext.topic_filter.is_empty() { tr("v3.ui.e70beefa") } else { &s.history_ext.topic_filter }, 10, NORMAL, c.muted, LEFT); }
        let counts = s.history_ext.topic_counts.clone();
        let tfq = s.history_ext.topic_filter.to_lowercase();
        let mut ty = tf.bottom() + 8;
        ui::pill_btn(p, s, c, r(rail.x + 8, ty, rail.w - 16, 24), HistoryTopicPick(String::new()), None, tr("v3.ui.454672c5"), s.history_ext.selected_topic.is_empty());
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

    let hits = s.hits.len();
    p.with_clip(main_r, |p| {
        if rows.is_empty() {
            empty_state(p, c, main_r, "history", tr("ui.frontend.empty"));
            return;
        }
        let row_height = |item: &HistoryRow| if !item.topics.is_empty()
            || matches!(&s.inline_target, Some(InlineTarget::HistoryTopics(id)) if id == &item.id) { 93 } else { 70 };
        let heights: Vec<_> = rows.iter().map(row_height).collect();
        let total = heights.iter().sum::<i32>() + (rows.len() as i32 - 1) * 8;
        s.page_scroll = s.page_scroll.clamp(0, (total - main_r.h).max(0));
        let mut y = main_r.y - s.page_scroll;
        for (h, height) in rows.iter().zip(heights) {
            let cb = r(main_r.x, y, main_r.w, height);
            if cb.bottom() > main_r.y && cb.y < main_r.bottom() {
                let hot = ui::link(s, cb, HistoryOpen(h.id.clone()));
                p.panel(cb, 8, if hot { c.accent } else { c.line }, c.surface);
                let title_target = InlineTarget::HistoryTitle(h.id.clone());
                let title_w = (cb.w - if hot { 260 } else { 130 }).max(20);
                if s.inline_target.as_ref() == Some(&title_target) {
                    s.set_inline(r(cb.x + 17, cb.y + 15, title_w, 20), c.surface);
                } else {
                    p.text(r(cb.x + 17, cb.y + 15, title_w, 22), &h.title, 14, SEMIBOLD, c.ink, LEFT);
                    let status = match h.status.as_str() {
                        "completed" | "done" => Some((tr("panel.quantEvent.qeComplete"), c.green)),
                        "running" => Some((tr("ui.tui.running"), c.accent)),
                        "failed" | "error" => Some((tr("ui.tools.failed"), c.danger)),
                        "queued" => Some((tr("panel.superAgent.queued"), c.muted)),
                        _ => None,
                    };
                    if let Some((text, ink)) = status {
                        let tag = r(cb.x + 26 + p.width_of(&h.title, 14, SEMIBOLD).min(title_w), cb.y + 17, p.width_of(text, 10, MEDIUM) + 20, 17);
                        p.round(tag, 9, mix_color(c.bg, ink, 0.1));
                        p.text(tag, text, 10, MEDIUM, ink, CENTER);
                    }
                }
                let snip = s.history_ext.snippets.get(&h.id).map(String::as_str).unwrap_or("");
                let mut sub_line = if snip.is_empty() {
                    crate::i18n::tf("v3.fmt.babb82d2", &[("p0", &h.updated_at.to_string()), ("p1", &format!("{}", h.count))])
                } else {
                    crate::i18n::tf("v3.fmt.56e74418", &[("p0", &h.updated_at.to_string()), ("p1", &format!("{}", h.count)), ("p2", snip)])
                };
                if h.working_ms > 0 && snip.is_empty() {
                    let secs = h.working_ms / 1000;
                    let time = format!("{:02}:{:02}", secs / 60, secs % 60);
                    sub_line.push_str(&crate::i18n::tf("v3.fmt.902377cf", &[("time", &time.to_string())]));
                }
                p.text(r(cb.x + 17, cb.y + 38, cb.w - if hot { 200 } else { 34 }, 18), &sub_line, 12, NORMAL, c.muted, LEFT);
                let topic_target = InlineTarget::HistoryTopics(h.id.clone());
                let topics = h.topics.iter().map(|topic| format!("#{topic}")).collect::<Vec<_>>().join("  ");
                if s.inline_target.as_ref() == Some(&topic_target) { s.set_inline(r(cb.x + 17, cb.y + 60, cb.w - 200, 18), c.surface); }
                else { p.text(r(cb.x + 17, cb.y + 60, cb.w - 200, 16), &topics, 11, MEDIUM, c.accent, LEFT); }
                if hot {
                if !h.workspace.is_empty() {
                    ui::icon_btn(p, s, c, r(cb.right() - 168, cb.y + 22, 26, 26), HistoryOpenFolder(h.workspace.clone()), "folder-open", 13);
                }
                ui::icon_btn(p, s, c, r(cb.right() - 138, cb.y + 22, 26, 26), HistoryExport(h.id.clone(), "md"), "file-export", 13);
                ui::icon_btn(p, s, c, r(cb.right() - 106, cb.y + 22, 26, 26), InlineFocus(topic_target, h.topics.join(", ")), "hash", 13);
                ui::icon_btn(p, s, c, r(cb.right() - 72, cb.y + 22, 26, 26), InlineFocus(title_target, h.title.clone()), "edit", 13);
                ui::icon_btn(p, s, c, r(cb.right() - 38, cb.y + 22, 26, 26), HistoryDelete(h.id.clone()), "trash", 14);
                }
            }
            y += height + 8;
        }
    });
    let hist_id = crate::anim::anim_key_str_i(
        &format!("{}:{}:{}", s.history_view, s.history_mode, s.history_ext.selected_topic),
        "hp",
        s.history_ext.page as i64,
    );
    ui::fade_veil(p, s, body_r, c.bg, crate::anim::anim_key("hist_tab_fade"), hist_id, 180.0);

    ui::clip_hits(s, hits, main_r);
    if !paged { return; }
    p.text(r(footer_r.x, footer_r.y, 200, 28), &crate::i18n::tf("v3.fmt.6696fc55", &[("p0", &format!("{}", s.history_ext.page + 1)), ("p1", &format!("{}", s.history_ext.total.max(s.history_rows.len())))]), 11, NORMAL, c.muted, LEFT);
    if s.history_ext.page > 0 {
        ui::pill_btn(p, s, c, r(footer_r.right() - 148, footer_r.y + 2, 68, 26), HistoryPage(-1), None, tr("panel.quantRisk.previous"), false);
    }
    if s.history_ext.has_more {
        ui::pill_btn(p, s, c, r(footer_r.right() - 72, footer_r.y + 2, 72, 26), HistoryPage(1), None, tr("panel.quantRisk.next"), false);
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
    p.text(r(area.x, y0 + 182, area.w, 22), tr("ui.about.tagline"), 15, NORMAL, c.sub, CENTER);

    p.round(r(mid - 30, y0 + 218, 60, 2), 1, c.line);
    let a_pre = tr("v3.ui.804fed01");
    let a_name = "B5-Software";
    let a_suf = tr("v3.ui.7c96832e");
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
        crate::i18n::tf("v3.fmt.c694d515", &[("p0", &format!("{}", s.builtins_count))])
    } else {
        tr("v3.ui.c9fc32ae").to_owned()
    };
    let feats: [(&'static str, String); 6] = [
        ("cpu", tr("ui.about.smartAgent").into()),
        ("briefcase-2", builtins),
        ("brain", tr("ui.about.longTermMemory").into()),
        ("database", tr("ui.sidebar.knowledge").into()),
        ("bulb", tr("ui.about.skillSystem").into()),
        ("app-window", tr("ui.about.contextManagement").into()),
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
        ui::pill_btn(p, s, c, r(gx, diagnostic_y, bw, 32), OpenModal(Modal::TaskManager), Some("list-check"), tr("v3.ui.b188278f"), false);
        ui::pill_btn(p, s, c, r(gx + bw + 8, diagnostic_y, bw, 32), OpenModal(Modal::ResourceMonitor), Some("chart-line"), tr("v3.ui.fd49b9cd"), false);
    }
}

pub fn render_drawer(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    if s.drawer != Drawer::Todo && s.anim.todo_t <= 0.01 {
        return;
    }
    p.fill(area, c.bg);
    p.fill(r(area.x, area.y, 1, area.h), c.line);
    p.icon("list-check", r(area.x + 14, area.y + 15, 14, 14), c.sub);
    p.text(r(area.x + 34, area.y + 10, area.w - 70, 26), tr("ui.chat.todoList"), 13, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(area.right() - 34, area.y + 9, 26, 26), ToggleDrawer(Drawer::None), "x", 14);
    p.fill(r(area.x, area.y + 44, area.w, 1), c.line_light);

    let body = r(area.x + 12, area.y + 52, area.w - 24, area.h - 64);
    let done_cnt = s.todos.iter().filter(|t| t.done).count();
    let total_cnt = s.todos.len();
    p.text(r(body.x, body.y, 140, 18), &crate::i18n::tf("v3.fmt.ca297f8a", &[("done_cnt", &format!("{done_cnt}")), ("total_cnt", &format!("{total_cnt}"))]), 11, NORMAL, c.sub, LEFT);
    let clr = r(body.right() - 72, body.y - 2, 72, 22);
    if ui::link(s, clr, TodoClearDone) {
        p.round(clr, 5, c.hover);
    }
    p.text(clr, tr("v3.ui.de4ca162"), 11, NORMAL, c.muted, CENTER);
    let ratio = if total_cnt > 0 { done_cnt as f32 / total_cnt as f32 } else { 0.0 };
    p.progress_bar(r(body.x, body.y + 24, body.w, 4), ratio, c.raised, c.accent);

    // 3 filter tabs: 全部 | 未完成 | 已完成
    let tw = (body.w - 8) / 3;
    for (i, (k, lbl)) in [("all", tr("panel.superAgent.all")), ("pending", tr("v3.ui.b61b08ae")), ("done", tr("panel.quantEvent.qeComplete"))].into_iter().enumerate() {
        let fb = r(body.x + i as i32 * (tw + 4), body.y + 38, tw, 26);
        let active = s.todo_filter == k;
        let hot = ui::link(s, fb, TodoFilter(k));
        let at = s.anim.tween_active(crate::anim::anim_key_str("todo_fa", k), active, 140.0);
        let ht = s.anim.tween_hover(crate::anim::anim_key_str("todo_fh", k), hot && !active, 120.0);
        p.panel(
            fb,
            6,
            mix_color(c.line_light, c.line, at),
            mix_color(mix_color(c.surface, c.hover, ht), c.active, at),
        );
        p.text(fb, lbl, 11, if active { MEDIUM } else { NORMAL }, mix_color(c.sub, c.ink, at), CENTER);
    }

    let rows: Vec<_> = s.todos.iter().enumerate().filter_map(|(idx, t)| {
        (match s.todo_filter {
            "pending" => !t.done,
            "done" => t.done,
            _ => true,
        }).then_some(idx)
    }).collect();
    let list = r(body.x, body.y + 74, body.w, (body.h - 118).max(1));
    s.todo_viewport = list;
    let total = (rows.len() as i32 * 36 - 4).max(0);
    s.todo_max = (total - list.h).max(0);
    s.todo_scroll = s.todo_scroll.clamp(0, s.todo_max);
    let hits = s.hits.len();
    p.with_clip(list, |p| {
        for (i, idx) in rows.into_iter().enumerate().skip((s.todo_scroll / 36) as usize) {
            let yb = list.y + i as i32 * 36 - s.todo_scroll;
            if yb >= list.bottom() { break; }
            let t = s.todos[idx].clone();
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
                s.set_inline(r(row.x + 31, row.y + 7, row.w - 86, 18), c.surface);
            } else {
                p.text(r(row.x + 31, row.y, row.w - 86, 32), &t.text, 12, NORMAL, if t.done { c.muted } else { c.ink }, LEFT);
            }
            ui::icon_btn(p, s, c, r(row.right() - 50, row.y + 4, 22, 24), TodoEditStart(t.id.clone(), t.text.clone()), "edit", 12);
            ui::icon_btn(p, s, c, r(row.right() - 26, row.y + 4, 24, 24), TodoDelete(t.id.clone()), "x", 12);
        }
    });
    ui::clip_hits(s, hits, list);
    if s.todo_max > 0 {
        let thumb = (list.h * list.h / total).max(16).min(list.h);
        let top = list.y + s.todo_scroll * (list.h - thumb) / s.todo_max;
        p.round(r(list.right() + 5, top, 3, thumb), 2, c.line);
    }
    ui::fade_veil(
        p,
        s,
        r(body.x, body.y + 70, body.w, (body.h - 110).max(0)),
        c.side,
        crate::anim::anim_key("todo_tab_fade"),
        crate::anim::anim_key_str("tf", s.todo_filter),
        160.0,
    );

    // Bottom input form
    let inp = r(body.x, body.bottom() - 32, body.w - 38, 32);
    p.panel(inp, 7, c.line, c.bg);
    ui::link(s, inp, InlineFocus(InlineTarget::TodoAdd, String::new()));
    if s.inline_target == Some(InlineTarget::TodoAdd) {
        s.set_inline(r(inp.x + 8, inp.y + 7, inp.w - 16, 18), c.bg);
    } else {
        p.text(r(inp.x + 8, inp.y, inp.w - 16, 32), tr("v3.ui.d519b0d3"), 11, NORMAL, c.muted, LEFT);
    }
    ui::pill_btn(p, s, c, r(inp.right() + 6, body.bottom() - 32, 32, 32), InlineFocus(InlineTarget::TodoAdd, String::new()), Some("plus"), "", true);
}
