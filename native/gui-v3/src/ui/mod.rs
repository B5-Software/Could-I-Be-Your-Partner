// SPDX-License-Identifier: GPL-3.0-or-later
//! 1:1 V2 Precision Engineering shell in pure Rust (Win32 + GDI + tiny-skia).
//! Exact tokens, layout geometry, typography, icons, and chrome from
//! src/renderer/css/frontend-v2.css, index.html, and core/frontend-shell.ts.
mod approval;
pub mod avatars;
pub mod chat;
pub mod code;
mod context;
pub mod diagnostics;
pub mod dock;
pub mod cas;
pub mod form;
pub mod interaction;
pub mod keyboard;
pub mod modals;
pub mod panels;
pub mod rich_section;
pub mod settings;
pub mod workspace;

use crate::anim::{anim_key, anim_key_btn, anim_key_i, anim_key_str};
use crate::i18n::tr;
use crate::{paint::*, state::*};
use Action::*;

pub const IDEAS: [(&str, &str, &str); 4] = [
    ("search", "v3.idea.news.label", "v3.idea.news.prompt"),
    ("photo", "v3.idea.image.label", "v3.idea.image.prompt"),
    ("list-check", "v3.idea.todo.label", "v3.idea.todo.prompt"),
    ("code", "v3.idea.code.label", "v3.idea.code.prompt"),
];

pub const PALETTE_ITEMS: &[(&str, &str, Page)] = &[
    ("Chat", "messages", Page::Chat),
    ("Code", "code", Page::Code),
    ("SuperAgent", "sitemap", Page::SuperAgent),
    ("v3.nav.quant", "chart-line", Page::Quant),
    ("Babe", "heart", Page::Babe),
    ("v3.nav.automation", "bolt", Page::Automation),
    ("v3.nav.tools", "briefcase-2", Page::Tools),
    ("v3.nav.skills", "bulb", Page::Skills),
    ("v3.nav.knowledge", "database", Page::Knowledge),
    ("v3.nav.memory", "brain", Page::Memory),
    ("v3.nav.settings", "settings", Page::Settings),
    ("v3.nav.about", "info-circle", Page::About),
];

pub const WINDOW_TOOLS: &[(&str, &str, &str)] = &[
    ("skill-editor", "v3.window.skillEditor", "code"),
    ("automation-editor", "v3.window.automationEditor", "bolt"),
    ("cipypcad", "v3.window.cipypcad", "geometry"),
    ("pcbeda", "v3.window.pcbeda", "cpu"),
    ("vm-file-manager", "v3.window.vmFileManager", "folder"),
    ("vm-desktop", "v3.window.vmDesktop", "device-desktop"),
    ("sanguosha", "v3.window.sanguosha", "device-gamepad-2"),
    ("flyingflower", "v3.window.flyingflower", "sparkles"),
    ("undercover", "v3.window.undercover", "spy"),
    ("idiom", "v3.window.idiom", "book"),
    ("guesscharacter", "v3.window.guesscharacter", "bulb"),
    ("voice-bar", "v3.window.voiceBar", "microphone"),
];

pub(super) fn render_gated_feature(p: &mut Canvas, s: &mut State, c: Colors, area: R, feature_label: &str) {
    let cw = area.w.min(540).max(280);
    let ch = 196;
    let card = r(area.x + (area.w - cw) / 2, area.y + ((area.h - ch) / 2).max(24), cw, ch);
    p.panel(card, 10, c.line, c.surface);
    p.icon("shield-half", r(card.x + cw / 2 - 16, card.y + 20, 32, 32), c.muted);
    p.text(
        r(card.x + 20, card.y + 60, cw - 40, 24),
        tr("backend.engine.unavailableTitle"),
        15,
        SEMIBOLD,
        c.ink,
        CENTER,
    );
    let body = crate::i18n::tf("backend.engine.unavailableBody", &[("feature", feature_label)]);
    p.prose(r(card.x + 28, card.y + 90, cw - 56, 22), &body, 12, NORMAL, Some(c.sub));
    let btn_label = tr("backend.engine.switchToNode");
    let bw = (p.width_of(btn_label, 13, MEDIUM) + 32).min(cw - 48).max(160);
    let btn = r(card.x + (cw - bw) / 2, card.y + ch - 46, bw, 32);
    let hot = link(s, btn, SwitchBackendEngine("node"));
    p.round(btn, 6, if hot { mix_color(c.primary, c.bg, 0.14) } else { c.primary });
    p.text(btn, btn_label, 13, MEDIUM, c.primary_fg, CENTER);
}

pub fn link(s: &mut State, b: R, id: Action) -> bool {
    let hover = b.hit(s.mouse.0, s.mouse.1);
    s.hits.push((b, id));
    hover
}

pub fn occlude(s: &mut State, rect: R, mask: u8) {
    if rect.w > 0 && rect.h > 0 && mask != 0 {
        s.overlay_rects.push((rect, mask));
    }
}

pub fn clip_hits(s: &mut State, from: usize, area: R) {
    for (b, _) in &mut s.hits[from..] {
        let x = b.x.max(area.x);
        let y = b.y.max(area.y);
        *b = r(x, y, (b.right().min(area.right()) - x).max(0), (b.bottom().min(area.bottom()) - y).max(0));
    }
}

pub fn toggle_switch(p: &mut Canvas, s: &mut State, c: Colors, b: R, key: u64, on: bool) {
    let t = s.anim.tween(key, if on { 1.0 } else { 0.0 }, 160.0);
    p.toggle_switch_anim(b, t, c);
}

#[allow(clippy::too_many_arguments)]
pub fn fade_veil(
    p: &mut Canvas,
    s: &mut State,
    area: R,
    bg: Ink,
    key: u64,
    active_id: u64,
    dur_ms: f32,
) {
    let t = s.anim.fade_on_change(key, active_id, dur_ms);
    if t < 0.99 && area.w > 0 && area.h > 0 {
        p.layer(area, 0, bg, ((1.0 - t) * 255.0).round().clamp(0.0, 255.0) as u8);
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
    let disc = std::mem::discriminant(&id);
    let hover = link(s, b, id);
    let ht = if !hover && !s.anim.has_hover_tweens() {
        0.0
    } else {
        let key = anim_key_btn(disc, ic, b.x, b.y);
        s.anim.tween_hover(key, hover, 120.0)
    };
    if ht > 0.01 {
        p.layer(
            b,
            if close { 0 } else { 6 },
            if close { 0xe81123 } else { c.hover },
            (ht * 255.0).round() as u8,
        );
    }
    p.icon(
        ic,
        b.center(size),
        mix_color(c.sub, if close { 0xffffff } else { c.ink }, ht),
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
    let disc = std::mem::discriminant(&id);
    let hot = link(s, b, id);
    let ht = if !hot && !s.anim.has_hover_tweens() {
        0.0
    } else {
        let key = anim_key_btn(disc, text, b.x, b.y);
        s.anim.tween_hover(key, hot, 120.0)
    };
    if primary {
        let bg = mix_color(c.primary, mix_color(c.primary, c.bg, 0.14), ht);
        p.round(b, 7, bg);
    } else {
        p.panel(
            b,
            7,
            mix_color(c.line, mix_color(c.ink, c.line, 0.76), ht),
            mix_color(c.surface, c.hover, ht),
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
        0,
        false,
    );

    // Center: active session title
    let title = if s.page == Page::Chat && s.temp {
        tr("v3.ui.fa71ac25")
    } else {
        match s.page {
            Page::Chat | Page::Babe | Page::Code => {
                if s.title.is_empty() || crate::i18n::zh_eq(&s.title, "ui.frontend.new") {
                    tr("v3.ui.16abc199")
                } else {
                    &s.title
                }
            }
            _ if crate::i18n::zh_eq(&s.title, "ui.frontend.new") => tr("ui.frontend.new"),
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
    let title_disp = if title.is_empty() { tr("v3.ui.16abc199").to_owned() } else { title.to_owned() };
    let title_start = 204.min(sw_x / 2);
    let title_avail = r(title_start, 0, (sw_x - 8 - title_start).max(0), 38);
    if title_avail.w >= 40 {
        if matches!(s.page, Page::Chat | Page::Babe | Page::Code) {
            if s.inline_target == Some(InlineTarget::SessionTitle) {
                let cur_txt = if !s.inline_value.is_empty() {
                    s.inline_value.as_str()
                } else {
                    s.title.as_str()
                };
                let max_ew = title_avail.w.min(380);
                let min_ew = 200.min(max_ew);
                let edit_w = (p.width_of(cur_txt, 13, NORMAL) + 64).clamp(min_ew, max_ew);
                let edit_box = r(title_avail.x + (title_avail.w - edit_w) / 2, 6, edit_w, 26);
                s.set_inline(r(edit_box.x + 8, edit_box.y + 3, (edit_box.w - 16).max(20), 20), c.surface);
                p.panel(edit_box, 6, c.accent, c.surface);
                link(s, edit_box, Noop);
            } else {
                let tw = p.width_of(&title_disp, 12, MEDIUM);
                let max_pw = title_avail.w.min(360);
                let pill_w = (tw + 24).clamp(64.min(max_pw), max_pw);
                let pill = r(title_avail.x + (title_avail.w - pill_w) / 2, 6, pill_w, 26);
                let ht = link(s, pill, InlineFocus(InlineTarget::SessionTitle, s.title.clone()));
                let ht_t = s.anim.tween_hover(anim_key("title_pill"), ht, 120.0);
                if ht_t > 0.01 {
                    p.layer(pill, 6, c.hover, (ht_t * 255.0).round() as u8);
                }
                p.text(
                    r(pill.x + 10, pill.y, (pill.w - 20).max(12), pill.h),
                    &title_disp,
                    12,
                    MEDIUM,
                    mix_color(c.sub, c.ink, ht_t),
                    CENTER,
                );
            }
        } else {
            p.text(title_avail, &title_disp, 12, MEDIUM, c.sub, CENTER);
        }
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

    // Segmented connection switcher: [Local | Remote] with sliding pill
    let sw = r(sw_x, 6, sw_w, 26);
    p.panel(sw, 6, c.line, c.surface);

    let lb = r(sw.x + 2, sw.y + 2, local_w, 22);
    let rb = r(lb.right(), sw.y + 2, remote_w, 22);
    let h_loc = link(s, lb, RemoteDisconnect);
    let h_rem = link(s, rb, OpenModal(Modal::Remote));
    let rt = s.anim.tween(anim_key("seg_remote"), if remote { 1.0 } else { 0.0 }, 180.0);
    let hl_t = s.anim.tween_hover(anim_key("seg_local_hov"), h_loc && remote, 120.0);
    let hr_t = s.anim.tween_hover(anim_key("seg_remote_hov"), h_rem && !remote, 120.0);
    if hl_t > 0.01 {
        p.layer(lb, 4, c.hover, (hl_t * 255.0).round() as u8);
    }
    if hr_t > 0.01 {
        p.layer(rb, 4, c.hover, (hr_t * 255.0).round() as u8);
    }
    let pill = r(
        lb.x + ((rb.x - lb.x) as f32 * rt).round() as i32,
        lb.y,
        lb.w + ((rb.w - lb.w) as f32 * rt).round() as i32,
        lb.h,
    );
    p.shadow_sm(pill, 4, c.dark);
    p.round(pill, 4, c.canvas_or_card());

    let l_ink = mix_color(c.muted, c.ink, (1.0 - rt).max(hl_t * 0.5));
    p.icon("device-desktop", r(lb.x + 7, lb.y + 5, 12, 12), l_ink);
    p.text(r(lb.x + 23, lb.y, lb.w - 26, lb.h), "Local", 11, MEDIUM, l_ink, LEFT);

    let r_ink = mix_color(c.muted, c.ink, rt.max(hr_t * 0.5));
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
fn sidebar(p: &mut Canvas, s: &mut State, c: Colors, left: i32, w: i32, h: i32) {
    let top = 38;
    p.fill(r(left, top, w, h - top), c.side);
    p.fill(r(left + w - 1, top, 1, h - top), c.line_light);

    // Header (44px): real icon.png (18x18, r=4) + bold CIBYP + right collapse btn
    p.draw_app_logo(r(left + 12, top + 13, 18, 18), 4);
    p.text(r(left + 38, top + 8, 120, 28), "CIBYP", 13, BOLD, c.ink, LEFT);
    icon_btn(p, s, c, r(left + w - 36, top + 9, 26, 26), Fold, "layout-sidebar", 15);

    // Top controls block: padding 2px 10px 10px, gap 8px
    let ty = top + 46;

    // 1. "+ 新对话" (neutral white card with hairline border & shadow-sm, NOT blue!)
    let nb = r(left + 10, ty, w - 20, 32);
    let h_new = link(s, nb, New);
    let h_new_t = s.anim.tween_hover(anim_key("side_new"), h_new, 120.0);
    p.shadow_sm(nb, 7, c.dark);
    p.panel(
        nb,
        7,
        mix_color(c.line, mix_color(c.ink, c.line, 0.76), h_new_t),
        c.bg,
    );
    p.icon("plus", r(nb.x + 10, nb.y + 9, 14, 14), c.ink);
    p.text(r(nb.x + 33, nb.y, nb.w - 42, nb.h), tr("ui.frontend.new"), 12, MEDIUM, c.ink, LEFT);

    // 2. Search bar + Ctrl K mono chip
    let sb = r(left + 10, ty + 40, w - 20, 30);
    if s.searching && !s.palette_open {
        p.panel(sb, 7, c.accent, c.bg);
        p.icon("search", r(sb.x + 10, sb.y + 7, 15, 15), c.muted);
        s.set_search(r(sb.x + 33, sb.y + 6, sb.w - 62, 18), c.bg);
        icon_btn(p, s, c, r(sb.right() - 26, sb.y + 3, 24, 24), Search, "x", 12);
    } else {
        let h_s = link(s, sb, Search);
        let h_s_t = s.anim.tween_hover(anim_key("side_search"), h_s, 120.0);
        p.panel(sb, 7, c.line_light, mix_color(c.surface, c.hover, h_s_t));
        p.icon("search", r(sb.x + 10, sb.y + 7, 15, 15), c.muted);
        p.text(r(sb.x + 33, sb.y, sb.w - 92, sb.h), tr("ui.frontend.search"), 12, NORMAL, c.muted, LEFT);
        let kb = r(sb.right() - 50, sb.y + 5, 44, 20);
        let h_k = link(s, kb, OpenModal(Modal::Palette));
        let h_k_t = s.anim.tween_hover(anim_key("side_ctrlk"), h_k, 120.0);
        p.panel(kb, 4, mix_color(c.line, mix_color(c.ink, c.line, 0.75), h_k_t), c.bg);
        p.mono_text(kb, "Ctrl K", 10, NORMAL, mix_color(c.muted, c.ink, h_k_t), CENTER);
    }

    // 3. Segmented Mode Switcher: Chat | Code | Babe (sliding pill)
    let seg = r(left + 10, ty + 78, w - 20, 30);
    p.panel(seg, 7, c.line_light, c.raised);
    let cw = (seg.w - 6) / 3;
    let target_idx = match s.page {
        Page::Chat => Some(0.0),
        Page::Code => Some(1.0),
        Page::Babe => Some(2.0),
        _ => None,
    };
    let mode_vis = s.anim.tween(anim_key("seg_mode_vis"), if target_idx.is_some() { 1.0 } else { 0.0 }, 140.0);
    let mode_pos = if let Some(idx) = target_idx {
        s.anim.tween(anim_key("seg_mode_pos"), idx, 180.0)
    } else {
        s.anim.peek_tween(anim_key("seg_mode_pos"), 0.0)
    };
    let modes = [
        ("chat", "messages", "Chat"),
        ("code", "code", "Code"),
        ("babe", "heart", "Babe"),
    ];
    let mut hots = [0.0f32; 3];
    for (i, (m, _, _)) in modes.into_iter().enumerate() {
        let mb = r(seg.x + 2 + i as i32 * (cw + 1), seg.y + 2, cw, 26);
        let active = target_idx == Some(i as f32);
        let hot = link(s, mb, Mode(m.into()));
        let ht = s.anim.tween_hover(anim_key_i("seg_mode_h", i as i64, 0), hot && !active, 120.0);
        hots[i] = ht;
        if ht > 0.01 {
            p.layer(mb, 5, c.hover, (ht * 255.0).round() as u8);
        }
    }
    if mode_vis > 0.01 {
        let pill = r(seg.x + 2 + ((cw + 1) as f32 * mode_pos).round() as i32, seg.y + 2, cw, 26);
        if mode_vis > 0.5 {
            p.shadow_sm(pill, 5, c.dark);
        }
        p.layer(pill, 5, c.bg, (mode_vis * 255.0).round() as u8);
    }
    for (i, (_, ic, lbl)) in modes.into_iter().enumerate() {
        let mb = r(seg.x + 2 + i as i32 * (cw + 1), seg.y + 2, cw, 26);
        let act_w = ((1.0 - (mode_pos - i as f32).abs()).clamp(0.0, 1.0) * mode_vis).max(hots[i] * 0.45);
        let ink = mix_color(c.sub, c.ink, act_w);
        let active = target_idx == Some(i as f32);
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

    // Both actions remain available when the directory name is ellipsized.
    let switch_label = tr("ui.frontend.switchShort");
    let switch_w = (p.width_of(switch_label, 11, MEDIUM) + 34).clamp(54, 94);
    let wb = r(left + 10, ty + 116, w - 25 - switch_w, 30);
    let switch = r(wb.right() + 5, wb.y, switch_w, wb.h);
    let h_w = link(s, wb, OpenWorkspaceFolder);
    let h_w_t = s.anim.tween_hover(anim_key("side_ws"), h_w, 120.0);
    p.panel(wb, 7, mix_color(c.line_light, c.line, h_w_t), mix_color(c.side, c.hover, h_w_t));
    p.icon("folder", r(wb.x + 8, wb.y + 7, 15, 15), mix_color(c.sub, c.ink, h_w_t));
    let ws_name = if s.workspace.is_empty() {
        tr("ui.frontend.chooseWorkspace")
    } else {
        std::path::Path::new(&s.workspace).file_name().and_then(|n| n.to_str()).unwrap_or(&s.workspace)
    };
    let rt_lbl = if s.runtime_label.is_empty() { tr("ui.frontend.host") } else { tr(&s.runtime_label) };
    let badge_w = (p.width_of(rt_lbl, 9, NORMAL) + 10).min(52);
    let rt_r = r(wb.right() - 26 - badge_w, wb.y + 6, badge_w, 18);
    p.text(r(wb.x + 29, wb.y, (rt_r.x - wb.x - 35).max(12), wb.h), ws_name, 12, MEDIUM, c.ink, LEFT);
    p.round(rt_r, 4, c.raised);
    p.text(rt_r, rt_lbl, 9, NORMAL, c.muted, CENTER);
    p.icon("external-link", r(wb.right() - 20, wb.y + 9, 12, 12), c.muted);
    let hot = link(s, switch, WorkspacePick);
    let t = s.anim.tween_hover(anim_key("side_ws_switch"), hot, 120.0);
    let color = mix_color(c.sub, c.accent, t);
    p.panel(switch, 7, mix_color(c.line_light, c.accent, t * 0.35), mix_color(c.bg, c.tint, t));
    p.icon("folder-symlink", r(switch.x + 8, switch.y + 7, 15, 15), color);
    p.text(r(switch.x + 27, switch.y, switch.w - 30, switch.h), switch_label, 11, MEDIUM, color, LEFT);

    // Divider under sidebar top block
    let mut ny = ty + 158;
    p.fill(r(left, ny, w, 1), c.line_light);
    ny += 8;

    // Nav rail — exact V2 DOM order with smooth accordion expand/collapse
    let more_t = s.anim.tween(anim_key("more_nav"), if s.more_nav_open { 1.0 } else { 0.0 }, 180.0);
    let extra_h = (33.0 * more_t).round() as i32;
    let draw_extra = |p: &mut Canvas, s: &mut State, ny: i32, pg: Page, ic: &'static str, lbl: &str| -> i32 {
        if extra_h <= 1 {
            return ny;
        }
        let hs = s.hits.len();
        p.with_clip(r(left, ny, w, extra_h), |p| {
            nav_row(p, s, c, left, w, ny, pg, ic, lbl);
        });
        if !s.more_nav_open {
            s.hits.truncate(hs);
        } else {
            clip_hits(s, hs, r(left, ny, w, extra_h));
        }
        ny + extra_h
    };
    ny = draw_extra(p, s, ny, Page::Tools, "briefcase-2", tr("ui.sidebar.tools"));
    ny = nav_row(p, s, c, left, w, ny, Page::SuperAgent, "sitemap", "SuperAgent");
    ny = nav_row(p, s, c, left, w, ny, Page::Quant, "chart-line", tr("v3.ui.dce84928"));
    ny = draw_extra(p, s, ny, Page::Skills, "bulb", tr("v3.cat.skill"));
    ny = draw_extra(p, s, ny, Page::Knowledge, "database", tr("ui.sidebar.knowledge"));
    ny = draw_extra(p, s, ny, Page::Memory, "brain", tr("v3.cat.memory"));
    ny = nav_row(p, s, c, left, w, ny, Page::Automation, "bolt", tr("v3.ui.27eccf97"));
    // "工具与能力" toggle row
    let more_b = r(left + 10, ny, w - 20, 30);
    let h_m = link(s, more_b, MoreNav);
    let h_m_t = s.anim.tween_hover(anim_key("more_nav_hov"), h_m, 120.0);
    if h_m_t > 0.01 {
        p.layer(more_b, 6, c.hover, (h_m_t * 255.0).round() as u8);
    }
    let m_ink = mix_color(c.muted, c.sub, h_m_t);
    p.icon("layout-dashboard", r(left + 20, ny + 7, 15, 15), m_ink);
    p.text(r(left + 44, ny, w - 82, 30), tr("ui.frontend.moreTools"), 12, MEDIUM, m_ink, LEFT);
    p.icon(
        if s.more_nav_open { "chevron-up" } else { "chevron-down" },
        r(left + w - 30, ny + 9, 12, 12),
        m_ink,
    );
    ny += 38;

    p.fill(r(left + 10, ny, w - 20, 1), c.line_light);
    ny += 17;

    // 活跃会话 section header
    p.text(r(left + 20, ny, w - 62, 20), tr("ui.frontend.open"), 11, SEMIBOLD, c.muted, LEFT);
    icon_btn(p, s, c, r(left + w - 32, ny - 1, 22, 22), Nav(Page::History), "history", 13);
    ny += 24;

    let footer_y = h - 43;
    let visible = s.visible_sessions();
    let mut live_items = Vec::new();
    let mut recent_items = Vec::new();
    for idx in visible {
        if s.sessions[idx].live || s.sessions[idx].id == s.key {
            live_items.push(idx);
        } else {
            recent_items.push(idx);
        }
    }
    let tab_h = match s.density.as_str() { "comfortable" => 32, "spacious" => 36, _ => 28 };
    let list_area = r(left, ny, w, (footer_y - ny).max(0));
    let show_recent = (!recent_items.is_empty() || s.searching) && !recent_items.is_empty();
    let total_h = live_items.len() as i32 * (tab_h + 4)
        + if show_recent { 30 + recent_items.len() as i32 * 30 } else { 0 }
        + 8;
    s.list_max = (total_h - list_area.h).max(0);
    s.list_scroll = s.list_scroll.clamp(0, s.list_max);

    if live_items.is_empty() && recent_items.is_empty() {
        p.text(
            r(left + 20, ny + 4, w - 40, 24),
            if s.searching {
                tr("ui.frontend.noMatches")
            } else if s.online {
                tr("v3.ui.16abc199")
            } else {
                tr("v3.ui.703c7fdd")
            },
            12,
            NORMAL,
            c.muted,
            LEFT,
        );
    } else {
        let hit_start = s.hits.len();
        p.with_clip(list_area, |p| {
            let mut sy = list_area.y - s.list_scroll;
            for &idx in &live_items {
                if sy + tab_h > list_area.y && sy < list_area.bottom() {
                    let rb = r(left + 10, sy, w - 20, tab_h);
                    let hot = link(s, rb, Pick(idx)) && list_area.hit(s.mouse.0, s.mouse.1);
                    let (sid, active, busy, temp, title) = {
                        let it = &s.sessions[idx];
                        (
                            it.id.clone(),
                            it.id == s.key && matches!(s.page, Page::Chat | Page::Code | Page::Babe),
                            it.busy,
                            it.temp,
                            it.title.clone(),
                        )
                    };
                    let ht = s.anim.tween_hover(anim_key_str("sess_hov", &sid), hot && !active, 120.0);
                    let at = s.anim.tween_active(anim_key_str("sess_act", &sid), active, 140.0);
                    if at > 0.01 {
                        p.layer(rb, 6, c.active, (at * 255.0).round() as u8);
                    } else if ht > 0.01 {
                        p.layer(rb, 6, c.hover, (ht * 255.0).round() as u8);
                    }
                    let ink = mix_color(c.sub, c.ink, at.max(ht * 0.45));
                    p.text(
                        r(rb.x + 10, rb.y, rb.w - if busy || hot { 26 } else { 14 }, rb.h),
                        &title,
                        12,
                        if active { MEDIUM } else { NORMAL },
                        ink,
                        LEFT,
                    );
                    if busy {
                        let dot_c = mix_color(c.accent, c.side, 0.72 * (1.0 - s.anim.pulse()));
                        p.round(r(rb.right() - 16, rb.y + rb.h / 2 - 3, 6, 6), 3, dot_c);
                    } else if temp {
                        let tb = r(rb.right() - 36, rb.y + rb.h / 2 - 8, 26, 16);
                        p.round(tb, 4, c.raised);
                        p.text(tb, tr("v3.ui.5df07c0b"), 9, NORMAL, c.muted, CENTER);
                    } else if hot {
                        let xb = r(rb.right() - 22, rb.y + rb.h / 2 - 9, 18, 18);
                        link(s, xb, CloseSession(idx));
                        p.icon("x", xb.center(11), c.muted);
                    }
                    if hot {
                        s.chat_ext.hovered_session = Some(idx);
                        s.chat_ext.hovered_tab = rb;
                    }
                }
                sy += tab_h + 4;
            }
            if show_recent {
                sy += 8;
                if sy + 20 > list_area.y && sy < list_area.bottom() {
                    p.text(r(left + 20, sy, w - 40, 20), tr("ui.frontend.recent"), 11, SEMIBOLD, c.muted, LEFT);
                }
                sy += 22;
                for &idx in &recent_items {
                    if sy + 29 > list_area.y && sy < list_area.bottom() {
                        let rb = r(left + 10, sy, w - 20, 29);
                        let hot = link(s, rb, Pick(idx));
                        let (sid, title) = (s.sessions[idx].id.clone(), s.sessions[idx].title.clone());
                        let ht = s.anim.tween_hover(anim_key_str("sess_rec_h", &sid), hot, 120.0);
                        if ht > 0.01 {
                            p.layer(rb, 6, c.hover, (ht * 255.0).round() as u8);
                        }
                        p.text(
                            r(rb.x + 10, rb.y, rb.w - 18, rb.h),
                            &title,
                            12,
                            NORMAL,
                            mix_color(c.sub, c.ink, ht),
                            LEFT,
                        );
                    }
                    sy += 30;
                }
            }
        });
        clip_hits(s, hit_start, list_area);
    }

    // Sticky Footer: 待办 | 设置 | 关于 (exact V2 height=43, neutral active)
    p.fill(r(left, footer_y, w, 1), c.line_light);
    p.fill(r(left, footer_y + 1, w - 1, 42), c.side);
    let footer = [
        (ToggleDrawer(Drawer::Todo), "list-check", tr("v3.ui.f38aef0f"), s.drawer == Drawer::Todo),
        (Nav(Page::Settings), "settings", tr("ui.tui.configTitle"), s.page == Page::Settings),
        (Nav(Page::About), "info-circle", tr("ui.about.title"), s.page == Page::About),
    ];
    let widths = footer.each_ref().map(|item| p.width_of(item.2, 12, MEDIUM) + 24);
    let extra = (w - 28 - widths.iter().sum::<i32>()) / 3;
    let mut x = left + 10;
    for (i, (act, ic, lbl, active)) in footer.into_iter().enumerate() {
        let fb = r(x, footer_y + 7, widths[i] + extra, 30);
        x = fb.right() + 4;
        let hot = link(s, fb, act);
        let ht = s.anim.tween_hover(anim_key_i("side_foot_h", i as i64, 0), hot && !active, 120.0);
        let at = s.anim.tween_active(anim_key_i("side_foot_a", i as i64, 0), active, 140.0);
        if at > 0.01 {
            p.layer(fb, 6, c.active, (at * 255.0).round() as u8);
        } else if ht > 0.01 {
            p.layer(fb, 6, c.hover, (ht * 255.0).round() as u8);
        }
        let ink = mix_color(c.sub, c.ink, at.max(ht));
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
    left: i32,
    w: i32,
    y: i32,
    pg: Page,
    ic: &'static str,
    lbl: &str,
) -> i32 {
    let rb = r(left + 10, y, w - 20, 31);
    let active = s.page == pg;
    let hot = link(s, rb, Nav(pg));
    let ht = s.anim.tween_hover(anim_key_str("nav_h", ic), hot && !active, 120.0);
    let at = s.anim.tween_active(anim_key_str("nav_a", ic), active, 140.0);
    if at > 0.01 {
        p.layer(rb, 6, c.active, (at * 255.0).round() as u8);
        p.layer(r(rb.x, rb.y + 6, 2, 19), 1, c.accent, (at * 255.0).round() as u8);
    } else if ht > 0.01 {
        p.layer(rb, 6, c.hover, (ht * 255.0).round() as u8);
    }
    let ink = mix_color(c.sub, c.ink, at.max(ht));
    p.icon(ic, r(left + 20, y + 8, 15, 15), ink);
    p.text(
        r(left + 44, y, w - 64, 31),
        lbl,
        12,
        if active { SEMIBOLD } else { NORMAL },
        ink,
        LEFT,
    );
    y + 33
}

pub fn render(p: &mut Canvas, s: &mut State, max: bool, snap: bool) {
    render_with_input(p, s, max, snap, |_, _| {});
}

pub fn render_with_input(p: &mut Canvas, s: &mut State, max: bool, snap: bool,
    paint_input: impl FnOnce(&mut Canvas, R)) {
    let w = logical(p.width, p.dpi);
    let h = logical(p.height, p.dpi);
    s.anim.begin_frame(snap || !s.animations);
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
    s.todo_viewport = R::default();
    let todo_target = if s.drawer == Drawer::Todo && w > 820 { 1.0 } else { 0.0 };
    let dock_target = cas::width(s.dock.active,w);
    if snap {
        s.anim.todo_t = todo_target;
        s.anim.inspector_w = if s.inspector_open && w > 900 { 308.0 } else { 0.0 };
        s.anim.code_ai_w = if s.code_ai_open && w > 640 { 396.0 } else { 0.0 };
        s.anim.dock_w = dock_target as f32;
        if s.dock.active == crate::ui_types::DockPanel::None {
            s.anim.closing_dock = None;
        }
        s.anim.popover_t = if s.popover != Popover::None { 1.0 } else { 0.0 };
        if s.popover == Popover::None {
            s.anim.closing_popover = None;
        }
        s.anim.modal_t = if s.modal != Modal::None { 1.0 } else { 0.0 };
        if s.modal == Modal::None {
            s.anim.closing_modal = None;
        }
        s.anim.effort_pos = s.effort_ratio();
    }
    let dock_kind = if s.dock.active != crate::ui_types::DockPanel::None {
        s.dock.active
    } else {
        s.anim.closing_dock.unwrap_or(crate::ui_types::DockPanel::None)
    };
    let drawer_w = if w > 820 { (320.0 * s.anim.todo_t).round() as i32 } else { 0 };
    let dock_max = cas::width(dock_kind,w);
    let dock_w = (s.anim.dock_w.round() as i32).clamp(0, dock_max);
    let right_w = drawer_w + if w - side_w - drawer_w - dock_w >= 400 {dock_w} else {0};

    s.hits.clear();
    s.overlay_rects.clear();
    if !matches!(s.page, Page::Chat | Page::Babe | Page::Code) || s.chat_ext.request_indices.is_empty() {
        s.chat_ext.request_rail = R::default();
    }
    s.drawn = 0;
    s.input = R::default();
    if !s.searching && s.modal != Modal::Palette && s.popover != Popover::Model {
        s.search = R::default();
    }
    s.inline_rect = R::default();
    s.record.rect = R::default();
    s.edit_bgs = [c.bg; 4];
    s.chat_ext.hovered_session = None;
    s.chat_ext.context_anchor = R::default();
    s.avatars.grid_rect = R::default();

    p.fill(r(0, 0, w, h), c.bg);

    let main_area = r(side_w, title_h, (w - side_w - right_w).max(200), (h - title_h).max(200));

    match s.page {
        page if s.pending_mode == Some(page) => {
            s.chat = R::default();
            s.chat_ext.request_rail = R::default();
            p.text(main_area, tr("v3.ui.fcabadb2"), 13, NORMAL, c.muted, CENTER);
        }
        Page::Chat | Page::Babe => chat::render(p, s, c, main_area, snap, paint_input),
        Page::Code => code::render(p, s, c, main_area, snap, paint_input),
        Page::SuperAgent => {
            if !s.feature_supported("superAgent") {
                render_gated_feature(p, s, c, main_area, "SuperAgent");
            } else {
                workspace::render_superagent(p, s, c, main_area, snap);
                if !snap && s.showing_overlay() { paint_input(p, s.input); }
            }
        }
        Page::Quant => {
            if !s.feature_supported("quant") {
                render_gated_feature(p, s, c, main_area, "Quant");
            } else {
                workspace::render_quant(p, s, c, main_area, snap);
            }
        }
        Page::Tools => panels::render_tools(p, s, c, main_area),
        Page::Skills => panels::render_skills(p, s, c, main_area),
        Page::Knowledge => panels::render_knowledge(p, s, c, main_area),
        Page::Memory => panels::render_memory(p, s, c, main_area),
        Page::Automation => {
            if !s.feature_supported("automation") {
                render_gated_feature(p, s, c, main_area, "Automation");
            } else {
                panels::render_automation(p, s, c, main_area);
            }
        }
        Page::History => panels::render_history(p, s, c, main_area),
        Page::Settings => settings::render(p, s, c, main_area),
        Page::About => panels::render_about(p, s, c, main_area),
    }
    let page_t = s
        .anim
        .fade_on_change(anim_key("page_view"), s.page as u64, 160.0)
        .min(s.anim.page_fade);
    if !snap && s.animations && page_t < 0.99 {
        p.layer(main_area, 0, c.bg, ((1.0 - page_t) * 255.0).round().clamp(0.0, 255.0) as u8);
    }

    if dock_w > 0 && dock_kind != crate::ui_types::DockPanel::None {
        let dx = w - drawer_w - dock_w;
        let cover = r(dx,title_h,dock_w,h-title_h);
        occlude(s,cover,OCCLUDE_ALL & !OCCLUDE_INLINE);
        link(s,cover,Noop);
        let hs = s.hits.len();
        p.with_clip(r(dx, title_h, dock_w, h - title_h), |p| {
            dock::render_dock_panel(p, s, c, r(dx, title_h, dock_max.max(dock_w), h - title_h), dock_kind);
        });
        if s.dock.active == crate::ui_types::DockPanel::None {
            s.hits.truncate(hs);
        } else {
            clip_hits(s, hs, r(dx, title_h, dock_w, h - title_h));
        }
    }
    if drawer_w > 0 {
        let slide_x = w - drawer_w;
        p.with_clip(r(slide_x, title_h, drawer_w, h - title_h), |p| {
            panels::render_drawer(p, s, c, r(slide_x, title_h, 320, h - title_h));
        });
    }
    if side_w > 0 {
        let side_full = s.sidebar.clamp(228, 380);
        let clip = r(0, title_h, side_w, h - title_h);
        let hits = s.hits.len();
        p.with_clip(clip, |p| {
            sidebar(p, s, c, side_w - side_full, side_full, h);
        });
        clip_hits(s, hits, clip);
    }
    if !hide_chrome {
        titlebar(p, s, c, w, max);
    }
    // Minimized panels stay attached to the right edge, out of the composer.
    if !s.dock.minimized.is_empty() && !hide_chrome {
        let side = w - right_w;
        let max_h = ((h - title_h - 24) / s.dock.minimized.len() as i32 - 4).clamp(32, 150);
        let tabs: Vec<_> = s.dock.minimized.iter().copied().filter_map(|panel| {
            let (label, icon) = match panel {
                crate::ui_types::DockPanel::Cas => (tr("v3.ui.62307cf6"), "math"),
                crate::ui_types::DockPanel::Canvas => (tr("v3.cat.canvas"), "palette"),
                crate::ui_types::DockPanel::Spreadsheet => (tr("ui.interactive.table"), "table"),
                crate::ui_types::DockPanel::None => return None,
            };
            let text_len = p.vertical_extent(label);
            Some((panel, label, icon, (text_len + 44).min(max_h)))
        }).collect();
        let total = tabs.iter().map(|t| t.3 + 4).sum::<i32>() - 4;
        let mut y = title_h + (h - title_h - total) / 2;
        for (panel, label, icon, height) in tabs {
            let tab = r(side - 29, y, 29, height);
            let hot = link(s, tab, DockOpen(panel));
            let ink = if hot { c.ink } else { c.sub };
            occlude(s, tab, OCCLUDE_ALL);
            p.with_clip(tab, |p| {
                p.panel(r(tab.x, tab.y, tab.w + 9, tab.h), 8, c.line, if hot { c.hover } else { c.surface });
                p.icon(icon, r(tab.x + 8, y + 10, 14, 14), ink);
                if tab.h > 44 { p.vertical_label(r(tab.x, y + 31, tab.w, tab.h - 35), label, ink); }
            });
            y += height + 4;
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
    let osk_t = s.anim.tween(anim_key("osk_vis"), if s.keyboard.visible { 1.0 } else { 0.0 }, 160.0);
    if osk_t > 0.01 {
        keyboard::render(p, s, c, w, h, osk_t, s.keyboard.visible);
    }

    s.hover = s.hit(s.mouse.0, s.mouse.1);
}

fn half_delta(s: &mut State, delta: i32) -> i32 {
    let total = delta + s.anim.scroll_half_carry;
    let step = total / 2;
    s.anim.scroll_half_carry = total % 2;
    step
}

pub fn scroll(p: &mut Canvas, s: &mut State, delta: i32) {
    if !s.showing_overlay() && s.dock.active==crate::ui_types::DockPanel::Cas && s.dock.cas.viewport.hit(s.mouse.0,s.mouse.1) {
        let step = half_delta(s, delta);
        let cas = &mut s.dock.cas;
        cas.scroll=(cas.scroll-step).clamp(0,cas.limit);
        return;
    }
    if s.modal == Modal::None && s.drawer == Drawer::Todo
        && s.todo_viewport.hit(s.mouse.0, s.mouse.1)
    {
        let half = half_delta(s, delta);
        s.todo_scroll = (s.todo_scroll - half).clamp(0, s.todo_max);
        return;
    }
    if !s.showing_overlay() && s.chat_ext.request_rail.hit(s.mouse.0, s.mouse.1) {
        let wheel = s.chat_ext.request_wheel.saturating_sub(delta);
        s.chat_ext.request_wheel = wheel % 30;
        s.chat_ext.request_offset = s.chat_ext.request_offset.saturating_add_signed((wheel / 30) as isize);
        return;
    }
    if s.modal == Modal::None && s.chat_ext.context_anchor.hit(s.mouse.0, s.mouse.1) {
        let half = half_delta(s, delta);
        s.chat_ext.context_scroll = (s.chat_ext.context_scroll - half).max(0);
        return;
    }
    if s.modal == Modal::SettingsAssistant {
        let half = half_delta(s, delta);
        s.modal_scroll = (s.modal_scroll + half).max(0);
        return;
    }
    if s.modal == Modal::TaskManager {
        let half = half_delta(s, delta);
        s.monitor_scroll = (s.monitor_scroll - half).max(0);
        return;
    }
    if s.modal == Modal::Terminal && s.term_viewport.hit(s.mouse.0, s.mouse.1) {
        if let Some(scr) = s.term_screens.get_mut(&s.terminal_selected) {
            scr.scroll_lines(if delta > 0 { 3 } else { -3 });
        }
        return;
    }
    if s.modal == Modal::Form {
        let half = half_delta(s, delta);
        s.form.scroll = (s.form.scroll - half).max(0);
        return;
    }
    if s.modal == Modal::Interaction {
        let half = half_delta(s, delta);
        s.interaction.scroll = (s.interaction.scroll - half).max(0);
        return;
    }
    if s.modal == Modal::ImagePreview {
        s.media.zoom = (s.media.zoom * if delta > 0 { 1.15 } else { 0.87 }).clamp(0.2, 6.0);
        return;
    }
    if matches!(s.modal, Modal::Palette | Modal::MessageManager) {
        let half = half_delta(s, delta);
        s.modal_scroll = s.modal_scroll.saturating_sub(half).clamp(0, s.modal_scroll_max);
        return;
    }
    if matches!(s.modal, Modal::Downloads | Modal::ToolsGroup | Modal::AvatarStudio | Modal::Attachments | Modal::Windows | Modal::QuantSub | Modal::SubAgent) {
        let half = half_delta(s, delta);
        s.modal_scroll = (s.modal_scroll - half).max(0);
        return;
    }
    if s.modal != Modal::None {
        return;
    }
    if s.page == Page::Settings {
        if s.avatars.grid_rect.hit(s.mouse.0, s.mouse.1) {
            let half = half_delta(s, delta);
            let top = (s.avatars.grid_scroll - half).clamp(0, s.avatars.grid_max);
            if top != s.avatars.grid_scroll { s.avatars.grid_scroll = top; return; }
        }
        if s.setting_rail_rect.hit(s.mouse.0, s.mouse.1) {
            let half = half_delta(s, delta);
            s.setting_rail_scroll = (s.setting_rail_scroll - half).clamp(0, s.setting_rail_max);
            return;
        }
        if s.setting_content_rect.hit(s.mouse.0, s.mouse.1) {
            let half = half_delta(s, delta);
            s.setting_content_scroll = (s.setting_content_scroll - half).clamp(0, s.setting_content_max);
            return;
        }
    }
    if s.mouse.0 < s.sidebar && !s.collapsed {
        let half = half_delta(s, delta);
        s.list_scroll = (s.list_scroll - half).clamp(0, s.list_max);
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
        let half = half_delta(s, delta);
        s.super_detail_scroll = (s.super_detail_scroll + half).max(0);
    } else if s.page == Page::SuperAgent && s.super_inspector_rect.hit(s.mouse.0, s.mouse.1) {
        let half = half_delta(s, delta);
        s.super_inspector_scroll = (s.super_inspector_scroll - half).max(0);
    } else if s.page == Page::Code && s.code_tree_rect.hit(s.mouse.0, s.mouse.1) {
        let half = half_delta(s, delta);
        s.code_tree_scroll = (s.code_tree_scroll - half).max(0);
    } else if matches!(s.page, Page::Chat | Page::Babe) || (s.page == Page::Code && s.chat.hit(s.mouse.0, s.mouse.1)) {
        chat::scroll(p, s, delta);
    } else {
        let half = half_delta(s, delta);
        s.page_scroll = (s.page_scroll - half).max(0);
    }
}
