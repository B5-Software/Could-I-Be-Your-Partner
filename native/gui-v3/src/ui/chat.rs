// SPDX-License-Identifier: GPL-3.0-or-later
//! 1:1 V2 Chat & Babe pages (frontend-v2-welcome.png, frontend-v2-chat-light.png,
//! frontend-v2-chat-dark.png, frontend-v2-babe.png, frontend-v2-reasoning.png).
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;
use windows_sys::Win32::Graphics::Gdi::DT_CALCRECT;

fn babe_stage_label(stage: &str) -> &str {
    match stage {
        "strangers" => tr("初识"),
        "acquaintance" => tr("渐渐熟悉"),
        "friends" => tr("知心朋友"),
        "close" => tr("心意渐近"),
        "dating" => tr("约会中"),
        "partner" => tr("彼此承诺"),
        other => other,
    }
}

fn babe_mood_label(mood: &str) -> &str {
    match mood {
        "calm" => tr("平静自在"),
        "bright" => tr("有点开心"),
        "touched" => tr("心里暖暖的"),
        "unsettled" => tr("需要一点理解"),
        other => other,
    }
}

fn effort_label(effort: &str) -> &str {
    match effort {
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
}

fn thought_height(m: &Entry) -> i32 {
    if m.reasoning.is_empty() {
        return 0;
    }
    if m.pane.open {
        32 + 188
    } else {
        32
    }
}

fn thought_measure(p: &mut Canvas, m: &Entry, i: usize, w: i32) -> i32 {
    let text = m.block(i);
    p.text(r(0, 0, (w - 20).max(40), 100000), text, 12, NORMAL, 0, DT_CALCRECT | WRAP)
        .max(18)
        + 6
}

fn thought_start(p: &mut Canvas, m: &Entry, area: R, delta: i32) -> (usize, i32) {
    let n = m.pane.starts.len();
    if n == 0 {
        return (0, 0);
    }
    let (mut idx, mut y) = m.pane.anchor.unwrap_or((n, area.h));
    idx = idx.min(n);
    y += delta;
    while idx > 0 && y > 0 {
        idx -= 1;
        y -= thought_measure(p, m, idx, area.w);
    }
    if idx == 0 {
        y = y.min(0);
    }
    while idx < n {
        let th = thought_measure(p, m, idx, area.w);
        if y + th > 0 {
            break;
        }
        idx += 1;
        y += th;
    }
    (idx, y)
}

fn thought(p: &mut Canvas, m: &mut Entry, c: Colors, head: R, hot: bool) {
    m.index_thought();
    let total_h = if m.pane.open { head.h + 180 } else { head.h };
    let card = r(head.x, head.y, head.w, total_h);
    p.panel(card, 7, c.line_light, c.surface);
    p.fill(r(card.x, card.y + 4, 2, card.h - 8), mix_color(c.ink, c.surface, 0.78));
    if hot {
        p.round(head.pad(1), 6, c.hover);
    }
    p.icon(
        if m.pane.open { "chevron-down" } else { "chevron-right" },
        r(head.x + 10, head.y + 9, 13, 13),
        c.muted,
    );
    let label = if m.role == "stream" {
        crate::i18n::ui_format!("思考中…（{} 字）", "Thinking… ({} chars)", "Denkt nach… ({} Zeichen)", m.reasoning.chars().count())
    } else {
        crate::i18n::ui_format!("思考过程 · {} 字", "Reasoning · {} chars", "Überlegungen · {} Zeichen", m.reasoning.chars().count())
    };
    p.text(
        r(head.x + 28, head.y, head.w - 38, head.h),
        &label,
        12,
        MEDIUM,
        if hot { c.ink } else { c.sub },
        LEFT,
    );
    m.pane.painted = 0;
    if m.pane.open {
        let body = r(card.x + 1, card.y + head.h, card.w - 2, card.h - head.h - 1);
        m.pane.rect = body;
        p.fill(body, c.bg);
        p.fill(r(body.x, body.y, body.w, 1), c.line_light);
        let (mut idx, mut y) = thought_start(p, m, body, 0);
        let mut painted = 0usize;
        p.with_clip(body, |p| {
            while idx < m.pane.starts.len() && y < body.h {
                let text = m.block(idx);
                let bh = thought_measure(p, m, idx, body.w);
                p.text(r(body.x + 10, body.y + y + 4, (body.w - 20).max(40), bh), text, 12, NORMAL, c.sub, WRAP);
                y += bh;
                idx += 1;
                painted += 1;
            }
        });
        m.pane.painted = painted;
    } else {
        m.pane.rect = R::default();
    }
}

fn measure(p: &mut Canvas, m: &mut Entry, w: i32) -> (i32, i32) {
    if let Some((old, dpi, height, width)) = m.measured
        && old == w
        && dpi == p.dpi
    {
        return (height, width);
    }
    let user = m.role == "user";
    let small = m.role == "tool" || m.role == "system";
    let max = if user {
        (w * 76 / 100).clamp(80, 680)
    } else {
        w.max(80)
    };
    let tw = if user && !m.text.contains(['\r', '\n']) && m.text.len() < 512 {
        max.min(p.width_of(&m.text, 14, NORMAL) + 2)
    } else {
        max
    };
    let th = if user {
        p.text(r(0, 0, tw, 100000), &m.text, 14, NORMAL, 0, DT_CALCRECT | WRAP)
    } else if small {
        p.text(r(0, 0, (w - 34).max(40), 100000), &m.text, 11, NORMAL, 0, DT_CALCRECT | WRAP)
    } else {
        measure_markdown(p, &m.text, w)
    };
    let time_h = if m.time.is_empty() { 0 } else { 18 };
    let height = thought_height(m) + image_rows(m.images.len(), w) * 29
        + if m.text.is_empty() && !m.reasoning.is_empty() {
            24
        } else if user {
            let box_h = th.max(20) + 20;
            box_h + time_h + 16
        } else if small {
            th.max(18) + 20
        } else {
            th.max(20) + time_h + 24
        };
    m.measured = Some((w, p.dpi, height, tw));
    (height, tw)
}

fn start(p: &mut Canvas, s: &mut State, delta: i32) -> (usize, i32) {
    let n = s.msgs.len();
    let b = s.chat;
    if n == 0 {
        return (0, 0);
    }
    let (mut index, mut y) = s.anchor.unwrap_or((n, b.h));
    index = index.min(n);
    y += delta;
    while index > 0 && y > 0 {
        index -= 1;
        y -= measure(p, &mut s.msgs[index], b.w).0;
    }
    if index == 0 {
        y = y.min(0);
    }
    while index < n {
        let th = measure(p, &mut s.msgs[index], b.w).0;
        if y + th > 0 {
            break;
        }
        index += 1;
        y += th;
    }
    (index, y)
}

pub fn scroll(p: &mut Canvas, s: &mut State, delta: i32) {
    for m in &mut s.msgs {
        if m.pane.open && m.pane.rect.hit(s.mouse.0, s.mouse.1) {
            let next = thought_start(p, m, m.pane.rect, delta);
            let at_start = m.pane.anchor == Some((0, 0)) && delta > 0;
            let at_end = m.pane.anchor.is_none() && delta < 0;
            if !at_start && !at_end {
                m.pane.anchor = Some(next);
                return;
            }
        }
    }
    if s.msgs.is_empty() || (s.anchor.is_none() && delta < 0) {
        return;
    }
    let (i, y) = start(p, s, delta);
    s.anchor = Some((i, y));
}

fn image_rows(count: usize, width: i32) -> i32 {
    count.div_ceil((width / 118).max(1) as usize) as i32
}

pub fn messages(p: &mut Canvas, s: &mut State, c: Colors) {
    let b = s.chat;
    let hit_start = s.hits.len();
    for message in &mut s.msgs { message.pane.rect = R::default(); }
    s.chat_ext.code_copy_hits.clear();
    let mut code_copies: Vec<(R, String)> = Vec::new();
    p.with_clip(b, |p| {
    let (i, mut y) = start(p, s, 0);
    let mut last = i;
    while last < s.msgs.len() && y < b.h {
        let (height, tw) = measure(p, &mut s.msgs[last], b.w);
        let th = height - image_rows(s.msgs[last].images.len(), b.w) * 29;
        let yy = b.y + y + 6;
        let extra = thought_height(&s.msgs[last]);
        if extra > 0 {
            let head = r(b.x, yy, b.w.max(80), 32);
            let hot = ui::link(s, head, ThoughtToggle(last));
            thought(p, &mut s.msgs[last], c, head, hot);
        }
        let (role, text, detail, time, excluded, has_sub, images, files) = {
            let m = &s.msgs[last];
            (
                m.role.clone(),
                m.text.clone(),
                m.detail.clone(),
                m.time.clone(),
                m.excluded,
                m.sub_agent.is_some(),
                m.images.clone(),
                m.files.clone(),
            )
        };
        match role.as_str() {
            "user" => {
                // Exact V2 user bubble: right-aligned, --v2-raised, 1px --border-light, radius 11, padding 10px 14px
                let time_h = if time.is_empty() { 0 } else { 18 };
                let box_h = (th - thought_height(&s.msgs[last]) - time_h - 16).max(40);
                let boxx = r(b.x + b.w - tw - 28, yy, tw + 28, box_h);
                p.panel(boxx, 11, if excluded { c.warn } else { c.line_light }, c.raised);
                p.text(r(boxx.x + 14, boxx.y + 10, tw, (box_h - 20).max(20)), &text, 14, NORMAL, c.ink, WRAP);
                if excluded {
                    p.text(r(boxx.x - 76, boxx.y + 6, 70, 16), tr("已移出上下文"), 9, NORMAL, c.warn, RIGHT);
                }
                if !time.is_empty() {
                    p.mono_text(r(boxx.right() - 56, boxx.bottom() + 4, 56, 14), &time, 10, NORMAL, c.muted, RIGHT);
                }
                let del_r = r(boxx.x - 26, boxx.y + 4, 22, 22);
                if boxx.hit(s.mouse.0, s.mouse.1) || del_r.hit(s.mouse.0, s.mouse.1) {
                    ui::icon_btn(p, s, c, del_r, QuickDeleteOpen(last, false), "trash", 12);
                }
            }
            "tool" | "system" => {
                let area = r(b.x, yy, b.w.max(80), (th - 10).max(28));
                p.panel(area, 7, c.line_light, c.surface);
                p.fill(r(area.x, area.y + 4, 2, area.h - 8), mix_color(c.ink, c.surface, 0.78));
                p.icon("terminal", r(area.x + 10, area.y + 8, 13, 13), c.muted);
                p.mono_text(
                    r(area.x + 28, area.y + 6, (area.w - 38).max(40), (area.h - 12).max(16)),
                    &text,
                    11,
                    NORMAL,
                    c.sub,
                    WRAP,
                );
                if !detail.is_empty() { ui::icon_btn(p, s, c, r(area.right() - 24, area.y + 5, 20, 20), ToolDetail(last), "external-link", 12); }
            }
            _ => {
                // Exact V2 assistant message: NO avatar! Full-width clean prose + tables + code blocks + mono timestamp
                let body_y = yy + extra + if extra > 0 { 8 } else { 0 };
                let body_h = draw_markdown_interactive(p, b.x, body_y, b.w, &text, c, Some(&mut code_copies));
                let mut rx_chip = b.x + 90;
                if has_sub {
                    ui::pill_btn(p, s, c, r(rx_chip, body_y + body_h + 2, 92, 20), OpenSubAgent(last), Some("cpu"), tr("子智能体"), false);
                    rx_chip += 98;
                }
                for fpath in files.iter().take(2) {
                    let fname = std::path::Path::new(fpath).file_name().and_then(|n| n.to_str()).unwrap_or(tr("文件"));
                    let fw = (p.width_of(fname, 10, NORMAL) + 26).clamp(60, 180);
                    ui::pill_btn(p, s, c, r(rx_chip, body_y + body_h + 2, fw, 20), SavePresentedFile(fpath.clone()), Some("download"), fname, false);
                    rx_chip += fw + 6;
                }
                if excluded {
                    p.text(r(rx_chip, body_y + body_h + 4, 72, 16), tr("已移出上下文"), 9, NORMAL, c.warn, LEFT);
                }
                if !time.is_empty() {
                    p.mono_text(r(b.x, body_y + body_h + 4, 80, 14), &time, 10, NORMAL, c.muted, LEFT);
                }
                if !text.is_empty() {
                    let cb = r(b.right() - 24, body_y, 22, 22);
                    let db = r(b.right() - 48, body_y, 22, 22);
                    let row_r = r(b.x, body_y, b.w, body_h.max(24));
                    if row_r.hit(s.mouse.0, s.mouse.1) || cb.hit(s.mouse.0, s.mouse.1) || db.hit(s.mouse.0, s.mouse.1) {
                        ui::icon_btn(p, s, c, cb, Copy(last), "copy", 13);
                        ui::icon_btn(p, s, c, db, QuickDeleteOpen(last, false), "trash", 12);
                    }
                }
            }
        }
        let cols = (b.w / 118).max(1);
        for (i, path) in images.into_iter().enumerate() {
            let offset = (i as i32 % cols) * 118;
            let x = if role == "user" { b.right() - 112 - offset } else { b.x + offset };
            let label = format!("{} {}", tr("预览图"), i + 1);
            ui::pill_btn(p, s, c, r(x, yy + th - 6 + i as i32 / cols * 29, 112, 24), OpenImagePreview(path), Some("photo"), &label, false);
        }
        y += height;
        last += 1;
        s.drawn += 1;
    }
    for (cb, code_str) in code_copies {
        ui::link(s, cb, CopyRaw(code_str));
    }
    if s.anchor.is_some() && !s.msgs.is_empty() {
        let db = r(b.x + b.w / 2 - 16, b.bottom() - 40, 32, 32);
        p.shadow_sm(db, 16, c.dark);
        let hot = ui::link(s, db, Down);
        p.panel(db, 16, c.line, if hot { c.hover } else { c.bg });
        p.icon("arrow-down", db.center(14), c.ink);
    }
    });
    // Right-edge Request Jump Rail (user turn stops; cap scan on giant logs)
    if s.msgs.len() <= 2000 && b.w > 340 {
        let user_turns: Vec<usize> = s.msgs.iter().enumerate().filter(|(_, m)| m.role == "user").map(|(i, _)| i).collect();
        if user_turns.len() >= 2 {
        let rx = b.right() + 6;
        let step = (b.h.min(260) / user_turns.len() as i32).clamp(8, 20);
        let sy = b.y + (b.h - step * user_turns.len() as i32) / 2;
        s.chat_ext.jump_hover = None;
        for (ti, &mi) in user_turns.iter().enumerate() {
            let dot = r(rx, sy + ti as i32 * step, 10, (step - 3).clamp(4, 12));
            let hot = ui::link(s, dot, JumpMessage(mi));
            p.round(dot, 2, if hot { c.accent } else { c.line });
            if hot {
                s.chat_ext.jump_hover = Some(mi);
            }
        }
        if let Some(mi) = s.chat_ext.jump_hover
            && let Some(msg) = s.msgs.get(mi)
        {
            let tip = r(b.right() - 228, b.y + 8, 224, 46);
            p.shadow_popover(tip, 7, c.dark);
            p.panel(tip, 7, c.line, c.surface);
            p.text(tip.pad(8), &msg.text, 10, NORMAL, c.ink, WRAP);
        }
        }
    }
    ui::clip_hits(s, hit_start, b);
}

/// Exact V2 floating composer (frontend-v2.css:1482-1647).
fn composer(p: &mut Canvas, s: &mut State, c: Colors, b: R, is_babe: bool, snap: bool) -> R {
    // Soft ambient composer shadow (V2 --v2-shadow-composer)
    p.shadow_composer(b, 13, c.dark);
    let border_c = if s.focused && s.focus_outlines {
        c.accent
    } else {
        c.line
    };
    p.panel(b, 13, border_c, c.bg);

    let mut top = b.y + 12;
    let has_chips = !s.chat_ext.quotes.is_empty() || !s.chat_ext.mentions.is_empty() || !s.chat_ext.excluded_topics.is_empty();
    if has_chips {
        let mut cx = b.x + 12;
        for (i, q) in s.chat_ext.quotes.clone().iter().enumerate().take(2) {
            let lbl = crate::i18n::ui_format!("引用: {}", "Quote: {}", "Zitat: {}", q.chars().take(16).collect::<String>());
            let cw = (p.width_of(&lbl, 10, NORMAL) + 26).min(180);
            if cx + cw > b.right() - 12 { break; }
            let cr = r(cx, top, cw, 22);
            p.panel(cr, 5, c.accent, c.tint);
            p.text(r(cr.x + 6, cr.y, cr.w - 22, cr.h), &lbl, 10, NORMAL, c.ink, LEFT);
            ui::icon_btn(p, s, c, r(cr.right() - 18, cr.y + 3, 16, 16), RemoveQuote(i), "x", 9);
            cx += cw + 5;
        }
        for (i, m) in s.chat_ext.mentions.clone().iter().enumerate().take(3) {
            let lbl = format!("@{}", m.label);
            let cw = (p.width_of(&lbl, 10, NORMAL) + 24).min(140);
            if cx + cw > b.right() - 12 { break; }
            let cr = r(cx, top, cw, 22);
            p.panel(cr, 5, c.line, c.raised);
            p.text(r(cr.x + 6, cr.y, cr.w - 22, cr.h), &lbl, 10, NORMAL, c.accent, LEFT);
            ui::icon_btn(p, s, c, r(cr.right() - 18, cr.y + 3, 16, 16), RemoveMention(i), "x", 9);
            cx += cw + 5;
        }
        for (i, t) in s.chat_ext.excluded_topics.clone().iter().enumerate().take(2) {
            let lbl = crate::i18n::ui_format!("#{t} (纯文本)", "#{t} (plain text)", "#{t} (Text)");
            let cw = (p.width_of(&lbl, 10, NORMAL) + 24).min(140);
            if cx + cw > b.right() - 12 { break; }
            let cr = r(cx, top, cw, 22);
            p.panel(cr, 5, c.line, c.surface);
            p.text(r(cr.x + 6, cr.y, cr.w - 22, cr.h), &lbl, 10, NORMAL, c.muted, LEFT);
            ui::icon_btn(p, s, c, r(cr.right() - 18, cr.y + 3, 16, 16), RemoveExcludedTopic(i), "x", 9);
            cx += cw + 5;
        }
        top += 28;
    }
    if let Some(file) = s.draft.files.first().cloned() {
        let chip = r(b.x + 12, top, (b.w - 24).min(240), 44);
        p.panel(chip, 8, c.line_light, c.surface);
        let ic_box = r(chip.x + 8, chip.y + 8, 28, 28);
        p.round(ic_box, 6, c.raised);
        p.icon("file-text", ic_box.center(14), c.sub);
        let name = std::path::Path::new(&file)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&file);
        p.text(r(chip.x + 44, chip.y + 6, chip.w - 74, 16), name, 12, MEDIUM, c.ink, LEFT);
        let size = std::fs::metadata(&file).map(|m| format!("{} KiB", m.len().div_ceil(1024))).unwrap_or_else(|_| "FILE".into());
        p.mono_text(r(chip.x + 44, chip.y + 22, chip.w - 74, 14), &size, 10, NORMAL, c.muted, LEFT);
        ui::icon_btn(p, s, c, r(chip.right() - 28, chip.y + 11, 22, 22), RemoveFile(0), "x", 12);
        if s.draft.files.len() > 1 { ui::pill_btn(p, s, c, r(chip.right() + 6, chip.y + 8, 102, 28), OpenModal(Modal::Attachments), None, &crate::i18n::ui_format!("全部附件 {}", "Files ({})", "Dateien ({})", s.draft.files.len()), false); }
        top += 54;
    }

    // Native EDIT placement
    let ih = (b.bottom() - 48 - top).max(40);
    s.input = r(b.x + 14, top, b.w - 28, ih);
    if snap {
        let ph = if is_babe {
            tr("对TA说点什么...")
        } else {
            tr("输入消息... 输入 @ 提及文件/技能/工具，# 标记话题")
        };
        p.text(r(s.input.x, s.input.y, s.input.w, 22), ph, 14, NORMAL, c.muted, LEFT);
    }

    // Divider line above bottom meta/action row
    let row_y = b.bottom() - 42;
    p.fill(r(b.x + 12, row_y, b.w - 24, 1), c.line_light);

    // Bottom left: Model selector pill + runtime tag ("本机")
    let model = if s.model.is_empty() {
        tr("选择模型").to_owned()
    } else {
        s.model.clone()
    };
    let eff = effort_label(&s.effort).to_owned();
    let m_w = p.width_of(&model, 11, MEDIUM);
    let e_w = p.width_of(&eff, 11, NORMAL);
    let pill_w = (10 + m_w + 8 + e_w + 24).clamp(112, (b.w - 180).clamp(112, 320));
    let mb = r(b.x + 12, row_y + 7, pill_w, 26);
    if ui::link(s, mb, OpenReasoningPopover) || s.popover != Popover::None {
        p.panel(mb, 6, c.line, c.raised);
    } else {
        p.panel(mb, 6, c.line_light, c.surface);
    }
    let inner_m_w = (mb.w - 10 - 8 - e_w - 22).max(32);
    p.text(r(mb.x + 9, mb.y, inner_m_w.min(m_w + 2), mb.h), &model, 11, MEDIUM, c.ink, LEFT);
    p.text(r(mb.right() - 20 - e_w - 2, mb.y, e_w + 4, mb.h), &eff, 11, NORMAL, c.muted, LEFT);
    p.icon("chevron-down", r(mb.right() - 17, mb.y + 7, 12, 12), c.muted);

    // Runtime pill ("本机" / "VM")
    let rt = if s.runtime_label.is_empty() { tr("本机") } else { tr(&s.runtime_label) };
    let rt_w = p.width_of(rt, 11, NORMAL) + 12;
    let rtb = r(mb.right() + 6, row_y + 10, rt_w, 20);
    p.round(rtb, 5, c.surface);
    p.text(rtb, rt, 11, NORMAL, c.muted, CENTER);

    // Bottom right: paperclip, camera, [list-check on Chat], 28x28 radius=7 primary send/stop button
    let send = r(b.right() - 40, row_y + 6, 28, 28);
    if s.busy {
        let hot = ui::link(s, send, Stop);
        p.round(send, 7, if hot { mix_color(c.primary, c.bg, 0.14) } else { c.primary });
        p.icon("player-stop", send.center(13), c.primary_fg);
    } else {
        let hot = ui::link(s, send, Send);
        p.round(send, 7, if hot { mix_color(c.primary, c.bg, 0.14) } else { c.primary });
        p.icon("arrow-up", send.center(14), c.primary_fg);
    }
    let mut ax = send.x - 32;
    if !is_babe {
        ui::icon_btn(p, s, c, r(ax, row_y + 6, 28, 28), ToggleDrawer(Drawer::Todo), "list-check", 15);
        ax -= 30;
    }
    ui::icon_btn(p, s, c, r(ax, row_y + 6, 28, 28), OpenModal(Modal::Camera), "camera", 15);
    ax -= 30;
    let mic_r = r(ax, row_y + 6, 28, 28);
    if s.chat_ext.stt_recording {
        p.round(mic_r, 6, c.danger);
        p.icon("microphone", mic_r.center(15), 0xffffff);
        ui::link(s, mic_r, VoiceMicToggle);
    } else {
        ui::icon_btn(p, s, c, mic_r, VoiceMicToggle, "microphone", 15);
    }
    ax -= 30;
    ui::icon_btn(p, s, c, r(ax, row_y + 6, 28, 28), File, "paperclip", 15);
    mb
}

fn composer_location_bar(p: &mut Canvas, s: &mut State, c: Colors, b: R) {
    let ly = b.bottom() + 6;
    let ws = if s.workspace.is_empty() {
        tr("工作目录").to_owned()
    } else {
        std::path::Path::new(&s.workspace)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&s.workspace)
            .to_owned()
    };
    let ww = (p.width_of(&ws, 11, NORMAL) + 22).clamp(60, 280);
    let wb = r(b.x + 2, ly, ww, 18);
    let hot = ui::link(s, wb, WorkspacePick);
    p.icon("folder", r(wb.x, wb.y + 3, 12, 12), if hot { c.ink } else { c.muted });
    p.text(r(wb.x + 17, wb.y, wb.w - 17, wb.h), &ws, 11, NORMAL, if hot { c.ink } else { c.muted }, LEFT);

    let hint = tr("Enter 发送 · Shift+Enter 换行 · Ctrl+K 命令");
    let hw = p.width_of(hint, 11, NORMAL) + 12;
    p.text(r(b.right() - hw, ly, hw, 18), hint, 11, NORMAL, c.muted, RIGHT);
}


/// Exact V2 Chat & Babe headers (frontend-v2.css:1185-1250 & 1764-1837).
fn sub_header(p: &mut Canvas, s: &mut State, c: Colors, area: R, is_welcome: bool) {
    if s.page == Page::Babe {
        p.fill(r(area.x, area.y, area.w, 68), c.bg);
        p.fill(r(area.x, area.y + 67, area.w, 1), c.line_light);

        // Circular 34x34 avatar (renders real PNG avatar when loaded)
        let av = r(area.x + 16, area.y + 17, 34, 34);
        if !s.chat_ext.babe_avatar_png.is_empty() {
            let bytes = s.chat_ext.babe_avatar_png.clone();
            p.draw_png_cached("babe-avatar", &bytes, av, 17);
        } else {
            p.round(av, 17, c.raised);
            p.icon("heart", av.center(16), c.sub);
        }

        let nx = av.right() + 12;
        p.text(r(nx, area.y + 6, 160, 18), &s.babe_name, 13, SEMIBOLD, c.ink, LEFT);
        let stage_cn = babe_stage_label(&s.babe_stage);
        let mood_cn = babe_mood_label(&s.babe_mood);
        let rel_txt = format!("{stage_cn} · {mood_cn}");
        let rw = p.width_of(&rel_txt, 11, NORMAL) + 20;
        let rb = r(nx, area.y + 25, rw, 18);
        let h_rel = ui::link(s, rb, BabeRelToggle);
        p.text(r(rb.x, rb.y, rw - 16, 18), &rel_txt, 11, NORMAL, if h_rel { c.ink } else { c.sub }, LEFT);
        p.icon(if s.babe_rel_open { "chevron-up" } else { "chevron-down" }, r(rb.right() - 14, rb.y + 3, 11, 11), c.muted);

        // Affection bar (200px, 3px track with 4px gap under label)
        let ab = r(nx, area.y + 44, 200, 18);
        p.icon("heart", r(ab.x, ab.y + 2, 10, 10), c.muted);
        p.text(r(ab.x + 14, ab.y, 60, 12), tr("好感度"), 10, NORMAL, c.muted, LEFT);
        p.mono_text(r(ab.right() - 30, ab.y, 30, 12), &format!("{}", s.babe_affection as i32), 10, NORMAL, c.muted, RIGHT);
        p.progress_bar(r(ab.x, ab.y + 15, ab.w, 3), (s.babe_affection / 100.0).clamp(0.0, 1.0), c.raised, c.accent);

        // Right context ring + 3 V2 ghost icon buttons
        let mut rx = area.right() - 16;
        rx -= 28;
        ui::icon_btn(p, s, c, r(rx, area.y + 20, 28, 28), OpenModal(Modal::MessageManager), "message-dots", 14);
        rx -= 30;
        ui::icon_btn(p, s, c, r(rx, area.y + 20, 28, 28), BabeProactive, "wand", 14);
        rx -= 30;
        ui::icon_btn(p, s, c, r(rx, area.y + 20, 28, 28), New, "plus", 15);
        rx -= 8;
        ui::context::indicator(p, s, c, rx, area.y + 34);
    } else {
        p.fill(r(area.x, area.y, area.w, 44), c.bg);
        if !is_welcome {
            p.fill(r(area.x, area.y + 43, area.w, 1), c.line_light);
        }
        // Left: avatar/robot icon + Partner + status pill + work duration + tarot pill
        if !s.chat_ext.ai_avatar_png.is_empty() {
            let bytes = s.chat_ext.ai_avatar_png.clone();
            p.draw_png_cached("ai-avatar", &bytes, r(area.x + 16, area.y + 11, 22, 22), 11);
        } else {
            p.icon("robot", r(area.x + 16, area.y + 14, 16, 16), c.sub);
        }
        let name = if s.ai_name.is_empty() { "Partner" } else { &s.ai_name };
        let nw = p.width_of(name, 12, SEMIBOLD) + 4;
        p.text(r(area.x + 42, area.y, nw, 44), name, 12, SEMIBOLD, c.ink, LEFT);
        let st_txt = if s.busy { tr("思考中") } else { tr("待命中") };
        let st_w = p.width_of(st_txt, 11, NORMAL) + 24;
        let sb = r(area.x + 50 + nw, area.y + 12, st_w, 20);
        p.panel(sb, 10, c.line_light, c.surface);
        if s.busy {
            p.round(r(sb.x + 7, sb.y + 7, 6, 6), 3, c.green);
        } else {
            p.stroke_round(r(sb.x + 7, sb.y + 7, 6, 6), 3, 1.2, c.muted);
        }
        p.text(r(sb.x + 16, sb.y, st_w - 20, 20), st_txt, 11, NORMAL, c.muted, LEFT);
        let mut hx = sb.right() + 6;
        if s.chat_ext.stats.working_ms > 0 {
            let secs = s.chat_ext.stats.working_ms / 1000;
            let wt = format!("{:02}:{:02}", secs / 60, secs % 60);
            p.mono_text(r(hx, area.y, 44, 44), &wt, 10, NORMAL, c.muted, LEFT);
            hx += 46;
        }
        if !s.chat_ext.no_tarot_build && s.chat_ext.tarot_visible && !s.tarot.is_empty() && area.w > 660 {
            let tlabel = crate::i18n::ui_format!("命运 · {}", "Tarot · {}", "Tarot · {}", s.tarot);
            let tw = (p.width_of(&tlabel, 10, MEDIUM) + 18).min(132);
            ui::pill_btn(p, s, c, r(hx, area.y + 11, tw, 22), OpenTarot, Some("sparkles"), &tlabel, false);
        }

        // Right: context ring + optional reoptimize + 10 exact V2 action icons
        let mut rx = area.right() - 16;
        let actions = [
            (OpenModal(Modal::MessageManager), "message-dots", s.modal == Modal::MessageManager),
            (ToggleInspector, "layout-sidebar-right", s.inspector_open),
            (ClearChat, "trash", false),
            (New, "plus", false),
            (Temp, "spy", s.temp),
            (WorkspacePick, "folder-symlink", false),
            (OpenWorkspaceFolder, "folder-open", false),
            (OpenModal(Modal::Terminal), "terminal", s.modal == Modal::Terminal),
            (OpenModal(Modal::Downloads), "download", s.modal == Modal::Downloads),
            (ToggleChatSearch, "search", s.chat_search_open),
        ];
        for (act, ic, active) in actions {
            rx -= 28;
            let ib = r(rx, area.y + 8, 28, 28);
            if active {
                p.round(ib, 6, c.active);
            }
            ui::icon_btn(p, s, c, ib, act, ic, 14);
            rx -= 2;
        }
        if s.chat_ext.auto_optimize_tools {
            rx -= 28;
            ui::icon_btn(p, s, c, r(rx, area.y + 8, 28, 28), ReoptimizeTools, "wand", 14);
            rx -= 2;
        }
        if s.chat_ext.stats.session_cost > 0.0 && area.w > 780 {
            let ct = format!("${:.4}", s.chat_ext.stats.session_cost);
            let cw = p.width_of_face(&ct, 10, NORMAL, true) + 10;
            rx -= cw + 4;
            p.mono_text(r(rx, area.y, cw, 44), &ct, 10, NORMAL, c.muted, RIGHT);
        }
        rx -= 6;
        ui::context::indicator(p, s, c, rx, area.y + 22);
    }
}

fn render_inspector(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    p.fill(area, c.side);
    p.fill(r(area.x, area.y, 1, area.h), c.line_light);

    // 44px header with 3 segmented tabs
    p.fill(r(area.x + 1, area.y + 43, area.w - 1, 1), c.line_light);
    let tabs_box = r(area.x + 10, area.y + 9, 186, 26);
    p.round(tabs_box, 6, c.raised);
    for (i, lbl) in [tr("概览"), tr("轨迹"), tr("面板")].into_iter().enumerate() {
        let tb = r(tabs_box.x + 2 + i as i32 * 60, tabs_box.y + 2, 60, 22);
        let active = s.inspector_tab == i as u8;
        if ui::link(s, tb, InspectorTab(i as u8)) && !active {
            p.round(tb, 4, c.hover);
        }
        if active {
            p.shadow_sm(tb, 4, c.dark);
            p.round(tb, 4, c.bg);
        }
        p.text(tb, lbl, 11, MEDIUM, if active { c.ink } else { c.sub }, CENTER);
    }
    ui::icon_btn(p, s, c, r(area.right() - 34, area.y + 9, 26, 26), ToggleInspector, "x", 13);

    let bx = area.x + 12;
    let bw = area.w - 24;
    let mut y = area.y + 56;
    match s.inspector_tab {
        0 => {
            let kv = r(bx, y, bw, 132);
            p.panel(kv, 8, c.line_light, c.bg);
            let mc = r(kv.x + 10, kv.y + 10, kv.w - 20, 52);
            ui::link(s, mc, OpenReasoningPopover);
            p.panel(mc, 7, c.line_light, c.surface);
            p.icon("cpu", r(mc.x + 10, mc.y + 10, 12, 12), c.muted);
            p.text(r(mc.x + 26, mc.y + 8, mc.w - 36, 16), tr("选择会话模型"), 10, NORMAL, c.muted, LEFT);
            p.text(r(mc.x + 10, mc.y + 26, mc.w - 20, 18), if s.model.is_empty() { tr("未选择") } else { &s.model }, 12, SEMIBOLD, c.ink, LEFT);
            let wc = r(kv.x + 10, kv.y + 70, kv.w - 20, 52);
            ui::link(s, wc, OpenWorkspaceFolder);
            p.panel(wc, 7, c.line_light, c.surface);
            p.icon("folder", r(wc.x + 10, wc.y + 10, 12, 12), c.muted);
            p.text(r(wc.x + 26, wc.y + 8, wc.w - 36, 16), tr("工作目录"), 10, NORMAL, c.muted, LEFT);
            let ws = if s.workspace.is_empty() { tr("打开工作区") } else { &s.workspace };
            p.text(r(wc.x + 10, wc.y + 26, wc.w - 20, 18), ws, 12, SEMIBOLD, c.ink, LEFT);
            y += 144;

            let sec = r(bx, y, bw, 114);
            p.panel(sec, 8, c.line_light, c.bg);
            p.text(r(sec.x + 11, sec.y + 10, 100, 16), tr("上下文窗口"), 11, NORMAL, c.sub, LEFT);
            let max_c = s.context_max.max(1) as f32;
            let pct = ((s.context_used as f32 / max_c) * 100.0).min(100.0);
            p.mono_text(r(sec.right() - 100, sec.y + 10, 89, 16), &format!("{}%", pct.round() as i32), 10, NORMAL, c.ink, RIGHT);
            p.progress_bar(r(sec.x + 11, sec.y + 32, sec.w - 22, 5), pct / 100.0, c.raised, c.accent);
            let sw = (sec.w - 30) / 2;
            let s1 = r(sec.x + 11, sec.y + 48, sw, 52);
            p.round(s1, 6, c.surface);
            p.text(r(s1.x + 9, s1.y + 8, sw - 18, 16), tr("消息数"), 10, NORMAL, c.muted, LEFT);
            p.mono_text(r(s1.x + 9, s1.y + 26, sw - 18, 20), &s.msgs.len().to_string(), 14, BOLD, c.ink, LEFT);
            let s2 = r(s1.right() + 8, sec.y + 48, sw, 52);
            p.round(s2, 6, c.surface);
            p.text(r(s2.x + 9, s2.y + 8, sw - 18, 16), tr("工具步数"), 10, NORMAL, c.muted, LEFT);
            let steps = s.msgs.iter().filter(|m| m.role == "tool" || !m.reasoning.is_empty()).count();
            p.mono_text(r(s2.x + 9, s2.y + 26, sw - 18, 20), &steps.to_string(), 14, BOLD, c.ink, LEFT);
        }
        1 => {
            let traces: Vec<_> = s.msgs.iter().enumerate().filter(|(_,m)| !m.reasoning.is_empty() || m.role == "tool" || m.role == "system").map(|(i,m)| (i, if m.role == "tool" { m.text.clone() } else if !m.reasoning.is_empty() { crate::i18n::ui_format!("思考过程 · {} 字", "Reasoning · {} chars", "Überlegungen · {} Zeichen", m.reasoning.chars().count()) } else { m.text.clone() })).collect();
            if traces.is_empty() { p.text(r(bx, y + 16, bw, 40), tr("当前会话尚无思考或工具调用轨迹。"), 12, NORMAL, c.muted, CENTER_WRAP); }
            else { for (i, title) in traces.iter().rev().take(((area.bottom() - y) / 48).max(1) as usize).rev() {
                let b = r(bx, y, bw, 42); p.panel(b, 6, c.line_light, c.surface); ui::link(s, b, JumpMessage(*i));
                p.icon("list", r(b.x + 8, b.y + 13, 14, 14), c.muted);
                p.text(r(b.x + 27, b.y + 5, b.w - 34, 32), title, 11, NORMAL, c.sub, WRAP);
                y += 48;
            } }
        }
        _ => {
            let gw = (bw - 8) / 2;
            let items = [
                ("terminal", tr("终端"), OpenModal(Modal::Terminal)),
                ("list-check", tr("待办事项"), ToggleDrawer(Drawer::Todo)),
                ("download", tr("下载管理"), OpenModal(Modal::Downloads)),
                ("search", tr("搜索消息"), ToggleChatSearch),
                ("scale", tr("CAS 数学"), DockOpen(crate::ui_types::DockPanel::Cas)),
                ("palette", tr("SVG 画布"), DockOpen(crate::ui_types::DockPanel::Canvas)),
                ("table", tr("电子表格"), DockOpen(crate::ui_types::DockPanel::Spreadsheet)),
                ("sparkles", tr("命运塔罗"), OpenTarot),
                ("layout-dashboard", tr("独立窗口"), OpenModal(Modal::Windows)),
                ("chart-line", tr("资源监视器"), OpenModal(Modal::ResourceMonitor)),
                ("list", tr("应用任务管理器"), OpenModal(Modal::TaskManager)),
            ];
            for (i, (ic, lbl, act)) in items.into_iter().enumerate() {
                let col = i as i32 % 2;
                let row = i as i32 / 2;
                let cb = r(bx + col * (gw + 8), y + row * 72, gw, 64);
                let hot = ui::link(s, cb, act);
                p.panel(cb, 8, if hot { c.line } else { c.line_light }, if hot { c.surface } else { c.bg });
                p.icon(ic, r(cb.x + 12, cb.y + 12, 16, 16), c.sub);
                p.text(r(cb.x + 12, cb.y + 34, cb.w - 24, 20), lbl, 12, MEDIUM, c.ink, LEFT);
            }
        }
    }
}

/// Shared V2 Reasoning Picker & Model Picker popovers (Chat / Babe / Code).
pub fn render_popovers(p: &mut Canvas, s: &mut State, c: Colors, anchor_b: R, area: R) {
    let t = s.anim.popover_t.clamp(0.0, 1.0);
    if s.popover == Popover::None || t <= 0.01 {
        s.slider_track = R::default();
        return;
    }
    let y_lift = ((1.0 - t) * 6.0).round() as i32;
    match s.popover {
        Popover::Reasoning => draw_reasoning_popover(p, s, c, anchor_b, area, y_lift),
        Popover::Model => {
            s.slider_track = R::default();
            draw_model_picker_popover(p, s, c, anchor_b, area, y_lift);
        }
        Popover::None => {
            s.slider_track = R::default();
        }
    }
}

/// Exact V2 Reasoning Picker (320x154, frontend-v2-reasoning.png & components.css:1362-1391).
/// NO model list inside; live slider thumb + fill + tick dots + clickable model name -> Model Picker.
fn draw_reasoning_popover(p: &mut Canvas, s: &mut State, c: Colors, anchor: R, area: R, y_lift: i32) {
    let mw = 320.min(area.w - 24);
    let mh = 152;
    let mx = (anchor.x).clamp(area.x + 12, (area.right() - mw - 12).max(area.x + 12));
    let above = anchor.y - area.y > mh + 20;
    let my = if above {
        anchor.y - 8 - mh + y_lift
    } else {
        (anchor.bottom() + 8 - y_lift).min(area.bottom() - mh - 12)
    };
    let menu = r(mx, my, mw, mh);
    p.shadow_popover(menu, 16, c.dark);
    p.panel(menu, 16, c.line, c.surface);
    ui::link(s, menu, Noop);

    // Header: bolt icon (left) | Effort label (16px bold accent) + model › (center) | reset (right)
    p.icon("bolt", r(menu.x + 18, menu.y + 18, 20, 20), c.muted);
    let eff_ratio = if s.slider_dragging {
        s.slider_drag_val.clamp(0.0, 1.0)
    } else {
        s.anim.effort_pos.clamp(0.0, 1.0)
    };
    let disp_eff_id = if s.session_variants.is_empty() {
        s.effort.as_str()
    } else {
        s.effort_label_at(eff_ratio)
    };
    let eff = effort_label(disp_eff_id).to_owned();
    p.text(r(menu.x + 48, menu.y + 14, mw - 96, 22), &eff, 16, SEMIBOLD, c.accent, CENTER);

    let mname = s
        .session_model_entries
        .iter()
        .find(|e| !s.selected_model_id.is_empty() && e.id == s.selected_model_id)
        .map(|e| e.label.as_str())
        .filter(|l| !l.is_empty())
        .unwrap_or(if s.model.is_empty() { tr("选择会话模型") } else { &s.model });
    let mlabel = format!("{mname} ›");
    let ml_w = (p.width_of(&mlabel, 12, NORMAL) + 12).clamp(60, mw - 96);
    let ml_b = r(menu.x + (mw - ml_w) / 2, menu.y + 39, ml_w, 20);
    let h_mod = ui::link(s, ml_b, OpenModelPicker);
    p.text(ml_b, &mlabel, 12, NORMAL, if h_mod { c.ink } else { c.sub }, CENTER);

    let reset_disabled = s.busy || s.session_variants.is_empty();
    let rb = r(menu.right() - 40, menu.y + 15, 26, 26);
    if reset_disabled {
        p.icon("rotate-clockwise", rb.center(16), mix_color(c.muted, c.surface, 0.55));
    } else {
        ui::icon_btn(p, s, c, rb, ResetEffort, "rotate-clockwise", 16);
    }

    // Exact V2 Slider track (30px high, pill radius 15, 32px white thumb overhanging by 1px)
    let track = r(menu.x + 18, menu.y + 76, mw - 36, 30);
    s.slider_track = track;
    let can_drag = !s.busy && s.session_variants.len() >= 2;
    if can_drag {
        ui::link(s, r(track.x, track.y - 6, track.w, track.h + 12), SliderDown);
    }
    p.round(track, 15, c.raised);

    let inner_x0 = track.x + 16;
    let inner_span = (track.w - 32).max(1);
    let thumb_cx = inner_x0 + (inner_span as f32 * eff_ratio).round() as i32;
    let fill_w = (thumb_cx + 15 - track.x).clamp(30, track.w);
    p.round(r(track.x, track.y, fill_w, track.h), 15, if can_drag { c.accent } else { mix_color(c.accent, c.raised, 0.45) });

    // Evenly spaced 5px tick dots along inset rail
    let ticks = s.session_variants.len().max(1);
    if ticks >= 2 {
        for i in 0..ticks {
            let tx = inner_x0 + (inner_span as f32 * i as f32 / (ticks - 1) as f32).round() as i32;
            let on_fill = tx < thumb_cx;
            let dot_c = if on_fill {
                mix_color(0xffffff, c.accent, 0.62)
            } else {
                mix_color(c.sub, c.bg, 0.55)
            };
            p.round(r(tx - 2, track.y + 13, 5, 5), 3, dot_c);
        }
    } else {
        p.round(r(inner_x0 - 2, track.y + 13, 5, 5), 3, mix_color(0xffffff, c.accent, 0.62));
    }

    // 32x32 white overhanging circular thumb
    let th_r = r(thumb_cx - 16, track.y - 1, 32, 32);
    p.shadow_sm(th_r, 16, c.dark);
    p.panel(th_r, 16, c.line_light, if c.dark { 0xf4f6fb } else { 0xffffff });

    // Status footer text
    let status = if s.busy {
        tr("任务进行中，结束后可切换模型。")
    } else if s.session_variants.len() < 2 {
        tr("该模型不提供可调节的推理强度。")
    } else {
        tr("仅用于当前会话")
    };
    p.text(r(menu.x + 12, menu.y + 120, mw - 24, 18), status, 11, NORMAL, c.muted, CENTER);
}

/// Exact V2 Model Picker (model-picker.ts & components.css:2406-2417).
fn draw_model_picker_popover(p: &mut Canvas, s: &mut State, c: Colors, anchor: R, area: R, y_lift: i32) {
    let mw = 400.min(area.w - 24);
    let q = s.filter.to_lowercase();
    let entries: Vec<ModelEntry> = if !s.session_model_entries.is_empty() {
        s.session_model_entries
            .iter()
            .filter(|e| {
                q.is_empty()
                    || e.label.to_lowercase().contains(&q)
                    || e.model.to_lowercase().contains(&q)
                    || e.provider.to_lowercase().contains(&q)
            })
            .cloned()
            .collect()
    } else {
        s.models
            .iter()
            .filter(|m| q.is_empty() || m.title.to_lowercase().contains(&q) || m.id.to_lowercase().contains(&q))
            .map(|m| ModelEntry {
                id: m.id.clone(),
                label: m.title.clone(),
                model: m.id.clone(),
                provider: String::new(),
                default: false,
            })
            .collect()
    };
    let max_rows = entries.len().clamp(1, 6) as i32;
    let mh = 54 + max_rows * 48 + 30 + 38;
    let mx = (anchor.x).clamp(area.x + 12, (area.right() - mw - 12).max(area.x + 12));
    let above = anchor.y - area.y > mh + 16;
    let my = if above {
        (anchor.y - 8 - mh + y_lift).max(area.y + 8)
    } else {
        (anchor.bottom() + 8 - y_lift).min(area.bottom() - mh - 12)
    };
    let menu = r(mx, my, mw, mh);
    p.shadow_popover(menu, 12, c.dark);
    p.panel(menu, 12, c.line, c.bg);
    ui::link(s, menu, Noop);

    // Search input (reuses self.find with FIND_MODE = 2)
    let sb = r(menu.x + 8, menu.y + 8, mw - 16, 38);
    p.panel(sb, 7, if s.focus_outlines { c.accent } else { c.line }, c.raised);
    s.search = r(sb.x + 10, sb.y + 10, sb.w - 20, 18);

    // Model list
    let list_y = sb.bottom() + 6;
    if entries.is_empty() {
        p.text(
            r(menu.x + 8, list_y, mw - 16, 48),
            if s.session_model_entries.is_empty() && s.models.is_empty() {
                tr("模型池为空，请先添加模型。")
            } else {
                tr("没有匹配的模型")
            },
            12,
            NORMAL,
            c.muted,
            CENTER,
        );
    } else {
        for (i, e) in entries.iter().skip(s.model_offset).take(max_rows as usize).enumerate() {
            let rb = r(menu.x + 8, list_y + i as i32 * 48, mw - 16, 45);
            let selected = if !s.selected_model_id.is_empty() {
                e.id == s.selected_model_id
            } else {
                e.model == s.model || e.label == s.model
            };
            let hot = ui::link(s, rb, SelectModelEntry(e.id.clone()));
            if selected || hot {
                p.round(rb, 7, c.hover);
            }
            p.text(r(rb.x + 10, rb.y + 5, rb.w - 64, 18), &e.label, 13, MEDIUM, c.ink, LEFT);
            if !e.provider.is_empty() {
                p.text(r(rb.x + 10, rb.y + 24, rb.w - 64, 16), &e.provider, 11, NORMAL, c.muted, LEFT);
            }
            let badge = if selected {
                "✓"
            } else if e.default {
                tr("默认")
            } else {
                ""
            };
            if !badge.is_empty() {
                p.text(r(rb.right() - 50, rb.y, 40, rb.h), badge, 11, MEDIUM, c.accent, RIGHT);
            }
        }
    }

    // Status + manage model pool footer
    let foot_y = menu.bottom() - 68;
    let st_msg = if s.busy {
        tr("任务进行中，结束后可切换模型。")
    } else {
        tr("仅切换当前会话；全局默认模型保持不变。")
    };
    p.text(r(menu.x + 14, foot_y + 2, mw - 28, 22), st_msg, 11, NORMAL, c.muted, LEFT);
    p.fill(r(menu.x + 1, foot_y + 30, mw - 2, 1), c.line_light);
    let mb = r(menu.x + 1, foot_y + 31, mw - 2, 36);
    let hm = ui::link(s, mb, ManageModelPool);
    if hm {
        p.round(mb.pad(2), 6, c.hover);
    }
    p.text(r(mb.x + 14, mb.y, mb.w - 28, mb.h), tr("管理模型池"), 12, NORMAL, if hm { c.ink } else { c.sub }, LEFT);
}

pub fn render(p: &mut Canvas, s: &mut State, c: Colors, area_all: R, snap: bool) {
    let is_babe = s.page == Page::Babe;
    let insp_w = if !is_babe && area_all.w > 900 {
        (s.anim.inspector_w.round() as i32).clamp(0, 308)
    } else {
        0
    };
    let area = r(area_all.x, area_all.y, area_all.w - insp_w, area_all.h);
    let home = s.msgs.is_empty() && !s.busy && s.prompt.is_none();
    if home { s.chat = R::default(); }

    sub_header(p, s, c, area, home && !is_babe);

    let mid = area.x + area.w / 2;
    let cw = (area.w - 48).clamp(280, s.content_width.clamp(720, 1920));
    let has_chips = !s.chat_ext.quotes.is_empty() || !s.chat_ext.mentions.is_empty() || !s.chat_ext.excluded_topics.is_empty();
    let tall = (s.lines - 1).clamp(0, 4) * 20 + if s.draft.files.is_empty() { 0 } else { 54 } + if has_chips { 28 } else { 0 };
    let mut b = r(mid - cw / 2, area.bottom() - 134 - tall, cw, 102 + tall);

    if home {
        if is_babe {
            // Exact V2 Babe welcome (frontend-v2-babe.png)
            let cy = area.y + (area.h - 210) / 2;
            p.icon("heart", r(mid - 14, cy, 28, 28), c.muted);
            p.text(r(area.x, cy + 44, area.w, 30), tr("新的开始"), 22, SEMIBOLD, c.ink, CENTER);
            p.text(r(area.x, cy + 78, area.w, 22), tr("开始一段新的对话吧~"), 13, NORMAL, c.muted, CENTER);
            b.y = area.bottom() - 136 - tall;
        } else {
            // Exact V2 Welcome Stage (frontend-v2-welcome.png / frontend-v2-welcome-dark.png) — NO mountain!
            let block_h = 104 + b.h + 36 + 38;
            let top_y = (area.y + 44 + ((area.h - 44 - block_h) * 42 / 100)).max(area.y + 62);
            p.tracked_text(
                r(area.x, top_y, area.w, 16),
                "AUTONOMOUS WORKSPACE",
                10,
                MEDIUM,
                c.muted,
                CENTER,
                2,
                false,
            );
            p.text(r(area.x, top_y + 24, area.w, 52), "CIBYP", 48, BOLD, c.ink, CENTER);
            b.y = top_y + 104;

            // 4 equal full-width quick action cards below composer + location bar
            let qy = b.bottom() + 36;
            let gap = 8;
            let qw = (cw - gap * 3) / 4;
            for (i, (ic, txt, _)) in ui::IDEAS.iter().enumerate() {
                let qb = r(b.x + i as i32 * (qw + gap), qy, qw, 38);
                let hot = ui::link(s, qb, Idea(i));
                p.panel(qb, 8, if hot { c.line } else { c.line_light }, if hot { c.raised } else { c.surface });
                p.icon(ic, r(qb.x + 12, qb.y + 12, 13, 13), if hot { c.ink } else { c.muted });
                p.text(r(qb.x + 32, qb.y, qb.w - 40, qb.h), tr(txt), 12, MEDIUM, if hot { c.ink } else { c.sub }, LEFT);
            }
        }
    } else {
        let head_h = if is_babe { 68 } else { 44 };
        s.chat = r(b.x, area.y + head_h + 10, cw, (b.y - area.y - head_h - 24).max(40));
        messages(p, s, c);
        p.fill(r(area.x, b.y - 12, area.w, area.bottom() - b.y + 12), c.bg);
    }

    let model_btn = composer(p, s, c, b, is_babe, snap);
    composer_location_bar(p, s, c, b);

    // Full Babe Relationship Panel (metrics, milestones, shared memories CRUD, activities, reset)
    if is_babe && s.babe_rel_open {
        let rp = r(area.x + 16, area.y + 66, 360.min(area.w - 32), 340.min(area.h - 140));
        p.shadow_popover(rp, 12, c.dark);
        p.panel(rp, 12, c.line, c.bg);
        ui::link(s, rp, Noop);
        p.text(
            r(rp.x + 14, rp.y + 10, rp.w - 52, 22),
            &crate::i18n::ui_format!("{} · 相伴 {} 天 · {}", "{} · {} days together · {}", "{} · {} Tage zusammen · {}", babe_stage_label(&s.babe_stage), s.chat_ext.babe_days.max(1), babe_mood_label(&s.babe_mood)),
            13,
            SEMIBOLD,
            c.ink,
            LEFT,
        );
        ui::icon_btn(p, s, c, r(rp.right() - 32, rp.y + 8, 24, 24), BabeRelToggle, "x", 13);
        let mut ry = rp.y + 38;
        let mw = (rp.w - 40) / 3;
        for (i, (lbl, val)) in [(tr("好感"), s.babe_affection), (tr("信任"), s.babe_trust), (tr("熟悉"), s.babe_familiarity)].into_iter().enumerate() {
            let mx = rp.x + 14 + i as i32 * (mw + 6);
            p.text(r(mx, ry, mw - 24, 14), lbl, 10, NORMAL, c.muted, LEFT);
            p.mono_text(r(mx + mw - 28, ry, 28, 14), &format!("{}", val as i32), 10, NORMAL, c.sub, RIGHT);
            p.progress_bar(r(mx, ry + 16, mw, 4), (val / 100.0).clamp(0.0, 1.0), c.raised, c.accent);
        }
        ry += 28;
        if !s.chat_ext.babe_next_hint.is_empty() {
            p.text(r(rp.x + 14, ry, rp.w - 28, 18), &s.chat_ext.babe_next_hint, 10, NORMAL, c.muted, LEFT);
            ry += 20;
        }
        if !s.chat_ext.babe_milestones.is_empty() {
            let mut mx = rp.x + 14;
            for ms in s.chat_ext.babe_milestones.iter().take(4) {
                let lbl = format!("{} {}", babe_stage_label(&ms.stage), ms.date);
                let lw = p.width_of(&lbl, 9, NORMAL) + 12;
                if mx + lw > rp.right() - 14 { break; }
                let chip = r(mx, ry, lw, 18);
                p.round(chip, 4, c.raised);
                p.text(chip, &lbl, 9, NORMAL, c.sub, CENTER);
                mx += lw + 4;
            }
            ry += 24;
        }
        p.fill(r(rp.x + 12, ry, rp.w - 24, 1), c.line_light);
        ry += 8;
        let aw = (rp.w - 36) / 3;
        for (i, (act, lbl)) in [("date", tr("虚拟约会")), ("game", tr("文字小游戏")), ("goal", tr("共同小目标"))].into_iter().enumerate() {
            ui::pill_btn(p, s, c, r(rp.x + 12 + i as i32 * (aw + 6), ry, aw, 26), BabeActivity(act), None, lbl, false);
        }
        ry += 34;
        p.text(r(rp.x + 14, ry, rp.w - 108, 18), tr("共同回忆"), 11, SEMIBOLD, c.sub, LEFT);
        ui::pill_btn(p, s, c, r(rp.right() - 88, ry - 2, 74, 22), BabeResetRel, None, tr("重置关系"), false);
        ry += 22;
        let mems = s.chat_ext.babe_memories.clone();
        if mems.is_empty() {
            p.text(r(rp.x + 14, ry + 8, rp.w - 28, 24), tr("暂无记录的共同回忆"), 11, NORMAL, c.muted, LEFT);
        } else {
            for mem in mems.iter().take(4) {
                if ry + 34 > rp.bottom() - 8 { break; }
                let mb = r(rp.x + 12, ry, rp.w - 24, 30);
                p.panel(mb, 6, c.line_light, c.surface);
                let target = InlineTarget::BabeMemoryEdit(mem.id.clone());
                if s.inline_target.as_ref() == Some(&target) {
                    s.inline_rect = r(mb.x + 8, mb.y + 6, mb.w - 64, 18);
                } else {
                    p.text(r(mb.x + 8, mb.y, mb.w - 60, 30), &mem.content, 11, NORMAL, c.ink, LEFT);
                }
                ui::icon_btn(p, s, c, r(mb.right() - 48, mb.y + 5, 20, 20), InlineFocus(target, mem.content.clone()), "edit", 11);
                ui::icon_btn(p, s, c, r(mb.right() - 25, mb.y + 5, 20, 20), BabeMemoryDelete(mem.id.clone()), "trash", 11);
                ry += 34;
            }
        }
    }

    // Temporary chat & compaction banners
    if s.temp && !is_babe {
        let tb = r(b.x, area.y + 46, b.w, 26);
        p.panel(tb, 6, c.line_light, c.surface);
        p.text(r(tb.x + 10, tb.y, tb.w - 110, 26), tr("临时对话模式：不会写入历史或记忆"), 11, NORMAL, c.sub, LEFT);
        ui::pill_btn(p, s, c, r(tb.right() - 94, tb.y + 3, 88, 20), ExitTempChat, None, tr("退出临时"), false);
    }

    // @Mentions / #Topics / /Slash Popover above composer
    if !s.chat_ext.popover_kind.is_empty() && s.popover == Popover::None {
        let items = s.chat_ext.popover_items.clone();
        let kind = s.chat_ext.popover_kind;
        let max_n = items.len().clamp(1, 6) as i32;
        let ph = if kind == "mention" { 34 + max_n * 30 } else { 10 + max_n * 30 };
        let pw = 360.min(b.w);
        let pop = r(b.x, (b.y - ph - 8).max(area.y + 48), pw, ph);
        p.shadow_popover(pop, 9, c.dark);
        p.panel(pop, 9, c.line, c.bg);
        ui::link(s, pop, Noop);
        let mut py = pop.y + 5;
        if kind == "mention" {
            let mut tx = pop.x + 6;
            for (tk, tl) in [("all", tr("全部")), ("file", tr("文件")), ("skill", tr("技能")), ("knowledge", tr("知识")), ("tool", tr("工具")), ("context", tr("上下文"))] {
                let tw = p.width_of(tl, 10, MEDIUM) + 14;
                ui::pill_btn(p, s, c, r(tx, py, tw, 22), MentionTab(tk), None, tl, s.chat_ext.popover_tab == tk);
                tx += tw + 4;
            }
            py += 28;
        }
        if items.is_empty() {
            p.text(r(pop.x + 12, py, pw - 24, 24), tr("没有匹配项"), 11, NORMAL, c.muted, LEFT);
        } else {
            for (i, it) in items.iter().take(6).enumerate() {
                let rb = r(pop.x + 5, py + i as i32 * 30, pw - 10, 27);
                let act = match kind { "slash" => SlashPick(i), _ => MentionPick(i) };
                let hot = ui::link(s, rb, act);
                if hot || i == s.chat_ext.popover_idx { p.round(rb, 5, c.hover); }
                p.text(r(rb.x + 8, rb.y, rb.w - 92, 27), &it.label, 11, MEDIUM, c.ink, LEFT);
                p.text(r(rb.right() - 88, rb.y, 82, 27), &it.detail, 10, NORMAL, c.muted, RIGHT);
            }
        }
    }

    // Status banner (approval prompt / note / error)
    let status = if s.prompt.is_some() {
        tr("需要确认操作，点击查看详情").to_owned()
    } else if !s.chat_ext.compaction_status.is_empty() {
        s.chat_ext.compaction_status.clone()
    } else if !s.note.is_empty() {
        s.note.clone()
    } else if !s.info.is_empty() {
        s.info.clone()
    } else {
        String::new()
    };
    if !status.is_empty() {
        let is_prompt = s.prompt.is_some();
        let sb = r(b.x, if home { b.bottom() + 84 } else { b.y - 36 }, b.w, 28);
        ui::link(s, sb, if is_prompt { Prompt } else { Clear });
        p.panel(sb, 7, if is_prompt { c.accent } else { c.line }, if is_prompt { c.tint } else { c.surface });
        ui::label(p, r(sb.x + 12, sb.y, sb.w - 40, 28), &status, 12, if is_prompt { c.ink } else { c.sub });
        p.icon(if is_prompt { "arrow-up" } else { "x" }, r(sb.right() - 24, sb.y + 7, 14, 14), c.muted);
    }

    // Chat search overlay (Ctrl+F, matching index.html:3694-3702 and chat.css:611-634)
    if s.chat_search_open {
        render_chat_search_overlay(p, s, c, area);
    }

    render_popovers(p, s, c, model_btn, area);

    if insp_w > 0 {
        let slide = 308 - insp_w;
        p.with_clip(r(area.right(), area.y, insp_w, area.h), |p| {
            render_inspector(p, s, c, r(area.right() + slide, area.y, 308, area.h));
        });
    }
}

pub fn render_chat_search_overlay(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let bar_w = (area.w - 24).clamp(260, 620);
    let bar_x = area.x + (area.w - bar_w) / 2;
    let sb = r(bar_x, area.y, bar_w, 48);
    p.shadow_popover(sb, 10, c.dark);
    let focused = s.inline_target == Some(InlineTarget::ChatSearch);
    p.panel(sb, 10, if focused && s.focus_outlines { c.accent } else { c.line }, c.surface);
    ui::link(s, sb, Noop);
    p.icon("search", r(sb.x + 16, sb.y + 16, 15, 15), c.muted);
    let inp_r = r(sb.x + 41, sb.y + 14, (sb.w - 41 - 156).max(80), 20);
    ui::link(s, inp_r, InlineFocus(InlineTarget::ChatSearch, s.chat_search_query.clone()));
    if focused {
        s.inline_rect = inp_r;
    } else {
        let shown = if s.chat_search_query.is_empty() { tr("搜索聊天记录...") } else { &s.chat_search_query };
        p.text(inp_r, shown, 14, NORMAL, if s.chat_search_query.is_empty() { c.muted } else { c.ink }, LEFT);
    }
    let cnt = if s.chat_search_matches.is_empty() {
        "0 / 0".to_owned()
    } else {
        format!("{} / {}", s.chat_search_idx + 1, s.chat_search_matches.len())
    };
    p.mono_text(r(sb.right() - 152, sb.y, 48, sb.h), &cnt, 11, NORMAL, c.muted, RIGHT);
    ui::icon_btn(p, s, c, r(sb.right() - 98, sb.y + 10, 28, 28), ChatSearchPrev, "chevron-up", 14);
    ui::icon_btn(p, s, c, r(sb.right() - 66, sb.y + 10, 28, 28), ChatSearchNext, "chevron-down", 14);
    ui::icon_btn(p, s, c, r(sb.right() - 34, sb.y + 10, 28, 28), ToggleChatSearch, "x", 14);
}
