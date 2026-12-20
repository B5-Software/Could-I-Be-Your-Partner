// SPDX-License-Identifier: GPL-3.0-or-later
//! Native settings use the shared V2 catalog, independent scrolling regions and real controls.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

enum TabEntry { Group(&'static str), Tab(&'static str, &'static str, &'static str) }
const SETTINGS_RAIL: &[TabEntry] = &[
    TabEntry::Tab("overview", "home", "设置概览"),
    TabEntry::Group("助手与个性化"),
    TabEntry::Tab("ai", "robot", "AI 形象"),
    TabEntry::Tab("babe", "heart", "Babe 模式"),
    TabEntry::Tab("user", "user", "个人资料"),
    TabEntry::Tab("automatic-memory", "brain", "自动记忆"),
    TabEntry::Group("模型与智能"),
    TabEntry::Tab("llm", "cpu", "模型与连接"),
    TabEntry::Tab("decision", "scale", "System One 决策模型"),
    TabEntry::Tab("context", "arrows-minimize", "Token 与上下文"),
    TabEntry::Tab("artifacts", "archive", "产物"),
    TabEntry::Tab("history-management", "history", "聊天记录管理"),
    TabEntry::Tab("image", "photo", "生图"),
    TabEntry::Group("用量与成本"),
    TabEntry::Tab("usage", "chart-bar", "用量统计"),
    TabEntry::Tab("budget", "wallet", "消费与用量上限"),
    TabEntry::Tab("wallet", "key", "钱包"),
    TabEntry::Group("外观与语言"),
    TabEntry::Tab("theme", "palette", "外观"),
    TabEntry::Tab("animations", "wand", "动效"),
    TabEntry::Tab("fonts", "typography", "字体"),
    TabEntry::Tab("language", "language", "语言"),
    TabEntry::Tab("tui", "terminal", "TUI 偏好"),
    TabEntry::Group("语音与输入"),
    TabEntry::Tab("voice", "microphone", "语音"),
    TabEntry::Tab("ime", "keyboard", "输入法"),
    TabEntry::Group("通知"),
    TabEntry::Tab("notifications", "bell", "通知"),
    TabEntry::Group("连接与集成"),
    TabEntry::Tab("mcp", "plug", "MCP"),
    TabEntry::Tab("email", "mail", "邮箱"),
    TabEntry::Tab("fedikitten", "cat", "FediKitten"),
    TabEntry::Tab("cibypim", "message-2", "CIBYP-IM"),
    TabEntry::Tab("webcontrol", "world", "Web控制"),
    TabEntry::Tab("devices", "cpu", "Remote 设备"),
    TabEntry::Tab("playwright", "app-window", "Playwright"),
    TabEntry::Group("自动化与执行"),
    TabEntry::Tab("automation", "bolt", "自动化"),
    TabEntry::Tab("plugins", "puzzle", "插件"),
    TabEntry::Tab("terminal", "terminal", "终端"),
    TabEntry::Tab("sandbox", "shield-half", "工具执行权限"),
    TabEntry::Tab("runtime", "server", "本机与虚拟机"),
    TabEntry::Group("系统与安全"),
    TabEntry::Tab("security", "shield-half", "安全"),
    TabEntry::Tab("network", "network", "网络"),
    TabEntry::Tab("network-privacy", "shield", "网络隐私"),
    TabEntry::Tab("entropy", "dice", "熵源"),
    TabEntry::Tab("firmware", "cpu", "Micro 固件"),
    TabEntry::Group("维护"),
    TabEntry::Tab("resources", "download", "资源下载"),
    TabEntry::Tab("environment", "stethoscope", "环境检测"),
    TabEntry::Tab("debug", "bug", "调试"),
    TabEntry::Tab("logs", "file-description", "日志"),
    TabEntry::Tab("app-data", "database", "应用数据"),
    TabEntry::Tab("updates", "refresh", "更新"),
];

fn category_label(id: &str) -> &str {
    SETTINGS_RAIL.iter().find_map(|entry| match entry { TabEntry::Tab(key, _, label) if *key == id => Some(tr(label)), _ => None }).unwrap_or(id)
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
            TabEntry::Tab(..) => y += 30,
            TabEntry::Group(_) => y += 25,
        }
    }
}

fn render_section(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32, category: &str) -> i32 {
    if let Some(rich) = s.rich_sections.get(category).cloned() {
        return ui::rich_section::render_into(p, s, c, a, y, &rich, category);
    }
    let section = s.setting_sections.get(category);
    let loading = section.is_some_and(|section| section.loading);
    let label = match category { "llm" => tr("模型池"), "environment" => tr("运行环境"), "resources" => tr("资源列表"), "app-data" => tr("存储空间"), _ => tr("状态与管理") };
    p.text(r(a.x + 2, y, (a.w - 122).max(20), 30), label, 13, SEMIBOLD, c.ink, LEFT);
    if !loading { ui::pill_btn(p, s, c, r(a.right() - 100, y, 100, 30), SettingsSectionLoad(category.into()), Some("refresh"), if category == "environment" { tr("运行检测") } else { tr("刷新") }, false); }
    let mut yy = y + 38;
    let section = s.setting_sections.get(category);
    let rows = section.map(|section| section.rows.clone()).unwrap_or_default();
    if loading || rows.is_empty() {
        let message = if loading { tr("正在读取…") } else if let Some(sec) = section { if sec.error.is_empty() { tr("点击刷新加载管理数据") } else { &sec.error } } else { tr("点击刷新加载管理数据") };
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
    p.icon("settings", r(x, area.y + 22, 18, 18), c.muted);
    let title_width = p.width_of(tr("设置"), 19, SEMIBOLD) + 10;
    p.text(r(x + 26, area.y + 16, title_width, 30), tr("设置"), 19, SEMIBOLD, c.ink, LEFT);
    let status = if s.setting_loading { tr("正在载入…") } else if !s.note.is_empty() { &s.note } else if s.setting_fields.is_empty() { tr("等待连接") } else { tr("自动保存") };
    p.text(r(x + 35 + title_width, area.y + 20, area.w - 2 * pad - 40 - title_width, 24), status, 12, NORMAL, c.muted, LEFT);
    let assistant_w = (p.width_of(tr("设置助手"), 12, MEDIUM) + 26).clamp(94, 196);
    let sr = r(x, area.y + 63, (area.w - pad * 2 - 44 - assistant_w).clamp(110, 480), 40);
    p.panel(sr, 7, if s.inline_target == Some(InlineTarget::SettingsSearch) { c.accent } else { c.line }, c.surface);
    p.icon("search", r(sr.x + 10, sr.y + 10, 16, 16), c.muted);
    ui::link(s, sr, SettingsSearch);
    if s.inline_target == Some(InlineTarget::SettingsSearch) {
        s.inline_rect = r(sr.x + 32, sr.y + 8, sr.w - 65, 20);
    } else {
        let label = if s.setting_query.is_empty() { tr("搜索设置、功能或关键词 (Ctrl+F)") } else { &s.setting_query };
        p.text(r(sr.x + 32, sr.y, sr.w - 68, sr.h), label, 12, NORMAL, if s.setting_query.is_empty() { c.muted } else { c.ink }, LEFT);
    }
    if !s.setting_query.is_empty() { ui::icon_btn(p, s, c, r(sr.right() - 30, sr.y + 5, 26, 26), SettingsClearSearch, "x", 13); }
    ui::icon_btn(p, s, c, r(sr.right() + 6, sr.y + 4, 28, 28), SettingsRefresh, "refresh", 15);
    ui::pill_btn(p, s, c, r(sr.right() + 40, sr.y, assistant_w, 36), OpenModal(Modal::SettingsAssistant), None, tr("设置助手"), false);
    p.fill(r(x, area.y + 117, area.w - pad * 2, 1), c.line_light);

    let rail_w = (area.w / 3).clamp(120, if crate::i18n::translated() { 250 } else { 196 });
    let rail = r(x, area.y + 137, rail_w - 8, (area.h - 160).max(40));
    let gap = if area.w < 700 { 14 } else { 34 };
    let content = r(x + rail_w + gap, rail.y, (area.right() - pad - x - rail_w - gap - 12).max(80), rail.h);
    s.setting_rail_rect = rail;
    s.setting_content_rect = content;
    let rail_height: i32 = SETTINGS_RAIL.iter().map(|entry| match entry { TabEntry::Group(_) => 25, TabEntry::Tab(..) => 30 }).sum();
    s.setting_rail_max = (rail_height - rail.h).max(0);
    s.setting_rail_scroll = s.setting_rail_scroll.clamp(0, s.setting_rail_max);
    let start = s.hits.len();
    p.with_clip(rail, |p| {
        let mut y = rail.y - s.setting_rail_scroll;
        for item in SETTINGS_RAIL {
            match item {
                TabEntry::Group(label) => {
                    if y + 25 > rail.y && y < rail.bottom() { p.text(r(rail.x + 8, y + 5, rail.w - 16, 18), tr(label), 11, SEMIBOLD, c.muted, LEFT); }
                    y += 25;
                }
                TabEntry::Tab(id, icon, label) => {
                    if y + 29 > rail.y && y < rail.bottom() {
                        let b = r(rail.x, y, rail.w, 28);
                        let hot = ui::link(s, b, SettingCategory((*id).into()));
                        let active = s.setting_cat == *id && s.setting_query.is_empty();
                        if active || hot { p.round(b, 6, if active { c.active } else { c.hover }); }
                        if active { p.round(r(b.x, b.y + 5, 2, 18), 1, c.accent); }
                        p.icon(icon, r(b.x + 9, b.y + 7, 14, 14), if active { c.ink } else { c.muted });
                        p.text(r(b.x + 31, b.y, b.w - 35, b.h), tr(label), 12, if active { SEMIBOLD } else { NORMAL }, if active { c.ink } else { c.sub }, LEFT);
                    }
                    y += 30;
                }
            }
        }
    });
    ui::clip_hits(s, start, rail);
    scrollbar(p, s, c, rail, true, s.setting_rail_scroll, s.setting_rail_max);
    p.fill(r(x + rail_w + 6, rail.y, 1, rail.h), c.line_light);

    let start = s.hits.len();
    let y0 = content.y - s.setting_content_scroll;
    let mut y = y0;
    p.with_clip(content, |p| {
        let category = s.setting_cat.clone();
        let query = s.setting_query.trim().to_lowercase();
        if query.is_empty() {
            if category != "theme" {
                p.text(r(content.x, y, content.w, 26), category_label(&category), 15, SEMIBOLD, c.ink, LEFT);
                y += 36;
            }
            match category.as_str() {
                "overview" => { y = render_overview(p, s, c, content, y); }
                "fonts" => {
                    let hint = tr("切换后立即生效。选择系统默认可恢复原来的字体。");
                    p.text(r(content.x, y, content.w, 23), hint, 12, NORMAL, c.sub, LEFT);
                    p.text(r(content.x, y + 28, content.w, 32), "你好，世界。  Hello, world!  Grüße aus Köln.  123", 17, NORMAL, c.ink, LEFT);
                    y += 76;
                    if p.missing_cjk {
                        ui::pill_btn(p, s, c, r(content.x, y, content.w, 32), SettingCategory("resources".into()), Some("download"), tr("未安装中文字体扩展包，暂用系统字体。前往资源下载"), false);
                        y += 42;
                    }
                }
                "language" => {
                    p.text(r(content.x, y, content.w, 28), tr("选择应用界面和AI回复使用的语言"), 12, NORMAL, c.sub, LEFT);
                    y += 36;
                }
                "debug" => { ui::diagnostics::render_settings(p, s, c, r(content.x, y, content.w, 476)); y += 480; }
                "theme" => { y = render_theme_presets(p, s, c, content, y); }
                "webcontrol" => {
                    let b = r(content.x, y, content.w, 82);
                    p.panel(b, 8, c.line_light, c.surface);
                    p.text(r(b.x + 14, b.y + 9, b.w - 28, 20), tr("远程后台连接"), 13, SEMIBOLD, c.ink, LEFT);
                    ui::pill_btn(p, s, c, r(b.x + 14, b.y + 36, (b.w - 28).min(180), 32), ToggleRemoteDialog, Some("world"), if s.remote_url.is_empty() { tr("连接远程后台") } else { tr("管理远程连接") }, false);
                    y += 94;
                }
                "security" => {
                    let b = r(content.x, y, content.w, 60);
                    p.panel(b, 8, c.line_light, c.surface);
                    p.text(r(b.x + 14, b.y + 18, b.w - 190, 24), tr("系统托盘与关闭行为"), 12, MEDIUM, c.ink, LEFT);
                    ui::pill_btn(p, s, c, r(b.right() - 166, b.y + 14, 152, 32), OpenModal(Modal::CloseToTray), Some("minimize"), tr("测试隐藏到托盘"), false);
                    y += 72;
                }
                _ => {}
            }
            if has_section(&category) { y = render_section(p, s, c, content, y, &category); }
            if category == "history-management" || category == "automatic-memory" || category == "automation" {
                let (label, page) = match category.as_str() { "automatic-memory" => (tr("管理记忆"), Page::Memory), "automation" => (tr("管理自动化任务"), Page::Automation), _ => (tr("打开聊天历史"), Page::History) };
                ui::pill_btn(p, s, c, r(content.x, y, content.w.min(180), 32), Nav(page), None, label, false);
                y += 44;
            }
        } else {
            p.text(r(content.x, y, content.w, 26), tr("搜索结果"), 15, SEMIBOLD, c.ink, LEFT);
            y += 36;
            for item in SETTINGS_RAIL {
                if let TabEntry::Tab(id, _, label) = item && (id.contains(&query) || tr(label).to_lowercase().contains(&query)) {
                    if y + 36 > content.y && y < content.bottom() { ui::pill_btn(p, s, c, r(content.x, y, content.w, 34), SettingCategory((*id).into()), None, tr(label), false); }
                    y += 42;
                }
            }
        }
        let fields = std::mem::take(&mut s.setting_fields);
        let matching: Vec<_> = fields.iter().filter(|f| {
            if query.is_empty() {
                f.category == category && category != "theme" && field_visible(f, &fields)
            } else {
                [f.label.as_str(), f.path.as_str(), f.help.as_str(), f.section.as_str(), category_label(&f.category)].iter().any(|v| v.to_lowercase().contains(&query))
                    || f.options.iter().any(|o| o.label.to_lowercase().contains(&query))
            }
        }).collect();
        if !query.is_empty() {
            for (name, modal) in [(tr("应用任务管理器"), Modal::TaskManager), (tr("资源监视器"), Modal::ResourceMonitor)] {
                if name.contains(&query) || tr("性能监控").contains(&query) {
                    ui::pill_btn(p, s, c, r(content.x, y, content.w, 34), OpenModal(modal), None, name, false);
                    y += 42;
                }
            }
        }
        if matching.is_empty() && y == y0 + 36 {
            let text = if s.setting_loading { tr("正在加载设置…") } else if !query.is_empty() { tr("没有找到匹配的设置") } else { tr("读取设置失败，请刷新重试") };
            p.text(r(content.x, y, content.w, 32), text, 12, NORMAL, c.muted, LEFT);
            y += 38;
        }
        for group in matching.chunk_by(|a, b| a.section == b.section && a.category == b.category) {
            let first = group[0];
            let title = if first.section.is_empty() { category_label(&first.category) } else { &first.section };
            let heading = if query.is_empty() || title == category_label(&first.category) { title.to_owned() }
                else { format!("{}  ·  {title}", category_label(&first.category)) };
            let width = (content.w - 40).max(36);
            let sizes: Vec<_> = group.iter().map(|f| field_size(p, width, f)).collect();
            let height = 54 + sizes.iter().map(|(h, _)| *h).sum::<i32>();
            if y + height > content.y && y < content.bottom() {
                let card = r(content.x, y, content.w, height);
                p.panel(card, 9, c.line_light, c.surface);
                p.text(r(card.x + 20, y + 14, width, 24), &heading, 14, SEMIBOLD, c.ink, LEFT);
                let mut top = y + 46;
                for (field, (h, help_h)) in group.iter().zip(sizes) {
                    if top + h > content.y && top < content.bottom() {
                        render_field(p, s, c, r(card.x + 20, top, width, h), field, help_h);
                    }
                    top += h;
                }
            }
            y += height + 16;
        }
        s.setting_fields = fields;
    });
    ui::clip_hits(s, start, content);
    if matches!(s.inline_target, Some(InlineTarget::Setting(..))) && (s.inline_rect.y < content.y || s.inline_rect.bottom() > content.bottom()) { s.inline_rect = R::default(); }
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
    p.text(r(card.x + 18, card.y + 10, card.w - 62, 32), tr("设置助手"), 16, SEMIBOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(card.right() - 38, card.y + 12, 26, 26), CloseModal, "x", 15);
    let list = r(card.x + 18, card.y + 50, card.w - 36, card.h - 148);
    let rows = &s.settings_assistant_rows;
    let heights: Vec<i32> = rows.iter().map(|item| 28 + measure_markdown(p, &item.text, list.w - 20)).collect();
    let total: i32 = heights.iter().sum();
    s.page_scroll = s.page_scroll.clamp(0, (total - list.h).max(0));
    let mut y = list.y - (total - list.h).max(0) + s.page_scroll;
    p.with_clip(list, |p| {
        if rows.is_empty() { p.text(r(list.x, list.y + 8, list.w, 28), tr("可以询问、查找或调整受支持的设置。"), 12, NORMAL, c.muted, LEFT); }
        for (item, height) in rows.iter().zip(heights) {
            if y + height > list.y && y < list.bottom() {
                p.text(r(list.x + 8, y, list.w - 16, 22), if item.role == "user" { tr("你") } else if item.role == "tool" { tr("设置工具") } else { tr("设置助手") }, 11, SEMIBOLD, c.muted, LEFT);
                draw_markdown(p, list.x + 8, y + 23, list.w - 16, &item.text, c);
            }
            y += height;
        }
    });
    let input = r(card.x + 18, card.bottom() - 54, card.w - 118, 36);
    let target = s.settings_assistant_target.clone();
    if !target.is_empty() && SETTINGS_RAIL.iter().any(|entry| matches!(entry, TabEntry::Tab(id, ..) if *id == target)) {
        ui::pill_btn(p, s, c, r(card.x + 18, input.y - 36, 168, 28), SettingCategory(target.clone()), None, &crate::i18n::ui_format!("打开{}", "Open {}", "{} öffnen", category_label(&target)), false);
    } else {
        let status = if s.settings_assistant_busy { tr("设置助手正在处理…") } else { &s.note };
        p.text(r(card.x + 18, input.y - 34, card.w - 36, 24), status, 11, NORMAL, c.muted, LEFT);
    }
    p.panel(input, 7, c.line, c.surface);
    if s.settings_assistant_busy {
        p.text(input.pad(6), tr("等待回复…"), 12, NORMAL, c.muted, LEFT);
        ui::pill_btn(p, s, c, r(input.right() + 10, input.y, 72, 36), SettingsAssistantStop, None, tr("停止"), false);
    } else {
        s.inline_rect = input.pad(7);
        ui::pill_btn(p, s, c, r(input.right() + 10, input.y, 72, 36), SettingsAssistantSend, None, tr("发送"), true);
    }
}

fn field_visible(f: &SettingField, fields: &[SettingField]) -> bool {
    let is = |key: &str, value: &str| fields.iter().any(|item| item.path == key && item.value == value);
    match f.path.as_str() {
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

fn field_size(p: &mut Canvas, width: i32, f: &SettingField) -> (i32, i32) {
    let help_h = if f.help.is_empty() { 0 } else {
        p.text(r(0, 0, width, 4096), &f.help, 12, NORMAL, 0, WRAP | windows_sys::Win32::Graphics::Gdi::DT_CALCRECT) + 6
    };
    let h = if f.kind == "boolean" { 46 } else if f.multiline { 103 } else { 79 };
    (h + help_h, help_h)
}

fn select(p: &mut Canvas, s: &mut State, c: Colors, b: R, f: &SettingField) {
    let hot = ui::link(s, b, SettingSelect(f.path.clone()));
    p.panel(b, 7, if hot { c.accent } else { c.line }, c.bg);
    let selected = f.options.iter().find(|o| o.value == f.value);
    let text = selected.map(|o| o.label.as_str()).unwrap_or(if f.value.is_empty() { tr("请选择") } else { &f.value });
    p.text(r(b.x + 12, b.y, b.w - 40, b.h), text, 13, NORMAL, c.ink, LEFT);
    p.icon("chevron-down", r(b.right() - 25, b.y + (b.h - 14) / 2, 14, 14), c.sub);
}

fn range(p: &mut Canvas, s: &mut State, c: Colors, b: R, f: &SettingField) {
    let lo = f.min.unwrap_or(0.);
    let hi = f.max.unwrap_or(1.);
    let value = f.value.parse::<f64>().unwrap_or(lo);
    let ratio = ((value - lo) / (hi - lo).max(0.001)).clamp(0., 1.);
    let track = r(b.x + 6, b.y + b.h / 2 - 3, (b.w - 92).clamp(24, 560), 6);
    let knob_x = track.x + (track.w as f64 * ratio).round() as i32;
    p.round(track, 3, c.line);
    p.round(r(track.x, track.y, knob_x - track.x, 6), 3, c.accent);
    p.round(r(knob_x - 7, track.y - 4, 14, 14), 7, c.accent);
    let slider = SettingSlider {
        path: f.path.clone(), x: track.x, width: track.w,
        min: (lo * 100.).round() as i32, max: (hi * 100.).round() as i32, step: ((f.step * 100.).round() as i32).max(1),
    };
    ui::link(s, track.pad(-8), SettingSliderDown(slider));
    let edit = r(track.right() + 12, b.y, 72, b.h);
    let target = InlineTarget::Setting(f.path.clone(), false);
    let initial = if f.unit == "%" { format!("{:.0}", value * 100.) } else { f.value.clone() };
    ui::link(s, edit, InlineFocus(target.clone(), initial));
    if s.inline_target == Some(target) {
        s.inline_rect = edit.pad(6);
    } else {
        let label = if f.unit == "%" { format!("{:.0}%", value * 100.) } else { format!("{}{}", f.value, f.unit) };
        p.text(edit, &label, 12, NORMAL, c.sub, CENTER);
    }
}

fn render_field(p: &mut Canvas, s: &mut State, c: Colors, b: R, f: &SettingField, help_h: i32) {
    let boolean = f.kind == "boolean";
    let title = r(b.x, b.y, b.w - if boolean { 54 } else { 0 }, if boolean { 30 } else { 21 });
    p.text(title, &f.label, 13, MEDIUM, c.sub, LEFT);
    let mut control = r(b.x, b.y + 25, b.w, if f.multiline { 60 } else { 36 });
    if boolean {
        let on = f.value == "true";
        ui::link(s, r(b.x, b.y, b.w, 32), SettingToggle(f.path.clone(), !on));
        p.toggle_switch(r(b.right() - 44, b.y + 3, 44, 24), on, c);
    } else if !f.options.is_empty() {
        select(p, s, c, control, f);
    } else if f.step > 0. {
        range(p, s, c, control, f);
    } else {
        if f.secret && !f.value.is_empty() {
            control.w -= 60;
            ui::pill_btn(p, s, c, r(control.right() + 6, control.y, 54, 34), SettingClear(f.path.clone()), None, tr("清除"), false);
        }
        let target = InlineTarget::Setting(f.path.clone(), f.secret);
        let focused = s.inline_target.as_ref() == Some(&target);
        p.panel(control, 7, if focused { c.accent } else { c.line }, c.bg);
        let preview = if f.value.is_empty() {
            if f.placeholder.is_empty() { if f.multiline { tr("点击编辑…") } else { "" } } else { &f.placeholder }
        } else { &f.value };
        if f.multiline {
            ui::link(s, control, SettingEditText(f.path.clone()));
            p.icon("edit", r(control.right() - 26, control.y + 10, 15, 15), c.muted);
        } else {
            ui::link(s, control, InlineFocus(target, if f.secret { String::new() } else { f.value.clone() }));
        }
        if focused { s.inline_rect = r(control.x + 10, control.y + 7, control.w - 20, 22); }
        else {
            let mut area = control.pad(9);
            if f.multiline { area.w -= 26; }
            p.text(area, preview, 13, NORMAL, if f.value.is_empty() { c.muted } else { c.ink }, if f.multiline { WRAP } else { LEFT });
        }
    }
    if help_h > 0 {
        p.text(r(b.x, b.bottom() - help_h - 10, b.w, help_h), &f.help, 12, NORMAL, c.muted, WRAP);
    }
}

fn render_overview(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32) -> i32 {
    let items = [
        ("llm", tr("模型与连接"), "llm.model"),
        ("context", tr("Token 与上下文"), "llm.maxContextLength"),
        ("budget", tr("消费与用量上限"), "budget.dailyLimitUSD"),
        ("runtime", tr("本机与虚拟机"), "runtime.location"),
        ("automatic-memory", tr("自动记忆"), "automaticMemory.enabled"),
        ("decision", tr("System One 决策模型"), "decision.model"),
    ];
    let cols = if a.w > 510 { 3 } else { 2 };
    let cw = (a.w - (cols - 1) * 8) / cols;
    let mut yy = y;
    p.text(r(a.x, yy, a.w, 24), tr("常用设置"), 13, SEMIBOLD, c.ink, LEFT); yy += 30;
    for (i, (id, label, path)) in items.into_iter().enumerate() {
        let b = r(a.x + i as i32 % cols * (cw + 8), yy + i as i32 / cols * 80, cw, 72);
        let hot = ui::link(s, b, SettingCategory(id.into()));
        p.panel(b, 8, c.line_light, if hot { c.hover } else { c.surface });
        p.text(r(b.x + 10, b.y + 10, b.w - 20, 22), label, 12, MEDIUM, c.ink, LEFT);
        let value = s.setting_fields.iter().find(|f| f.path == path).map(|f| f.options.iter().find(|o| o.value == f.value).map_or(f.value.as_str(), |o| &o.label)).unwrap_or("—");
        p.text(r(b.x + 10, b.y + 35, b.w - 20, 22), if value.is_empty() { tr("尚未配置") } else { value }, 12, NORMAL, c.muted, LEFT);
    }
    yy += ((6 + cols - 1) / cols) * 80 + 8;
    let ctx_cap = s.setting_fields.iter().find(|f| f.path == "llm.maxContextLength").map(|f| f.value.as_str()).unwrap_or("—");
    let out_cap = s.setting_fields.iter().find(|f| f.path == "llm.maxResponseTokens").map(|f| f.value.as_str()).unwrap_or("—");
    let daily_bud = s.setting_fields.iter().find(|f| f.path == "budget.dailyLimitUSD").map(|f| f.value.as_str()).unwrap_or("—");
    let b = r(a.x, yy, a.w, 158);
    p.panel(b, 8, c.line_light, c.surface);
    p.text(r(b.x + 14, b.y + 10, b.w - 28, 23), tr("限额与预算摘要"), 13, SEMIBOLD, c.ink, LEFT);
    p.text(r(b.x + 14, b.y + 38, b.w - 28, 22), &crate::i18n::ui_format!("Token 与上下文：容量 {ctx_cap} · 输出预留 {out_cap}", "Context window {ctx_cap} · Output reserve {out_cap}", "Kontextfenster {ctx_cap} · Ausgabereserve {out_cap}"), 11, NORMAL, c.sub, LEFT);
    p.text(r(b.x + 14, b.y + 65, b.w - 28, 22), &crate::i18n::ui_format!("消费与用量上限：每日费用上限 ${daily_bud}", "Daily spending limit ${daily_bud}", "Tägliches Ausgabenlimit ${daily_bud}"), 11, NORMAL, c.sub, LEFT);
    let bw = (b.w - 36) / 2;
    ui::pill_btn(p, s, c, r(b.x + 14, b.y + 108, bw, 32), SettingCategory("context".into()), None, tr("调整 Token 分配"), false);
    ui::pill_btn(p, s, c, r(b.x + 22 + bw, b.y + 108, bw, 32), SettingCategory("budget".into()), None, tr("调整累计限额"), false);
    b.bottom() + 12
}

fn render_theme_presets(p: &mut Canvas, s: &mut State, c: Colors, a: R, y: i32) -> i32 {
    p.text(r(a.x, y, a.w, 22), tr("深浅色、强调色、背景色和焦点描边。配色同步到 App 与 VM。"), 12, NORMAL, c.muted, LEFT);
    let y = y + 30;
    let b = r(a.x, y, a.w, 675);
    p.panel(b, 9, c.line_light, c.surface);
    let x = b.x + 20;
    let w = b.w - 40;
    p.icon("palette", r(x, y + 20, 16, 16), c.sub);
    p.text(r(x + 24, y + 15, w - 24, 25), tr("外观"), 14, SEMIBOLD, c.ink, LEFT);
    p.text(r(x, y + 49, w, 22), tr("界面风格"), 13, MEDIUM, c.sub, LEFT);
    if let Some(field) = s.setting_fields.iter().find(|f| f.path == "theme.frontend").cloned() {
        select(p, s, c, r(x, y + 73, w, 38), &field);
    }
    p.text(r(x, y + 116, w, 21), tr("选择默认启动的界面风格。"), 12, NORMAL, c.muted, LEFT);
    let y = y + 135;
    p.text(r(x, y + 10, w, 23), tr("聊天内容宽度"), 13, MEDIUM, c.sub, LEFT);
    if let Some(field) = s.setting_fields.iter().find(|f| f.path == "theme.contentWidth").cloned() {
        range(p, s, c, r(x, y + 27, w, 32), &field);
    }
    p.text(r(x, y + 57, w, 22), tr("专业布局的消息、工具卡片和输入区共用此宽度，小窗口自动适配。"), 12, NORMAL, c.muted, LEFT);
    p.text(r(x, y + 87, w, 22), tr("信息密度"), 13, MEDIUM, c.sub, LEFT);
    if let Some(field) = s.setting_fields.iter().find(|f| f.path == "theme.density").cloned() {
        select(p, s, c, r(x, y + 113, w, 36), &field);
    }
    let bw = (w - 12) / 3;
    p.text(r(x, y + 156, w, 22), tr("全局焦点描边"), 13, MEDIUM, c.sub, LEFT);
    let toggle = r(x, y + 183, 42, 22);
    ui::link(s, toggle, SettingToggle("theme.focusOutlines".into(), !s.focus_outlines));
    p.toggle_switch(toggle, s.focus_outlines, c);
    p.text(r(x, y + 211, w, 22), tr("使用强调色标示当前焦点，立即应用到各窗口。"), 11, NORMAL, c.muted, LEFT);
    p.text(r(x, y + 240, w, 22), tr("外观模式"), 12, MEDIUM, c.ink, LEFT);
    for (i, (mode, title)) in [("system", tr("跟随系统")), ("light", tr("浅色")), ("dark", tr("深色"))].into_iter().enumerate() {
        let control = r(x + i as i32 * (bw + 6), y + 266, bw, 35);
        let active = s.theme_mode == mode;
        let hot = ui::link(s, control, SettingThemeMode(mode));
        p.panel(control, 6, if active { c.accent } else { c.line }, if active { c.active } else if hot { c.hover } else { c.bg });
        let start = control.x + (bw - p.width_of(title, 13, NORMAL) - 20).max(0) / 2;
        p.icon(["device-desktop", "sun", "moon"][i], r(start, control.y + 10, 14, 14), c.sub);
        p.text(r(start + 20, control.y, control.right() - start - 20, 35), title, 13, if active { SEMIBOLD } else { NORMAL }, c.sub, LEFT);
    }
    for (i, (title, path, current, presets)) in [
        (tr("强调色"), "theme.accentColor", s.accent, [0x4f8cff, 0x00b894, 0xe17055, 0x0984e3, 0x00cec9, 0xe84393]),
        (tr("背景色"), "theme.backgroundColor", s.bg_color, [0xf5f7fa, 0xf0f5ff, 0xf0fff4, 0xfff5f5, 0x1a1a2e, 0x1e1e1e]),
    ].into_iter().enumerate() {
        let yy = y + 310 + i as i32 * 64;
        p.text(r(x, yy, w, 19), title, 12, MEDIUM, c.ink, LEFT);
        let bw = (w / 3).clamp(48, 92);
        let edit = r(x, yy + 25, bw, 30);
        let target = InlineTarget::Setting(path.into(), false);
        let hex = format!("#{current:06x}");
        ui::link(s, edit, InlineFocus(target.clone(), hex.clone()));
        p.panel(edit, 6, c.line, c.bg);
        if s.inline_target == Some(target) { s.inline_rect = r(edit.x + 4, edit.y + 6, edit.w - 8, 18); }
        else { p.text(edit, &hex, 11, NORMAL, c.ink, CENTER); }
        let step = ((w - bw - 6) / 6).clamp(12, 32);
        let size = (step - 3).clamp(9, 24);
        for (j, color) in presets.into_iter().enumerate() {
            let dot = r(edit.right() + 6 + j as i32 * step, edit.y + (edit.h - size) / 2, size, size);
            ui::link(s, dot, if i == 0 { Accent(color) } else { SettingBgColor(color) });
            p.panel(dot, size / 2, if color == current { c.ink } else { c.line }, color);
        }
    }
    p.text(r(x, y + 440, w, 20), tr("推荐配色方案（浅色 / 深色）"), 12, MEDIUM, c.ink, LEFT);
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
        let swatch = r(x + i as i32 * step, y + 465, (step - 4).max(8), 24);
        ui::link(s, swatch, SettingScheme(accent, background));
        p.panel(swatch, 5, c.line, background);
        p.round(r(swatch.x + 1, swatch.y + 1, swatch.w / 2, 22), 4, accent);
    }
    ui::pill_btn(p, s, c, r(x, y + 498, 138, 28), SettingsSectionAction("theme".into(), "custom-css".into(), String::new()), Some("code"), tr("编辑自定义 CSS"), false);
    b.bottom() + 10
}
