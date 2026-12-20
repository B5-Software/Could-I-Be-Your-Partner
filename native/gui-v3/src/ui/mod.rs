// SPDX-License-Identifier: GPL-3.0-or-later
//! 1:1 V2 Precision Engineering shell in pure Rust (Win32 + GDI + tiny-skia).
//! Exact tokens, layout geometry, typography, icons, and chrome from
//! src/renderer/css/frontend-v2.css, index.html, and core/frontend-shell.ts.
pub mod chat;
pub mod code;
mod context;
pub mod diagnostics;
pub mod dock;
pub mod form;
pub mod interaction;
pub mod modals;
pub mod panels;
pub mod rich_section;
pub mod settings;
pub mod workspace;

use crate::i18n::tr;
use crate::{paint::*, state::*};
use Action::*;

pub const IDEAS: [(&str, &str, &str); 4] = [
    ("search", "搜索新闻", "帮我搜索一下最新的科技新闻"),
    ("photo", "生成图片", "帮我生成一张风景图片"),
    ("list-check", "待办事项", "帮我创建一个待办事项列表"),
    ("code", "编写代码", "帮我写一段JavaScript代码"),
];

pub const PALETTE_ITEMS: &[(&str, &str, Page)] = &[
    ("Chat", "messages", Page::Chat),
    ("Code", "code", Page::Code),
    ("SuperAgent", "sitemap", Page::SuperAgent),
    ("量化", "chart-line", Page::Quant),
    ("Babe", "heart", Page::Babe),
    ("触发", "bolt", Page::Automation),
    ("工具", "briefcase-2", Page::Tools),
    ("技能", "bulb", Page::Skills),
    ("知识库", "database", Page::Knowledge),
    ("记忆", "brain", Page::Memory),
    ("设置", "settings", Page::Settings),
    ("关于", "info-circle", Page::About),
];

pub const WINDOW_TOOLS: &[(&str, &str, &str)] = &[
    ("skill-editor", "Skill 编辑器", "code"),
    ("automation-editor", "自动化编辑器", "bolt"),
    ("cipypcad", "CIPYP-CAD 二维制图", "geometry"),
    ("pcbeda", "PCB-EDA 电路设计", "cpu"),
    ("vm-file-manager", "VM 文件管理", "folder"),
    ("vm-desktop", "VM 图形桌面", "device-desktop"),
    ("sanguosha", "三国杀", "device-gamepad-2"),
    ("flyingflower", "飞花令", "sparkles"),
    ("undercover", "谁是卧底", "spy"),
    ("idiom", "成语接龙", "book"),
    ("guesscharacter", "猜人物", "bulb"),
    ("voice-bar", "语音控制条", "microphone"),
];

pub fn link(s: &mut State, b: R, id: Action) -> bool {
    let hover = b.hit(s.mouse.0, s.mouse.1);
    s.hits.push((b, id));
    hover
}

pub fn clip_hits(s: &mut State, from: usize, area: R) {
    for (b, _) in &mut s.hits[from..] {
        let x = b.x.max(area.x);
        let y = b.y.max(area.y);
        *b = r(x, y, (b.right().min(area.right()) - x).max(0), (b.bottom().min(area.bottom()) - y).max(0));
    }
}

pub fn icon_btn(
    p: &mut Canvas,
    s: &mut State,
    c: Colors,
    b: R,
    id: Action,
    ic: &'static str,
    size: i32,
) {
    let close = id == Close;
    let hover = link(s, b, id);
    if hover {
        p.round(b, if close { 0 } else { 6 }, if close { 0xe81123 } else { c.hover });
    }
    p.icon(
        ic,
        b.center(size),
        if hover && close {
            0xffffff
        } else if hover {
            c.ink
        } else {
            c.sub
        },
    );
}

#[allow(clippy::too_many_arguments)]
pub fn pill_btn(
    p: &mut Canvas,
    s: &mut State,
    c: Colors,
    b: R,
    id: Action,
    ic: Option<&'static str>,
    text: &str,
    primary: bool,
) {
    let hot = link(s, b, id);
    if primary {
        let bg = if hot {
            mix_color(c.primary, c.bg, 0.14)
        } else {
            c.primary
        };
        p.round(b, 7, bg);
    } else {
        p.panel(
            b,
            7,
            if hot { mix_color(c.ink, c.line, 0.76) } else { c.line },
            if hot { c.hover } else { c.surface },
        );
    }
    let ink = if primary { c.primary_fg } else { c.ink };
    if let Some(name) = ic {
        let tw = p.width_of(text, 12, MEDIUM);
        let total = 14 + 6 + tw;
        let sx = b.x + (b.w - total).max(12) / 2;
        p.icon(name, r(sx, b.y + (b.h - 14) / 2, 14, 14), ink);
        p.text(r(sx + 20, b.y, (b.right() - sx - 22).max(10), b.h), text, 12, MEDIUM, ink, LEFT);
    } else {
        p.text(b, text, 12, MEDIUM, ink, CENTER);
    }
}

pub fn label(p: &mut Canvas, a: R, text: &str, size: i32, color: Ink) {
    p.text(a, text, size, NORMAL, color, LEFT);
}

/// Exact V2 38px precision titlebar (frontend-v2.css:84-180).
fn titlebar(p: &mut Canvas, s: &mut State, c: Colors, w: i32, max: bool) {
    p.fill(r(0, 0, w, 38), c.shell);
    p.fill(r(0, 37, w, 1), c.line_light);

    // Left: 28x28 sidebar toggle + tracked uppercase app title
    icon_btn(p, s, c, r(10, 5, 28, 28), Fold, "layout-sidebar", 15);
    p.tracked_text(
        r(46, 0, 260, 38),
        "COULD I BE YOUR PARTNER",
        11,
        SEMIBOLD,
        c.muted,
        LEFT,
        1,
        false,
    );

    // Center: active session title
    let title = if s.page == Page::Chat && s.temp {
        tr("临时会话 · 不保存历史")
    } else {
        match s.page {
            Page::Chat | Page::Babe | Page::Code => {
                if s.title.is_empty() || s.title == "新对话" {
                    tr("未命名会话")
                } else {
                    &s.title
                }
            }
            _ if s.title == "新对话" => tr("新对话"),
            _ => &s.title,
        }
    };
    // Right window controls: OSK + Min + Max + Close (40x38 each)
    let x_close = w - 40;
    let x_max = x_close - 40;
    let x_min = x_max - 40;
    let x_osk = x_min - 40;
    let remote = !s.remote_url.is_empty();
    let local_w = 60;
    let remote_w = 72;
    let sw_w = local_w + remote_w + 4;
    let sw_x = x_osk - 8 - sw_w;
    let title_disp = if title.is_empty() { tr("未命名会话").to_owned() } else { title.to_owned() };
    let margin = (w - sw_x).max(260) + 12;
    let cw = (w - margin * 2).max(160);
    let title_rect = r((w - cw) / 2, 0, cw, 38);
    if matches!(s.page, Page::Chat | Page::Babe | Page::Code) {
        if s.inline_target == Some(InlineTarget::SessionTitle) {
            s.inline_rect = r(title_rect.x + 12, title_rect.y + 9, title_rect.w - 24, 20);
            p.panel(r(title_rect.x + 6, title_rect.y + 6, title_rect.w - 12, 26), 6, c.accent, c.surface);
        } else {
            let ht = link(s, title_rect, InlineFocus(InlineTarget::SessionTitle, s.title.clone()));
            if ht {
                p.round(r(title_rect.x + 12, title_rect.y + 6, title_rect.w - 24, 26), 6, c.hover);
            }
            p.text(title_rect, &title_disp, 12, MEDIUM, if ht { c.ink } else { c.sub }, CENTER);
        }
    } else {
        p.text(title_rect, &title_disp, 12, MEDIUM, c.sub, CENTER);
    }

    icon_btn(p, s, c, r(x_osk, 0, 40, 38), OpenOsk, "keyboard", 14);
    icon_btn(p, s, c, r(x_min, 0, 40, 38), Min, "minus", 13);
    icon_btn(
        p,
        s,
        c,
        r(x_max, 0, 40, 38),
        Max,
        if max { "squares" } else { "square" },
        11,
    );
    icon_btn(p, s, c, r(x_close, 0, 40, 38), Close, "x", 13);

    // Segmented connection switcher: [Local | Remote]
    let sw = r(sw_x, 6, sw_w, 26);
    p.panel(sw, 6, c.line, c.surface);

    let lb = r(sw.x + 2, sw.y + 2, local_w, 22);
    let h_loc = link(s, lb, RemoteDisconnect);
    if !remote {
        p.shadow_sm(lb, 4, c.dark);
        p.round(lb, 4, c.canvas_or_card());
    } else if h_loc {
        p.round(lb, 4, c.hover);
    }
    let l_ink = if !remote { c.ink } else { c.muted };
    p.icon("device-desktop", r(lb.x + 7, lb.y + 5, 12, 12), l_ink);
    p.text(r(lb.x + 23, lb.y, lb.w - 26, lb.h), "Local", 11, MEDIUM, l_ink, LEFT);

    let rb = r(lb.right(), sw.y + 2, remote_w, 22);
    let h_rem = link(s, rb, OpenModal(Modal::Remote));
    if remote {
        p.shadow_sm(rb, 4, c.dark);
        p.round(rb, 4, c.canvas_or_card());
    } else if h_rem {
        p.round(rb, 4, c.hover);
    }
    let r_ink = if remote { c.ink } else { c.muted };
    p.icon("world", r(rb.x + 7, rb.y + 5, 12, 12), r_ink);
    p.text(r(rb.x + 23, rb.y, rb.w - 26, rb.h), "Remote", 11, MEDIUM, r_ink, LEFT);
}

trait CanvasBg {
    fn canvas_or_card(&self) -> Ink;
}
impl CanvasBg for Colors {
    fn canvas_or_card(&self) -> Ink {
        self.bg
    }
}

/// Exact V2 single-layer collapsible sidebar (264px default, frontend-v2.css:225-802).
fn sidebar(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32) {
    let top = 38;
    p.fill(r(0, top, w, h - top), c.side);
    p.fill(r(w - 1, top, 1, h - top), c.line_light);

    // Header (44px): real icon.png (18x18, r=4) + bold CIBYP + right collapse btn
    p.draw_app_logo(r(12, top + 13, 18, 18), 4);
    p.text(r(38, top + 8, 120, 28), "CIBYP", 13, BOLD, c.ink, LEFT);
    icon_btn(p, s, c, r(w - 36, top + 9, 26, 26), Fold, "layout-sidebar", 15);

    // Top controls block: padding 2px 10px 10px, gap 8px
    let ty = top + 46;

    // 1. "+ 新对话" (neutral white card with hairline border & shadow-sm, NOT blue!)
    let nb = r(10, ty, w - 20, 32);
    let h_new = link(s, nb, New);
    p.shadow_sm(nb, 7, c.dark);
    p.panel(
        nb,
        7,
        if h_new { mix_color(c.ink, c.line, 0.76) } else { c.line },
        c.bg,
    );
    p.icon("plus", r(nb.x + 10, nb.y + 9, 14, 14), c.ink);
    p.text(r(nb.x + 33, nb.y, nb.w - 42, nb.h), tr("新对话"), 12, MEDIUM, c.ink, LEFT);

    // 2. Search bar + Ctrl K mono chip
    let sb = r(10, ty + 40, w - 20, 30);
    if s.searching && !s.palette_open {
        p.panel(sb, 7, c.accent, c.bg);
        p.icon("search", r(sb.x + 10, sb.y + 7, 15, 15), c.muted);
        s.search = r(sb.x + 33, sb.y + 6, sb.w - 62, 18);
        icon_btn(p, s, c, r(sb.right() - 26, sb.y + 3, 24, 24), Search, "x", 12);
    } else {
        let h_s = link(s, sb, Search);
        p.panel(sb, 7, c.line_light, if h_s { c.hover } else { c.surface });
        p.icon("search", r(sb.x + 10, sb.y + 7, 15, 15), c.muted);
        p.text(r(sb.x + 33, sb.y, sb.w - 92, sb.h), tr("搜索会话"), 12, NORMAL, c.muted, LEFT);
        let kb = r(sb.right() - 50, sb.y + 5, 44, 20);
        let h_k = link(s, kb, OpenModal(Modal::Palette));
        p.panel(kb, 4, if h_k { mix_color(c.ink, c.line, 0.75) } else { c.line }, c.bg);
        p.mono_text(kb, "Ctrl K", 10, NORMAL, if h_k { c.ink } else { c.muted }, CENTER);
    }

    // 3. Segmented Mode Switcher: Chat | Code | Babe
    let seg = r(10, ty + 78, w - 20, 30);
    p.panel(seg, 7, c.line_light, c.raised);
    let cw = (seg.w - 6) / 3;
    for (i, (m, ic, lbl)) in [
        ("chat", "messages", "Chat"),
        ("code", "code", "Code"),
        ("babe", "heart", "Babe"),
    ]
    .into_iter()
    .enumerate()
    {
        let mb = r(seg.x + 2 + i as i32 * (cw + 1), seg.y + 2, cw, 26);
        let active = match s.page {
            Page::Chat => m == "chat",
            Page::Code => m == "code",
            Page::Babe => m == "babe",
            _ => false,
        };
        let hot = link(s, mb, Mode(m.into()));
        if active {
            p.shadow_sm(mb, 5, c.dark);
            p.round(mb, 5, c.bg);
        } else if hot {
            p.round(mb, 5, c.hover);
        }
        let ink = if active { c.ink } else { c.sub };
        let tw = p.width_of(lbl, 12, MEDIUM);
        let sx = mb.x + (mb.w - (13 + 5 + tw)) / 2;
        p.icon(ic, r(sx, mb.y + 6, 13, 13), ink);
        p.text(
            r(sx + 18, mb.y, tw + 4, mb.h),
            lbl,
            12,
            if active { MEDIUM } else { NORMAL },
            ink,
            LEFT,
        );
    }

    // 4. Workspace pill
    let wb = r(10, ty + 116, w - 20, 30);
    let h_w = link(s, wb, WorkspacePick);
    if h_w {
        p.panel(wb, 7, c.line, c.hover);
    } else {
        p.stroke_round(wb, 7, 1.0, c.line_light);
    }
    p.icon("folder", r(wb.x + 10, wb.y + 7, 15, 15), if h_w { c.ink } else { c.sub });
    let ws_name = if s.workspace.is_empty() {
        tr("打开工作区")
    } else {
        std::path::Path::new(&s.workspace)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&s.workspace)
    };
    let rt_lbl = if s.runtime_label.is_empty() {
        tr("本机")
    } else {
        tr(&s.runtime_label)
    };
    let badge_w = p.width_of(rt_lbl, 9, NORMAL) + 10;
    p.text(r(wb.x + 34, wb.y, wb.w - 34 - badge_w - 22, wb.h), ws_name, 12, MEDIUM, c.ink, LEFT);
    let rt_r = r(wb.right() - 20 - badge_w, wb.y + 6, badge_w, 18);
    p.round(rt_r, 4, c.raised);
    p.text(rt_r, rt_lbl, 9, NORMAL, c.muted, CENTER);
    p.icon("external-link", r(wb.right() - 16, wb.y + 9, 12, 12), c.muted);

    // Divider under sidebar top block
    let mut ny = ty + 156;
    p.fill(r(0, ny, w, 1), c.line_light);
    ny += 8;

    // Nav rail — exact V2 DOM order (frontend-v2.css:502-512)
    if s.more_nav_open {
        ny = nav_row(p, s, c, w, ny, Page::Tools, "briefcase-2", tr("工具"));
        ny = nav_row(p, s, c, w, ny, Page::SuperAgent, "sitemap", "SuperAgent");
        ny = nav_row(p, s, c, w, ny, Page::Quant, "chart-line", tr("量化"));
        ny = nav_row(p, s, c, w, ny, Page::Skills, "bulb", tr("技能"));
        ny = nav_row(p, s, c, w, ny, Page::Knowledge, "database", tr("知识库"));
        ny = nav_row(p, s, c, w, ny, Page::Memory, "brain", tr("记忆"));
        ny = nav_row(p, s, c, w, ny, Page::Automation, "bolt", tr("触发"));
    } else {
        ny = nav_row(p, s, c, w, ny, Page::SuperAgent, "sitemap", "SuperAgent");
        ny = nav_row(p, s, c, w, ny, Page::Quant, "chart-line", tr("量化"));
        ny = nav_row(p, s, c, w, ny, Page::Automation, "bolt", tr("触发"));
    }
    // "工具与能力" toggle row
    let more_b = r(10, ny, w - 20, 30);
    let h_m = link(s, more_b, MoreNav);
    if h_m {
        p.round(more_b, 6, c.hover);
    }
    p.icon("layout-dashboard", r(20, ny + 7, 15, 15), if h_m { c.sub } else { c.muted });
    p.text(r(44, ny, w - 82, 30), tr("工具与能力"), 12, MEDIUM, if h_m { c.sub } else { c.muted }, LEFT);
    p.icon(
        if s.more_nav_open { "chevron-up" } else { "chevron-down" },
        r(w - 30, ny + 9, 12, 12),
        c.muted,
    );
    ny += 38;

    p.fill(r(10, ny, w - 20, 1), c.line_light);
    ny += 10;

    // 活跃会话 section header
    p.text(r(20, ny, w - 62, 20), tr("活跃会话"), 11, SEMIBOLD, c.muted, LEFT);
    icon_btn(p, s, c, r(w - 32, ny - 1, 22, 22), Nav(Page::History), "history", 13);
    ny += 24;

    let footer_y = h - 43;
    let live_items: Vec<usize> = s
        .visible_sessions()
        .into_iter()
        .filter(|&i| s.sessions[i].live || s.sessions[i].id == s.key)
        .collect();
    let recent_items: Vec<usize> = s
        .visible_sessions()
        .into_iter()
        .filter(|&i| !s.sessions[i].live && s.sessions[i].id != s.key)
        .collect();
    let max_rows = ((footer_y - ny - 8) / 32).max(1) as usize;
    s.list_offset = s.list_offset.min(live_items.len().saturating_sub(max_rows));

    let mut drawn_rows = 0usize;
    if live_items.is_empty() && recent_items.is_empty() {
        p.text(
            r(20, ny + 4, w - 40, 24),
            if s.searching {
                tr("没有匹配的会话")
            } else if s.online {
                tr("未命名会话")
            } else {
                tr("正在连接…")
            },
            12,
            NORMAL,
            c.muted,
            LEFT,
        );
    } else {
        for &idx in live_items.iter().skip(s.list_offset).take(max_rows) {
            let it = s.sessions[idx].clone();
            let rb = r(10, ny, w - 20, 30);
            let hot = link(s, rb, Pick(idx));
            let active = it.id == s.key && matches!(s.page, Page::Chat | Page::Code | Page::Babe);
            if active {
                p.round(rb, 6, c.active);
            } else if hot {
                p.round(rb, 6, c.hover);
            }
            let ink = if active { c.ink } else { c.sub };
            p.text(
                r(rb.x + 10, rb.y, rb.w - if it.busy || hot { 26 } else { 14 }, rb.h),
                &it.title,
                12,
                if active { MEDIUM } else { NORMAL },
                ink,
                LEFT,
            );
            if it.busy {
                p.round(r(rb.right() - 16, rb.y + 12, 6, 6), 3, c.green);
            } else if it.temp {
                let tb = r(rb.right() - 36, rb.y + 7, 26, 16);
                p.round(tb, 4, c.raised);
                p.text(tb, tr("临时"), 9, NORMAL, c.muted, CENTER);
            } else if hot {
                let xb = r(rb.right() - 22, rb.y + 6, 18, 18);
                link(s, xb, CloseSession(idx));
                p.icon("x", xb.center(11), c.muted);
            }
            if hot {
                s.chat_ext.hovered_session = Some(idx);
                s.chat_ext.hovered_tab_y = rb.y;
            }
            ny += 32;
            drawn_rows += 1;
        }
        // 更早的对话 — only shown when non-live history items exist or search is active (V2 parity)
        if (!recent_items.is_empty() || s.searching) && drawn_rows + 2 < max_rows {
            ny += 8;
            p.text(r(20, ny, w - 40, 20), tr("更早的对话"), 11, SEMIBOLD, c.muted, LEFT);
            ny += 22;
            for &idx in recent_items.iter().take(max_rows.saturating_sub(drawn_rows + 1)) {
                if ny + 29 > footer_y {
                    break;
                }
                let it = s.sessions[idx].clone();
                let rb = r(10, ny, w - 20, 29);
                let hot = link(s, rb, Pick(idx));
                if hot {
                    p.round(rb, 6, c.hover);
                }
                p.text(
                    r(rb.x + 10, rb.y, rb.w - 18, rb.h),
                    &it.title,
                    12,
                    NORMAL,
                    if hot { c.ink } else { c.sub },
                    LEFT,
                );
                ny += 30;
            }
        }
    }

    // Sticky Footer: 待办 | 设置 | 关于 (exact V2 height=43, neutral active)
    p.fill(r(0, footer_y, w, 1), c.line_light);
    p.fill(r(0, footer_y + 1, w - 1, 42), c.side);
    let footer = [
        (ToggleDrawer(Drawer::Todo), "list-check", tr("待办"), s.drawer == Drawer::Todo),
        (Nav(Page::Settings), "settings", tr("设置"), s.page == Page::Settings),
        (Nav(Page::About), "info-circle", tr("关于"), s.page == Page::About),
    ];
    let widths = footer.each_ref().map(|item| p.width_of(item.2, 12, MEDIUM) + 24);
    let extra = (w - 28 - widths.iter().sum::<i32>()) / 3;
    let mut x = 10;
    for (i, (act, ic, lbl, active)) in footer.into_iter().enumerate() {
        let fb = r(x, footer_y + 7, widths[i] + extra, 30);
        x = fb.right() + 4;
        let hot = link(s, fb, act);
        if active {
            p.round(fb, 6, c.active);
        } else if hot {
            p.round(fb, 6, c.hover);
        }
        let ink = if active || hot { c.ink } else { c.sub };
        let tw = widths[i] - 24;
        let icon_width = if tw + 18 <= fb.w { 18 } else { 0 };
        let sx = fb.x + ((fb.w - icon_width - tw) / 2).max(0);
        if icon_width > 0 { p.icon(ic, r(sx, fb.y + 8, 13, 13), ink); }
        p.text(
            r(sx + icon_width, fb.y, (tw + 4).min(fb.right() - sx - icon_width), 30),
            lbl,
            12,
            if active { MEDIUM } else { NORMAL },
            ink,
            LEFT,
        );
        if i == 1 && s.chat_ext.update_ready {
            p.round(r(fb.right() - 9, fb.y + 6, 6, 6), 3, c.accent);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn nav_row(
    p: &mut Canvas,
    s: &mut State,
    c: Colors,
    w: i32,
    y: i32,
    pg: Page,
    ic: &'static str,
    lbl: &str,
) -> i32 {
    let rb = r(10, y, w - 20, 31);
    let active = s.page == pg;
    let hot = link(s, rb, Nav(pg));
    if active {
        p.round(rb, 6, c.active);
        p.round(r(rb.x, rb.y + 6, 2, 19), 1, c.accent);
    } else if hot {
        p.round(rb, 6, c.hover);
    }
    let ink = if active || hot { c.ink } else { c.sub };
    p.icon(ic, r(20, y + 8, 15, 15), ink);
    p.text(
        r(44, y, w - 64, 31),
        lbl,
        12,
        if active { SEMIBOLD } else { NORMAL },
        ink,
        LEFT,
    );
    y + 33
}

pub fn render(p: &mut Canvas, s: &mut State, max: bool, snap: bool) {
    let w = logical(p.width, p.dpi);
    let h = logical(p.height, p.dpi);
    let c = colors_with_background(s.dark, s.accent, s.bg_color);
    let hide_chrome = s.page == Page::Code && s.code_immersive;
    let title_h = if hide_chrome { 0 } else { 38 };
    let target_side = if hide_chrome || s.collapsed || (w < 900 && !s.narrow_open) {
        0
    } else {
        s.sidebar.clamp(228, 380)
    };
    let side_w = if snap {
        s.anim.sidebar_w = target_side as f32;
        target_side
    } else {
        (s.anim.sidebar_w.round() as i32).clamp(0, 380)
    };
    let todo_target = if s.drawer == Drawer::Todo && w > 820 { 1.0 } else { 0.0 };
    if snap {
        s.anim.todo_t = todo_target;
        s.anim.inspector_w = if s.inspector_open && w > 900 { 308.0 } else { 0.0 };
        s.anim.code_ai_w = if s.code_ai_open && w > 640 { 396.0 } else { 0.0 };
        s.anim.popover_t = if s.popover != Popover::None { 1.0 } else { 0.0 };
        s.anim.modal_t = if s.modal != Modal::None { 1.0 } else { 0.0 };
        if s.modal == Modal::None {
            s.anim.closing_modal = None;
        }
        s.anim.effort_pos = s.effort_ratio();
    }
    let dock_w = if s.dock.active != crate::ui_types::DockPanel::None && w > 880 {
        360.min(w * 34 / 100)
    } else {
        0
    };
    let drawer_w = if w > 820 { (320.0 * s.anim.todo_t).round() as i32 } else { 0 };
    let right_w = drawer_w + dock_w;

    s.hits.clear();
    s.drawn = 0;
    s.input = R::default();
    if !s.searching && s.modal != Modal::Palette && s.popover != Popover::Model {
        s.search = R::default();
    }
    s.inline_rect = R::default();
    s.record.rect = R::default();
    s.chat_ext.hovered_session = None;
    s.chat_ext.context_anchor = R::default();

    p.fill(r(0, 0, w, h), c.bg);

    let main_area = r(side_w, title_h, (w - side_w - right_w).max(200), (h - title_h).max(200));

    match s.page {
        Page::Chat | Page::Babe => chat::render(p, s, c, main_area, snap),
        Page::Code => code::render(p, s, c, main_area, snap),
        Page::SuperAgent => workspace::render_superagent(p, s, c, main_area, snap),
        Page::Quant => workspace::render_quant(p, s, c, main_area, snap),
        Page::Tools => panels::render_tools(p, s, c, main_area),
        Page::Skills => panels::render_skills(p, s, c, main_area),
        Page::Knowledge => panels::render_knowledge(p, s, c, main_area),
        Page::Memory => panels::render_memory(p, s, c, main_area),
        Page::Automation => panels::render_automation(p, s, c, main_area),
        Page::History => panels::render_history(p, s, c, main_area),
        Page::Settings => settings::render(p, s, c, main_area),
        Page::About => panels::render_about(p, s, c, main_area),
    }
    if !snap && s.animations && s.anim.page_fade < 0.99 {
        p.layer(main_area, 0, c.bg, ((1.0 - s.anim.page_fade) * 150.0) as u8);
    }

    if dock_w > 0 {
        let dx = w - drawer_w - dock_w;
        dock::render_dock_panel(p, s, c, r(dx, title_h, dock_w, h - title_h));
    }
    if drawer_w > 0 {
        let slide_x = w - drawer_w;
        p.with_clip(r(slide_x, title_h, drawer_w, h - title_h), |p| {
            panels::render_drawer(p, s, c, r(slide_x, title_h, 320, h - title_h));
        });
    }
    if side_w > 0 {
        let side_full = s.sidebar.clamp(228, 380);
        p.with_clip(r(0, title_h, side_w, h - title_h), |p| {
            sidebar(p, s, c, side_full, h);
        });
    }
    if !hide_chrome {
        titlebar(p, s, c, w, max);
    }
    // Minimized dock panel tabs pill strip
    if !s.dock.minimized.is_empty() {
        let mut mx = side_w + 14;
        let my = h - 30;
        let mins = s.dock.minimized.clone();
        for panel in mins {
            let lbl = match panel {
                crate::ui_types::DockPanel::Cas => tr("CAS 数学"),
                crate::ui_types::DockPanel::Canvas => tr("画布"),
                crate::ui_types::DockPanel::Spreadsheet => tr("表格"),
                crate::ui_types::DockPanel::None => continue,
            };
            let bw = p.width_of(lbl, 11, MEDIUM) + 22;
            pill_btn(p, s, c, r(mx, my, bw, 24), DockOpen(panel), None, lbl, false);
            mx += bw + 6;
        }
    }
    context::render_popovers(p, s, c, w, h, side_w);
    diagnostics::render_overlay(p, s, c, w, h);

    // Active or fading-out centered V2 modal
    let modal_kind = if s.modal != Modal::None {
        s.modal
    } else {
        s.anim.closing_modal.unwrap_or(Modal::None)
    };
    modals::render_modal(p, s, c, w, h, modal_kind, s.anim.modal_t);

    s.hover = s.hit(s.mouse.0, s.mouse.1);
}

pub fn scroll(p: &mut Canvas, s: &mut State, delta: i32) {
    if s.modal == Modal::None && s.chat_ext.context_anchor.hit(s.mouse.0, s.mouse.1) {
        s.chat_ext.context_scroll = (s.chat_ext.context_scroll - delta / 2).max(0);
        return;
    }
    if s.modal == Modal::SettingsAssistant {
        s.page_scroll = (s.page_scroll + delta / 2).max(0);
        return;
    }
    if s.modal == Modal::TaskManager {
        s.monitor_scroll = (s.monitor_scroll - delta / 2).max(0);
        return;
    }
    if s.modal == Modal::Terminal && s.term_viewport.hit(s.mouse.0, s.mouse.1) {
        if let Some(scr) = s.term_screens.get_mut(&s.terminal_selected) {
            scr.scroll_lines(if delta > 0 { 3 } else { -3 });
        }
        return;
    }
    if s.modal == Modal::Form {
        s.form.scroll = (s.form.scroll - delta / 2).max(0);
        return;
    }
    if s.modal == Modal::Interaction {
        s.interaction.scroll = (s.interaction.scroll - delta / 2).max(0);
        return;
    }
    if s.modal == Modal::ImagePreview {
        s.media.zoom = (s.media.zoom * if delta > 0 { 1.15 } else { 0.87 }).clamp(0.2, 6.0);
        return;
    }
    if matches!(s.modal, Modal::Downloads | Modal::MessageManager | Modal::ToolsGroup | Modal::Attachments | Modal::Windows | Modal::QuantSub | Modal::SubAgent) {
        s.page_scroll = (s.page_scroll - delta / 2).max(0);
        return;
    }
    if s.modal != Modal::None {
        return;
    }
    if s.page == Page::Settings {
        if s.setting_rail_rect.hit(s.mouse.0, s.mouse.1) {
            s.setting_rail_scroll = (s.setting_rail_scroll - delta / 2).clamp(0, s.setting_rail_max);
            return;
        }
        if s.setting_content_rect.hit(s.mouse.0, s.mouse.1) {
            s.setting_content_scroll = (s.setting_content_scroll - delta / 2).clamp(0, s.setting_content_max);
            return;
        }
    }
    if s.mouse.0 < s.sidebar && !s.collapsed {
        let count = s.visible_sessions().len();
        s.list_offset = s
            .list_offset
            .saturating_add_signed((-delta / 34) as isize)
            .min(count);
        return;
    }
    if s.popover == Popover::Model {
        s.model_offset = s
            .model_offset
            .saturating_add_signed((-delta / 50) as isize)
            .min(s.session_model_entries.len().max(s.models.len()).saturating_sub(6));
        return;
    }
    if s.page == Page::SuperAgent && s.super_detail_rect.hit(s.mouse.0, s.mouse.1) {
        s.super_detail_scroll = (s.super_detail_scroll + delta / 2).max(0);
    } else if s.page == Page::SuperAgent && s.super_inspector_rect.hit(s.mouse.0, s.mouse.1) {
        s.super_inspector_scroll = (s.super_inspector_scroll - delta / 2).max(0);
    } else if s.page == Page::Code && s.code_tree_rect.hit(s.mouse.0, s.mouse.1) {
        s.code_tree_scroll = (s.code_tree_scroll - delta / 2).max(0);
    } else if matches!(s.page, Page::Chat | Page::Babe) || (s.page == Page::Code && s.chat.hit(s.mouse.0, s.mouse.1)) {
        chat::scroll(p, s, delta);
    } else {
        s.page_scroll = (s.page_scroll - delta / 2).max(0);
    }
}
