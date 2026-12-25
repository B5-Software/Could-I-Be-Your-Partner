// SPDX-License-Identifier: GPL-3.0-or-later
//! Context indicator and session preview share the backend's live token breakdown.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui, ui_types::SessionStats};

fn tokens(n: usize) -> String {
    let mut number = n as f64;
    for unit in ["", "K", "M", "G", "T", "P"] {
        if number < 1000. || unit == "P" {
            return if unit.is_empty() {
                n.to_string()
            } else if unit == "K" {
                format!("{number:.1}{unit}")
            } else {
                format!("{number:.2}{unit}")
            };
        }
        number /= 1000.;
    }
    n.to_string()
}

impl SessionStats {
    fn count(&self, n: usize) -> String {
        if self.exact {
            tokens(n)
        } else {
            format!("~{}", tokens(n))
        }
    }
    fn fraction(&self, n: usize) -> f32 {
        if self.max == 0 {
            0.
        } else {
            (n as f32 / self.max as f32).min(1.)
        }
    }
    fn total_fraction(&self) -> f32 {
        self.fraction(self.used + self.reserve)
    }
    fn color(&self, c: Colors, warn: f32, danger: f32) -> Ink {
        let ratio = self.total_fraction();
        if ratio >= danger {
            c.danger
        } else if ratio >= warn {
            c.warn
        } else {
            c.accent
        }
    }
    fn ring(&self, p: &mut Canvas, b: R, c: Colors) {
        let color = self.color(c, 0.80, 0.95);
        let thickness = if b.w > 30 { 8.0 } else { 2.0 };
        let track = if c.dark { c.raised } else { 0xe3e4e6 };
        p.draw_context_ring(b, track, color, self.total_fraction(), self.fraction(self.used), thickness);
    }
}

pub fn indicator(p: &mut Canvas, s: &mut State, c: Colors, right: i32, cy: i32) {
    let stats = &s.chat_ext.stats;
    let text = if stats.max > 0 {
        format!("{}/{}", stats.count(stats.used + stats.reserve), tokens(stats.max))
    } else {
        "—".into()
    };
    let tw = p.width_of_face(&text, 11, NORMAL, true) + 2;
    let anchor = r(right - tw - 28, cy - 11, tw + 28, 22);
    p.mono_text(r(right - tw, anchor.y, tw, 22), &text, 11, NORMAL, c.muted, RIGHT);
    stats.ring(p, r(anchor.x, anchor.y, 22, 22), c);
    s.chat_ext.context_anchor = anchor;
    ui::link(s, anchor, Action::Noop);
}

// Keep the original text and the measured dimensions together so the same
// layout controls sizing, clipping and scrolling for every locale.
struct Detail<'a> {
    name: &'a str,
    value: String,
    ink: Ink,
    weight: i32,
    size: i32,
    indent: i32,
    divider: i32,
}

impl<'a> Detail<'a> {
    fn new(name: &'a str, value: String, ink: Ink) -> Self {
        Self {
            name,
            value,
            ink,
            weight: NORMAL,
            size: 12,
            indent: 0,
            divider: 0,
        }
    }
    fn heading(mut self, gap: i32) -> Self {
        self.weight = SEMIBOLD;
        self.divider = gap;
        self
    }
    fn indent(mut self, size: i32) -> Self {
        self.indent = size;
        self.size = size;
        self
    }
    fn width(&self, p: &mut Canvas) -> i32 {
        self.indent
            + p.width_of(self.name, self.size, self.weight)
            + 12
            + p.width_of(&self.value, self.size, self.weight)
    }
    fn height(&self) -> i32 {
        self.size + 6 + self.divider
    }
}

fn detail_rows(stats: &SessionStats, c: Colors) -> Vec<Detail<'_>> {
    let mut rows = Vec::new();
    if stats.max == 0 {
        return rows;
    }
    let prefix = if stats.exact { "" } else { "~" };
    for (label, n) in [
        (tr("v3.ui.a4b8862f"), stats.system),
        (tr("v3.ui.8089ce21"), stats.tools),
        (tr("v3.ui.d03e0f8d"), stats.chat),
        (tr("v3.ui.93c76f77"), stats.tool),
        (tr("v3.ui.1a26edf9"), stats.summaries),
    ] {
        let pct = n as f64 * 100. / stats.used.max(1) as f64;
        rows.push(Detail::new(label, format!("{prefix}{n} ({pct:.1}%)"), c.sub));
    }
    let source = if stats.exact {
        tr("v3.ui.1077b854")
    } else {
        tr("v3.ui.38bea598")
    };
    rows.push(Detail::new(tr("v3.ui.1f6f90f1"), source.into(), c.muted));
    rows.push(
        Detail::new(
            tr("v3.ui.b839d9dc"),
            format!("{prefix}{} / {prefix}{}", stats.used, stats.max),
            c.sub,
        )
        .heading(7),
    );
    rows.push(Detail::new(tr("v3.ui.e6b1360a"), stats.reserve.to_string(), c.accent).heading(7));
    rows.push(Detail::new(
        tr("v3.ui.4e97d473"),
        format!("{:.1}%", stats.total_fraction() * 100.),
        c.sub,
    ));
    rows.push(Detail::new(
        tr("v3.ui.db223501"),
        format!("{:.1}%", stats.fraction(stats.used) * 100.),
        c.muted,
    ));
    rows.push(
        Detail::new(
            tr("v3.ui.9dbccb05"),
            format!("{} / {}", stats.count(stats.used + stats.reserve), tokens(stats.max)),
            c.sub,
        )
        .heading(0),
    );
    for (i, (name, value)) in stats.rows.iter().enumerate() {
        let row = Detail::new(tr(name), tr(value).into(), c.sub);
        rows.push(if i == 0 { row.heading(11) } else { row.indent(12) });
    }
    if !stats.models.is_empty() {
        rows.push(Detail::new(tr("v3.ui.e3c2d3ad"), String::new(), c.sub).heading(5));
        for (model, value) in &stats.models {
            rows.push(Detail::new(model, value.clone(), c.muted).indent(10));
        }
    }
    if stats.session_cost > 0.0 {
        let mut cost = Detail::new(tr("v3.ui.c67091ea"), format!("${:.5}", stats.session_cost), c.sub);
        cost.divider = 5;
        rows.push(cost);
    }
    rows
}

fn context_details(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32) {
    let t = s.anim.tween_enter(crate::anim::anim_key("ctx_pop"), 1.0, 140.0);
    let y_lift = -((1.0 - t) * 6.0).round() as i32;
    let anchor = s.chat_ext.context_anchor;
    let stats = &s.chat_ext.stats;
    let rows = detail_rows(stats, c);
    let title = tr("v3.ui.2026d72b");
    let empty = tr("v3.ui.2fb6a272");
    let natural = rows
        .iter()
        .map(|row| row.width(p))
        .max()
        .unwrap_or_else(|| p.width_of(empty, 12, NORMAL));
    let width = (natural.max(p.width_of(title, 12, SEMIBOLD)) + 26)
        .clamp(220, 320)
        .min(w - 16);
    let y = anchor.bottom() + 6 + y_lift;
    let x = (anchor.right() - width).clamp(8, (w - width - 8).max(8));
    let height = if rows.is_empty() {
        62
    } else {
        108 + rows.iter().map(Detail::height).sum::<i32>()
    };
    let card = r(x, y, width, height.min(h - (anchor.bottom() + 6) - 8));
    let border = if c.dark { c.line } else { 0xd4d5d9 };
    if card.w > 0 && card.h > 0 && t > 0.15 {
        s.overlay_rects.push((card, OCCLUDE_ALL));
    }
    p.with_opacity(card.pad(-36), t, |p| {
    p.shadow_soft(card, 8, 4, 16, 0.15, c.dark);
    p.panel(card, 8, border, if c.dark { c.raised } else { 0xedeef0 });
    let body = r(x + 13, y + 11, width - 26, card.h - 22);
    p.text(r(body.x, body.y, body.w, 16), title, 12, SEMIBOLD, c.ink, LEFT);
    let clip = r(body.x, body.y + 24, body.w, body.h - 24);
    if rows.is_empty() {
        p.text(clip, empty, 12, NORMAL, c.muted, LEFT);
        return;
    }
    let max_scroll = (height - card.h).max(0);
    s.chat_ext.context_scroll = s.chat_ext.context_scroll.clamp(0, max_scroll);
    let scroll = s.chat_ext.context_scroll;
    if max_scroll > 0 {
        let thumb = (clip.h * clip.h / (clip.h + max_scroll)).max(16);
        p.round(
            r(
                card.right() - 7,
                clip.y + scroll * (clip.h - thumb) / max_scroll,
                3,
                thumb,
            ),
            1,
            border,
        );
    }
    p.with_clip(clip, |p| {
        let mut top = clip.y - scroll;
        let ring = r(clip.x + (clip.w - 56) / 2, top + 2, 56, 56);
        if ring.y >= clip.y {
            stats.ring(p, ring, c);
            p.text(
                ring,
                &format!("{:.0}%", stats.total_fraction() * 100.),
                18,
                NORMAL,
                c.ink,
                CENTER,
            );
        }
        top += 64;
        for line in rows {
            if line.divider > 0 {
                p.fill(r(clip.x, top + (line.divider - 5) / 2, clip.w, 1), border);
            }
            let y = top + line.divider;
            let height = line.size + 4;
            let right = (p.width_of(&line.value, line.size, line.weight) + 2).min(clip.w * 2 / 3);
            p.text(
                r(clip.x + line.indent, y, clip.w - line.indent - right - 4, height),
                line.name,
                line.size,
                line.weight,
                line.ink,
                LEFT,
            );
            p.text(
                r(clip.right() - right, y, right, height),
                &line.value,
                line.size,
                line.weight,
                line.ink,
                RIGHT,
            );
            top += line.height();
        }
    });
    });
}

fn session_row(p: &mut Canvas, c: Colors, area: R, name: &str, value: &str, total: bool) {
    let right = (p.width_of(value, 11, BOLD) + 2).min(area.w * 2 / 3);
    p.text(
        r(area.x, area.y, area.w - right - 6, area.h),
        name,
        11,
        if total { BOLD } else { NORMAL },
        if total { c.ink } else { c.sub },
        LEFT,
    );
    p.text(
        r(area.right() - right, area.y, right, area.h),
        value,
        11,
        BOLD,
        c.ink,
        RIGHT,
    );
}

fn session_preview(p: &mut Canvas, c: Colors, b: R, title: &str, stats: &SessionStats) {
    let border = if c.dark { c.line } else { 0xd4d5d9 };
    p.shadow_soft(b, 12, 14, 40, 0.24, c.dark);
    p.panel(b, 12, c.line, c.surface);
    let left = r(b.x + 1, b.y + 1, 229.min(b.w * 2 / 5 + 5), b.h - 2);
    let fill = if c.dark { c.raised } else { 0xedeef0 };
    p.round(left, 11, fill);
    p.fill(r(left.right() - 11, left.y, 11, left.h), fill);
    p.fill(r(left.right(), left.y, 1, left.h), border);
    let body = r(left.right() + 17, b.y + 15, b.right() - left.right() - 34, b.h - 30);
    let left = r(left.x + 16, body.y, left.w - 32, body.h);
    let title_h = if p.width_of(title, 14, BOLD) > left.w { 40 } else { 20 };
    p.text(r(left.x, left.y, left.w, title_h), title, 14, BOLD, c.ink, WRAP);
    p.icon("bolt", r(body.x, body.y + 1, 14, 14), c.sub);
    p.text(
        r(body.x + 18, body.y, body.w - 18, 16),
        tr("v3.ui.51b47265"),
        12,
        BOLD,
        c.sub,
        LEFT,
    );
    let mut y = left.y + title_h + 10;
    let clock = stats.ticking.then(|| stats.clock_text(true));
    for (name, value) in [
        (tr("panel.quantExecution.leStage"), tr(&stats.status)),
        (tr("v3.ui.5c3d3556"), clock.as_deref().unwrap_or_else(|| tr(&stats.elapsed))),
        (tr("ui.frontend.workspace"), stats.workspace.as_str()),
        (tr("v3.ui.83baff5f"), stats.cost.as_str()),
    ] {
        if value.is_empty() {
            continue;
        }
        p.text(r(left.x, y, left.w, 13), name, 10, NORMAL, c.muted, LEFT);
        p.text(r(left.x, y + 15, left.w, 16), value, 12, NORMAL, c.ink, LEFT);
        y += 39;
    }
    if stats.max == 0 {
        p.text(
            r(body.x, body.y + 32, body.w, 22),
            tr("v3.ui.2fb6a272"),
            12,
            NORMAL,
            c.muted,
            LEFT,
        );
        return;
    }
    for (i, (name, value)) in [
        (tr("v3.ui.a30198b0"), stats.count(stats.system + stats.tools)),
        (tr("v3.ui.a9b2343b"), stats.count(stats.chat)),
        (tr("v3.ui.93c76f77"), stats.count(stats.tool)),
        (tr("v3.ui.46d4c1b4"), stats.count(stats.summaries)),
        (tr("v3.ui.12bbf83c"), stats.count(stats.used)),
        (tr("v3.ui.e6b1360a"), stats.count(stats.reserve)),
        (
            tr("v3.ui.1f6f90f1"),
            if stats.exact {
                tr("v3.ui.2a1d1174")
            } else {
                tr("v3.ui.38bea598")
            }
            .into(),
        ),
        (tr("v3.ui.5d385d91"), stats.total.clone()),
        (tr("v3.ui.b3c96328"), tr(&stats.cache).to_owned()),
    ]
    .into_iter()
    .enumerate()
    {
        let y = body.y + 24 + (i as i32 * 101 + 2) / 5;
        session_row(p, c, r(body.x, y, body.w, 15), name, &value, false);
    }
    let bar = r(body.x, body.y + 209, body.w, 6);
    let color = stats.color(c, 0.65, 0.85);
    p.progress_bar(
        bar,
        stats.total_fraction(),
        if c.dark { c.raised } else { 0xe3e4e6 },
        mix_color(fill, color, 0.32),
    );
    p.round(
        r(bar.x, bar.y, (bar.w as f32 * stats.fraction(stats.used)) as i32, bar.h),
        3,
        color,
    );
    let summary = format!(
        "{} / {} ({:.0}%)",
        stats.count(stats.used + stats.reserve),
        stats.count(stats.max),
        stats.total_fraction() * 100.
    );
    session_row(
        p,
        c,
        r(body.x, bar.bottom() + 8, body.w, 15),
        tr("v3.ui.cbd8dcdc"),
        &summary,
        true,
    );
}

pub fn render_popovers(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, side: i32) {
    s.chat_ext.preview_target.clear();
    if s.modal != Modal::None || s.popover != Popover::None || s.anim.closing_modal.is_some() {
        return;
    }
    if s.chat_ext.context_anchor.hit(s.mouse.0, s.mouse.1) {
        s.chat_ext.preview_target.clone_from(&s.key);
        context_details(p, s, c, w, h);
        return;
    }
    s.chat_ext.context_scroll = 0;
    let Some(item) = s.chat_ext.hovered_session.and_then(|i| s.sessions.get(i)) else {
        return;
    };
    if !item.live || side <= 0 || s.mouse.0 >= side {
        return;
    }
    s.chat_ext.preview_target.clone_from(&item.id);
    let stats = if item.id == s.key {
        &s.chat_ext.stats
    } else {
        &s.chat_ext.preview_stats
    };
    if stats.id != item.id {
        return;
    }
    let t = s.anim.tween_enter(crate::anim::anim_key("sess_pop"), 1.0, 140.0);
    let y_lift = ((1.0 - t) * 6.0).round() as i32;
    let tab = s.chat_ext.hovered_tab;
    let width = 560.min(w - 16);
    let height = 268;
    let x = tab.x.clamp(8, (w - width - 8).max(8));
    let below = tab.bottom() + 6;
    let y = if below + height > h - 8 {
        (tab.y - height - 6).max(8)
    } else {
        below
    } + y_lift;
    let preview_r = r(x, y, width, height);
    if preview_r.w > 0 && preview_r.h > 0 && t > 0.15 {
        s.overlay_rects.push((preview_r, OCCLUDE_ALL));
    }
    let title = item.title.clone();
    p.with_opacity(preview_r.pad(-36), t, |p| {
        session_preview(p, c, preview_r, &title, stats);
    });
}
