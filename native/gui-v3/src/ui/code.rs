// SPDX-License-Identifier: GPL-3.0-or-later
//! V3 native Code Workbench aligned with V2:
//! 40px toolbar | 36px activity rail | Explorer/Search/Git/Code-OSS side panel
//! | multi-tab code/diff viewport | animated right CIBYP AI panel.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;

pub fn render(p: &mut Canvas, s: &mut State, c: Colors, area: R, snap: bool) {
    s.chat = R::default();
    s.code_tree_rect = R::default();
    s.code_file_rect = R::default();

    // 1. 40px Code toolbar
    let tb = r(area.x, area.y, area.w, 40);
    p.fill(tb, c.bg);
    p.fill(r(tb.x, tb.bottom() - 1, tb.w, 1), c.line_light);

    ui::pill_btn(p, s, c, r(tb.x + 12, tb.y + 6, 76, 28), WorkspacePick, Some("folder-open"), tr("工作区"), false);
    if s.code_root.is_empty() {
        p.text(
            r(tb.x + 98, tb.y, (tb.w - 430).max(80), tb.h),
            tr("未选择工作区"),
            12,
            NORMAL,
            c.sub,
            LEFT,
        );
    } else {
        p.mono_text(
            r(tb.x + 98, tb.y, (tb.w - 430).max(80), tb.h),
            &s.code_root,
            12,
            NORMAL,
            c.sub,
            LEFT,
        );
    }

    // Right toolbar controls: quick-open | terminal | git | extensions | [AI] | [沉浸模式]
    let imm_b = r(tb.right() - 80, tb.y + 6, 68, 28);
    let h_imm = ui::link(s, imm_b, CodeImmersiveToggle);
    p.panel(
        imm_b,
        7,
        c.line_light,
        if s.code_immersive { c.active } else if h_imm { c.hover } else { c.raised },
    );
    p.text(imm_b, tr("沉浸模式"), 12, MEDIUM, c.ink, CENTER);

    let ai_b = r(imm_b.x - 58, tb.y + 6, 52, 28);
    let h_ai = ui::link(s, ai_b, CodeAiToggle);
    p.panel(
        ai_b,
        7,
        c.line_light,
        if s.code_ai_open { c.active } else if h_ai { c.hover } else { c.raised },
    );
    let ai_tw = p.width_of("AI", 12, MEDIUM);
    let ai_sx = ai_b.x + (ai_b.w - (13 + 5 + ai_tw)) / 2;
    p.icon("wand", r(ai_sx, ai_b.y + 7, 13, 13), c.ink);
    p.text(r(ai_sx + 18, ai_b.y, ai_tw + 4, ai_b.h), "AI", 12, MEDIUM, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(ai_b.x - 32, tb.y + 6, 28, 28), CodeRailTab(3), "puzzle", 14);
    ui::icon_btn(p, s, c, r(ai_b.x - 62, tb.y + 6, 28, 28), CodeRailTab(2), "git-branch", 14);
    ui::icon_btn(p, s, c, r(ai_b.x - 92, tb.y + 6, 28, 28), OpenModal(Modal::Terminal), "terminal", 14);
    ui::icon_btn(p, s, c, r(ai_b.x - 122, tb.y + 6, 28, 28), CodeQuickOpen, "search", 14);

    // 2. Split layout: 36px activity rail | left side pane | center editor/diff | right AI pane
    let body = r(area.x, tb.bottom(), area.w, area.h - tb.h);
    let ai_w = if body.w > 640 {
        (s.anim.code_ai_w.round() as i32).clamp(0, s.code_ext.ai_width.clamp(320, 460).min(body.w * 42 / 100))
    } else {
        0
    };
    let vp = r(body.x, body.y, body.w - ai_w, body.h);
    p.fill(vp, c.bg);

    let rail_w = 36;
    let rail = r(vp.x, vp.y, rail_w, vp.h);
    p.fill(rail, c.shell);
    p.fill(r(rail.right() - 1, rail.y, 1, rail.h), c.line_light);
    for (idx, ic) in ["files", "search", "git-compare", "puzzle"].into_iter().enumerate() {
        let rb = r(rail.x + 3, rail.y + 8 + idx as i32 * 38, 30, 30);
        let active = s.code_ext.rail_tab == idx as u8;
        let hot = ui::link(s, rb, CodeRailTab(idx as u8));
        if active {
            p.round(r(rail.x, rb.y + 5, 2, 20), 1, c.accent);
            p.round(rb, 6, c.active);
        } else if hot {
            p.round(rb, 6, c.hover);
        }
        p.icon(ic, rb.center(16), if active { c.ink } else { c.muted });
        if idx == 2 && !s.code_ext.changes.is_empty() {
            let cnt = s.code_ext.changes.len().min(99).to_string();
            let bd = r(rb.right() - 13, rb.y + 1, 13, 13);
            p.round(bd, 6, c.accent);
            p.text(bd, &cnt, 8, BOLD, 0xffffff, CENTER);
        }
    }

    let side_w = (224).min((vp.w - rail_w) / 3).max(168);
    let side = r(rail.right(), vp.y, side_w, vp.h);
    let ed_area = r(side.right(), vp.y, (vp.right() - side.right()).max(100), vp.h);
    p.fill(side, c.surface);
    p.fill(r(side.right() - 1, side.y, 1, side.h), c.line_light);

    match s.code_ext.rail_tab {
        1 => render_search_pane(p, s, c, side),
        2 => render_changes_pane(p, s, c, side),
        3 => render_extensions_pane(p, s, c, side),
        _ => render_explorer_pane(p, s, c, side),
    }

    render_editor_pane(p, s, c, ed_area);

    // 3. Right animated CIBYP AI panel
    if ai_w > 0 {
        let ap = r(vp.right(), body.y, ai_w, body.h);
        render_ai_panel(p, s, c, ap, snap);
    }

    if s.chat_search_open {
        crate::ui::chat::render_chat_search_overlay(p, s, c, area);
    }
}

fn render_explorer_pane(p: &mut Canvas, s: &mut State, c: Colors, side: R) {
    p.text(r(side.x + 10, side.y + 8, side.w - 114, 22), tr("工作区文件"), 11, SEMIBOLD, c.muted, LEFT);
    ui::icon_btn(p, s, c, r(side.right() - 108, side.y + 5, 24, 24), CodeNewFile, "file-plus", 13);
    ui::icon_btn(p, s, c, r(side.right() - 82, side.y + 5, 24, 24), CodeNewFolder, "folder-plus", 13);
    ui::icon_btn(p, s, c, r(side.right() - 56, side.y + 5, 24, 24), CodeUp, "arrow-up", 13);
    ui::icon_btn(p, s, c, r(side.right() - 30, side.y + 5, 24, 24), CodeRefresh, "refresh", 13);

    // Filter box
    let fb = r(side.x + 8, side.y + 32, side.w - 16, 26);
    let focused = s.inline_target == Some(InlineTarget::CodeFilter);
    p.panel(fb, 6, if focused { c.accent } else { c.line }, c.bg);
    ui::link(s, fb, InlineFocus(InlineTarget::CodeFilter, s.code_ext.filter.clone()));
    if focused {
        s.inline_rect = r(fb.x + 8, fb.y + 5, fb.w - 16, 16);
    } else {
        let shown = if s.code_ext.filter.is_empty() { tr("筛选文件名…") } else { &s.code_ext.filter };
        p.text(r(fb.x + 8, fb.y, fb.w - 16, fb.h), shown, 11, NORMAL, if s.code_ext.filter.is_empty() { c.muted } else { c.ink }, LEFT);
    }

    let tree = r(side.x + 5, fb.bottom() + 6, side.w - 10, (side.bottom() - fb.bottom() - 12).max(20));
    s.code_tree_rect = tree;
    let filt = s.code_ext.filter.to_lowercase();
    let entries: Vec<(usize, CodeEntry)> = s
        .code_entries
        .iter()
        .enumerate()
        .filter(|(_, e)| filt.is_empty() || e.name.to_lowercase().contains(&filt))
        .map(|(i, e)| (i, e.clone()))
        .collect();
    if entries.is_empty() {
        let msg = if s.code_root.is_empty() { tr("请先选择工作区") } else if !filt.is_empty() { tr("无匹配文件") } else { tr("目录为空") };
        p.text(tree, msg, 11, NORMAL, c.muted, CENTER);
        return;
    }
    s.code_tree_scroll = s.code_tree_scroll.clamp(0, (entries.len() as i32 * 26 - tree.h).max(0));
    let hits = s.hits.len();
    p.with_clip(tree, |p| {
        for (row_idx, (orig_idx, entry)) in entries.iter().enumerate() {
            let eb = r(side.x + 6, tree.y + row_idx as i32 * 26 - s.code_tree_scroll, side.w - 12, 24);
            if eb.bottom() <= tree.y || eb.y >= tree.bottom() {
                continue;
            }
            let active = entry.path == s.code_file_path;
            let hot = ui::link(s, eb, CodePick(*orig_idx));
            if active {
                p.round(eb, 5, c.active);
            } else if hot {
                p.round(eb, 5, c.hover);
            }
            p.icon(
                if entry.is_dir { "folder" } else { "file-code" },
                r(eb.x + 6, eb.y + 5, 13, 13),
                if entry.is_dir { c.warn } else { c.muted },
            );
            p.text(r(eb.x + 24, eb.y, eb.w - 28, eb.h), &entry.name, 12, if active { MEDIUM } else { NORMAL }, if active { c.ink } else { c.sub }, LEFT);
        }
    });
    ui::clip_hits(s, hits, tree);
}

fn render_search_pane(p: &mut Canvas, s: &mut State, c: Colors, side: R) {
    p.text(r(side.x + 10, side.y + 8, side.w - 20, 22), tr("全局搜索"), 11, SEMIBOLD, c.muted, LEFT);
    let sb = r(side.x + 8, side.y + 32, side.w - 64, 28);
    let focused = s.inline_target == Some(InlineTarget::CodeSearch);
    p.panel(sb, 6, if focused { c.accent } else { c.line }, c.bg);
    ui::link(s, sb, InlineFocus(InlineTarget::CodeSearch, s.code_ext.search_query.clone()));
    if focused {
        s.inline_rect = r(sb.x + 8, sb.y + 6, sb.w - 16, 16);
    } else {
        let shown = if s.code_ext.search_query.is_empty() { tr("搜索内容…") } else { &s.code_ext.search_query };
        p.text(sb.pad(6), shown, 11, NORMAL, if s.code_ext.search_query.is_empty() { c.muted } else { c.ink }, LEFT);
    }
    ui::pill_btn(p, s, c, r(sb.right() + 5, side.y + 32, 43, 28), CodeSearchRun, None, tr("搜"), true);

    let list = r(side.x + 6, sb.bottom() + 8, side.w - 12, (side.bottom() - sb.bottom() - 14).max(20));
    s.code_tree_rect = list;
    let hits_vec = s.code_ext.search_hits.clone();
    if hits_vec.is_empty() {
        p.text(list, tr("输入关键词并回车搜索"), 11, NORMAL, c.muted, CENTER);
        return;
    }
    s.code_tree_scroll = s.code_tree_scroll.clamp(0, (hits_vec.len() as i32 * 44 - list.h).max(0));
    let hit_start = s.hits.len();
    p.with_clip(list, |p| {
        for (i, h) in hits_vec.iter().enumerate() {
            let b = r(list.x, list.y + i as i32 * 44 - s.code_tree_scroll, list.w, 40);
            if b.bottom() <= list.y || b.y >= list.bottom() {
                continue;
            }
            let hot = ui::link(s, b, CodeOpenPath(h.path.clone()));
            p.panel(b, 5, c.line_light, if hot { c.hover } else { c.bg });
            let name = std::path::Path::new(&h.path).file_name().and_then(|n| n.to_str()).unwrap_or(&h.path);
            p.mono_text(r(b.x + 7, b.y + 3, b.w - 14, 16), &format!("{name}:{}", h.line), 10, SEMIBOLD, c.accent, LEFT);
            p.mono_text(r(b.x + 7, b.y + 20, b.w - 14, 16), h.text.trim(), 10, NORMAL, c.sub, LEFT);
        }
    });
    ui::clip_hits(s, hit_start, list);
}

fn render_changes_pane(p: &mut Canvas, s: &mut State, c: Colors, side: R) {
    p.text(r(side.x + 10, side.y + 8, side.w - 48, 22), &crate::i18n::ui_format!("更改 ({})", "Changes ({})", "Änderungen ({})", s.code_ext.changes.len()), 11, SEMIBOLD, c.muted, LEFT);
    ui::icon_btn(p, s, c, r(side.right() - 30, side.y + 5, 24, 24), CodeRefresh, "refresh", 13);
    let list = r(side.x + 6, side.y + 34, side.w - 12, (side.bottom() - side.y - 40).max(20));
    s.code_tree_rect = list;
    let changes = s.code_ext.changes.clone();
    if changes.is_empty() {
        p.text(list, tr("当前无待审查修改"), 11, NORMAL, c.muted, CENTER);
        return;
    }
    s.code_tree_scroll = s.code_tree_scroll.clamp(0, (changes.len() as i32 * 64 - list.h).max(0));
    let hit_start = s.hits.len();
    p.with_clip(list, |p| {
        for (i, ch) in changes.iter().enumerate() {
            let b = r(list.x, list.y + i as i32 * 64 - s.code_tree_scroll, list.w, 58);
            if b.bottom() <= list.y || b.y >= list.bottom() {
                continue;
            }
            p.panel(b, 6, c.line_light, c.bg);
            let name = std::path::Path::new(&ch.path).file_name().and_then(|n| n.to_str()).unwrap_or(&ch.path);
            p.mono_text(r(b.x + 8, b.y + 4, b.w - 16, 17), name, 11, MEDIUM, c.ink, LEFT);
            p.text(r(b.x + 8, b.y + 21, b.w - 16, 14), if ch.summary.is_empty() { &ch.status } else { &ch.summary }, 9, NORMAL, c.muted, LEFT);
            let bw = (b.w - 22) / 3;
            ui::pill_btn(p, s, c, r(b.x + 6, b.y + 36, bw, 18), CodeChangeView(ch.id.clone()), None, tr("差异"), false);
            ui::pill_btn(p, s, c, r(b.x + 11 + bw, b.y + 36, bw, 18), CodeChangeAction(ch.id.clone(), "accept"), None, tr("接受"), true);
            ui::pill_btn(p, s, c, r(b.x + 16 + bw * 2, b.y + 36, bw, 18), CodeChangeAction(ch.id.clone(), "revert"), None, tr("撤销"), false);
        }
    });
    ui::clip_hits(s, hit_start, list);
}

fn render_extensions_pane(p: &mut Canvas, s: &mut State, c: Colors, side: R) {
    p.text(r(side.x + 10, side.y + 8, side.w - 20, 22), tr("Code-OSS 与扩展"), 11, SEMIBOLD, c.muted, LEFT);
    let mut y = side.y + 36;
    let card = r(side.x + 8, y, side.w - 16, 116);
    p.panel(card, 7, c.line_light, c.bg);
    let st_lbl = if s.code_ext.codeoss_downloading {
        tr("正在下载 Code-OSS…")
    } else if s.code_ext.codeoss_installed {
        tr("Code-OSS 已就绪")
    } else {
        tr("Code-OSS 未安装")
    };
    p.text(r(card.x + 10, card.y + 8, card.w - 20, 18), st_lbl, 11, SEMIBOLD, c.ink, LEFT);
    let det = if s.code_ext.codeoss_status.is_empty() {
        if s.codeoss_version.is_empty() { tr("可按需启动独立编辑器窗口") } else { &s.codeoss_version }
    } else {
        &s.code_ext.codeoss_status
    };
    p.text(r(card.x + 10, card.y + 28, card.w - 20, 24), det, 10, NORMAL, c.muted, WRAP);
    if s.code_ext.codeoss_installed {
        ui::pill_btn(p, s, c, r(card.x + 10, card.y + 56, card.w - 20, 26), OpenCodeOSS, Some("external-link"), tr("启动独立 Code-OSS 窗口"), true);
    } else {
        ui::pill_btn(
            p,
            s,
            c,
            r(card.x + 10, card.y + 56, card.w - 20, 26),
            CodeInstallCodeOSS,
            Some("cloud-download"),
            if s.code_ext.codeoss_downloading { tr("取消下载") } else { tr("下载 Code-OSS") },
            !s.code_ext.codeoss_downloading,
        );
    }
    ui::pill_btn(p, s, c, r(card.x + 10, card.y + 86, card.w - 20, 24), OpenModal(Modal::Windows), None, tr("管理扩展与插件"), false);
    y = card.bottom() + 12;
    p.text(r(side.x + 10, y, side.w - 20, 18), tr("已启用扩展"), 10, SEMIBOLD, c.muted, LEFT);
    y += 22;
    if s.code_ext.plugins_summary.is_empty() {
        p.text(r(side.x + 10, y, side.w - 20, 24), tr("暂无扩展摘要"), 10, NORMAL, c.muted, LEFT);
    } else {
        for item in s.code_ext.plugins_summary.iter().take(10) {
            if y + 22 > side.bottom() {
                break;
            }
            p.text(r(side.x + 10, y, side.w - 20, 20), item, 10, NORMAL, c.sub, LEFT);
            y += 22;
        }
    }
}

fn render_editor_pane(p: &mut Canvas, s: &mut State, c: Colors, vp: R) {
    if s.code_entries.is_empty() && s.code_file_content.is_empty() && s.code_ext.tabs.is_empty() && s.code_ext.active_diff.is_empty() {
        let cy = vp.y + vp.h / 2 - 28;
        p.icon("code", r(vp.x + vp.w / 2 - 18, cy, 36, 36), c.sub);
        p.text(
            r(vp.x, cy + 44, vp.w, 22),
            if s.code_root.is_empty() { tr("打开工作区以开始编辑") } else { tr("选择左侧文件或使用 Ctrl+P 快速打开") },
            13,
            NORMAL,
            c.muted,
            CENTER,
        );
        ui::pill_btn(
            p,
            s,
            c,
            r(vp.x + vp.w / 2 - 66, cy + 75, 132, 32),
            if s.code_root.is_empty() { WorkspacePick } else { OpenCodeOSS },
            Some("folder-open"),
            if s.code_root.is_empty() { tr("选择工作区") } else { tr("打开 Code-OSS") },
            false,
        );
        return;
    }

    // Multi-tab bar
    let tabs_bar = r(vp.x, vp.y, vp.w, 30);
    p.fill(tabs_bar, c.surface);
    p.fill(r(tabs_bar.x, tabs_bar.bottom() - 1, tabs_bar.w, 1), c.line_light);
    if !s.code_ext.tabs.is_empty() {
        let mut tx = tabs_bar.x + 2;
        let tabs = s.code_ext.tabs.clone();
        for (i, tab) in tabs.iter().enumerate() {
            let label = if tab.dirty { format!("● {}", tab.name) } else { tab.name.clone() };
            let tw = (p.width_of(&label, 11, NORMAL) + 34).clamp(70, 176);
            if tx + tw > tabs_bar.right() - 140 {
                break;
            }
            let tb = r(tx, tabs_bar.y + 2, tw, 27);
            let active = tab.path == s.code_file_path && s.code_ext.active_diff.is_empty();
            let hot = ui::link(s, r(tb.x, tb.y, tb.w - 20, tb.h), CodeTabSelect(i));
            p.fill(tb, if active { c.bg } else if hot { c.hover } else { c.surface });
            if active {
                p.fill(r(tb.x, tb.y, tb.w, 2), c.accent);
            }
            p.text(r(tb.x + 8, tb.y, tb.w - 28, tb.h), &label, 11, if active { MEDIUM } else { NORMAL }, if active { c.ink } else { c.sub }, LEFT);
            ui::icon_btn(p, s, c, r(tb.right() - 20, tb.y + 5, 16, 16), CodeTabClose(i), "x", 10);
            tx += tw + 2;
        }
    } else {
        p.mono_text(
            r(vp.x + 12, vp.y, (vp.w - 190).max(60), 30),
            if !s.code_ext.active_diff_path.is_empty() {
                &s.code_ext.active_diff_path
            } else if s.code_file_path.is_empty() {
                tr("选择左侧文件预览源码")
            } else {
                &s.code_file_path
            },
            11,
            NORMAL,
            c.sub,
            LEFT,
        );
    }
    ui::pill_btn(p, s, c, r(vp.right() - 130, vp.y + 3, 122, 24), OpenCodeOSS, Some("external-link"), tr("Code-OSS 窗口"), false);
    if !s.code_file_path.is_empty() && !s.code_file_readonly && s.code_ext.active_diff.is_empty() {
        ui::icon_btn(p, s, c, r(vp.right() - 160, vp.y + 3, 24, 24), CodeEdit, "edit", 13);
    }

    // Breadcrumb strip
    let bc_y = tabs_bar.bottom();
    let bc = r(vp.x, bc_y, vp.w, 20);
    p.fill(bc, c.bg);
    p.fill(r(bc.x, bc.bottom() - 1, bc.w, 1), c.line_light);
    let bc_txt = if !s.code_ext.active_diff.is_empty() {
        crate::i18n::ui_format!("差异视图 · {}", "Diff · {}", "Vergleich · {}", s.code_ext.active_diff_path)
    } else if s.code_file_path.is_empty() {
        s.code_dir.clone()
    } else {
        s.code_file_path.clone()
    };
    p.mono_text(r(bc.x + 10, bc.y, bc.w - 20, 20), &bc_txt, 10, NORMAL, c.muted, LEFT);

    let code_r = r(vp.x + 10, bc.bottom() + 6, vp.w - 20, (vp.bottom() - bc.bottom() - 12).max(20));
    s.code_file_rect = code_r;
    let body_text = if !s.code_ext.active_diff.is_empty() {
        s.code_ext.active_diff.as_str()
    } else {
        s.code_file_content.as_str()
    };
    let is_diff = !s.code_ext.active_diff.is_empty();
    s.page_scroll = s.page_scroll.clamp(0, (body_text.lines().count() as i32 * 18 - code_r.h).max(0));
    p.with_clip(code_r, |p| {
        if !body_text.is_empty() {
            let mut y = code_r.y - s.page_scroll;
            for (ln, line) in body_text.lines().enumerate() {
                if y + 18 >= code_r.y && y < code_r.bottom() {
                    if is_diff {
                        let bg = if line.starts_with('+') && !line.starts_with("+++") {
                            Some(mix_color(c.green, c.bg, 0.84))
                        } else if line.starts_with('-') && !line.starts_with("---") {
                            Some(mix_color(c.danger, c.bg, 0.84))
                        } else if line.starts_with("@@") {
                            Some(c.raised)
                        } else {
                            None
                        };
                        if let Some(fill_c) = bg {
                            p.fill(r(code_r.x, y, code_r.w, 18), fill_c);
                        }
                    }
                    p.mono_text(r(code_r.x, y, 36, 18), &format!("{}", ln + 1), 11, NORMAL, c.muted, RIGHT);
                    p.mono_text(r(code_r.x + 46, y, code_r.w - 46, 18), line, 12, NORMAL, c.ink, LEFT);
                }
                y += 18;
            }
        }
    });
}

fn render_ai_panel(p: &mut Canvas, s: &mut State, c: Colors, ap: R, snap: bool) {
    p.fill(ap, c.bg);
    p.fill(r(ap.x, ap.y, 1, ap.h), c.line_light);

    // Header: wand + CIBYP AI | cost | 待命中 + + + message-dots
    p.icon("wand", r(ap.x + 14, ap.y + 13, 14, 14), c.sub);
    p.text(r(ap.x + 34, ap.y, 100, 40), "CIBYP AI", 12, BOLD, c.ink, LEFT);
    ui::icon_btn(p, s, c, r(ap.right() - 36, ap.y + 6, 28, 28), OpenModal(Modal::MessageManager), "message-dots", 14);
    ui::icon_btn(p, s, c, r(ap.right() - 66, ap.y + 6, 28, 28), New, "plus", 15);
    let st = if s.busy { tr("思考中") } else { tr("待命中") };
    p.text(r(ap.right() - 122, ap.y, 52, 40), st, 11, NORMAL, c.muted, RIGHT);
    if s.chat_ext.stats.session_cost > 0.0 && ap.w > 340 {
        let ct = format!("${:.4}", s.chat_ext.stats.session_cost);
        p.mono_text(r(ap.right() - 196, ap.y, 68, 40), &ct, 10, NORMAL, c.muted, RIGHT);
    }
    if !s.draft.files.is_empty() {
        ui::pill_btn(p, s, c, r(ap.x + 8, ap.y + 43, 104, 23), OpenModal(Modal::Attachments), Some("paperclip"), &crate::i18n::ui_format!("附件 {}", "Files ({})", "Dateien ({})", s.draft.files.len()), false);
    }

    // Context usage strip
    let usage = r(ap.x, ap.y + 38, ap.w, 32);
    p.fill(r(usage.x, usage.bottom() - 1, usage.w, 1), c.line_light);
    ui::context::indicator(p, s, c, usage.right() - 14, usage.y + 16);

    // Collapsible Editor Changes section directly bound to codeoss:changes
    let comp_h = 192;
    let comp_y = ap.bottom() - comp_h;
    let chg_list_h = if s.code_ext.changes_open && !s.code_ext.changes.is_empty() {
        (s.code_ext.changes.len().min(3) as i32) * 34 + 6
    } else {
        0
    };
    let chg_r = r(ap.x, comp_y - 34 - chg_list_h, ap.w, 34);
    p.fill(r(chg_r.x, chg_r.y, chg_r.w, 1), c.line_light);
    p.fill(r(chg_r.x, chg_r.bottom() - 1, chg_r.w, 1), c.line_light);
    let h_chg = ui::link(s, r(chg_r.x, chg_r.y, chg_r.w - if s.prompt.is_some() { 104 } else { 0 }, chg_r.h), CodeChangesToggle);
    if h_chg {
        p.fill(chg_r, c.hover);
    }
    p.icon("git-branch", r(chg_r.x + 12, chg_r.y + 10, 14, 14), c.muted);
    p.text(
        r(chg_r.x + 32, chg_r.y, 190, 34),
        &crate::i18n::ui_format!("编辑器修改与差异 ({})", "Editor changes ({})", "Änderungen ({})", s.code_ext.changes.len()),
        12,
        MEDIUM,
        c.sub,
        LEFT,
    );
    p.icon(if s.code_ext.changes_open { "chevron-down" } else { "chevron-right" }, r(chg_r.right() - if s.prompt.is_some() { 122 } else { 26 }, chg_r.y + 10, 14, 14), c.muted);
    if s.prompt.is_some() {
        ui::pill_btn(p, s, c, r(chg_r.right() - 98, chg_r.y + 4, 88, 26), Prompt, None, tr("待确认操作"), true);
    }

    if chg_list_h > 0 {
        let mut cy = chg_r.bottom() + 2;
        let changes = s.code_ext.changes.clone();
        for ch in changes.iter().take(3) {
            let row = r(ap.x + 8, cy, ap.w - 16, 30);
            p.panel(row, 6, c.line_light, c.surface);
            let name = std::path::Path::new(&ch.path).file_name().and_then(|n| n.to_str()).unwrap_or(&ch.path);
            p.mono_text(r(row.x + 8, row.y, row.w - 144, 30), name, 10, NORMAL, c.ink, LEFT);
            ui::pill_btn(p, s, c, r(row.right() - 134, row.y + 4, 40, 22), CodeChangeView(ch.id.clone()), None, tr("看"), false);
            ui::pill_btn(p, s, c, r(row.right() - 90, row.y + 4, 42, 22), CodeChangeAction(ch.id.clone(), "accept"), None, tr("接受"), true);
            ui::pill_btn(p, s, c, r(row.right() - 44, row.y + 4, 40, 22), CodeChangeAction(ch.id.clone(), "revert"), None, tr("撤销"), false);
            cy += 34;
        }
    }

    // Center messages or welcome state
    if !s.msgs.is_empty() || s.busy || s.prompt.is_some() {
        s.chat = r(ap.x + 14, usage.bottom() + 8, ap.w - 28, (chg_r.y - usage.bottom() - 12).max(30));
        ui::chat::messages(p, s, c);
    } else {
        let mid_y = usage.bottom() + (chg_r.y - usage.bottom()) / 2 - 44;
        p.icon("code", r(ap.x + ap.w / 2 - 15, mid_y, 30, 30), c.ink);
        p.text(r(ap.x + 20, mid_y + 38, ap.w - 40, 28), tr("一起完成编程任务"), 18, BOLD, c.ink, CENTER);
        p.text(
            r(ap.x + 28, mid_y + 70, ap.w - 56, 44),
            tr("描述需求，或在编辑器中选中代码。AI 会结合当前工作区帮你修改、测试和审查。"),
            12,
            NORMAL,
            c.muted,
            CENTER_WRAP,
        );
    }

    // Composer section
    let sw = r(ap.x + 14, comp_y + 10, 42, 22);
    ui::link(s, sw, CodeIncludeToggle);
    p.toggle_switch(sw, s.code_include_editor, c);
    p.text(r(sw.right() + 10, comp_y + 10, 200, 22), tr("附带当前编辑器上下文"), 12, NORMAL, c.ink, LEFT);

    let ta = r(ap.x + 14, comp_y + 42, ap.w - 28, 76);
    p.panel(ta, 9, if s.focused && s.focus_outlines { c.accent } else { c.line }, c.bg);
    s.input = r(ta.x + 10, ta.y + 8, ta.w - 20, ta.h - 16);
    if snap {
        p.text(r(s.input.x, s.input.y, s.input.w, 20), tr("描述编程任务… 支持 @ # /"), 12, NORMAL, c.muted, LEFT);
    }

    // Bottom actions: [Model 关闭 ⌄]  |  paperclip  camera  [↑ 发送]
    let row_y = ta.bottom() + 10;
    let model = if s.model.is_empty() { tr("选择模型").to_owned() } else { s.model.clone() };
    let eff = match s.effort.as_str() {
        "" | "off" | "none" => tr("关闭"),
        "auto" => tr("自动"),
        "minimal" => tr("极低"),
        "low" => tr("低"),
        "medium" => tr("中"),
        "high" => tr("高"),
        "xhigh" => tr("极高"),
        "max" => tr("最高"),
        "ultra" => tr("超高"),
        other => other,
    }
    .to_owned();
    let m_w = p.width_of(&model, 11, MEDIUM);
    let e_w = p.width_of(&eff, 11, NORMAL);
    let max_pill_w = (ap.w - 170).max(112);
    let mw = (10 + m_w + 8 + e_w + 24).clamp(112, max_pill_w);
    let mb = r(ap.x + 14, row_y + 2, mw, 26);
    if ui::link(s, mb, OpenReasoningPopover) || s.popover != Popover::None {
        p.panel(mb, 6, c.line, c.raised);
    } else {
        p.panel(mb, 6, c.line_light, c.surface);
    }
    let inner_m_w = (mb.w - 10 - 8 - e_w - 22).max(28);
    p.text(r(mb.x + 9, mb.y, inner_m_w.min(m_w + 2), 26), &model, 11, MEDIUM, c.ink, LEFT);
    p.text(r(mb.right() - 20 - e_w - 2, mb.y, e_w + 4, 26), &eff, 11, NORMAL, c.muted, LEFT);
    p.icon("chevron-down", r(mb.right() - 16, mb.y + 7, 11, 11), c.muted);

    let send_b = r(ap.right() - 78, row_y, 64, 30);
    ui::pill_btn(p, s, c, send_b, if s.busy { Stop } else { Send }, Some(if s.busy { "square" } else { "arrow-up" }), if s.busy { tr("停止") } else { tr("发送") }, true);
    ui::icon_btn(p, s, c, r(send_b.x - 32, row_y + 1, 28, 28), OpenModal(Modal::Camera), "camera", 14);
    ui::icon_btn(p, s, c, r(send_b.x - 62, row_y + 1, 28, 28), File, "paperclip", 14);

    let ws = if s.code_root.is_empty() {
        "workspace"
    } else {
        std::path::Path::new(&s.code_root)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("workspace")
    };
    p.icon("folder", r(ap.x + 14, ap.bottom() - 22, 12, 12), c.muted);
    p.mono_text(r(ap.x + 31, ap.bottom() - 25, ap.w - 44, 18), ws, 11, NORMAL, c.muted, LEFT);

    // @Mentions / #Topics / /Slash Popover
    if !s.chat_ext.popover_kind.is_empty() && s.popover == Popover::None {
        let items = s.chat_ext.popover_items.clone();
        let kind = s.chat_ext.popover_kind;
        let max_n = items.len().clamp(1, 5) as i32;
        let ph = if kind == "mention" { 32 + max_n * 28 } else { 10 + max_n * 28 };
        let pop = r(ta.x, (ta.y - ph - 8).max(usage.bottom() + 4), ta.w, ph);
        p.shadow_popover(pop, 9, c.dark);
        p.panel(pop, 9, c.line, c.bg);
        ui::link(s, pop, Noop);
        let mut py = pop.y + 5;
        if kind == "mention" {
            let mut tx = pop.x + 6;
            for (tk, tl) in [("all", tr("全部")), ("file", tr("文件")), ("skill", tr("技能")), ("knowledge", tr("知识")), ("tool", tr("工具"))] {
                let tw = p.width_of(tl, 10, MEDIUM) + 12;
                if tx + tw > pop.right() - 6 { break; }
                ui::pill_btn(p, s, c, r(tx, py, tw, 22), MentionTab(tk), None, tl, s.chat_ext.popover_tab == tk);
                tx += tw + 4;
            }
            py += 26;
        }
        if items.is_empty() {
            p.text(r(pop.x + 10, py, pop.w - 20, 24), tr("没有匹配项"), 11, NORMAL, c.muted, LEFT);
        } else {
            for (i, it) in items.iter().take(5).enumerate() {
                let rb = r(pop.x + 5, py + i as i32 * 28, pop.w - 10, 25);
                let act = match kind { "slash" => SlashPick(i), _ => MentionPick(i) };
                let hot = ui::link(s, rb, act);
                if hot || i == s.chat_ext.popover_idx { p.round(rb, 5, c.hover); }
                p.text(r(rb.x + 8, rb.y, rb.w - 86, 25), &it.label, 11, MEDIUM, c.ink, LEFT);
                p.text(r(rb.right() - 82, rb.y, 76, 25), &it.detail, 10, NORMAL, c.muted, RIGHT);
            }
        }
    }

    ui::chat::render_popovers(p, s, c, mb, ap);
}
