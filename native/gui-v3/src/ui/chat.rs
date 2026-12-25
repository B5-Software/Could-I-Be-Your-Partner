// SPDX-License-Identifier: GPL-3.0-or-later
//! 1:1 V2 Chat & Babe pages (frontend-v2-welcome.png, frontend-v2-chat-light.png,
//! frontend-v2-chat-dark.png, frontend-v2-babe.png, frontend-v2-reasoning.png).
use crate::anim::{anim_key, anim_key_i, anim_key_str_i};
use crate::i18n::tr;
use crate::{paint::*, state::*, ui};
use Action::*;
use windows_sys::Win32::Graphics::Gdi::DT_CALCRECT;

pub(super) fn babe_stage_label(stage: &str) -> &str {
    match stage {
        "strangers" => tr("ui.tui.relationshipStage.strangers"),
        "acquaintance" => tr("ui.tui.relationshipStage.acquaintance"),
        "friends" => tr("ui.tui.relationshipStage.friends"),
        "close" => tr("ui.tui.relationshipStage.close"),
        "dating" => tr("ui.tui.relationshipStage.dating"),
        "partner" => tr("ui.tui.relationshipStage.partner"),
        other => tr(other),
    }
}

pub(super) fn babe_mood_label(mood: &str) -> &str {
    match mood {
        "calm" => tr("v3.ui.8d62db99"),
        "bright" => tr("v3.ui.7420513d"),
        "touched" => tr("v3.ui.fde0b826"),
        "unsettled" => tr("v3.ui.5276a1e2"),
        other => tr(other),
    }
}

fn effort_label(effort: &str) -> &str {
    match effort {
        "" | "off" | "none" => tr("ui.modal.close"),
        "auto" => tr("panel.superAgent.approach"),
        "minimal" => tr("v3.ui.db71a9ec"),
        "low" => tr("ui.models.effort.low"),
        "medium" => tr("ui.models.effort.medium"),
        "high" => tr("ui.models.effort.high"),
        "xhigh" => tr("v3.ui.c34687da"),
        "max" => tr("v3.ui.2cd489b0"),
        "ultra" => tr("v3.ui.e9b58f9e"),
        other => other,
    }
}

const THOUGHT_HEAD_H: i32 = 32;
const THOUGHT_BODY_MIN_H: i32 = 30;
const THOUGHT_BODY_MAX_H: i32 = 400;

fn thought_body_height(p: &mut Canvas, m: &mut Entry, card_w: i32) -> i32 {
    if let Some((old_w, dpi, len, bh)) = m.pane.body_cache
        && old_w == card_w
        && dpi == p.dpi
        && len == m.reasoning.len()
    {
        return bh;
    }
    m.index_thought();
    let inner_w = (card_w - 2).max(40);
    let mut content_h = 0i32;
    let mut overflows = false;
    for i in 0..m.pane.starts.len() {
        content_h += thought_measure(p, m, i, inner_w);
        if content_h + 6 > THOUGHT_BODY_MAX_H {
            overflows = true;
            break;
        }
    }
    m.pane.overflows = overflows;
    let body_h = (content_h + 6).clamp(THOUGHT_BODY_MIN_H, THOUGHT_BODY_MAX_H);
    m.pane.body_cache = Some((card_w, p.dpi, m.reasoning.len(), body_h));
    body_h
}

fn thought_height_t(p: &mut Canvas, m: &mut Entry, card_w: i32, open_t: f32) -> i32 {
    if m.reasoning.is_empty() {
        return 0;
    }
    if open_t <= 0.001 {
        return THOUGHT_HEAD_H;
    }
    let body_h = thought_body_height(p, m, card_w) + 1;
    THOUGHT_HEAD_H + (body_h as f32 * open_t.clamp(0.0, 1.0)).round() as i32
}

fn thought_text(m: &Entry, i: usize) -> &str {
    let raw = m.block(i);
    raw.strip_suffix('\n')
        .map(|s| s.strip_suffix('\r').unwrap_or(s))
        .unwrap_or(raw)
}

fn thought_measure(p: &mut Canvas, m: &Entry, i: usize, w: i32) -> i32 {
    let text = thought_text(m, i);
    p.prose(r(0, 0, (w - 20).max(40), 18), text, 12, NORMAL, None)
        .max(18)
        + 6
}

fn thought_start(p: &mut Canvas, m: &mut Entry, area: R, delta: i32) -> (usize, i32) {
    let n = m.pane.starts.len();
    if n == 0 {
        return (0, 0);
    }
    let (mut idx, mut y) = m.pane.anchor.unwrap_or((n, area.h));
    idx = idx.min(n);
    y = y.saturating_add(delta);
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
    // A manual anchor is valid only while the rest of the content fills
    // this viewport. Rejoin the live tail on a large wheel step, a resize,
    // or a change of font. Only measure blocks that intersect the viewport.
    if m.pane.anchor.is_some() {
        let mut end = y;
        for i in idx..n {
            if end > area.h { break; }
            end += thought_measure(p, m, i, area.w);
        }
        if end <= area.h {
            m.pane.anchor = None;
            return thought_start(p, m, area, 0);
        }
    }
    (idx, y)
}

#[allow(clippy::too_many_arguments)]
fn thought(
    p: &mut Canvas,
    m: &mut Entry,
    c: Colors,
    head: R,
    ht_t: f32,
    open_t: f32,
    interactive: bool,
) {
    m.index_thought();
    let total_h = thought_height_t(p, m, head.w, open_t);
    let card = r(head.x, head.y, head.w, total_h);
    p.panel(card, 7, c.line_light, c.surface);
    p.fill(r(card.x, card.y + 4, 2, card.h - 8), mix_color(c.ink, c.surface, 0.78));
    if ht_t > 0.01 {
        p.layer(head.pad(1), 6, c.hover, (ht_t * 255.0).round() as u8);
    }
    p.icon(
        if m.pane.open { "chevron-down" } else { "chevron-right" },
        r(head.x + 10, head.y + 9, 13, 13),
        c.muted,
    );
    let label = if m.role == "stream" {
        crate::i18n::tf("v3.fmt.153468fa", &[("p0", &format!("{}", m.reasoning.chars().count()))])
    } else {
        crate::i18n::tf("v3.fmt.36648b94", &[("p0", &format!("{}", m.reasoning.chars().count()))])
    };
    p.text(
        r(head.x + 28, head.y, head.w - 38, head.h),
        &label,
        12,
        MEDIUM,
        mix_color(c.sub, c.ink, ht_t),
        LEFT,
    );
    m.pane.painted = 0;
    if open_t > 0.01 && card.h > head.h + 2 {
        let body = r(card.x + 1, card.y + head.h, card.w - 2, card.h - head.h - 1);
        m.pane.rect = if interactive && open_t > 0.5 { body } else { R::default() };
        p.fill(body, c.bg);
        p.fill(r(body.x, body.y, body.w, 1), c.line_light);
        let (mut idx, mut y) = thought_start(p, m, body, 0);
        let mut painted = 0usize;
        p.with_clip(body, |p| {
            while idx < m.pane.starts.len() && y < body.h {
                p.transcript.seek(m.pane.starts[idx]);
                let text = thought_text(m, idx);
                let bh = p.prose(r(body.x + 10, body.y + y + 4, (body.w - 20).max(40), 18), text, 12, NORMAL, Some(c.sub)).max(18) + 6;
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

#[derive(Clone, Copy)]
struct Spacing {
    padding: i32,
    gap: i32,
    line: i32,
    timestamp: i32,
}

fn spacing(s: &State) -> Spacing {
    match s.density.as_str() {
        "comfortable" => Spacing { padding: 28, gap: 24, line: 24, timestamp: 16 },
        "spacious" => Spacing { padding: 34, gap: 34, line: 26, timestamp: 16 },
        _ => Spacing { padding: 20, gap: 16, line: 23, timestamp: 19 },
    }
}

fn is_image_filename(name: &str) -> bool {
    matches!(
        std::path::Path::new(name)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg")
    )
}

fn format_attachment_meta(name: &str, size: u64) -> String {
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .chars()
        .take(8)
        .collect::<String>()
        .to_uppercase();
    let sz = if size == 0 {
        String::new()
    } else if size >= 1_048_576 {
        format!("{:.1} MB", size as f64 / 1_048_576.0)
    } else {
        format!("{} KB", ((size as f64 / 1024.0).round() as u64).max(1))
    };
    match (ext.is_empty(), sz.is_empty()) {
        (true, true) => "FILE".into(),
        (false, true) => ext,
        (true, false) => sz,
        (false, false) => format!("{ext} · {sz}"),
    }
}

fn attachment_grid_layout(count: usize, max_w: i32) -> (i32, i32, i32) {
    if count == 0 {
        return (0, 0, 0);
    }
    let cols = if max_w >= 460 && count > 1 { 2 } else { 1 };
    let card_w = if cols == 2 {
        ((max_w - 8) / 2).clamp(180, 260)
    } else {
        max_w.clamp(180, 280)
    };
    let rows = count.div_ceil(cols as usize) as i32;
    let total_h = 8 + rows * 52 + (rows - 1) * 6;
    (cols, card_w, total_h)
}

#[allow(clippy::too_many_arguments)]
fn draw_attachment_cards(
    p: &mut Canvas,
    s: &mut State,
    c: Colors,
    attachments: &[AttachmentItem],
    x_start: i32,
    max_w: i32,
    top_y: i32,
    right_align: bool,
) {
    let (cols, card_w, _) = attachment_grid_layout(attachments.len(), max_w);
    if cols == 0 {
        return;
    }
    for (idx, att) in attachments.iter().enumerate() {
        let col = idx as i32 % cols;
        let row = idx as i32 / cols;
        let cx = if right_align {
            x_start + max_w - (col + 1) * card_w - col * 8
        } else {
            x_start + col * (card_w + 8)
        };
        let cy = top_y + row * 58;
        let card = r(cx, cy, card_w, 52);
        let clickable = !att.path.is_empty();
        let hot = if clickable {
            let act = if att.is_image {
                OpenImagePreview(att.path.clone())
            } else {
                SavePresentedFile(att.path.clone())
            };
            ui::link(s, card, act)
        } else {
            false
        };
        let ht = s.anim.tween_hover(
            anim_key_i("att_hov", top_y as i64, idx as i64),
            hot,
            120.0,
        );
        p.panel(
            card,
            8,
            mix_color(c.line_light, c.accent, ht),
            mix_color(c.surface, c.raised, ht),
        );
        let ic_box = r(card.x + 10, card.y + 10, 32, 32);
        p.round(ic_box, 6, c.raised);
        p.icon(
            if att.is_image { "photo" } else { "file-text" },
            ic_box.center(15),
            if att.is_image { c.accent } else { c.sub },
        );
        let meta = format_attachment_meta(&att.name, att.size);
        p.text(r(card.x + 50, card.y + 9, (card.w - 80).max(24), 18), &att.name, 12, MEDIUM, c.ink, LEFT);
        p.mono_text(r(card.x + 50, card.y + 27, (card.w - 80).max(24), 15), &meta, 10, NORMAL, c.muted, LEFT);
        let act_ink = if !clickable {
            mix_color(c.muted, c.surface, 0.5)
        } else {
            mix_color(c.muted, c.ink, ht)
        };
        p.icon(
            if att.is_image { "eye" } else { "download" },
            r(card.right() - 24, card.y + 19, 13, 13),
            act_ink,
        );
    }
}

fn tool_badge(status: &str) -> Option<(&'static str, &'static str)> {
    match status {
        "running" => Some(("settings", tr("ui.tools.running"))),
        "error" => Some(("alert-triangle", tr("ui.tools.failed"))),
        "denied" => Some(("alert-triangle", tr("panel.quantStrategy.nsRejected"))),
        _ => None,
    }
}

fn extra_image_count(m: &Entry) -> usize {
    m.images
        .iter()
        .filter(|path| !m.attachments.iter().any(|a| a.is_image && a.path == **path))
        .count()
}

fn measure(p: &mut Canvas, m: &mut Entry, w: i32, layout: Spacing, open_t: f32) -> (i32, i32) {
    let settled = open_t <= 0.001 || open_t >= 0.999;
    let matches_target = (open_t >= 0.5) == m.pane.open;
    if settled
        && matches_target
        && let Some((old, dpi, line, height, width, old_open)) = m.measured
        && old == w && dpi == p.dpi && line == layout.line && old_open == m.pane.open
    {
        return (height, width);
    }
    let time_h = if m.time.is_empty() { 0 } else { layout.timestamp };
    let mut tw = w;
    let body_h = match m.role.as_str() {
        "user" => {
            let has_text = !m.text.trim().is_empty();
            let max_bw = (w * 76 / 100).min(680);
            let bubble_h = if has_text {
                tw = (max_bw - 30).max(36);
                if m.text.len() < 512 && !m.text.contains(['\r', '\n']) {
                    tw = tw.min(p.width_of(&m.text, 14, NORMAL) + 1);
                }
                p.prose(r(0, 0, tw, layout.line), &m.text, 14, NORMAL, None) + 21
            } else {
                0
            };
            let raw_att_h = attachment_grid_layout(m.attachments.len(), max_bw).2;
            let att_h = if !has_text && raw_att_h > 0 { raw_att_h - 8 } else { raw_att_h };
            bubble_h + att_h + time_h
        }
        "tool" | "system" => {
            let badge_w = if m.role == "tool" {
                tool_badge(&m.tool_status)
                    .map(|(_, lbl)| p.width_of(lbl, 10, MEDIUM) + 18)
                    .unwrap_or(0)
            } else {
                0
            };
            let right_pad = badge_w + if !m.detail.is_empty() || m.has_detail { 26 } else { 10 };
            let text_w = (w - 38 - right_pad).max(40);
            p.mono_text(r(0, 0, text_w, 100000), &m.text, 11, NORMAL, 0, DT_CALCRECT | WRAP).max(18) + 14
        }
        _ => {
            let thought = thought_height_t(p, m, w.max(80), open_t);
            let body = if m.text.is_empty() && thought > 0 { 0 } else {
                layout_markdown(p, r(0, 0, w, layout.line), &m.text, None, None)
            };
            let att_h = attachment_grid_layout(m.attachments.len(), w.min(680)).2;
            let meta = if m.sub_agent.is_some() || !m.files.is_empty() || m.excluded { 22 } else { time_h };
            thought + if thought > 0 && body > 0 { 8 } else { 0 } + body + att_h + meta
        }
    };
    let height = body_h + layout.gap + image_rows(extra_image_count(m), w) * 29;
    if settled && matches_target {
        m.measured = Some((w, p.dpi, layout.line, height, tw, m.pane.open));
    }
    (height, tw)
}

fn start(p: &mut Canvas, s: &mut State, delta: i32) -> (usize, i32) {
    let n = s.msgs.len();
    let b = s.chat;
    if n == 0 {
        return (0, 0);
    }
    let layout = spacing(s);
    let bottom = b.h - layout.padding + layout.gap;
    let (mut index, mut y) = s.anchor.unwrap_or((n, bottom));
    index = index.min(n);
    y += delta;
    while index > 0 && y > 0 {
        index -= 1;
        let open_t = if s.msgs[index].reasoning.is_empty() {
            0.0
        } else {
            let def = if s.msgs[index].pane.open { 1.0 } else { 0.0 };
            s.anim.peek_tween(anim_key_str_i("thought", &s.key, index as i64), def)
        };
        y -= measure(p, &mut s.msgs[index], b.w, layout, open_t).0;
    }
    if index == 0 {
        y = y.min(layout.padding);
    }
    while index < n {
        let open_t = if s.msgs[index].reasoning.is_empty() {
            0.0
        } else {
            let def = if s.msgs[index].pane.open { 1.0 } else { 0.0 };
            s.anim.peek_tween(anim_key_str_i("thought", &s.key, index as i64), def)
        };
        let th = measure(p, &mut s.msgs[index], b.w, layout, open_t).0;
        if y + th > 0 {
            break;
        }
        index += 1;
        y += th;
    }
    // Scrolling or jumping into the final viewport resumes following the tail.
    if s.anchor.is_some() {
        let mut end = y;
        for idx in index..n {
            if end > bottom { break; }
            let open_t = if s.msgs[idx].reasoning.is_empty() {
                0.0
            } else {
                let def = if s.msgs[idx].pane.open { 1.0 } else { 0.0 };
                s.anim.peek_tween(anim_key_str_i("thought", &s.key, idx as i64), def)
            };
            end += measure(p, &mut s.msgs[idx], b.w, layout, open_t).0;
        }
        if end <= bottom {
            s.anchor = None;
            return start(p, s, 0);
        }
    }
    (index, y)
}

pub fn scroll(p: &mut Canvas, s: &mut State, delta: i32) {
    for idx in s.chat_ext.visible_messages.clone() {
        let Some(m) = s.msgs.get_mut(idx) else { break; };
        if m.pane.open && m.pane.overflows && s.chat.hit(s.mouse.0, s.mouse.1)
            && m.pane.rect.hit(s.mouse.0, s.mouse.1)
        {
            // Contain the entire gesture here, including inertial wheel events.
            if !((m.pane.anchor.is_none() && delta < 0)
                || (m.pane.anchor == Some((0, 0)) && delta > 0))
            {
                let next = thought_start(p, m, m.pane.rect, delta);
                if delta > 0 || m.pane.anchor.is_some() { m.pane.anchor = Some(next); }
            }
            return;
        }
    }
    if s.msgs.is_empty() || (s.anchor.is_none() && delta < 0) {
        return;
    }
    s.chat_ext.request_selected = None;
    let (i, y) = start(p, s, delta);
    if delta > 0 || s.anchor.is_some() { s.anchor = Some((i, y)); }
}

fn image_rows(count: usize, width: i32) -> i32 {
    count.div_ceil((width / 118).max(1) as usize) as i32
}

pub fn messages(p: &mut Canvas, s: &mut State, c: Colors, viewport: R) {
    let b = s.chat;
    let hit_start = s.hits.len();
    let pointer = s.mouse;
    if !s.over_transcript(pointer.0, pointer.1) { s.mouse = (-1, -1); }
    for idx in s.chat_ext.visible_messages.clone() {
        if let Some(m) = s.msgs.get_mut(idx) { m.pane.rect = R::default(); }
    }
    let layout = spacing(s);
    let mut first_visible = 0;
    s.chat_ext.code_copy_hits.clear();
    s.chat_ext.msg_rects.clear();
    p.transcript.reset(s.chat_ext.selection, c.dark);
    let mut code_copies: Vec<(R, String)> = Vec::new();
    p.with_clip(b, |p| {
    let (i, mut y) = start(p, s, 0);
    first_visible = i;
    let mut last = i;
    while last < s.msgs.len() && y < b.h {
        let (has_reason, is_open) = (!s.msgs[last].reasoning.is_empty(), s.msgs[last].pane.open);
        let open_t = if has_reason {
            s.anim.tween(
                anim_key_str_i("thought", &s.key, last as i64),
                if is_open { 1.0 } else { 0.0 },
                180.0,
            )
        } else {
            0.0
        };
        let (height, tw) = measure(p, &mut s.msgs[last], b.w, layout, open_t);
        let th = height - image_rows(extra_image_count(&s.msgs[last]), b.w) * 29;
        if y <= 30 { first_visible = last; }
        let yy = b.y + y;
        let extra = thought_height_t(p, &mut s.msgs[last], b.w.max(80), open_t);
        if extra > 0 {
            let head = r(b.x, yy, b.w.max(80), THOUGHT_HEAD_H);
            let hot = ui::link(s, head, ThoughtToggle(last));
            let ht_t = s.anim.tween_hover(
                anim_key_str_i("thought_h", &s.key, last as i64),
                hot,
                120.0,
            );
            if is_open { p.transcript.source(last, false); }
            thought(p, &mut s.msgs[last], c, head, ht_t, open_t, is_open);
            p.transcript.finish();
            if is_open { s.chat_ext.msg_rects.push((s.msgs[last].pane.rect, last)); }
        }
        let (role, text, has_detail_card, time, tool_status, excluded, has_sub, images, files, attachments) = {
            let m = &s.msgs[last];
            (
                m.role.clone(),
                m.text.clone(),
                !m.detail.is_empty() || m.has_detail,
                m.time.clone(),
                m.tool_status.clone(),
                m.excluded,
                m.sub_agent.is_some(),
                m.images.clone(),
                m.files.clone(),
                m.attachments.clone(),
            )
        };
        p.transcript.source(last, true);
        match role.as_str() {
            "user" => {
                let time_h = if time.is_empty() { 0 } else { layout.timestamp };
                let has_text = !text.trim().is_empty();
                let max_bw = (b.w * 76 / 100).min(680);
                let raw_att_h = attachment_grid_layout(attachments.len(), max_bw).2;
                let att_h = if !has_text && raw_att_h > 0 { raw_att_h - 8 } else { raw_att_h };
                let box_h = (th - time_h - att_h - layout.gap).max(0);
                let mut att_top = yy;
                if has_text {
                    let boxx = r(b.right() - tw - 30, yy, tw + 30, box_h);
                    p.panel(boxx, 11, if excluded { c.warn } else { c.line_light }, c.raised);
                    p.prose(r(boxx.x + 15, boxx.y + 10, tw, layout.line), &text, 14, NORMAL, Some(c.ink));
                    if excluded {
                        p.text(r(boxx.x - 76, boxx.y + 6, 70, 16), tr("ui.messageEdit.excluded"), 9, NORMAL, c.warn, RIGHT);
                    }
                    let del_r = r(boxx.x - 26, boxx.y + 4, 22, 22);
                    let hover_area = r(del_r.x, boxx.y, boxx.right() - del_r.x, boxx.h);
                    s.chat_ext.msg_rects.push((hover_area, last));
                    if s.msgs[last].editable && (boxx.hit(s.mouse.0, s.mouse.1) || del_r.hit(s.mouse.0, s.mouse.1)) {
                        ui::icon_btn(p, s, c, del_r, QuickDeleteOpen(last, false), "trash", 12);
                    }
                    att_top = boxx.bottom() + 8;
                }
                if !attachments.is_empty() {
                    draw_attachment_cards(p, s, c, &attachments, b.right() - max_bw, max_bw, att_top, true);
                }
                if !time.is_empty() {
                    p.mono_text(r(b.right() - 56, yy + th - layout.gap - 13, 56, 13), &time, 10, NORMAL, c.muted, RIGHT);
                }
            }
            "tool" | "system" => {
                let area = r(b.x, yy, b.w.max(80), th - layout.gap);
                s.chat_ext.msg_rects.push((area, last));
                let is_tool = role == "tool";
                let badge = if is_tool { tool_badge(&tool_status) } else { None };
                let pulse = if is_tool && tool_status == "running" { s.anim.pulse() } else { 1.0 };
                let (stripe_c, icon_name, icon_c, badge_bg, badge_fg) = if !is_tool {
                    (mix_color(c.ink, c.surface, 0.78), "terminal", c.muted, c.surface, c.muted)
                } else {
                    match tool_status.as_str() {
                        "running" => {
                            let ac = mix_color(c.accent, c.surface, 0.45 * (1.0 - pulse));
                            (ac, "settings", ac, mix_color(c.tint, c.surface, 0.4 * (1.0 - pulse)), ac)
                        }
                        "error" | "denied" => (
                            c.danger,
                            "alert-triangle",
                            c.danger,
                            mix_color(c.danger, c.surface, 0.84),
                            c.danger,
                        ),
                        _ => (mix_color(c.green, c.surface, 0.45), "circle-check", c.green, c.surface, c.green),
                    }
                };
                let hot_card = has_detail_card && ui::link(s, area, ToolDetail(last));
                let ht = s.anim.tween_hover(
                    anim_key_i("tool_hov", last as i64, 0),
                    hot_card,
                    120.0,
                );
                p.panel(
                    area,
                    7,
                    mix_color(c.line_light, c.line, ht),
                    mix_color(c.surface, c.raised, ht),
                );
                p.fill(r(area.x, area.y + 4, 2, area.h - 8), stripe_c);
                p.icon(icon_name, r(area.x + 10, area.y + 8, 13, 13), icon_c);
                let mut right_used = 10;
                if has_detail_card {
                    ui::icon_btn(p, s, c, r(area.right() - 24, area.y + 5, 20, 20), ToolDetail(last), "external-link", 12);
                    right_used = 26;
                }
                if let Some((_, lbl)) = badge {
                    let bw = p.width_of(lbl, 10, MEDIUM) + 12;
                    let br = r(area.right() - right_used - bw, area.y + 6, bw, 18);
                    p.round(br, 5, badge_bg);
                    p.text(br, lbl, 10, MEDIUM, badge_fg, CENTER);
                    right_used += bw + 6;
                }
                let inner = r(area.x + 28, area.y + 6, (area.w - 38 - right_used).max(40), (area.h - 12).max(16));
                p.with_clip(inner, |p| {
                    p.prose_face(r(inner.x, inner.y, inner.w, 16), &text, 11, NORMAL, Some(c.sub), true);
                });
            }
            _ => {
                let body_y = yy + extra + if extra > 0 && !text.is_empty() { 8 } else { 0 };
                let body_h = if text.is_empty() && extra > 0 { 0 } else {
                    layout_markdown(p, r(b.x, body_y, b.w, layout.line), &text, Some(c), Some(&mut code_copies))
                };
                let att_h = attachment_grid_layout(attachments.len(), b.w.min(680)).2;
                if !attachments.is_empty() {
                    draw_attachment_cards(p, s, c, &attachments, b.x, b.w.min(680), body_y + body_h + 8, false);
                }
                let meta_y = body_y + body_h + att_h;
                let mut rx_chip = b.x + 90;
                if has_sub {
                    ui::pill_btn(p, s, c, r(rx_chip, meta_y + 2, 92, 20), OpenSubAgent(last), Some("cpu"), tr("v3.ui.16bb55f0"), false);
                    rx_chip += 98;
                }
                for fpath in files.iter().take(2) {
                    let fname = std::path::Path::new(fpath).file_name().and_then(|n| n.to_str()).unwrap_or(tr("ui.attachments.file"));
                    let fw = (p.width_of(fname, 10, NORMAL) + 26).clamp(60, 180);
                    ui::pill_btn(p, s, c, r(rx_chip, meta_y + 2, fw, 20), SavePresentedFile(fpath.clone()), Some("download"), fname, false);
                    rx_chip += fw + 6;
                }
                if excluded {
                    p.text(r(rx_chip, meta_y + 4, 72, 16), tr("ui.messageEdit.excluded"), 9, NORMAL, c.warn, LEFT);
                }
                if !time.is_empty() {
                    p.mono_text(r(b.x + 3, meta_y + layout.timestamp - 13, 80, 13), &time, 10, NORMAL, c.muted, LEFT);
                }
                if !text.is_empty() {
                    let cb = r(b.right() - 24, body_y, 22, 22);
                    let db = r(b.right() - 48, body_y, 22, 22);
                    let row_r = r(b.x, body_y, b.w, body_h.max(24));
                    s.chat_ext.msg_rects.push((row_r, last));
                    if row_r.hit(s.mouse.0, s.mouse.1) || cb.hit(s.mouse.0, s.mouse.1) || db.hit(s.mouse.0, s.mouse.1) {
                        ui::icon_btn(p, s, c, cb, Copy(last), "copy", 13);
                        if s.msgs[last].editable { ui::icon_btn(p, s, c, db, QuickDeleteOpen(last, false), "trash", 12); }
                    }
                }
            }
        }
        p.transcript.finish();
        let cols = (b.w / 118).max(1);
        let extra_images = images
            .into_iter()
            .filter(|path| !attachments.iter().any(|a| a.is_image && a.path == *path));
        for (i, path) in extra_images.enumerate() {
            let offset = (i as i32 % cols) * 118;
            let x = if role == "user" { b.right() - 112 - offset } else { b.x + offset };
            let label = format!("{} {}", tr("v3.ui.81946fbf"), i + 1);
            ui::pill_btn(p, s, c, r(x, yy + th - layout.gap + 3 + i as i32 / cols * 29, 112, 24), OpenImagePreview(path), Some("photo"), &label, false);
        }
        y += height;
        last += 1;
        s.drawn += 1;
    }
    s.chat_ext.visible_messages = i..last;
    for (cb, code_str) in code_copies {
        ui::link(s, cb, CopyRaw(code_str));
    }
    if s.anchor.is_some() && !s.msgs.is_empty() {
        let db = r(b.x + b.w / 2 - 16, b.bottom() - 40, 32, 32);
        p.shadow_sm(db, 16, c.dark);
        let hot = ui::link(s, db, Down);
        let ht = s.anim.tween_hover(anim_key("chat_down_fab"), hot, 120.0);
        p.panel(db, 16, c.line, mix_color(c.bg, c.hover, ht));
        p.icon("arrow-down", db.center(14), c.ink);
    }
    });
    ui::clip_hits(s, hit_start, b);
    s.mouse = pointer;
    request_rail(p, s, c, viewport, first_visible);
}

const STOP_STEP: i32 = 15;

fn preview_text(text: &str, limit: usize) -> String {
    let sample: String = text.chars().take(limit).collect();
    sample.lines().filter(|line| {
        !line.contains('|') || !line.chars().all(|ch| "|-: ".contains(ch))
    }).map(|line| line.trim().replace(" | ", "").replace(['|', '`', '*'], ""))
        .collect::<String>()
}

fn request_rail(p: &mut Canvas, s: &mut State, c: Colors, viewport: R, first: usize) {
    let requests = &s.chat_ext.request_indices;
    let count = requests.len();
    if count == 0 || viewport.h < 38 || s.chat.x < viewport.x + 24 { s.chat_ext.request_rail = R::default(); return; }
    let rail = r(viewport.x + 4, viewport.y + 8, 20, viewport.h - 16);
    let paging = count > ((rail.h - 6) / STOP_STEP).max(1) as usize;
    let controls = paging && rail.h >= 62;
    let visible = count.min(((rail.h - if controls { 50 } else { 6 }) / STOP_STEP).max(1) as usize);
    let active = s.chat_ext.request_selected.and_then(|i| requests.binary_search(&i).ok())
        .unwrap_or_else(|| if s.anchor.is_none() { count - 1 } else {
            requests.partition_point(|&i| i <= first).saturating_sub(1)
        });
    if s.chat_ext.request_active != Some(active) || s.chat_ext.request_rail.h != rail.h {
        s.chat_ext.request_active = Some(active);
        s.chat_ext.request_offset = s.chat_ext.request_offset.clamp((active + 1).saturating_sub(visible), active);
    }
    s.chat_ext.request_rail = if paging { rail } else { R::default() };
    let offset = s.chat_ext.request_offset.min(count - visible);
    s.chat_ext.request_offset = offset;
    if controls {
        let step = visible.saturating_sub(1).max(1) as i32;
        for (available, y, icon, delta) in [
            (offset > 0, rail.y, "chevron-up", -step),
            (offset + visible < count, rail.bottom() - 20, "chevron-down", step),
        ] {
            if !available { continue; }
            let area = r(rail.x, y, rail.w, 20);
            let hot = ui::link(s, area, RequestPage(delta));
            p.round(area, 10, if hot { c.tint } else { mix_color(c.bg, c.ink, 0.06) });
            p.icon(icon, area.center(12), if hot { c.accent } else { c.sub });
        }
    }
    let top = rail.y + (rail.h - visible as i32 * STOP_STEP + 2) / 2;
    let mut hovered = None;
    for i in 0..visible {
        let turn = offset + i;
        let index = s.chat_ext.request_indices[turn];
        let button = r(rail.x + 1, top + i as i32 * STOP_STEP, 18, 13);
        let hot = ui::link(s, button, JumpMessage(index));
        let size = if hot { 8 } else if turn == active { 7 } else { 6 };
        let ink = if turn == active { c.ink } else { mix_color(c.bg, c.ink, if hot { 0.6 } else { 0.24 }) };
        let clipped = (i == 0 && offset > 0) || (i + 1 == visible && offset + visible < count);
        let fade = clipped && !hot && turn != active;
        p.round(button.center(if fade { 5 } else { size }), 4, if fade { mix_color(c.bg, ink, 0.5) } else { ink });
        if hot { hovered = Some((button, turn, index)); }
    }
    let Some((button, turn, index)) = hovered else { return; };
    let Some(request) = s.msgs.get(index) else { return; };
    let next = s.chat_ext.request_indices.get(turn + 1).copied().unwrap_or(s.msgs.len());
    let prompt = preview_text(&request.text, 180);
    let reply = s.msgs[index + 1..next].iter().rev()
        .find(|m| m.role == "assistant" && !m.text.is_empty())
        .map(|m| preview_text(&m.text, 240)).unwrap_or_default();
    let width = ((viewport.w - 44) * 52 / 100).clamp(120, 300).min(viewport.w - 40);
    if width < 110 { return; }
    let w = width - 30;
    let ph = p.prose(r(0, 0, w, 18), &prompt, 13, SEMIBOLD, None).min(36);
    let rh = if reply.is_empty() { 0 } else { 6 + p.prose(r(0, 0, w, 19), &reply, 13, NORMAL, None).min(57) };
    let height = 13 + ph + rh + 9 + 14 + 13;
    let y = (button.y + 6 - height / 2).clamp(rail.y, (rail.bottom() - height).max(rail.y));
    let tip_t = s.anim.tween_enter(anim_key("rail_tip"), 1.0, 130.0);
    let x_slide = -((1.0 - tip_t) * 6.0).round() as i32;
    let tip = r(rail.right() + 10 + x_slide, y, width, height);
    if tip.w > 0 && tip.h > 0 && tip_t > 0.15 {
        s.overlay_rects.push((tip, OCCLUDE_ALL));
    }
    p.with_opacity(tip.pad(-36), tip_t, |p| {
        p.shadow_soft(tip, 12, 8, 28, 0.12, c.dark);
        p.panel(tip, 12, c.line, c.bg);
        let x = tip.x + 15;
        p.with_clip(r(x, y + 13, w, ph), |p| {
            p.prose(r(x, y + 13, w, 18), &prompt, 13, SEMIBOLD, Some(c.ink));
        });
        if rh > 0 {
            p.with_clip(r(x, y + 19 + ph, w, rh - 6), |p| {
                p.prose(r(x, y + 19 + ph, w, 19), &reply, 13, NORMAL, Some(c.sub));
            });
        }
        let footer = r(x, tip.bottom() - 27, w, 14);
        p.text(footer, &format!("{} / {count}", turn + 1), 11, NORMAL, c.muted, LEFT);
        p.text(footer, &request.time, 11, NORMAL, c.muted, RIGHT);
    });
}

/// Exact V2 floating composer (frontend-v2.css:1482-1647).
fn composer(p: &mut Canvas, s: &mut State, c: Colors, b: R, is_babe: bool, snap: bool) -> R {
    // Soft ambient composer shadow (V2 --v2-shadow-composer)
    p.shadow_composer(b, 13, c.dark);
    let focus_t = s.anim.tween(
        anim_key("composer_focus"),
        if s.focused && s.focus_outlines { 1.0 } else { 0.0 },
        140.0,
    );
    let border_c = mix_color(c.line, c.accent, focus_t);
    p.panel(b, 13, border_c, c.bg);

    let mut top = b.y + 15;
    let has_chips = !s.chat_ext.quotes.is_empty() || !s.chat_ext.mentions.is_empty() || !s.chat_ext.excluded_topics.is_empty();
    if has_chips {
        let mut cx = b.x + 12;
        for (i, q) in s.chat_ext.quotes.clone().iter().enumerate().take(2) {
            let lbl = crate::i18n::tf("v3.fmt.02f3ba41", &[("p0", &q.chars().take(16).collect::<String>())]);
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
            let lbl = crate::i18n::tf("v3.fmt.7c0e398b", &[("t", &t.to_string())]);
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
    if !s.draft.files.is_empty() {
        let files = s.draft.files.clone();
        let mut cx = b.x + 12;
        let max_right = b.right() - 12;
        let mut drawn = 0usize;
        for (idx, file) in files.iter().enumerate() {
            let remaining = files.len() - idx;
            let reserve = if remaining > 1 { 108 } else { 0 };
            let avail = max_right - cx - reserve;
            if avail < 168 && drawn > 0 {
                break;
            }
            let chip_w = avail.clamp(140, 224).min((max_right - cx).max(120));
            let chip = r(cx, top, chip_w, 46);
            p.panel(chip, 9, c.line_light, c.surface);
            let ic_box = r(chip.x + 9, chip.y + 9, 28, 28);
            p.round(ic_box, 6, c.raised);
            let name = std::path::Path::new(file)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(file);
            let is_img = is_image_filename(name);
            p.icon(
                if is_img { "photo" } else { "file-text" },
                ic_box.center(14),
                if is_img { c.accent } else { c.sub },
            );
            p.text(r(chip.x + 46, chip.y + 7, (chip.w - 76).max(24), 16), name, 12, MEDIUM, c.ink, LEFT);
            let size = s.draft_file_size(file);
            let meta = format_attachment_meta(name, size);
            p.mono_text(r(chip.x + 46, chip.y + 24, (chip.w - 76).max(24), 14), &meta, 10, NORMAL, c.muted, LEFT);
            ui::icon_btn(p, s, c, r(chip.right() - 28, chip.y + 12, 22, 22), RemoveFile(idx), "x", 12);
            cx += chip_w + 8;
            drawn += 1;
        }
        if drawn < files.len() {
            let overflow_w = (max_right - cx).clamp(72, 102);
            ui::pill_btn(
                p,
                s,
                c,
                r(cx, top + 9, overflow_w, 28),
                OpenModal(Modal::Attachments),
                None,
                &crate::i18n::tf("v3.fmt.467f46ed", &[("p0", &format!("{}", files.len()))]),
                false,
            );
        }
        top += 54;
    }

    // Native EDIT placement
    let ih = (b.bottom() - 52 - top).max(40);
    s.set_input(r(b.x + 17, top, b.w - 34, ih), c.bg);
    if snap {
        let ph = if is_babe {
            tr("ui.babe.inputPlaceholder")
        } else {
            tr("v3.ui.c955d730")
        };
        if s.draft.text.is_empty() {
            p.text(r(s.input.x, s.input.y, s.input.w, 22), ph, 14, NORMAL, c.muted, LEFT);
        } else {
            p.with_clip(s.input, |p| {
                p.prose(r(s.input.x, s.input.y, s.input.w, 22), &s.draft.text, 14, NORMAL, Some(c.ink));
            });
        }
    }

    // Divider line above bottom meta/action row
    let row_y = b.bottom() - 45;
    p.fill(r(b.x + 13, row_y, b.w - 26, 1), c.line_light);

    let show_mic = s.chat_ext.mic_ready || s.chat_ext.stt_recording;
    let action_width = 108 + if show_mic { 30 } else { 0 } - if is_babe { 30 } else { 0 };
    let mb = model_bar(p, s, c, r(b.x + 13, row_y + 7, b.w - 13 - action_width, 28));

    let send = r(b.right() - 41, row_y + 7, 28, 28);
    if s.busy {
        let hot = ui::link(s, send, Stop);
        let ht = s.anim.tween_hover(anim_key("composer_send"), hot, 120.0);
        p.round(send, 7, mix_color(c.primary, mix_color(c.primary, c.bg, 0.14), ht));
        p.icon("player-stop", send.center(13), c.primary_fg);
    } else {
        let hot = ui::link(s, send, Send);
        let ht = s.anim.tween_hover(anim_key("composer_send"), hot, 120.0);
        p.round(send, 7, mix_color(c.primary, mix_color(c.primary, c.bg, 0.14), ht));
        p.icon("arrow-up", send.center(14), c.primary_fg);
    }
    let mut ax = send.x - 32;
    if show_mic {
        let mic_r = r(ax, row_y + 7, 28, 28);
        if s.chat_ext.stt_recording {
            p.round(mic_r, 6, c.danger);
            p.icon("microphone", mic_r.center(15), 0xffffff);
            ui::link(s, mic_r, VoiceMicToggle);
        } else {
            ui::icon_btn(p, s, c, mic_r, VoiceMicToggle, "microphone", 15);
        }
        ax -= 30;
    }
    if !is_babe {
        ui::icon_btn(p, s, c, r(ax, row_y + 7, 28, 28), ToggleDrawer(Drawer::Todo), "list-check", 15);
        ax -= 30;
    }
    ui::icon_btn(p, s, c, r(ax, row_y + 7, 28, 28), OpenModal(Modal::Camera), "camera", 15);
    mb
}

/// Fit the same approval and model controls in chat, Babe and the code pane.
pub(super) fn model_bar(p: &mut Canvas, s: &mut State, c: Colors, row: R) -> R {
    let space = ui::approval::toolbar(p, s, c, row);
    let model = if s.model.is_empty() { tr("v3.ui.4e769dd2") } else { &s.model };
    let effort = effort_label(&s.effort);
    let e_w = p.width_of(effort, 10, NORMAL);
    let desired = 30 + p.width_of(model, 12, MEDIUM) + e_w;
    let rt = if s.runtime_label.is_empty() { tr("ui.frontend.host") } else { tr(&s.runtime_label) };
    let badge_label = tr("v3.ui.4d9492c5");
    let rt_w = if space.w > 202 { p.width_of_face(rt, 10, NORMAL, true) + 12 } else { 0 };
    let badge_w = if s.chat_ext.minimal && space.w > 260 && s.mode != "babe" {
        p.width_of(badge_label, 10, MEDIUM) + 14
    } else { 0 };
    let mut edge = space.right();
    if badge_w > 0 {
        let badge = r(edge - badge_w, row.y + 4, badge_w, 20);
        p.round(badge, 5, c.tint);
        p.text(badge, badge_label, 10, MEDIUM, c.accent, CENTER);
        edge -= badge_w + 6;
    }
    if rt_w > 0 {
        let rt_box = r(edge - rt_w, row.y + 4, rt_w, 20);
        p.round(rt_box, 5, c.surface);
        p.mono_text(rt_box, rt, 10, NORMAL, c.muted, CENTER);
        edge -= rt_w + 6;
    }
    let width = desired.clamp(60, 320).min((edge - space.x).max(0));
    let mb = r(edge - width, row.y + 1, width, row.h - 2);
    let hot = ui::link(s, mb, OpenReasoningPopover) || matches!(s.popover, Popover::Reasoning | Popover::Model);
    let ht = s.anim.tween_hover(anim_key("composer_model_pill"), hot, 120.0);
    if ht > 0.01 {
        p.panel(mb, 6, mix_color(c.bg, c.line, ht), mix_color(c.bg, c.raised, ht));
    }
    let show_effort = mb.w >= e_w + 64;
    let label_w = (width - 22 - if show_effort { 7 + e_w } else { 0 }).max(0);
    let model = if s.model.is_empty() { tr("v3.ui.4e769dd2") } else { &s.model };
    p.text(r(mb.x + 5, mb.y, label_w, mb.h), model, 12, MEDIUM, c.ink, LEFT);
    if show_effort {
        p.text(r(mb.right() - 17 - e_w, mb.y, e_w + 2, mb.h), effort_label(&s.effort), 10, NORMAL, c.accent, LEFT);
    }
    if width >= 14 {
        p.icon("chevron-down", r(mb.right() - 14, mb.y + 7, 12, 12), c.muted);
    }
    mb
}

fn composer_location_bar(p: &mut Canvas, s: &mut State, c: Colors, b: R) {
    let ly = b.bottom() + 5;
    let ws = if s.workspace.is_empty() {
        tr("ui.frontend.workspace").to_owned()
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

    let hint = tr("ui.frontend.inputHint");
    let hw = p.width_of_face(hint, 10, NORMAL, true) + 12;
    if b.right() - hw >= wb.right() {
        p.mono_text(r(b.right() - hw, ly, hw, 18), hint, 10, NORMAL, c.muted, RIGHT);
    }
}


/// Exact V2 Chat & Babe headers (frontend-v2.css:1185-1250 & 1764-1837).
fn sub_header(p: &mut Canvas, s: &mut State, c: Colors, area: R, is_welcome: bool) {
    if s.page == Page::Babe {
        p.fill(r(area.x, area.y, area.w, 68), c.bg);
        p.fill(r(area.x, area.y + 67, area.w, 1), c.line_light);

        let av = r(area.x + 16, area.y + 17, 34, 34);
        ui::avatars::profile(p, c, av, "babe", s.avatars.profiles.get("babe"), None);

        let nx = av.right() + 12;
        p.text(r(nx, area.y + 6, 160, 18), &s.babe_name, 13, SEMIBOLD, c.ink, LEFT);
        let stage_cn = if s.chat_ext.babe_unavailable { tr("ui.tui.relationshipUnavailable") } else { babe_stage_label(&s.babe_stage) };
        let mood_cn = if s.chat_ext.babe_paused { tr("v3.ui.ffb4d8c5") } else { babe_mood_label(&s.babe_mood) };
        let rel_txt = format!("{stage_cn} · {mood_cn}");
        let rw = p.width_of(&rel_txt, 11, NORMAL) + 20;
        let rb = r(nx, area.y + 25, rw, 18);
        let h_rel = ui::link(s, rb, BabeRelToggle);
        p.text(r(rb.x, rb.y, rw - 16, 18), &rel_txt, 11, NORMAL, if h_rel { c.ink } else { c.sub }, LEFT);
        p.icon(if s.babe_rel_open { "chevron-up" } else { "chevron-down" }, r(rb.right() - 14, rb.y + 3, 11, 11), c.muted);

        if !s.chat_ext.babe_hide_metrics && !s.chat_ext.babe_unavailable {
            let ab = r(nx, area.y + 44, 200, 18);
            p.icon("heart", r(ab.x, ab.y + 2, 10, 10), c.muted);
            p.text(r(ab.x + 14, ab.y, 126, 12), tr("v3.ui.faec75a8"), 10, NORMAL, c.muted, LEFT);
            p.mono_text(r(ab.right() - 30, ab.y, 30, 12), &format!("{}", s.babe_affection.round() as i32), 10, NORMAL, c.muted, RIGHT);
            p.progress_bar(r(ab.x, ab.y + 15, ab.w, 3), (s.babe_affection / 100.0).clamp(0.0, 1.0), c.raised, c.accent);
        }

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
        ui::avatars::profile(p, c, r(area.x + 19, area.y + 11, 22, 22), "ai", s.avatars.profiles.get("ai"), None);
        let name = if s.ai_name.is_empty() { "Partner" } else { &s.ai_name };
        let nw = p.width_of(name, 12, SEMIBOLD) + 4;
        p.text(r(area.x + 48, area.y, nw, 44), name, 12, SEMIBOLD, c.ink, LEFT);
        let st_txt = if s.busy { tr("ui.tui.spinnerThinking") } else { tr("ui.chat.standby") };
        let st_w = p.width_of(st_txt, 11, NORMAL) + 24;
        let sb = r(area.x + 56 + nw, area.y + 12, st_w, 20);
        p.panel(sb, 10, c.line_light, c.surface);
        if s.busy {
            let dot_c = mix_color(c.accent, c.surface, 0.72 * (1.0 - s.anim.pulse()));
            p.round(r(sb.x + 7, sb.y + 7, 6, 6), 3, dot_c);
        } else {
            p.stroke_round(r(sb.x + 7, sb.y + 7, 6, 6), 3, 1.2, c.green);
        }
        p.text(r(sb.x + 16, sb.y, st_w - 20, 20), st_txt, 11, NORMAL, c.muted, LEFT);
        let mut hx = sb.right() + 6;
        if s.chat_ext.stats.ticking || s.chat_ext.stats.run_ms >= 1000 {
            let wt = s.chat_ext.stats.clock_text(false);
            let tw = if wt.len() > 5 { 62 } else { 44 };
            p.mono_text(r(hx, area.y, tw, 44), &wt, 10, NORMAL, c.muted, LEFT);
            hx += tw + 2;
        }
        if !s.chat_ext.no_tarot_build && s.chat_ext.tarot_visible && !s.tarot.is_empty() && area.w > 660 {
            let tlabel = crate::i18n::tf("v3.fmt.9b7f5b8d", &[("p0", &s.tarot.to_string())]);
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
        if !s.chat_ext.budget_summary.is_empty() && area.w > 880 {
            let bt = &s.chat_ext.budget_summary;
            let bw = (p.width_of_face(bt, 10, NORMAL, true) + 14).min(170);
            rx -= bw + 4;
            let pill = r(rx, area.y + 11, bw, 22);
            p.panel(pill, 6, c.line_light, c.raised);
            p.mono_text(pill.pad(4), bt, 10, NORMAL, c.sub, CENTER);
        }
        if s.chat_ext.stats.session_cost > 0.0 && area.w > 780 {
            let ct = format!("${:.4}", s.chat_ext.stats.session_cost);
            let cw = p.width_of_face(&ct, 10, NORMAL, true) + 10;
            rx -= cw + 4;
            p.mono_text(r(rx, area.y, cw, 44), &ct, 10, NORMAL, c.muted, RIGHT);
        }
        rx -= 10;
        ui::context::indicator(p, s, c, rx, area.y + 22);
    }
}

fn render_inspector(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    p.fill(area, c.side);
    p.fill(r(area.x, area.y, 1, area.h), c.line_light);

    // 44px header with 3 segmented tabs (sliding pill)
    p.fill(r(area.x + 1, area.y + 43, area.w - 1, 1), c.line_light);
    let tabs_box = r(area.x + 10, area.y + 9, 186, 26);
    p.round(tabs_box, 6, c.raised);
    let tab_pos = s.anim.tween(anim_key("seg_insp"), s.inspector_tab as f32, 160.0);
    let tab_labels = [tr("v3.ui.5060421d"), tr("ui.frontend.inspectorActivity"), tr("ui.frontend.inspectorActions")];
    let mut tab_hots = [0.0f32; 3];
    for (i, slot) in tab_hots.iter_mut().enumerate() {
        let tb = r(tabs_box.x + 2 + i as i32 * 60, tabs_box.y + 2, 60, 22);
        let active = s.inspector_tab == i as u8;
        let hot = ui::link(s, tb, InspectorTab(i as u8));
        let ht = s.anim.tween_hover(anim_key_i("seg_insp_h", i as i64, 0), hot && !active, 120.0);
        *slot = ht;
        if ht > 0.01 {
            p.layer(tb, 4, c.hover, (ht * 255.0).round() as u8);
        }
    }
    let pill = r(tabs_box.x + 2 + (60.0 * tab_pos).round() as i32, tabs_box.y + 2, 60, 22);
    p.shadow_sm(pill, 4, c.dark);
    p.round(pill, 4, c.bg);
    for (i, lbl) in tab_labels.into_iter().enumerate() {
        let tb = r(tabs_box.x + 2 + i as i32 * 60, tabs_box.y + 2, 60, 22);
        let act_w = (1.0 - (tab_pos - i as f32).abs()).clamp(0.0, 1.0).max(tab_hots[i] * 0.45);
        p.text(tb, lbl, 11, MEDIUM, mix_color(c.sub, c.ink, act_w), CENTER);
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
            p.text(r(mc.x + 26, mc.y + 8, mc.w - 36, 16), tr("v3.ui.f33d45f7"), 10, NORMAL, c.muted, LEFT);
            p.text(r(mc.x + 10, mc.y + 26, mc.w - 20, 18), if s.model.is_empty() { tr("v3.ui.53e2db70") } else { &s.model }, 12, SEMIBOLD, c.ink, LEFT);
            let wc = r(kv.x + 10, kv.y + 70, kv.w - 20, 52);
            ui::link(s, wc, OpenWorkspaceFolder);
            p.panel(wc, 7, c.line_light, c.surface);
            p.icon("folder", r(wc.x + 10, wc.y + 10, 12, 12), c.muted);
            p.text(r(wc.x + 26, wc.y + 8, wc.w - 36, 16), tr("ui.frontend.workspace"), 10, NORMAL, c.muted, LEFT);
            let ws = if s.workspace.is_empty() { tr("ui.frontend.chooseWorkspace") } else { &s.workspace };
            p.text(r(wc.x + 10, wc.y + 26, wc.w - 20, 18), ws, 12, SEMIBOLD, c.ink, LEFT);
            y += 144;

            let sec = r(bx, y, bw, 114);
            p.panel(sec, 8, c.line_light, c.bg);
            p.text(r(sec.x + 11, sec.y + 10, 100, 16), tr("ui.frontend.contextLabel"), 11, NORMAL, c.sub, LEFT);
            let max_c = s.context_max.max(1) as f32;
            let pct = ((s.context_used as f32 / max_c) * 100.0).min(100.0);
            p.mono_text(r(sec.right() - 100, sec.y + 10, 89, 16), &format!("{}%", pct.round() as i32), 10, NORMAL, c.ink, RIGHT);
            p.progress_bar(r(sec.x + 11, sec.y + 32, sec.w - 22, 5), pct / 100.0, c.raised, c.accent);
            let sw = (sec.w - 30) / 2;
            let s1 = r(sec.x + 11, sec.y + 48, sw, 52);
            p.round(s1, 6, c.surface);
            p.text(r(s1.x + 9, s1.y + 8, sw - 18, 16), tr("ui.frontend.messagesCount"), 10, NORMAL, c.muted, LEFT);
            p.mono_text(r(s1.x + 9, s1.y + 26, sw - 18, 20), &s.msgs.len().to_string(), 14, BOLD, c.ink, LEFT);
            let s2 = r(s1.right() + 8, sec.y + 48, sw, 52);
            p.round(s2, 6, c.surface);
            p.text(r(s2.x + 9, s2.y + 8, sw - 18, 16), tr("ui.frontend.stepsCount"), 10, NORMAL, c.muted, LEFT);
            let steps = s.msgs.iter().filter(|m| m.role == "tool" || !m.reasoning.is_empty()).count();
            p.mono_text(r(s2.x + 9, s2.y + 26, sw - 18, 20), &steps.to_string(), 14, BOLD, c.ink, LEFT);
        }
        1 => {
            let traces: Vec<_> = s.msgs.iter().enumerate().filter(|(_,m)| !m.reasoning.is_empty() || m.role == "tool" || m.role == "system").map(|(i,m)| (i, if m.role == "tool" { m.text.clone() } else if !m.reasoning.is_empty() { crate::i18n::tf("v3.fmt.36648b94", &[("p0", &format!("{}", m.reasoning.chars().count()))]) } else { m.text.clone() })).collect();
            if traces.is_empty() { p.text(r(bx, y + 16, bw, 40), tr("ui.frontend.inspectorEmpty"), 12, NORMAL, c.muted, CENTER_WRAP); }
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
                ("terminal", tr("ui.frontend.openTerminal"), OpenModal(Modal::Terminal)),
                ("list-check", tr("ui.chat.todoList"), ToggleDrawer(Drawer::Todo)),
                ("download", tr("v3.ui.18df1a67"), OpenModal(Modal::Downloads)),
                ("search", tr("ui.frontend.searchChat"), ToggleChatSearch),
                ("scale", tr("v3.ui.62307cf6"), DockOpen(crate::ui_types::DockPanel::Cas)),
                ("palette", tr("v3.ui.ac67cb43"), DockOpen(crate::ui_types::DockPanel::Canvas)),
                ("table", tr("v3.ui.f96957c3"), DockOpen(crate::ui_types::DockPanel::Spreadsheet)),
                ("sparkles", tr("v3.ui.9c7db63e"), OpenTarot),
                ("layout-dashboard", tr("v3.ui.cd23d9fc"), OpenModal(Modal::Windows)),
                ("chart-line", tr("v3.ui.fd49b9cd"), OpenModal(Modal::ResourceMonitor)),
                ("list", tr("v3.ui.b188278f"), OpenModal(Modal::TaskManager)),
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
    ui::fade_veil(
        p,
        s,
        r(area.x + 1, area.y + 44, (area.w - 1).max(0), (area.h - 44).max(0)),
        c.side,
        anim_key("insp_tab_fade"),
        s.inspector_tab as u64,
        160.0,
    );
}

/// Shared V2 Reasoning Picker & Model Picker popovers (Chat / Babe / Code).
pub fn render_popovers(p: &mut Canvas, s: &mut State, c: Colors, anchor_b: R, area: R) {
    let t = s.anim.popover_t.clamp(0.0, 1.0);
    let active_pop = if s.popover != Popover::None {
        s.popover
    } else {
        s.anim.closing_popover.unwrap_or(Popover::None)
    };
    if active_pop == Popover::None || t <= 0.01 {
        s.slider_track = R::default();
        return;
    }
    let closing = s.popover == Popover::None;
    let y_lift = ((1.0 - t) * 7.0).round() as i32;
    let hit_start = s.hits.len();
    let saved_search = s.search;
    let saved_search_bg = s.edit_bgs[1];
    match active_pop {
        Popover::Approval => {
            s.slider_track = R::default();
            ui::approval::menu(p, s, c, area, y_lift, t);
        }
        Popover::Reasoning => draw_reasoning_popover(p, s, c, anchor_b, area, y_lift, t),
        Popover::Model => {
            s.slider_track = R::default();
            draw_model_picker_popover(p, s, c, anchor_b, area, y_lift, t);
        }
        Popover::None => {
            s.slider_track = R::default();
        }
    }
    if closing {
        s.hits.truncate(hit_start);
        s.search = saved_search;
        s.edit_bgs[1] = saved_search_bg;
        s.slider_track = R::default();
    }
}

/// Exact V2 Reasoning Picker (320x154, frontend-v2-reasoning.png & components.css:1362-1391).
/// NO model list inside; live slider thumb + fill + tick dots + clickable model name -> Model Picker.
fn draw_reasoning_popover(p: &mut Canvas, s: &mut State, c: Colors, anchor: R, area: R, y_lift: i32, alpha: f32) {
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
    ui::link(s, menu, Noop);
    if alpha > 0.15 {
        ui::occlude(s, menu, OCCLUDE_ALL);
    }
    p.with_opacity(menu.pad(-42), alpha, |p| {
    p.shadow_popover(menu, 16, c.dark);
    p.panel(menu, 16, c.line, c.surface);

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
        .unwrap_or(if s.model.is_empty() { tr("v3.ui.f33d45f7") } else { &s.model });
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
        tr("v3.ui.9ea0035f")
    } else if s.session_variants.len() < 2 {
        tr("v3.ui.b930f13e")
    } else {
        tr("v3.ui.a85d8596")
    };
    p.text(r(menu.x + 12, menu.y + 120, mw - 24, 18), status, 11, NORMAL, c.muted, CENTER);
    });
}

/// Exact V2 Model Picker (model-picker.ts & components.css:2406-2417).
fn draw_model_picker_popover(p: &mut Canvas, s: &mut State, c: Colors, anchor: R, area: R, y_lift: i32, alpha: f32) {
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
    ui::link(s, menu, Noop);
    if alpha > 0.15 {
        ui::occlude(s, menu, OCCLUDE_ALL & !OCCLUDE_FIND);
    }
    p.with_opacity(menu.pad(-42), alpha, |p| {
    p.shadow_popover(menu, 12, c.dark);
    p.panel(menu, 12, c.line, c.bg);

    // Search input (reuses self.find with FIND_MODE = 2)
    let sb = r(menu.x + 8, menu.y + 8, mw - 16, 38);
    p.panel(sb, 7, if s.focus_outlines { c.accent } else { c.line }, c.raised);
    s.set_search(r(sb.x + 10, sb.y + 10, sb.w - 20, 18), c.raised);

    // Model list
    let list_y = sb.bottom() + 6;
    if entries.is_empty() {
        p.text(
            r(menu.x + 8, list_y, mw - 16, 48),
            if s.session_model_entries.is_empty() && s.models.is_empty() {
                tr("v3.ui.97c5dc84")
            } else {
                tr("v3.ui.6a7d5cd9")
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
                tr("ui.models.default")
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
        tr("v3.ui.9ea0035f")
    } else {
        tr("v3.ui.558255de")
    };
    p.text(r(menu.x + 14, foot_y + 2, mw - 28, 22), st_msg, 11, NORMAL, c.muted, LEFT);
    p.fill(r(menu.x + 1, foot_y + 30, mw - 2, 1), c.line_light);
    let mb = r(menu.x + 1, foot_y + 31, mw - 2, 36);
    let hm = ui::link(s, mb, ManageModelPool);
    if hm {
        p.round(mb.pad(2), 6, c.hover);
    }
    p.text(r(mb.x + 14, mb.y, mb.w - 28, mb.h), tr("v3.ui.4041d18d"), 12, NORMAL, if hm { c.ink } else { c.sub }, LEFT);
    });
}

pub fn render(p: &mut Canvas, s: &mut State, c: Colors, area_all: R, snap: bool, paint_input: impl FnOnce(&mut Canvas, R)) {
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
    let cw = (area.w - 49).clamp(280, s.content_width.clamp(720, 1920));
    let has_chips = !s.chat_ext.quotes.is_empty() || !s.chat_ext.mentions.is_empty() || !s.chat_ext.excluded_topics.is_empty();
    let tall = (s.lines - 2).clamp(0, 7) * 22 + if s.draft.files.is_empty() { 0 } else { 54 } + if has_chips { 28 } else { 0 };
    let mut b = r(area.x + (area.w - cw + 1) / 2, area.bottom() - 150 - tall, cw, 113 + tall);

    let head_h = if is_babe { 68 } else { 44 };
    let sess_id = anim_key_str_i(&s.key, if is_babe { "b" } else { "c" }, i64::from(home));
    if home {
        if is_babe {
            // Exact V2 Babe welcome (frontend-v2-babe.png)
            let cy = area.y + (area.h - 210) / 2;
            p.icon("heart", r(mid - 14, cy, 28, 28), c.muted);
            p.text(r(area.x, cy + 44, area.w, 30), tr("v3.ui.abeeaa3a"), 22, SEMIBOLD, c.ink, CENTER);
            p.text(r(area.x, cy + 78, area.w, 22), tr("v3.ui.bba5d2c0"), 13, NORMAL, c.muted, CENTER);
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
                let ht = s.anim.tween_hover(anim_key_i("idea_hov", i as i64, 0), hot, 120.0);
                p.panel(qb, 8, mix_color(c.line_light, c.line, ht), mix_color(c.surface, c.raised, ht));
                p.icon(ic, r(qb.x + 12, qb.y + 12, 13, 13), mix_color(c.muted, c.ink, ht));
                p.text(r(qb.x + 32, qb.y, qb.w - 40, qb.h), tr(txt), 12, MEDIUM, mix_color(c.sub, c.ink, ht), LEFT);
            }
        }
        let fade_t = s.anim.fade_on_change(anim_key("chat_sess_fade"), sess_id, 180.0);
        if fade_t < 0.99 {
            let alpha = ((1.0 - fade_t) * 255.0).round().clamp(0.0, 255.0) as u8;
            p.layer(r(area.x, area.y + head_h, area.w, (b.y - area.y - head_h).max(0)), 0, c.bg, alpha);
            p.layer(r(area.x, b.bottom() + 28, area.w, (area.bottom() - b.bottom() - 28).max(0)), 0, c.bg, alpha);
        }
    } else {
        let viewport = r(area.x + 1, area.y + head_h, area.w - 1, (b.y - area.y - head_h - 8).max(40));
        let left = if s.chat_ext.request_indices.is_empty() { b.x } else { b.x.max(viewport.x + 30) };
        s.chat = r(left, viewport.y, b.right() - left, viewport.h);
        messages(p, s, c, viewport);
        ui::fade_veil(p, s, viewport, c.bg, anim_key("chat_sess_fade"), sess_id, 180.0);
        p.fill(r(area.x, b.y - 8, area.w, area.bottom() - b.y + 8), c.bg);
    }

    let model_btn = composer(p, s, c, b, is_babe, snap);
    // The composer is part of the base layer. A late WM_PRINTCLIENT would
    // overwrite any popup drawn below, even while the EDIT is hidden.
    if !snap && s.showing_overlay() { paint_input(p, s.input); }
    composer_location_bar(p, s, c, b);

    // Full Babe Relationship Panel (metrics, milestones, shared memories CRUD, activities, reset)
    let babe_rel_t = s.anim.tween(anim_key("babe_rel"), if is_babe && s.babe_rel_open { 1.0 } else { 0.0 }, 160.0);
    if is_babe && babe_rel_t > 0.01 {
        let closing = !s.babe_rel_open;
        let hit_start = s.hits.len();
        let saved_inline = s.inline_rect;
        let saved_inline_bg = s.edit_bgs[2];
        let y_lift = -((1.0 - babe_rel_t) * 6.0).round() as i32;
        let rp = r(area.x + 16, area.y + 66 + y_lift, 360.min(area.w - 32), 340.min(area.h - 140));
        if !closing {
            ui::link(s, rp, Noop);
            ui::occlude(
                s,
                rp,
                if matches!(s.inline_target, Some(InlineTarget::BabeMemoryEdit(_))) {
                    OCCLUDE_ALL & !OCCLUDE_INLINE
                } else {
                    OCCLUDE_ALL
                },
            );
        }
        p.with_opacity(rp.pad(-42), babe_rel_t, |p| {
        p.shadow_popover(rp, 12, c.dark);
        p.panel(rp, 12, c.line, c.bg);
        p.text(
            r(rp.x + 14, rp.y + 10, rp.w - 52, 22),
            &crate::i18n::tf("v3.fmt.3ddcfba9", &[("p0", babe_stage_label(&s.babe_stage)), ("p1", &format!("{}", s.chat_ext.babe_days.max(1))), ("p2", babe_mood_label(&s.babe_mood))]),
            13,
            SEMIBOLD,
            c.ink,
            LEFT,
        );
        ui::icon_btn(p, s, c, r(rp.right() - 32, rp.y + 8, 24, 24), BabeRelToggle, "x", 13);
        let mut ry = rp.y + 38;
        let mw = (rp.w - 40) / 3;
        for (i, (lbl, val)) in [(tr("v3.ui.5c8bf670"), s.babe_affection), (tr("v3.ui.5d540fae"), s.babe_trust), (tr("v3.ui.2dc2a01e"), s.babe_familiarity)].into_iter().enumerate() {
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
        for (i, (act, lbl)) in [("date", tr("v3.ui.cde2ad45")), ("game", tr("v3.ui.6226cd37")), ("goal", tr("v3.ui.8e36d7b0"))].into_iter().enumerate() {
            ui::pill_btn(p, s, c, r(rp.x + 12 + i as i32 * (aw + 6), ry, aw, 26), BabeActivity(act), None, lbl, false);
        }
        ry += 34;
        p.text(r(rp.x + 14, ry, rp.w - 108, 18), tr("v3.ui.3369b30d"), 11, SEMIBOLD, c.sub, LEFT);
        ui::pill_btn(p, s, c, r(rp.right() - 88, ry - 2, 74, 22), BabeResetRel, None, tr("v3.ui.e2b5eb63"), false);
        ry += 22;
        let mems = s.chat_ext.babe_memories.clone();
        if mems.is_empty() {
            p.text(r(rp.x + 14, ry + 8, rp.w - 28, 24), tr("v3.ui.6492a12f"), 11, NORMAL, c.muted, LEFT);
        } else {
            for mem in mems.iter().take(4) {
                if ry + 34 > rp.bottom() - 8 { break; }
                let mb = r(rp.x + 12, ry, rp.w - 24, 30);
                p.panel(mb, 6, c.line_light, c.surface);
                let target = InlineTarget::BabeMemoryEdit(mem.id.clone());
                if s.inline_target.as_ref() == Some(&target) {
                    s.set_inline(r(mb.x + 8, mb.y + 6, mb.w - 64, 18), c.surface);
                } else {
                    p.text(r(mb.x + 8, mb.y, mb.w - 60, 30), &mem.content, 11, NORMAL, c.ink, LEFT);
                }
                ui::icon_btn(p, s, c, r(mb.right() - 48, mb.y + 5, 20, 20), InlineFocus(target, mem.content.clone()), "edit", 11);
                ui::icon_btn(p, s, c, r(mb.right() - 25, mb.y + 5, 20, 20), BabeMemoryDelete(mem.id.clone()), "trash", 11);
                ry += 34;
            }
        }
        });
        if closing {
            s.hits.truncate(hit_start);
            s.inline_rect = saved_inline;
            s.edit_bgs[2] = saved_inline_bg;
        }
    }

    // Temporary chat & compaction banners
    if s.temp && !is_babe {
        let tb = r(b.x, area.y + 46, b.w, 26);
        p.panel(tb, 6, c.line_light, c.surface);
        p.text(r(tb.x + 10, tb.y, tb.w - 110, 26), tr("v3.ui.14999e14"), 11, NORMAL, c.sub, LEFT);
        ui::pill_btn(p, s, c, r(tb.right() - 94, tb.y + 3, 88, 20), ExitTempChat, None, tr("v3.ui.bd9f10de"), false);
    }

    // @Mentions / #Topics / /Slash Popover above composer
    if !s.chat_ext.popover_kind.is_empty() && s.popover == Popover::None {
        let items = s.chat_ext.popover_items.clone();
        let kind = s.chat_ext.popover_kind;
        let max_n = items.len().clamp(1, 6) as i32;
        let ph = if kind == "mention" { 34 + max_n * 30 } else { 10 + max_n * 30 };
        let pw = 360.min(b.w);
        let pop_t = s.anim.tween_enter(anim_key("mention_pop"), 1.0, 130.0);
        let y_lift = ((1.0 - pop_t) * 6.0).round() as i32;
        let pop = r(b.x, (b.y - ph - 8).max(area.y + 48) + y_lift, pw, ph);
        ui::link(s, pop, Noop);
        if pop_t > 0.15 {
            ui::occlude(s, pop, OCCLUDE_ALL);
        }
        p.with_opacity(pop.pad(-36), pop_t, |p| {
        p.shadow_popover(pop, 9, c.dark);
        p.panel(pop, 9, c.line, c.bg);
        let mut py = pop.y + 5;
        if kind == "mention" {
            let mut tx = pop.x + 6;
            for (tk, tl) in [("all", tr("panel.superAgent.all")), ("file", tr("ui.attachments.file")), ("skill", tr("v3.cat.skill")), ("knowledge", tr("v3.cat.knowledge")), ("tool", tr("ui.sidebar.tools")), ("context", tr("ui.frontend.inspectorOverview"))] {
                let tw = p.width_of(tl, 10, MEDIUM) + 14;
                ui::pill_btn(p, s, c, r(tx, py, tw, 22), MentionTab(tk), None, tl, s.chat_ext.popover_tab == tk);
                tx += tw + 4;
            }
            py += 28;
        }
        if items.is_empty() {
            p.text(r(pop.x + 12, py, pw - 24, 24), tr("v3.ui.88aee91c"), 11, NORMAL, c.muted, LEFT);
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
        });
    }

    // Status banner (approval prompt / note / error)
    let status = if s.prompt.is_some() {
        tr("v3.ui.280f7d63").to_owned()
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
        let bt = s.anim.tween_enter(anim_key("status_banner"), 1.0, 140.0);
        let y_lift = ((1.0 - bt) * 5.0).round() as i32;
        let sb = r(b.x, if home { b.bottom() + 84 } else { b.y - 36 } + y_lift, b.w, 28);
        ui::link(s, sb, if is_prompt { Prompt } else { Clear });
        p.with_opacity(sb.pad(-4), bt, |p| {
            p.panel(sb, 7, if is_prompt { c.accent } else { c.line }, if is_prompt { c.tint } else { c.surface });
            ui::label(p, r(sb.x + 12, sb.y, sb.w - 40, 28), &status, 12, if is_prompt { c.ink } else { c.sub });
            p.icon(if is_prompt { "arrow-up" } else { "x" }, r(sb.right() - 24, sb.y + 7, 14, 14), c.muted);
        });
    }

    // Chat search overlay (Ctrl+F, matching index.html:3694-3702 and chat.css:611-634)
    let search_t = s.anim.tween(anim_key("chat_search"), if s.chat_search_open { 1.0 } else { 0.0 }, 150.0);
    if search_t > 0.01 {
        let closing = !s.chat_search_open;
        let hit_start = s.hits.len();
        let saved_inline = s.inline_rect;
        let saved_inline_bg = s.edit_bgs[2];
        render_chat_search_overlay(p, s, c, area, search_t, closing);
        if closing {
            s.hits.truncate(hit_start);
            s.inline_rect = saved_inline;
            s.edit_bgs[2] = saved_inline_bg;
        }
    }

    render_popovers(p, s, c, model_btn, area);

    if insp_w > 0 {
        let slide = 308 - insp_w;
        p.with_clip(r(area.right(), area.y, insp_w, area.h), |p| {
            render_inspector(p, s, c, r(area.right() + slide, area.y, 308, area.h));
        });
    }
}

pub fn render_chat_search_overlay(p: &mut Canvas, s: &mut State, c: Colors, area: R, alpha: f32, closing: bool) {
    let bar_w = (area.w - 24).clamp(260, 620);
    let bar_x = area.x + (area.w - bar_w) / 2;
    let y_lift = -((1.0 - alpha) * 10.0).round() as i32;
    let sb = r(bar_x, area.y + y_lift, bar_w, 48);
    let focused = !closing && s.inline_target == Some(InlineTarget::ChatSearch);
    if !closing {
        ui::link(s, sb, Noop);
        ui::occlude(
            s,
            sb,
            if focused { OCCLUDE_ALL & !OCCLUDE_INLINE } else { OCCLUDE_ALL },
        );
    }
    p.with_opacity(sb.pad(-36), alpha, |p| {
    p.shadow_popover(sb, 10, c.dark);
    p.panel(sb, 10, if focused && s.focus_outlines { c.accent } else { c.line }, c.surface);
    p.icon("search", r(sb.x + 16, sb.y + 16, 15, 15), c.muted);
    let inp_r = r(sb.x + 41, sb.y + 14, (sb.w - 41 - 156).max(80), 20);
    ui::link(s, inp_r, InlineFocus(InlineTarget::ChatSearch, s.chat_search_query.clone()));
    if focused {
        s.set_inline(inp_r, c.surface);
    } else {
        let shown = if s.chat_search_query.is_empty() { tr("v3.ui.8fde7e75") } else { &s.chat_search_query };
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
    });
}
