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
            } else {
                format!("{number:.1}{unit}")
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
        p.circle_ring(
            b,
            self.total_fraction(),
            c.line,
            mix_color(c.line, color, 0.36),
        );
        p.ring_arc(b, self.fraction(self.used), color);
    }
}

pub fn indicator(p: &mut Canvas, s: &mut State, c: Colors, right: i32, cy: i32) {
    let stats = &s.chat_ext.stats;
    let text = if stats.max > 0 {
        format!(
            "{}/{}",
            stats.count(stats.used + stats.reserve),
            tokens(stats.max)
        )
    } else {
        "—".into()
    };
    let tw = p.width_of(&text, 11, NORMAL) + 6;
    let anchor = r(right - tw - 26, cy - 13, tw + 26, 26);
    p.text(
        r(right - tw, cy - 10, tw, 20),
        &text,
        11,
        NORMAL,
        c.sub,
        RIGHT,
    );
    stats.ring(p, r(anchor.x, cy - 10, 20, 20), c);
    s.chat_ext.context_anchor = anchor;
    ui::link(s, anchor, Action::Noop);
}

fn row(p: &mut Canvas, c: Colors, area: R, name: &str, value: &str, bold: bool) {
    let weight = if bold { SEMIBOLD } else { NORMAL };
    let right = (p.width_of(value, 12, weight) + 4).min(area.w * 2 / 3);
    p.text(
        r(area.x, area.y, area.w - right - 5, area.h),
        name,
        12,
        weight,
        if bold { c.ink } else { c.sub },
        LEFT,
    );
    p.text(
        r(area.right() - right, area.y, right, area.h),
        value,
        12,
        weight,
        c.ink,
        RIGHT,
    );
}

fn context_details(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32) {
    let anchor = s.chat_ext.context_anchor;
    let stats = &s.chat_ext.stats;
    let width = 320.min(w - 16);
    let y = anchor.bottom() + 6;
    let x = (anchor.right() - width).clamp(8, (w - width - 8).max(8));
    let height = if stats.max == 0 {
        76
    } else {
        354 + stats.rows.len() as i32 * 21
    };
    let card = r(x, y, width, height.min(h - y - 8));
    p.shadow_popover(card, 8, c.dark);
    p.panel(card, 8, c.line, c.bg);
    let body = card.pad(12);
    p.text(
        r(body.x, body.y, body.w, 20),
        tr("上下文使用详情"),
        13,
        SEMIBOLD,
        c.ink,
        LEFT,
    );
    if stats.max == 0 {
        p.text(
            r(body.x, body.y + 24, body.w, 20),
            tr("该会话上下文尚未初始化"),
            12,
            NORMAL,
            c.muted,
            LEFT,
        );
        return;
    }
    let max_scroll = (height - card.h).max(0);
    s.chat_ext.context_scroll = s.chat_ext.context_scroll.clamp(0, max_scroll);
    let scroll = s.chat_ext.context_scroll;
    let clip = r(body.x, body.y + 24, body.w, body.h - 24);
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
            c.line,
        );
    }
    p.with_clip(clip, |p| {
        let mut top = clip.y - scroll;
        let ring = r(clip.x + (clip.w - 54) / 2, top + 3, 54, 54);
        if ring.y >= clip.y {
            stats.ring(p, ring, c);
            p.text(
                ring,
                &format!("{:.0}%", stats.total_fraction() * 100.),
                12,
                SEMIBOLD,
                c.ink,
                CENTER,
            );
        }
        top += 64;
        for (label, n) in [
            (tr("系统指导"), stats.system),
            (tr("工具定义"), stats.tools),
            (tr("聊天记录"), stats.chat),
            (tr("工具结果"), stats.tool),
            (tr("其他"), stats.summaries),
        ] {
            let pct = n as f64 * 100. / stats.used.max(1) as f64;
            row(
                p,
                c,
                r(clip.x, top, clip.w, 21),
                label,
                &format!("{} ({pct:.1}%)", stats.count(n)),
                false,
            );
            top += 21;
        }
        row(
            p,
            c,
            r(clip.x, top, clip.w, 21),
            tr("数据来源"),
            if stats.exact {
                tr("API 实测基线")
            } else {
                tr("估算（下一条回复后校准）")
            },
            false,
        );
        top += 26;
        p.fill(r(clip.x, top, clip.w, 1), c.line_light);
        top += 4;
        for (label, value, bold) in [
            (
                tr("当前输入"),
                format!("{} / {}", stats.count(stats.used), tokens(stats.max)),
                true,
            ),
            (tr("输出预留"), tokens(stats.reserve), true),
            (
                tr("占比（含预留）"),
                format!("{:.1}%", stats.total_fraction() * 100.),
                false,
            ),
            (
                tr("占比（仅输入）"),
                format!("{:.1}%", stats.fraction(stats.used) * 100.),
                false,
            ),
            (
                tr("总占用"),
                format!(
                    "{} / {}",
                    stats.count(stats.used + stats.reserve),
                    tokens(stats.max)
                ),
                true,
            ),
        ] {
            row(p, c, r(clip.x, top, clip.w, 21), label, &value, bold);
            top += 21;
        }
        if !stats.rows.is_empty() {
            p.fill(r(clip.x, top + 3, clip.w, 1), c.line_light);
            top += 8;
            for (i, (label, value)) in stats.rows.iter().enumerate() {
                row(
                    p,
                    c,
                    r(clip.x, top, clip.w, 21),
                    tr(label),
                    tr(value),
                    i == 0,
                );
                top += 21;
            }
        }
    });
}

fn session_preview(p: &mut Canvas, c: Colors, b: R, title: &str, stats: &SessionStats) {
    p.shadow_popover(b, 12, c.dark);
    p.panel(b, 12, c.line, c.bg);
    let left = r(b.x + 1, b.y + 1, 229, b.h - 2);
    p.round(left, 11, c.surface);
    p.fill(r(left.right() - 11, left.y, 11, left.h), c.surface);
    p.fill(r(left.right(), left.y, 1, left.h), c.line_light);
    let left = left.pad(15);
    p.text(r(left.x, left.y, left.w, 46), title, 14, BOLD, c.ink, WRAP);
    let body = r(b.x + 246, b.y + 14, b.w - 262, b.h - 28);
    p.icon("bolt", r(body.x, body.y + 3, 14, 14), c.sub);
    p.text(
        r(body.x + 20, body.y, body.w - 20, 20),
        tr("上下文占用（实时）"),
        12,
        BOLD,
        c.sub,
        LEFT,
    );
    let mut y = left.y + 52;
    for (name, value) in [
        (tr("状态"), tr(&stats.status)),
        (tr("任务用时"), tr(&stats.elapsed)),
        (tr("工作目录"), stats.workspace.as_str()),
        (tr("会话消费"), stats.cost.as_str()),
    ] {
        if value.is_empty() {
            continue;
        }
        p.text(r(left.x, y, left.w, 16), name, 11, NORMAL, c.muted, LEFT);
        p.text(
            r(left.x, y + 16, left.w, 22),
            value,
            12,
            MEDIUM,
            c.ink,
            LEFT,
        );
        y += 48;
    }
    if stats.max == 0 {
        p.text(
            r(body.x, body.y + 32, body.w, 22),
            tr("该会话上下文尚未初始化"),
            12,
            NORMAL,
            c.muted,
            LEFT,
        );
        return;
    }
    let mut y = body.y + 27;
    for (name, value) in [
        (
            tr("系统指导 + 工具定义"),
            stats.count(stats.system + stats.tools),
        ),
        (tr("对话消息"), stats.count(stats.chat)),
        (tr("工具结果"), stats.count(stats.tool)),
        (tr("摘要"), stats.count(stats.summaries)),
        (tr("输入占用"), stats.count(stats.used)),
        (tr("输出预留"), tokens(stats.reserve)),
        (
            tr("数据来源"),
            if stats.exact {
                tr("API 实测")
            } else {
                tr("估算（下一条回复后校准）")
            }
            .into(),
        ),
        (tr("本会话累计 Token"), stats.total.clone()),
        (tr("缓存命中（已报告输入）"), tr(&stats.cache).to_owned()),
    ] {
        row(p, c, r(body.x, y, body.w, 20), name, &value, false);
        y += 22;
    }
    let bar = r(body.x, y + 5, body.w, 6);
    let color = stats.color(c, 0.65, 0.85);
    p.progress_bar(
        bar,
        stats.total_fraction(),
        c.line_light,
        mix_color(c.bg, color, 0.32),
    );
    p.round(
        r(
            bar.x,
            bar.y,
            (bar.w as f32 * stats.fraction(stats.used)) as i32,
            bar.h,
        ),
        3,
        color,
    );
    let summary = format!(
        "{} / {} ({:.0}%)",
        stats.count(stats.used + stats.reserve),
        tokens(stats.max),
        stats.total_fraction() * 100.
    );
    row(
        p,
        c,
        r(body.x, y + 16, body.w, 22),
        tr("合计 / 窗口"),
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
    let width = 560.min(w - 16);
    let x = (side + 6).min(w - width - 8);
    let y = s.chat_ext.hovered_tab_y.clamp(8, (h - 304).max(8));
    session_preview(p, c, r(x, y, width, 296), &item.title, stats);
}
