// SPDX-License-Identifier: GPL-3.0-or-later
//! Native settings use the shared V2 catalog, independent scrolling regions and real controls.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;
mod reports;

enum TabEntry { Group(&'static str), Tab(&'static str, &'static str, &'static str) }
const SETTINGS_RAIL: &[TabEntry] = &[
    TabEntry::Tab("overview", "home", "v3.settings.tab.overview"),
    TabEntry::Group("v3.settings.grp.assistant"),
    TabEntry::Tab("ai", "robot", "v3.settings.tab.ai"),
    TabEntry::Tab("babe", "heart", "v3.settings.tab.babe"),
    TabEntry::Tab("user", "user", "v3.settings.tab.user"),
    TabEntry::Tab("automatic-memory", "brain", "v3.settings.tab.autoMemory"),
    TabEntry::Group("v3.settings.grp.models"),
    TabEntry::Tab("llm", "cpu", "v3.settings.tab.llm"),
    TabEntry::Tab("decision", "scale", "v3.settings.tab.decision"),
    TabEntry::Tab("context", "arrows-minimize", "v3.settings.tab.context"),
    TabEntry::Tab("artifacts", "archive", "v3.settings.tab.artifacts"),
    TabEntry::Tab("history-management", "history", "v3.settings.tab.historyMgmt"),
    TabEntry::Tab("image", "photo", "v3.settings.tab.image"),
    TabEntry::Group("v3.settings.grp.usage"),
    TabEntry::Tab("usage", "chart-bar", "v3.settings.tab.usage"),
    TabEntry::Tab("budget", "wallet", "v3.settings.tab.budget"),
    TabEntry::Tab("wallet", "key", "v3.settings.tab.wallet"),
    TabEntry::Group("v3.settings.grp.appearance"),
    TabEntry::Tab("theme", "palette", "v3.settings.tab.theme"),
    TabEntry::Tab("animations", "wand", "v3.settings.tab.animations"),
    TabEntry::Tab("fonts", "typography", "v3.settings.tab.fonts"),
    TabEntry::Tab("language", "language", "v3.settings.tab.language"),
    TabEntry::Tab("tui", "terminal", "v3.settings.tab.tui"),
    TabEntry::Group("v3.settings.grp.voice"),
    TabEntry::Tab("voice", "microphone", "v3.settings.tab.voice"),
    TabEntry::Tab("ime", "keyboard", "v3.settings.tab.ime"),
    TabEntry::Group("v3.settings.grp.notifications"),
    TabEntry::Tab("notifications", "bell", "v3.settings.tab.notifications"),
    TabEntry::Group("v3.settings.grp.connections"),
    TabEntry::Tab("mcp", "plug", "MCP"),
    TabEntry::Tab("email", "mail", "v3.settings.tab.email"),
    TabEntry::Tab("fedikitten", "cat", "FediKitten"),
    TabEntry::Tab("cibypim", "message-2", "CIBYP-IM"),
    TabEntry::Tab("webcontrol", "world", "v3.settings.tab.webcontrol"),
    TabEntry::Tab("devices", "cpu", "v3.settings.tab.devices"),
    TabEntry::Tab("playwright", "app-window", "Playwright"),
    TabEntry::Group("v3.settings.grp.automation"),
    TabEntry::Tab("automation", "bolt", "v3.settings.tab.automation"),
    TabEntry::Tab("plugins", "puzzle", "v3.settings.tab.plugins"),
    TabEntry::Tab("terminal", "terminal", "v3.settings.tab.terminal"),
    TabEntry::Tab("sandbox", "shield-half", "v3.settings.tab.sandbox"),
    TabEntry::Tab("runtime", "server", "v3.settings.tab.runtime"),
    TabEntry::Group("v3.settings.grp.security"),
    TabEntry::Tab("security", "shield-half", "v3.settings.tab.security"),
    TabEntry::Tab("network", "network", "v3.settings.tab.network"),
    TabEntry::Tab("network-privacy", "shield", "v3.settings.tab.networkPrivacy"),
    TabEntry::Tab("entropy", "dice", "v3.settings.tab.entropy"),
    TabEntry::Tab("firmware", "cpu", "v3.settings.tab.firmware"),
    TabEntry::Group("v3.settings.grp.maintenance"),
    TabEntry::Tab("resources", "download", "v3.settings.tab.resources"),
    TabEntry::Tab("environment", "stethoscope", "v3.settings.tab.environment"),
    TabEntry::Tab("debug", "bug", "v3.settings.tab.debug"),
    TabEntry::Tab("logs", "file-description", "v3.settings.tab.logs"),
    TabEntry::Tab("app-data", "database", "v3.settings.tab.appData"),
    TabEntry::Tab("updates", "refresh", "v3.settings.tab.updates"),
];

fn category_label(id: &str) -> &str {
    SETTINGS_RAIL.iter().find_map(|entry| match entry { TabEntry::Tab(key, _, label) if *key == id => Some(tr(label)), _ => None }).unwrap_or(id)
}

pub fn category_gated(s: &State, category: &str) -> bool {
    if s.backend_engine != "rust" {
        return false;
    }
    matches!(
        category,
        "decision"
            | "artifacts"
            | "image"
            | "wallet"
            | "voice"
            | "notifications"
            | "email"
            | "fedikitten"
            | "cibypim"
            | "playwright"
            | "automation"
            | "plugins"
            | "network-privacy"
            | "entropy"
            | "firmware"
            | "environment"
    )
}

pub fn has_section(category: &str) -> bool {
    matches!(
        category,
        "ai" | "babe"
            | "user"
            | "automatic-memory"
            | "llm"
            | "decision"
            | "context"
            | "artifacts"
            | "history-management"
            | "image"
            | "usage"
            | "budget"
            | "wallet"
            | "voice"
            | "mcp"
            | "email"
            | "fedikitten"
            | "cibypim"
            | "webcontrol"
            | "devices"
            | "playwright"
            | "automation"
            | "plugins"
            | "sandbox"
            | "runtime"
            | "network-privacy"
            | "entropy"
            | "firmware"
            | "resources"
            | "environment"
            | "logs"
            | "app-data"
            | "updates"
    )
}

pub fn reveal_category(s: &mut State) {
    let mut y = 0;
    for entry in SETTINGS_RAIL {
        match entry {
            TabEntry::Tab(id, ..) if *id == s.setting_cat => {
                let visible = s.setting_rail_rect.h.max(30);
                if y < s.setting_rail_scroll { s.setting_rail_scroll = y; }
                if y + 30 > s.setting_rail_scroll + visible { s.setting_rail_scroll = y + 30 - visible; }
                break;
            }
            TabEntry::Tab(..) | TabEntry::Group(_) => y += 32,
        }
    }
}

fn render_section(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32, category: &str) -> i32 {
    // Keep a borrowed snapshot for the duration of drawing. Cloning log lines,
    // histories and charts on every animation frame is particularly costly.
    if let Some(rich) = s.rich_sections.get_mut(category).map(std::mem::take) {
        let bottom = match category {
            "usage" if rich.error.is_empty() => reports::usage(p, s, c, a, y, &rich),
            "environment" if rich.error.is_empty() => reports::environment(p, s, c, a, y, &rich),
            "app-data" if rich.error.is_empty() => reports::storage(p, s, c, a, y, &rich),
            _ => ui::rich_section::render_into(p, s, c, a, y, &rich, category),
        };
        if let Some(slot) = s.rich_sections.get_mut(category) { *slot = rich; }
        return bottom;
    }
    let section = s.setting_sections.get(category);
    let loading = section.is_some_and(|section| section.loading);
    let label = match category { "llm" => tr("v3.ui.a756aef0"), "environment" => tr("v3.ui.f427fcbd"), "resources" => tr("v3.ui.bfb8c58b"), "app-data" => tr("v3.ui.89266e3e"), _ => tr("v3.ui.3714477a") };
    p.text(r(a.x + 2, y, (a.w - 122).max(20), 30), label, 13, SEMIBOLD, c.ink, LEFT);
    if !loading { ui::pill_btn(p, s, c, r(a.right() - 100, y, 100, 30), SettingsSectionLoad(category.into()), Some("refresh"), if category == "environment" { tr("v3.ui.8c97ffc4") } else { tr("ui.vmFiles.refresh") }, false); }
    let mut yy = y + 38;
    let section = s.setting_sections.get(category);
    let rows = section.map(|section| section.rows.clone()).unwrap_or_default();
    if loading || rows.is_empty() {
        let message = if loading { tr("v3.ui.fcabadb2") } else if let Some(sec) = section { if sec.error.is_empty() { tr("v3.ui.140f8144") } else { &sec.error } } else { tr("v3.ui.140f8144") };
        p.text(r(a.x + 2, yy, a.w - 4, 26), message, 12, NORMAL, c.muted, LEFT);
        yy += 34;
    }
    for row in rows {
        let b = r(a.x, yy, a.w, 58);
        yy += 64;
        if b.bottom() <= a.y || b.y >= a.bottom() { continue; }
        p.panel(b, 7, c.line_light, c.surface);
        let available = !loading && !row.action.is_empty();
        let tw = b.w - if available { 112 } else { 24 };
        p.text(r(b.x + 12, b.y + 8, tw, 20), &row.label, 12, MEDIUM, c.ink, LEFT);
        p.text(r(b.x + 12, b.y + 30, tw, 18), &row.detail, 11, NORMAL, c.muted, LEFT);
        if available { ui::pill_btn(p, s, c, r(b.right() - 96, b.y + 14, 84, 30), SettingsSectionAction(category.into(), row.action, row.target), None, &row.button, false); }
    }
    yy + 10
}


fn scrollbar(p: &mut Canvas, s: &mut State, c: Colors, a: R, rail: bool, scroll: i32, max: i32) {
    if max <= 0 { return; }
    let track = r(a.right() + 2, a.y, 5, a.h);
    let thumb_h = (a.h * a.h / (a.h + max).max(1)).max(24);
    let y = track.y + (a.h - thumb_h) * scroll / max;
    p.round(track, 2, c.raised);
    p.round(r(track.x, y, track.w, thumb_h), 2, c.line);
    ui::link(s, r(track.x - 2, track.y, track.w + 4, y - track.y), SettingsScroll(rail, -a.h * 3 / 4));
    ui::link(s, r(track.x - 2, y + thumb_h, track.w + 4, track.bottom() - y - thumb_h), SettingsScroll(rail, a.h * 3 / 4));
}

pub fn render(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let pad = if area.w < 600 { 12 } else { 32 };
    let x = area.x + pad;
    let border = if c.dark { c.line } else { 0xd4d5d9 };
    let search_bg = if c.dark { c.raised } else { 0xedeef0 };
    p.icon("settings", r(x, area.y + 25, 18, 18), c.muted);
    let title_width = p.width_of(tr("ui.tui.configTitle"), 19, BOLD) + 2;
    p.text(r(x + 30, area.y + 20, title_width, 30), tr("ui.tui.configTitle"), 19, BOLD, c.ink, LEFT);
    let status = if s.setting_loading { tr("ui.frontend.loading") } else if s.setting_fields.is_empty() { tr("v3.ui.5496f3e8") } else { tr("ui.settingsSearch.saved") };
    p.text(r(x + 40 + title_width, area.y + 28, area.w - 2 * pad - 40 - title_width, 20), status, 12, NORMAL, c.sub, LEFT);
    let assistant_w = (p.width_of(tr("v3.ui.5000b94b"), 14, NORMAL) + 36).clamp(94, 210);
    let sr = r(x, area.y + 63, (area.w - pad * 2 - 48 - assistant_w).clamp(110, 480), 40);
    p.panel(sr, 8, if s.inline_target == Some(InlineTarget::SettingsSearch) { c.accent } else { border }, search_bg);
    p.icon("search", r(sr.x + 12, sr.y + 12, 16, 16), c.muted);
    ui::link(s, sr, SettingsSearch);
    if s.inline_target == Some(InlineTarget::SettingsSearch) {
        s.set_inline(r(sr.x + 36, sr.y + 9, sr.w - 68, 22), search_bg);
    } else {
        let label = if s.setting_query.is_empty() { tr("v3.ui.7ad3c400") } else { &s.setting_query };
        p.text(r(sr.x + 36, sr.y, sr.w - 66, sr.h), label, 14, NORMAL, if s.setting_query.is_empty() { c.muted } else { c.ink }, LEFT);
    }
    if !s.setting_query.is_empty() { ui::icon_btn(p, s, c, r(sr.right() - 30, sr.y + 7, 26, 26), SettingsClearSearch, "x", 13); }
    let assistant = r(sr.right() + 12, sr.y + 2, assistant_w, 36);
    let hot = ui::link(s, assistant, OpenModal(Modal::SettingsAssistant));
    p.panel(assistant, 5, border, if hot { c.hover } else if c.dark { c.raised } else { 0xe3e4e6 });
    p.text(assistant, tr("v3.ui.5000b94b"), 14, NORMAL, c.ink, CENTER);
    ui::icon_btn(p, s, c, r(assistant.right() + 6, sr.y + 6, 28, 28), SettingsRefresh, "refresh", 15);

    // Visually prominent alert banner for errors, busy hot-switch prompts, or engine notices.
    let mut top_offset = 0;
    if !s.note.is_empty() || s.setting_switch_busy.is_some() {
        let busy_target = s.setting_switch_busy.as_ref().map(|(t, _)| t.clone());
        let tone = if busy_target.is_some() {
            c.warn
        } else if s.note_is_error {
            c.danger
        } else {
            c.accent
        };
        let bw = area.w - pad * 2;
        let force_lbl = tr("backend.engine.forceHotSwitch");
        let force_w = if busy_target.is_some() { (p.width_of(force_lbl, 12, SEMIBOLD) + 28).clamp(112, 220) } else { 0 };
        let text_w = (bw - 72 - force_w).max(80);
        let text_h = wrap_height(p, &s.note, text_w, 12).max(20);
        let bh = (text_h + 18).max(40);
        let br = r(x, area.y + 113, bw, bh);
        let bg_fill = mix_color(tone, c.surface, if c.dark { 0.84 } else { 0.90 });
        let border_col = mix_color(tone, c.line, 0.35);
        p.panel(br, 8, border_col, bg_fill);
        p.round(r(br.x + 1, br.y + 4, 3, br.h - 8), 2, tone);
        p.icon(if busy_target.is_some() || s.note_is_error { "alert-triangle" } else { "info-circle" }, r(br.x + 14, br.y + (br.h - 16) / 2, 16, 16), tone);
        p.text(r(br.x + 38, br.y + (br.h - text_h) / 2, text_w, text_h), &s.note, 12, MEDIUM, c.ink, WRAP);
        if let Some(target_eng) = busy_target {
            let fb = r(br.right() - 34 - force_w, br.y + (br.h - 28) / 2, force_w, 28);
            let fhot = ui::link(s, fb, ForceHotSwitch(target_eng));
            p.round(fb, 6, if fhot { mix_color(tone, 0x000000, 0.14) } else { tone });
            p.text(fb, force_lbl, 12, SEMIBOLD, 0xffffff, CENTER);
        }
        ui::icon_btn(p, s, c, r(br.right() - 28, br.y + (br.h - 24) / 2, 24, 24), DismissSettingNote, "x", 12);
        top_offset = bh + 12;
    }

    p.fill(r(x, area.y + 117 + top_offset, area.w - pad * 2, 1), c.line_light);

    let rail_w = (area.w / 3).clamp(120, if crate::i18n::translated() { 250 } else { 196 });
    let rail = r(x, area.y + 138 + top_offset, rail_w - 8, (area.h - 162 - top_offset).max(40));
    let gap = if area.w < 700 { 14 } else { 35 };
    let content = r(x + rail_w + gap, rail.y, (area.right() - pad - x - rail_w - gap - 14).max(80), rail.h);
    s.setting_rail_rect = rail;
    s.setting_content_rect = content;
    let rail_height = SETTINGS_RAIL.len() as i32 * 32;
    s.setting_rail_max = (rail_height - rail.h).max(0);
    s.setting_rail_scroll = s.setting_rail_scroll.clamp(0, s.setting_rail_max);
    let start = s.hits.len();
    p.with_clip(rail, |p| {
        let mut y = rail.y - s.setting_rail_scroll;
        let mut active_rail_y: Option<i32> = None;
        for item in SETTINGS_RAIL {
            match item {
                TabEntry::Group(label) => {
                    if y + 32 > rail.y && y < rail.bottom() { p.text(r(rail.x + 10, y + 11, rail.w - 16, 18), tr(label), 11, SEMIBOLD, c.muted, LEFT); }
                    y += 32;
                }
                TabEntry::Tab(id, icon, label) => {
                    let active = s.setting_cat == *id && s.setting_query.is_empty();
                    let gated = category_gated(s, id);
                    if active {
                        active_rail_y = Some(y + 5);
                    }
                    if y + 29 > rail.y && y < rail.bottom() {
                        let b = r(rail.x, y, rail.w, 30);
                        let hot = ui::link(s, b, SettingCategory((*id).into()));
                        let ht = s.anim.tween_hover(crate::anim::anim_key_str("set_rail_h", id), hot && !active, 120.0);
                        let at = s.anim.tween_active(crate::anim::anim_key_str("set_rail_a", id), active, 140.0);
                        if at > 0.01 {
                            p.layer(b, 6, c.active, (at * 255.0).round() as u8);
                        } else if ht > 0.01 {
                            p.layer(b, 6, c.hover, (ht * 255.0).round() as u8);
                        }
                        let base_ink = if gated { c.muted } else { c.sub };
                        let ink = mix_color(base_ink, c.ink, at.max(ht * 0.55));
                        p.icon(icon, r(b.x + 11, b.y + 8, 14, 14), ink);
                        let right_pad = if gated { 24 } else { 4 };
                        p.text(r(b.x + 34, b.y, (b.w - 34 - right_pad).max(12), b.h), tr(label), 12, if active { SEMIBOLD } else { NORMAL }, ink, LEFT);
                        if gated {
                            p.icon("lock", r(b.right() - 18, b.y + 9, 12, 12), c.muted);
                        }
                    }
                    y += 32;
                }
            }
        }
        let bar_vis = s.anim.tween(crate::anim::anim_key("settings_rail_vis"), if active_rail_y.is_some() { 1.0 } else { 0.0 }, 140.0);
        let bar_content_y = if let Some(ay) = active_rail_y {
            s.anim.tween_px(crate::anim::anim_key("settings_rail_y"), (ay + s.setting_rail_scroll) as f32, 160.0)
        } else {
            s.anim.peek_tween(crate::anim::anim_key("settings_rail_y"), (rail.y + 5 + s.setting_rail_scroll) as f32)
        };
        if bar_vis > 0.01 {
            let draw_y = bar_content_y.round() as i32 - s.setting_rail_scroll;
            p.layer(r(rail.x, draw_y, 2, 18), 1, c.accent, (bar_vis * 255.0).round() as u8);
        }
    });
    ui::clip_hits(s, start, rail);
    scrollbar(p, s, c, rail, true, s.setting_rail_scroll, s.setting_rail_max);
    p.fill(r(x + rail_w, rail.y, 1, rail.h), c.line_light);

    let start = s.hits.len();
    let y0 = content.y - s.setting_content_scroll;
    let mut y = y0;
    p.with_clip(content, |p| {
        let category = s.setting_cat.clone();
        let query = s.setting_query.trim().to_lowercase();
        if query.is_empty() && category_gated(s, &category) {
            ui::render_gated_feature(p, s, c, content, category_label(&category));
            return;
        }
        if query.is_empty() {
            if category == "overview" {
                y += 6;
            } else if let Some(tab) = s.setting_categories.iter().find(|t| t.id == category && !t.help.is_empty()) {
                let height = wrap_height(p, &tab.help, content.w - 6, 13).max(20);
                p.text(r(content.x + 3, y + 8, content.w - 6, height), &tab.help, 13, NORMAL, c.sub, WRAP);
                y += height + 28;
            } else {
                p.text(r(content.x, y, content.w, 26), category_label(&category), 15, SEMIBOLD, c.ink, LEFT);
                y += 36;
            }
            match category.as_str() {
                "overview" => { y = render_overview(p, s, c, content, y); }
                "debug" => { y = ui::diagnostics::render_settings(p, s, c, r(content.x, y, content.w, content.h)); }
                "theme" => { y = render_theme_presets(p, s, c, content, y); }
                "webcontrol" => {
                    let b = r(content.x, y, content.w, 82);
                    p.panel(b, 8, c.line_light, c.surface);
                    p.text(r(b.x + 14, b.y + 9, b.w - 28, 20), tr("v3.ui.c3662b99"), 13, SEMIBOLD, c.ink, LEFT);
                    ui::pill_btn(p, s, c, r(b.x + 14, b.y + 36, (b.w - 28).min(180), 32), ToggleRemoteDialog, Some("world"), if s.remote_url.is_empty() { tr("v3.ui.4463b4d7") } else { tr("v3.ui.439b1ca9") }, false);
                    y += 94;
                }
                _ => {}
            }
            if (has_section(&category) && !matches!(category.as_str(), "context" | "budget" | "ai" | "user" | "babe"))
                || (category == "network" && s.rich_sections.contains_key("network"))
            {
                y = render_section(p, s, c, content, y, &category);
            }
            if category == "history-management" || category == "automatic-memory" || category == "automation" {
                let (label, page) = match category.as_str() { "automatic-memory" => (tr("v3.ui.4a8c4e47"), Page::Memory), "automation" => (tr("v3.ui.ed0af0e5"), Page::Automation), _ => (tr("v3.ui.01d929fb"), Page::History) };
                ui::pill_btn(p, s, c, r(content.x, y, content.w.min(180), 32), Nav(page), None, label, false);
                y += 44;
            }
        } else {
            p.text(r(content.x, y, content.w, 26), tr("v3.ui.2f17ec14"), 15, SEMIBOLD, c.ink, LEFT);
            y += 36;
            for item in SETTINGS_RAIL {
                if let TabEntry::Tab(id, _, label) = item && (id.contains(&query)
                    || tr(label).to_lowercase().contains(&query)
                    || s.setting_categories.iter().any(|t| t.id == *id &&
                        (t.help.to_lowercase().contains(&query) || t.keywords.to_lowercase().contains(&query)))) {
                    if y + 36 > content.y && y < content.bottom() { ui::pill_btn(p, s, c, r(content.x, y, content.w, 34), SettingCategory((*id).into()), None, tr(label), false); }
                    y += 42;
                }
            }
        }
        let mut fields = std::mem::take(&mut s.setting_fields);
        let security = category == "security" && query.is_empty();
        if security {
            y = render_security(p, s, c, content, y, &fields);
        }
        if category == "budget" && query.is_empty() {
            let rings = s.rich_sections.get("budget").and_then(|section| section.chart.as_ref());
            for field in fields.iter_mut().filter(|f| f.category == "budget") {
                let index = match field.path.as_str() {
                    "budget.dailyTokenLimit" => 1,
                    "imageGen.dailyMaxImages" => 2,
                    "decision.dailyMaxCalls" => 3,
                    _ => continue,
                };
                let used = rings.and_then(|r| r.rings.get(index)).map_or("—", |ring| ring.sub.as_str());
                field.help = if index == 3 {
                    crate::i18n::tf("v3.fmt.c5023c80", &[("used", used)])
                } else {
                    crate::i18n::tf("v3.fmt.20e90371", &[("used", used)])
                };
            }
        }
        let matching: Vec<_> = fields.iter().filter(|f| {
            if f.category == "terminal" && (f.path.starts_with("terminal.vm.") || matches!(f.path.as_str(), "terminal.shell" | "terminal.args" | "terminal.customShellPath"))
                && f.path.starts_with("terminal.vm.") != s.terminal_vm.unwrap_or(false) { return false; }
            if query.is_empty() {
                f.category == category && category != "theme" && field_visible(f, &fields)
                    && !(security && (f.path.starts_with("approval.") || f.path.starts_with("privacyProtection.")))
            } else {
                [f.label.as_str(), f.path.as_str(), f.help.as_str(), f.section.as_str(), category_label(&f.category)].iter().any(|v| v.to_lowercase().contains(&query))
                    || f.options.iter().any(|o| o.label.to_lowercase().contains(&query))
            }
        }).collect();
        if !query.is_empty() {
            for (name, modal) in [(tr("v3.ui.b188278f"), Modal::TaskManager), (tr("v3.ui.fd49b9cd"), Modal::ResourceMonitor)] {
                if name.contains(&query) || tr("v3.ui.7ca2041e").contains(&query) {
                    ui::pill_btn(p, s, c, r(content.x, y, content.w, 34), OpenModal(modal), None, name, false);
                    y += 42;
                }
            }
        }
        if matching.is_empty() && ((!query.is_empty() && y == y0 + 36) || (query.is_empty() && fields.is_empty())) {
            let text = if s.setting_loading { tr("v3.ui.a2ce0c45") } else if !query.is_empty() { tr("v3.ui.69a20ef1") } else { tr("v3.ui.9477d784") };
            p.text(r(content.x, y, content.w, 32), text, 12, NORMAL, c.muted, LEFT);
            y += 38;
        }
        for group in matching.chunk_by(|a, b| a.section == b.section && a.category == b.category) {
            let first = group[0];
            if query.is_empty() && category == "network" {
                if first.path.starts_with("webResearch.providers.") { continue; }
                if first.path == "webResearch.engine" {
                    y = render_search_providers(p, s, c, content, y, first, &matching);
                    continue;
                }
            }
            let title = if first.section.is_empty() { category_label(&first.category) } else { &first.section };
            let heading = if query.is_empty() || title == category_label(&first.category) { title.to_owned() }
                else { format!("{}  ·  {title}", category_label(&first.category)) };
            let width = (content.w - 42).max(36);
            let icon = SETTINGS_RAIL.iter().find_map(|entry| match entry {
                TabEntry::Tab(id, icon, _) if *id == first.category => Some(*icon), _ => None,
            }).unwrap_or("settings");
            let language = first.category == "language" && query.is_empty();
            let relationship = first.path == "babe.relationship.enabled" && query.is_empty();
            let terminal = matches!(first.path.as_str(), "terminal.shell" | "terminal.vm.shell") && query.is_empty();
            let notification_test = first.path == "notifications.approval" && query.is_empty();
            let tools_h = if terminal { 78 + 51 } else if notification_test { 49 } else { 0 };
            let avatar_after = |path: &str| query.is_empty() && matches!(path, "aiPersona.name" | "userProfile.name" | "babe.userNickname");
            let avatar_h = if group.iter().any(|f| avatar_after(&f.path)) { ui::avatars::height(s, width) } else { 0 };
            let relationship_h = if relationship { ui::avatars::relationship(p, s, c, r(0, 0, width, 0), false) } else { 0 };
            let allocation = query.is_empty() && first.path == "llm.maxContextLength";
            let daily_limits = query.is_empty() && first.path == "budget.dailyTokenLimit";
            let intro = match first.category.as_str() {
                _ if !query.is_empty() => "",
                "fonts" => tr("v3.ui.3d73a1ba"),
                "language" => tr("v3.ui.f86c40be"),
                _ => &first.intro,
            };
            let intro_gap = if allocation || language || first.category == "fonts" { 12 } else { first.intro_spacing };
            let intro_h = if intro.is_empty() { 0 } else { wrap_height(p, intro, width, 12).max(19) + intro_gap };
            let limits = s.rich_sections.get("context").filter(|_| allocation);
            let columns = if width >= 620 { 4 } else if width >= 290 { 2 } else { 1 };
            let grid_h = if allocation { (4 / columns) * 90 } else { 0 };
            let note = if let Some(section) = limits {
                if !section.error.is_empty() {
                    section.error.clone()
                } else {
                    let mode = match s.mode.as_str() { "code" => "Code", "babe" => "Babe", _ => "Chat" };
                    let source = &section.status;
                    let extra = section.kpis.get(1).map_or("", |kpi| tr(&kpi.sub));
                    crate::i18n::tf("v3.fmt.b692490c", &[("mode", mode), ("source", &source.to_string()), ("extra", extra)])
                }
            } else { String::new() };
            let note_h = if note.is_empty() { 0 } else { wrap_height(p, &note, width, 12).max(19) + 18 };
            let footer = if daily_limits { tr("v3.ui.5350ea51") } else { "" };
            let footer_h = if footer.is_empty() { 0 } else { wrap_height(p, footer, width, 12) + 14 };
            let sizes: Vec<_> = group.iter().map(|f| field_size(p, width, f)).collect();
            let height = 63 + intro_h + grid_h + note_h + footer_h + tools_h + avatar_h + relationship_h + sizes.iter().map(|(h, _)| *h).sum::<i32>() + if language { 50 } else { 0 };
            if y + height > content.y && y < content.bottom() {
                let card = r(content.x, y, content.w, height);
                p.panel(card, 9, c.line, c.surface);
                let x = card.x + 21;
                let inset = if first.path == "agent.iterationLimit" { 0 } else { 24 };
                let icon = match first.path.as_str() {
                    "sessions.maxConcurrent" => "stack-2",
                    "notifications.approval" => "list-check",
                    "terminal.shell" | "terminal.vm.shell" => "settings",
                    "aiPersona.name" => "user",
                    _ => icon,
                };
                if inset > 0 { p.icon(icon, r(x + 1, y + 22, 16, 16), c.sub); }
                p.text(r(x + inset, y + 20, width - inset, 21), &heading, 14, SEMIBOLD, c.ink, LEFT);
                if intro_h > 0 {
                    p.text(r(x, y + 56, width, intro_h), intro, 12, NORMAL, if language { c.sub } else { c.muted }, WRAP);
                }
                let mut top = y + 56 + intro_h;
                if terminal {
                    p.text(r(x, top, width, 17), tr("v3.ui.34044384"), 13, MEDIUM, c.sub, LEFT);
                    select_box(p, s, c, r(x, top + 23, width, 41), TerminalSettingsTarget,
                        if s.terminal_vm.unwrap_or(false) { tr("ui.frontend.vm") } else { tr("ui.vmFiles.host") });
                    top += 78;
                }
                if allocation {
                    let cell_w = (width + 10) / columns;
                    if let Some(section) = s.rich_sections.get("context") {
                        for (i, kpi) in section.kpis.iter().take(4).enumerate() {
                            let i = i as i32;
                            let cell = r(x + i % columns * cell_w, top + i / columns * 90, cell_w - 10, 80);
                            p.panel(cell, 10, c.line, c.surface);
                            p.text(r(cell.x + 14, cell.y + 13, cell.w - 28, 20), &kpi.label, 12, NORMAL, c.sub, LEFT);
                            p.text(r(cell.x + 14, cell.y + 38, cell.w - 28, 28), tr(&kpi.value), 19, SEMIBOLD, c.ink, LEFT);
                        }
                    } else {
                        p.text(r(x, top, width, 32), tr("v3.ui.fcabadb2"), 12, NORMAL, c.muted, LEFT);
                    }
                    top += grid_h;
                    p.text(r(x, top, width, note_h), &note, 12, NORMAL, c.muted, WRAP);
                    top += note_h;
                }
                for (field, (h, help_h)) in group.iter().zip(sizes) {
                    if top + h > content.y && top < content.bottom() {
                        render_field(p, s, c, r(x, top, width, h), field, help_h);
                    }
                    top += h;
                    if avatar_after(&field.path) {
                        if top + avatar_h > content.y && top < content.bottom() {
                            ui::avatars::controls(p, s, c, r(x, top, width, avatar_h));
                        }
                        top += avatar_h;
                    }
                }
                if terminal {
                    let label = tr("v3.ui.178731cb");
                    let bw = (p.width_of(label, 14, NORMAL) + 36).min(width / 2);
                    secondary(p, s, c, r(x, top, bw, 37), TerminalShellCheck, None, label);
                    p.text(r(x + bw + 14, top, width - bw - 14, 37), &s.shell_status, 12, NORMAL, c.sub, WRAP);
                }
                if notification_test {
                    let label = tr("v3.ui.d171944c");
                    let bw = (p.width_of(label, 14, MEDIUM) + 58).min(width);
                    let button = r(x, top, bw, 35);
                    let hot = ui::link(s, button, NotificationTest);
                    p.round(button, 5, if hot { c.accent } else { c.primary });
                    p.icon("test-pipe", r(x + 18, top + 10, 15, 15), c.primary_fg);
                    p.text(r(x + 39, top, bw - 44, 35), label, 14, MEDIUM, c.primary_fg, LEFT);
                }
                if relationship { ui::avatars::relationship(p, s, c, r(x, top, width, relationship_h), true); }
                if footer_h > 0 {
                    p.text(r(x, top, width, footer_h), footer, 12, NORMAL, c.muted, WRAP);
                }
                if language {
                    let save = r(x, top, (p.width_of(tr("v3.ui.bb79ec7c"), 14, MEDIUM) + 58).min(width), 36);
                    let hot = ui::link(s, save, SettingOption(first.path.clone(), first.value.clone()));
                    p.round(save, 5, if hot { c.accent } else { c.primary });
                    p.icon("device-floppy", r(save.x + 18, save.y + 11, 14, 14), c.primary_fg);
                    p.text(r(save.x + 38, save.y, save.w - 42, save.h), tr("v3.ui.bb79ec7c"), 14, MEDIUM, c.primary_fg, LEFT);
                }
            }
            y += height + 20;
            if daily_limits {
                ui::pill_btn(p, s, c, r(content.right() - 76, y, 76, 27), SettingsSectionLoad("budget".into()), Some("refresh"), tr("ui.vmFiles.refresh"), false);
                y += 47;
            }
        }
        if category == "budget" && query.is_empty() {
            y = render_section(p, s, c, content, y, &category);
        }
        if category == "security" && query.is_empty() {
            ui::pill_btn(p, s, c, r(content.x, y, 176, 32), OpenModal(Modal::CloseToTray), Some("minimize"), tr("v3.ui.4176faa0"), false);
            y += 44;
        }
        if category == "fonts" && query.is_empty() && p.missing_cjk {
            ui::pill_btn(p, s, c, r(content.x, y, content.w, 32), SettingCategory("resources".into()), Some("download"), tr("v3.ui.b551d92d"), false);
            y += 42;
        }
        s.setting_fields = fields;
    });
    let cat_id = if s.setting_query.trim().is_empty() {
        crate::anim::anim_key_str("set_cat", &s.setting_cat)
    } else {
        crate::anim::anim_key("set_cat_search")
    };
    ui::fade_veil(p, s, content, c.bg, crate::anim::anim_key("settings_cat_fade"), cat_id, 240.0);
    ui::clip_hits(s, start, content);
    if matches!(s.inline_target, Some(InlineTarget::Setting(..) | InlineTarget::BabeMemoryEdit(_))) && (s.inline_rect.y < content.y || s.inline_rect.bottom() > content.bottom()) { s.inline_rect = R::default(); }
    s.setting_content_max = (y - y0 - content.h + 4).max(0);
    s.setting_content_scroll = s.setting_content_scroll.clamp(0, s.setting_content_max);
    scrollbar(p, s, c, content, false, s.setting_content_scroll, s.setting_content_max);
}

pub fn render_assistant(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let mw = (w - 44).clamp(300, 670);
    let mh = (h - 76).clamp(280, 650);
    let card = r((w - mw) / 2, (h - mh) / 2 + lift, mw, mh);
    p.shadow_modal(card, 12, c.dark);
    p.panel(card, 12, c.line, c.bg);
    ui::link(s, card, Noop);
    p.text(r(card.x + 18, card.y + 10, card.w - 62, 32), tr("v3.ui.5000b94b"), 16, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 38, card.y + 12, 26, 26), CloseModal, "x", 15);
    let list = r(card.x + 18, card.y + 50, card.w - 36, card.h - 148);
    let rows = &s.settings_assistant_rows;
    let heights: Vec<i32> = rows.iter().map(|item| 28 + measure_markdown(p, &item.text, list.w - 20)).collect();
    let total: i32 = heights.iter().sum();
    s.modal_scroll = s.modal_scroll.clamp(0, (total - list.h).max(0));
    let mut y = list.y - (total - list.h).max(0) + s.modal_scroll;
    p.with_clip(list, |p| {
        if rows.is_empty() { p.text(r(list.x, list.y + 8, list.w, 28), tr("v3.ui.ae3c66db"), 12, NORMAL, c.muted, LEFT); }
        for (item, height) in rows.iter().zip(heights) {
            if y + height > list.y && y < list.bottom() {
                p.text(r(list.x + 8, y, list.w - 16, 22), if item.role == "user" { tr("game.common.you") } else if item.role == "tool" { tr("v3.ui.adb0ac6a") } else { tr("v3.ui.5000b94b") }, 11, SEMIBOLD, c.muted, LEFT);
                draw_markdown(p, list.x + 8, y + 23, list.w - 16, &item.text, c);
            }
            y += height;
        }
    });
    let input = r(card.x + 18, card.bottom() - 54, card.w - 118, 36);
    let target = s.settings_assistant_target.clone();
    if !target.is_empty() && SETTINGS_RAIL.iter().any(|entry| matches!(entry, TabEntry::Tab(id, ..) if *id == target)) {
        ui::pill_btn(p, s, c, r(card.x + 18, input.y - 36, 168, 28), SettingCategory(target.clone()), None, &crate::i18n::tf("v3.fmt.56e459f6", &[("p0", category_label(&target))]), false);
    } else {
        let status = if s.settings_assistant_busy { tr("v3.ui.1f4b75fe") } else { &s.note };
        p.text(r(card.x + 18, input.y - 34, card.w - 36, 24), status, 11, NORMAL, c.muted, LEFT);
    }
    p.panel(input, 7, c.line, c.surface);
    if s.settings_assistant_busy {
        p.text(input.pad(6), tr("v3.ui.2e2211db"), 12, NORMAL, c.muted, LEFT);
        ui::pill_btn(p, s, c, r(input.right() + 10, input.y, 72, 36), SettingsAssistantStop, None, tr("ui.chat.stop"), false);
    } else {
        s.set_inline(input.pad(7), c.surface);
        ui::pill_btn(p, s, c, r(input.right() + 10, input.y, 72, 36), SettingsAssistantSend, None, tr("ui.chat.send"), true);
    }
}

fn field_visible(f: &SettingField, fields: &[SettingField]) -> bool {
    let is = |key: &str, value: &str| fields.iter().any(|item| item.path == key && item.value == value);
    match f.path.as_str() {
        "contextCompaction.summarizeMaxTokens" => is("contextCompaction.limitSummaryTokens", "true"),
        "proxy.http" | "proxy.https" | "proxy.bypass" => is("proxy.mode", "manual"),
        "terminal.customShellPath" => is("terminal.shell", "custom"),
        "terminal.vm.customShellPath" => is("terminal.vm.shell", "custom"),
        "playwright.path" => is("playwright.mode", "custom"),
        "imageGen.bodyTemplate" => is("imageGen.provider", "custom"),
        "voice.ttsChunkChars" => is("voice.ttsAutoChunk", "true"),
        "entropy.trngNetworkHost" | "entropy.trngNetworkPort" => is("entropy.trngMode", "network"),
        "entropy.trngSerialPort" | "entropy.trngSerialBaud" => is("entropy.trngMode", "serial"),
        path if path.starts_with("budget.peakHours.") && path != "budget.peakHours.enabled" => is("budget.peakHours.enabled", "true"),
        _ => true,
    }
}

fn wrap_height(p: &mut Canvas, text: &str, width: i32, size: i32) -> i32 {
    p.text(r(0, 0, width, 4096), text, size, NORMAL, 0, WRAP | windows_sys::Win32::Graphics::Gdi::DT_CALCRECT)
}

fn security_toggle(p: &mut Canvas, s: &mut State, c: Colors, b: R, f: &SettingField, leading: bool) {
    let on = f.value == "true";
    let button = r(if leading { b.x } else { b.right() - 44 }, b.y + (b.h - 24) / 2, 44, 24);
    let hot = ui::link(s, if leading { b } else { button }, SettingToggle(f.path.clone(), !on));
    let text = r(if leading { b.x + 52 } else { b.x }, b.y, b.w - 54, b.h);
    p.text(text, &f.label, 13, MEDIUM, if hot { c.ink } else { c.sub }, LEFT);
    ui::toggle_switch(p, s, c, button, crate::anim::anim_key_str("set_sw", &f.path), on);
}

fn render_security(p: &mut Canvas, s: &mut State, c: Colors, a: R, mut y: i32, fields: &[SettingField]) -> i32 {
    let x = a.x + 21;
    let width = a.w - 42;
    let field = |path: &str| fields.iter().find(|f| f.path == path);
    if let (Some(default), Some(reviewer)) = (field("approval.defaultPolicy"), field("approval.reviewer")) {
        let choices_w = width.min(640);
        let choices_h = ui::approval::settings_height(p, choices_w);
        let hint_h = wrap_height(p, &default.help, width, 12).max(18);
        let review_h = wrap_height(p, &reviewer.help, width, 12).max(18);
        let disabled = reviewer.value == "system-one" && !field("decision.enabled").is_some_and(|f| f.value == "true");
        let warn_h = if disabled { wrap_height(p, tr("ui.approval.disabled"), width, 12).max(18) + 4 } else { 0 };
        let height = 80 + choices_h + 5 + hint_h + 19 + 69 + review_h + warn_h + 20;
        p.panel(r(a.x, y, a.w, height), 9, c.line, c.surface);
        p.icon("shield-half", r(x, y + 22, 16, 16), c.sub);
        p.text(r(x + 24, y + 20, width - 24, 21), tr("ui.approval.title"), 14, SEMIBOLD, c.ink, LEFT);
        p.text(r(x, y + 55, width, 20), &default.label, 13, MEDIUM, c.sub, LEFT);
        let choices = r(x, y + 80, choices_w, choices_h);
        ui::approval::settings(p, s, c, choices, &default.value);
        let hint = r(x, choices.bottom() + 5, width, hint_h);
        p.text(hint, &default.help, 12, NORMAL, c.muted, WRAP);
        let top = hint.bottom() + 19;
        p.text(r(x, top, width, 20), &reviewer.label, 13, MEDIUM, c.sub, LEFT);
        select(p, s, c, r(x, top + 23, width, 41), reviewer);
        p.text(r(x, top + 69, width, review_h), &reviewer.help, 12, NORMAL, c.muted, WRAP);
        if disabled {
            p.text(r(x, top + 73 + review_h, width, warn_h), tr("ui.approval.disabled"), 12, NORMAL, c.danger, WRAP);
        }
        y += height + 20;
    }
    let Some(enabled) = field("privacyProtection.enabled") else { return y; };
    let triggers: Vec<_> = fields.iter().filter(|f| f.path.starts_with("privacyProtection.filter")).collect();
    let categories: Vec<_> = fields.iter().filter(|f| f.path.starts_with("privacyProtection.categories.")).collect();
    let cols = ((width + 16) / if crate::i18n::translated() { 238 } else { 195 }).clamp(1, 4);
    let rows = (categories.len() as i32 + cols - 1) / cols;
    let hint_h = wrap_height(p, &enabled.help, width, 12).max(19);
    let step = if width < 560 { 56 } else { 40 };
    let height = 166 + hint_h + step * triggers.len() as i32 + rows * 54;
    p.panel(r(a.x, y, a.w, height), 9, c.line, c.surface);
    p.icon("user", r(x, y + 22, 16, 16), c.sub);
    p.text(r(x + 24, y + 20, width - 24, 21), &enabled.section, 14, SEMIBOLD, c.ink, LEFT);
    security_toggle(p, s, c, r(x, y + 56, width, 24), enabled, false);
    p.text(r(x, y + 88, width, hint_h), &enabled.help, 12, NORMAL, c.muted, WRAP);
    let mut top = y + 102 + hint_h;
    p.text(r(x, top, width, 18), tr("v3.ui.1eae2fb3"), 13, MEDIUM, c.sub, LEFT);
    top += 20;
    for f in triggers {
        let label_w = if step == 40 { (width / 3).max(214) } else { width };
        security_toggle(p, s, c, r(x, top, label_w, 24), f, true);
        let hint = if step == 40 { r(x + label_w + 4, top, width - label_w - 4, 24) }
            else { r(x, top + 25, width, 22) };
        p.text(hint, &f.help, 12, NORMAL, c.muted, RIGHT);
        top += step;
    }
    p.text(r(x, top, width, 18), tr("v3.ui.1fecb334"), 13, MEDIUM, c.sub, LEFT);
    top += 23;
    let cell = (width + 16) / cols;
    for (i, f) in categories.into_iter().enumerate() {
        let i = i as i32;
        let b = r(x + i % cols * cell, top + i / cols * 54, cell - 16, 38);
        if b.bottom() <= a.y || b.y >= a.bottom() { continue; }
        p.panel(b, 6, c.line, c.surface);
        security_toggle(p, s, c, r(b.x + 10, b.y, b.w - 20, b.h), f, true);
    }
    y + height + 20
}

fn stacked_toggle(f: &SettingField) -> bool {
    f.toggle == "stack"
}

fn multiline_height(f: &SettingField) -> i32 {
    if f.rows > 0 { 20 + (f.rows * 43 + 1) / 2 } else { 66 }
}

fn field_size(p: &mut Canvas, width: i32, f: &SettingField) -> (i32, i32) {
    let help_h = if f.help.is_empty() { 0 } else {
        let text_h = wrap_height(p, &f.help, width, 12).max(19);
        text_h + if f.category == "animations" { 0 } else if f.toggle == "end" { 1 } else { 6 }
    };
    let h = if f.kind == "boolean" {
        match f.toggle.as_str() { "stack" => 65, "end" => 39, _ => 44 }
    } else if f.multiline { multiline_height(f) + 41 } else { 78 };
    let extra = if f.path == "ime.userDict" { 34 } else { 0 };
    (h + help_h + extra, help_h)
}

fn select(p: &mut Canvas, s: &mut State, c: Colors, mut b: R, f: &SettingField) {
    if f.category == "fonts" { b.w = b.w.min(320); }
    let selected = f.options.iter().find(|o| o.value == f.value);
    let text = selected.map(|o| o.label.as_str()).unwrap_or(if f.value.is_empty() { tr("v3.ui.382f4b55") } else { &f.value });
    select_box(p, s, c, b, SettingSelect(f.path.clone()), text);
}

pub(super) fn select_box(p: &mut Canvas, s: &mut State, c: Colors, b: R, action: Action, text: &str) {
    let hot = ui::link(s, b, action);
    let border = if c.dark { c.line } else { 0xdcdfe4 };
    p.panel(b, 5, if hot { c.accent } else { border }, c.surface);
    p.text(r(b.x + 13, b.y, b.w - 42, b.h), text, 16, NORMAL, c.ink, LEFT);
    p.icon("chevron-down", r(b.right() - 27, b.y + (b.h - 14) / 2, 14, 14), c.sub);
}

fn range(p: &mut Canvas, s: &mut State, c: Colors, b: R, f: &SettingField) {
    let lo = f.min.unwrap_or(0.);
    let hi = f.max.unwrap_or(1.);
    let value = f.value.parse::<f64>().unwrap_or(lo);
    let ratio = ((value - lo) / (hi - lo).max(0.001)).clamp(0., 1.);
    let track = r(b.x + 1, b.y + b.h / 2 - 4, (b.w - 92).clamp(24, if f.width > 0 { f.width.max(24) } else { 564 }), 8);
    let knob_x = track.x + 7 + ((track.w - 14) as f64 * ratio).round() as i32;
    p.panel(track, 4, if c.dark { c.line } else { 0xb5b5b5 }, if c.dark { c.raised } else { 0xeeeeee });
    p.round(r(track.x, track.y, knob_x - track.x, 8), 4, c.accent);
    p.round(r(knob_x - 8, track.y - 4, 16, 16), 8, c.accent);
    let slider = SettingSlider {
        path: f.path.clone(), x: track.x + 7, width: track.w - 14,
        min: (lo * 100.).round() as i32, max: (hi * 100.).round() as i32, step: ((f.step * 100.).round() as i32).max(1),
    };
    ui::link(s, track.pad(-8), SettingSliderDown(slider));
    let edit = r(track.right() + 12, b.y, 72, b.h);
    let target = InlineTarget::Setting(f.path.clone(), false);
    let initial = if f.unit == "%" { format!("{:.0}", value * 100.) } else { f.value.clone() };
    ui::link(s, edit, InlineFocus(target.clone(), initial));
    if s.inline_target == Some(target) {
        s.set_inline(edit.pad(6), c.surface);
    } else {
        let label = if f.unit == "%" { format!("{:.0}%", value * 100.) } else { format!("{}{}", f.value, f.unit) };
        p.text(edit, &label, 12, NORMAL, c.sub, CENTER);
    }
}

fn render_field(p: &mut Canvas, s: &mut State, c: Colors, b: R, f: &SettingField, help_h: i32) {
    let boolean = f.kind == "boolean";
    let stacked = boolean && stacked_toggle(f);
    let right = boolean && f.toggle == "end";
    let inset = if boolean && !stacked && !right { 52 } else { 0 };
    let title = r(b.x + inset, b.y, b.w - if right { 56 } else { inset }, if right { 24 } else if inset > 0 { 30 } else { 17 });
    p.text(title, &f.label, 13, MEDIUM, c.sub, LEFT);
    let control = r(b.x, b.y + 23, b.w, if f.multiline { multiline_height(f) } else { 41 });
    if boolean {
        let on = f.value == "true";
        let hit_w = b.w;
        ui::link(s, r(b.x, b.y, hit_w, if stacked { 48 } else { 32 }), SettingToggle(f.path.clone(), !on));
        let sw = r(if right { b.right() - 44 } else { b.x }, b.y + if stacked { 23 } else if right { 0 } else { 3 }, 44, 24);
        ui::toggle_switch(p, s, c, sw, crate::anim::anim_key_str("set_sw", &f.path), on);
        if f.path == "ime.userDict" {
            let label = tr("v3.ui.d6837e46");
            let bw = (p.width_of(label, 12, NORMAL) + 24).min(b.w);
            let clear = r(b.x, b.y + 56, bw, 28);
            let hot = ui::link(s, clear, OskKey("clear_db", ' '));
            p.panel(clear, 5, c.line, if hot { c.hover } else { c.raised });
            p.text(clear, label, 12, NORMAL, c.ink, CENTER);
            let count = s.keyboard.count;
            let text = crate::i18n::tf("v3.fmt.df0c7e49", &[("count", &format!("{count}"))]);
            p.text(r(clear.right() + 10, clear.y, (b.w - bw - 10).max(0), 28), &text, 11, NORMAL, c.muted, LEFT);
        }
    } else {
        field_control(p, s, c, control, f);
    }
    if help_h > 0 {
        p.text(r(b.x, b.bottom() - help_h - if right { 11 } else { 8 }, b.w, (help_h - 6).max(19)), &f.help, 12, NORMAL, c.muted, WRAP);
    }
}

fn field_control(p: &mut Canvas, s: &mut State, c: Colors, mut control: R, f: &SettingField) {
    if f.width > 0 && f.step <= 0. { control.w = control.w.min(f.width); }
    if matches!(f.path.as_str(), "terminal.customShellPath" | "terminal.vm.customShellPath") {
        let label = tr("v3.ui.e1df36d9");
        let bw = (p.width_of(label, 14, NORMAL) + 36).min(control.w / 2);
        secondary(p, s, c, r(control.right() - bw, control.y + 2, bw, 37), TerminalShellPick, None, label);
        control.w -= bw + 8;
    }
    if f.path == "proxy.mode" && control.w >= 370 {
        let mut x = control.x;
        for option in &f.options {
            let width = (p.width_of(&option.label, 14, NORMAL) + 36).min((control.w - 16) / 3);
            let b = r(x, control.y + 2, width, 36);
            let hot = ui::link(s, b, SettingOption(f.path.clone(), option.value.clone()));
            let active = f.value == option.value;
            p.panel(b, 5, if active { c.accent } else { c.line }, if active { c.active } else if hot { c.hover } else { c.raised });
            p.text(b, &option.label, 14, NORMAL, c.ink, CENTER);
            x += width + 8;
        }
    } else if !f.options.is_empty() {
        select(p, s, c, control, f);
    } else if f.step > 0. {
        range(p, s, c, control, f);
    } else {
        if f.secret && !f.value.is_empty() {
            control.w -= 60;
            ui::pill_btn(p, s, c, r(control.right() + 6, control.y, 54, 34), SettingClear(f.path.clone()), None, tr("v3.ui.7b15e5e8"), false);
        }
        let target = InlineTarget::Setting(f.path.clone(), f.secret);
        let focused = s.inline_target.as_ref() == Some(&target);
        p.panel(control, 5, if focused { c.accent } else { c.line }, c.surface);
        let preview = if f.value.is_empty() {
            if f.placeholder.is_empty() { if f.multiline { tr("v3.ui.b1398161") } else { "" } } else { &f.placeholder }
        } else { &f.value };
        if f.multiline && f.secret {
            ui::link(s, control, SettingEditText(f.path.clone()));
            p.icon("edit", r(control.right() - 26, control.y + 10, 15, 15), c.muted);
        } else {
            ui::link(s, control, InlineFocus(target, if f.secret { String::new() } else { f.value.clone() }));
        }
        if focused { s.set_inline(if f.multiline { control.pad(9) } else { r(control.x + 10, control.y + 7, control.w - 20, 24) }, c.surface); }
        else {
            let mut area = control.pad(9);
            if f.multiline && f.secret { area.w -= 26; }
            p.text(area, preview, 16, NORMAL, if f.value.is_empty() { c.muted } else { c.ink }, if f.multiline { WRAP } else { LEFT });
        }
    }
}

fn render_search_providers(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32, engine: &SettingField, fields: &[&SettingField]) -> i32 {
    let providers: Vec<_> = fields.iter().filter(|f| f.path.starts_with("webResearch.providers.")).copied().collect();
    let groups = || providers.chunk_by(|a, b| a.section == b.section);
    let x = a.x + 21;
    let width = a.w - 42;
    let inline = width >= 440;
    let step = if inline { 53 } else { 78 };
    let intro = wrap_height(p, &engine.help, width, 16);
    let height = 141 + intro + groups().map(|group| {
        58 + if s.expanded_providers.contains(&group[0].path) { group.len() as i32 * step } else { 0 }
    }).sum::<i32>();
    let next = y + height + 16;
    if y + height <= a.y || y >= a.bottom() { return next; }
    p.panel(r(a.x, y, a.w, height), 9, c.line, c.surface);
    p.icon("search", r(x + 1, y + 22, 16, 16), c.sub);
    p.text(r(x + 24, y + 20, width - 24, 21), &engine.section, 14, SEMIBOLD, c.ink, LEFT);
    p.text(r(x, y + 56, width, intro), &engine.help, 16, NORMAL, c.ink, WRAP);
    let mut top = y + 56 + intro;
    p.text(r(x, top, width, 17), &engine.label, 13, MEDIUM, c.sub, LEFT);
    select(p, s, c, r(x, top + 23, width, 41), engine);
    top += 76;
    for group in groups() {
        let first = group[0];
        let expanded = s.expanded_providers.contains(&first.path);
        let b = r(x, top, width, 46);
        if ui::link(s, b, ToggleProvider(first.path.clone())) { p.round(b, 8, c.hover); }
        p.text(r(x + 10, top, 16, 46), if expanded { "▼" } else { "▶" }, 13, NORMAL, c.ink, CENTER);
        p.text(r(x + 28, top, width - 32, 46), &first.section, 16, NORMAL, c.ink, LEFT);
        top += 46;
        if expanded {
            for field in group {
                if top + step > a.y && top < a.bottom() {
                    if inline {
                        let label_w = (width - 36) / 3;
                        p.text(r(x + 12, top, label_w, 41), &field.label, 14, NORMAL, c.ink, LEFT);
                        field_control(p, s, c, r(x + label_w + 24, top, width - label_w - 36, 41), field);
                    } else {
                        render_field(p, s, c, r(x + 12, top, width - 24, step), field, 0);
                    }
                }
                top += step;
            }
        }
        top += 12;
    }
    next
}

pub(super) fn secondary(p: &mut Canvas, s: &mut State, c: Colors, b: R, action: Action, icon: Option<&'static str>, label: &str) {
    let hot = ui::link(s, b, action);
    let border = if c.dark { c.line } else { 0xd4d5d9 };
    let fill = if hot { c.hover } else if c.dark { c.raised } else { 0xe3e4e6 };
    p.panel(b, 5, border, fill);
    if let Some(icon) = icon {
        let x = b.x + ((b.w - p.width_of(label, 14, NORMAL) - 22) / 2).max(6);
        p.icon(icon, r(x, b.y + (b.h - 14) / 2, 14, 14), c.ink);
        p.text(r(x + 22, b.y, b.right() - x - 26, b.h), label, 14, NORMAL, c.ink, LEFT);
    } else {
        p.text(b.pad(3), label, 14, NORMAL, c.ink, CENTER);
    }
}

fn render_overview(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32) -> i32 {
    // The values come from the shared V2 overview, including TokenPolicy and all six limits.
    let items = [
        ("llm", "cpu", tr("ui.settingsOverview.llm")),
        ("context", "adjustments-horizontal", tr("ui.settingsOverview.contextTitle")),
        ("budget", "wallet", tr("ui.settingsOverview.budgetTitle")),
        ("runtime", "server", tr("ui.settingsOverview.location")),
        ("theme", "palette", tr("ui.settingsOverview.themeTitle")),
        ("decision", "scale", tr("ui.settingsOverview.decisionTitle")),
    ];
    let x = a.x + 17;
    let width = (a.w - 34).max(1);
    let intro = tr("v3.ui.f2091fa7");
    let intro_h = p.prose(r(0, 0, width, 19), intro, 11, NORMAL, None);
    let cols = if width >= 500 { 2 } else { 1 };
    let cw = (width - (cols - 1) * 8) / cols;
    let top = y + 63 + intro_h;
    let mut sizes = Vec::new();
    let mut height = top - y;
    for row in items.chunks(cols as usize) {
        let mut row_h = 61;
        for (id, _, label) in row {
            let summary = s.setting_categories.iter().find(|f| f.id == *id).map_or("", |f| f.summary.as_str());
            let text_w = (cw - 56).max(1);
            let title_h = p.prose(r(0, 0, text_w, 20), label, 13, SEMIBOLD, None);
            let detail_h = p.prose(r(0, 0, text_w, 18), summary, 12, NORMAL, None);
            row_h = row_h.max(23 + title_h + detail_h);
        }
        sizes.push(row_h);
        height += row_h + 8;
    }
    let group = r(a.x, y, a.w, height + 9);
    p.panel(group, 9, c.line, c.surface);
    p.text(r(x, y + 15, width, 24), tr("v3.ui.e6cffd07"), 15, SEMIBOLD, c.ink, LEFT);
    p.prose(r(x, y + 48, width, 19), intro, 11, NORMAL, Some(c.sub));
    let mut yy = top;
    for (row, row_h) in items.chunks(cols as usize).zip(sizes) {
        for (col, &(id, icon, label)) in row.iter().enumerate() {
            let b = r(x + col as i32 * (cw + 8), yy, cw, row_h);
            let hot = ui::link(s, b, SettingCategory(id.into()));
            p.panel(b, 10, if hot { c.sub } else { c.line }, if hot { c.hover } else { c.surface });
            p.icon(icon, r(b.x + 14, b.y + (row_h - 16) / 2, 16, 16), c.ink);
            let summary = s.setting_categories.iter().find(|f| f.id == id).map_or("", |f| f.summary.as_str());
            let text_w = (cw - 56).max(1);
            let title_h = p.prose(r(b.x + 42, b.y + 10, text_w, 20), label, 13, SEMIBOLD, Some(c.ink));
            p.prose(r(b.x + 42, b.y + 13 + title_h, text_w, 18), summary, 12, NORMAL, Some(c.sub));
        }
        yy += row_h + 8;
    }

    let guide = [
        (tr("ui.settingsOverview.contextTitle"), tr("v3.ui.a630abea")),
        (tr("ui.settingsOverview.budgetTitle"), tr("v3.ui.d8ea5287")),
        (tr("v3.ui.9b019631"), tr("v3.ui.e5d05594")),
    ];
    let wide = width >= 620;
    let col_w = if wide { (width - 24) / 3 } else { width };
    let mut body_h = 0;
    let y = group.bottom() + 20;
    let mut columns = Vec::new();
    for (i, &(title, detail)) in guide.iter().enumerate() {
        let h = p.prose(r(0, 0, col_w, 19), title, 12, SEMIBOLD, None)
            + p.prose(r(0, 0, col_w, 19), detail, 12, NORMAL, None);
        let (dx, dy) = if wide { (i as i32 * (col_w + 12), 0) } else { (0, body_h) };
        columns.push((x + dx, y + 49 + dy, title, detail));
        body_h = body_h.max(dy + h + if wide { 0 } else { 8 });
    }
    let labels = [(tr("v3.ui.002f9e62"), "context"), (tr("v3.ui.8e1c4d79"), "budget")];
    let mut buttons = Vec::new();
    let mut bx = x;
    let mut by = y + 63 + body_h;
    for (label, id) in labels {
        let w = (p.width_of(label, 14, NORMAL) + 36).min(width);
        if bx + w > x + width { bx = x; by += 44; }
        buttons.push((r(bx, by, w, 37), label, id));
        bx += w + 5;
    }
    let group = r(a.x, y, a.w, by - y + 54);
    p.panel(group, 9, c.line, c.surface);
    p.text(r(x, y + 15, width, 24), tr("v3.ui.46bf2d5b"), 15, SEMIBOLD, c.ink, LEFT);
    for (cx, cy, title, detail) in columns {
        let h = p.prose(r(cx, cy, col_w, 19), title, 12, SEMIBOLD, Some(c.ink));
        p.prose(r(cx, cy + h, col_w, 19), detail, 12, NORMAL, Some(c.sub));
    }
    for (b, label, id) in buttons {
        secondary(p, s, c, b, SettingCategory(id.into()), None, label);
    }
    group.bottom() + 20
}

fn render_theme_presets(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32) -> i32 {
    let b = r(a.x, y, a.w, 692);
    p.panel(b, 9, c.line, c.surface);
    let x = b.x + 21;
    let w = b.w - 42;
    p.icon("palette", r(x + 1, y + 22, 16, 16), c.sub);
    p.text(r(x + 24, y + 20, w - 24, 21), tr("ui.settings.tabs.theme"), 14, SEMIBOLD, c.ink, LEFT);
    p.text(r(x, y + 56, w, 17), tr("ui.frontend.interface"), 13, MEDIUM, c.sub, LEFT);
    if let Some(field) = s.setting_fields.iter().find(|f| f.path == "theme.frontend").cloned() {
        select(p, s, c, r(x, y + 79, w, 41), &field);
    }
    // V3 is already running. This setting controls the next launch.
    p.text(r(x, y + 126, w, 19), tr("v3.ui.d9e8c3ce"), 12, NORMAL, c.muted, LEFT);
    p.text(r(x, y + 159, w, 17), tr("ui.frontend.contentWidth"), 13, MEDIUM, c.sub, LEFT);
    if let Some(field) = s.setting_fields.iter().find(|f| f.path == "theme.contentWidth").cloned() {
        range(p, s, c, r(x, y + 174, w, 30), &field);
    }
    p.text(r(x, y + 204, w, 19), tr("v3.ui.1db08d21"), 12, NORMAL, c.muted, LEFT);
    p.text(r(x, y + 237, w, 17), tr("ui.frontend.density"), 13, MEDIUM, c.sub, LEFT);
    if let Some(field) = s.setting_fields.iter().find(|f| f.path == "theme.density").cloned() {
        select(p, s, c, r(x, y + 260, w, 41), &field);
    }
    let bw = (w - 16) / 3;
    p.text(r(x, y + 315, w, 17), tr("v3.ui.da572f0f"), 13, MEDIUM, c.sub, LEFT);
    let toggle = r(x, y + 338, 44, 24);
    ui::link(s, toggle, SettingToggle("theme.focusOutlines".into(), !s.focus_outlines));
    ui::toggle_switch(p, s, c, toggle, crate::anim::anim_key_str("set_sw", "theme.focusOutlines"), s.focus_outlines);
    p.text(r(x, y + 373, w, 19), tr("v3.ui.db4eada5"), 12, NORMAL, c.muted, LEFT);
    p.text(r(x, y + 406, w, 17), tr("v3.ui.b19be9f8"), 13, MEDIUM, c.sub, LEFT);
    for (i, (mode, title)) in [("system", tr("ui.settingsOverview.themeSystem")), ("light", tr("ui.settingsOverview.themeLight")), ("dark", tr("ui.settingsOverview.themeDark"))].into_iter().enumerate() {
        let control = r(x + i as i32 * (bw + 8), y + 429, bw, 37);
        let active = s.theme_mode == mode;
        let hot = ui::link(s, control, SettingThemeMode(mode));
        p.panel(control, 5, if active { c.accent } else { c.line }, if active { mix_color(c.surface, c.accent, 0.08) } else if hot { c.hover } else { c.surface });
        let start = control.x + (bw - p.width_of(title, 13, NORMAL) - 20).max(0) / 2;
        p.icon(["device-desktop", "sun", "moon"][i], r(start, control.y + 11, 14, 14), c.sub);
        p.text(r(start + 20, control.y, control.right() - start - 20, 37), title, 13, if active { SEMIBOLD } else { NORMAL }, c.sub, LEFT);
    }
    for (i, (title, current, presets)) in [
        (tr("v3.ui.6f67371e"), s.accent, [0x4f8cff, 0x00b894, 0xe17055, 0x0984e3, 0x00cec9, 0xe84393]),
        (tr("v3.ui.498e3000"), s.bg_color, [0xf5f7fa, 0xf0f5ff, 0xf0fff4, 0xfff5f5, 0x1a1a2e, 0x1e1e1e]),
    ].into_iter().enumerate() {
        let yy = y + 480 + i as i32 * 73;
        p.text(r(x, yy, w, 17), title, 13, MEDIUM, c.sub, LEFT);
        let edit = r(x, yy + 23, 36, 36);
        let hot = ui::link(s, edit, PickColor { background: i == 1 });
        p.panel(edit, 5, if hot { c.accent } else { c.line }, c.surface);
        p.panel(r(x + 5, edit.y + 7, 26, 22), 0, c.muted, current);
        let step = ((w - 48) / 6).clamp(10, 30);
        let size = (step - 3).min(24);
        for (j, color) in presets.into_iter().enumerate() {
            let dot = r(edit.right() + 12 + j as i32 * step, edit.y + (edit.h - size) / 2, size, size);
            ui::link(s, dot, if i == 0 { Accent(color) } else { SettingBgColor(color) });
            p.panel(dot, size / 2, if color == current { c.ink } else { color }, color);
        }
    }
    p.text(r(x, y + 626, w, 19), tr("v3.ui.07d075a8"), 13, MEDIUM, c.sub, LEFT);
    let schemes = [
        (0x4f8cff, 0xf5f7fa),
        (0x00b894, 0xf0fff4),
        (0x0984e3, 0xf0f5ff),
        (0xe17055, 0xfff5f5),
        (0x00cec9, 0xf0fffe),
        (0x6c5ce7, 0xf4f1ff),
        (0xfd79a8, 0xfff0f6),
        (0x58a6ff, 0x0d1117),
        (0x7c8cf8, 0x161822),
        (0x10b981, 0x0f1a17),
        (0xf59e0b, 0x1a1610),
    ];
    let step = (w / schemes.len() as i32).clamp(12, 42);
    for (i, (accent, background)) in schemes.into_iter().enumerate() {
        let swatch = r(x + i as i32 * step, y + 649, (step - 4).max(8), 24);
        ui::link(s, swatch, SettingScheme(accent, background));
        p.panel(swatch, 5, c.line, background);
        p.round(r(swatch.x + 1, swatch.y + 1, swatch.w / 2, 22), 4, accent);
    }
    ui::pill_btn(p, s, c, r(x, b.bottom() + 12, 160, 30), SettingsSectionAction("theme".into(), "custom-css".into(), String::new()), Some("code"), tr("v3.ui.d6fcd147"), false);
    b.bottom() + 54
}
