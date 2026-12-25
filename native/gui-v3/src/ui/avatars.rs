// SPDX-License-Identifier: GPL-3.0-or-later
//! V2 profile controls. Asset IDs and user-supplied names are kept separate.
use crate::i18n::tr;
use crate::{paint::*, state::*, ui, ui_types::{AvatarAsset, AvatarProfile}};
use Action::*;

fn bitmap(p: &mut Canvas, b: R, asset: &AvatarAsset, round: bool) -> bool {
    p.draw_png_cached(&asset.png.key, &asset.png.png, b, if round { b.w / 2 } else { 0 })
}

fn frame(p: &mut Canvas, b: R, asset: &AvatarAsset) {
    let (x, y, size) = if asset.size > 0. { (asset.x, asset.y, asset.size) } else { (50., 50., 120.) };
    let side = (b.w as f32 * size / 100.).round() as i32;
    let overlay = r(b.x + b.w / 2 - (side as f32 * x / 100.).round() as i32,
        b.y + b.h / 2 - (side as f32 * y / 100.).round() as i32, side, side);
    bitmap(p, overlay, asset, false);
}

pub fn profile(p: &mut Canvas, c: Colors, b: R, role: &str, profile: Option<&AvatarProfile>, draft: Option<(&AvatarAsset, bool)>) {
    let photo = draft.filter(|d| !d.1).map(|d| d.0).or_else(|| profile.map(|a| &a.photo));
    let overlay = draft.filter(|d| d.1).map(|d| d.0).or_else(|| profile.map(|a| &a.frame));
    if !photo.is_some_and(|a| bitmap(p, b, a, true)) {
        if b.w > 100 {
            p.round(b, b.w / 2, if c.dark { c.tint } else { 0xd5d6d9 });
        } else if b.w >= 50 {
            let (a, z) = if c.dark { (c.tint, c.raised) } else { (0xdbe8eb, 0xf2e3df) };
            p.gradient_round(b, b.w / 2, a, z);
        } else if role == "babe" {
            p.round(b, b.w / 2, c.raised);
        }
        let icon = match role { "babe" => "heart", "user" => "user", _ => "robot" };
        p.icon(icon, b.center(if b.w > 100 { 44 } else { 16 }), if b.w > 100 { c.accent } else { c.sub });
    }
    if let Some(asset) = overlay { frame(p, b, asset); }
}

struct Grid {
    columns: i32,
    pitch: i32,
    studio_x: i32,
    studio_y: i32,
    legacy_y: i32,
    full: i32,
}

fn layout(s: &State, w: i32) -> Grid {
    let columns = ((w - 6) / 64).max(1);
    let pitch = (w - 6) / columns;
    let n = s.avatars.frames.iter().filter(|a| a.group != "legacy").count() as i32 + 1;
    let legacy = s.avatars.frames.len() as i32 + 1 - n;
    let col = n % columns;
    let wrap = col + 2 > columns;
    let studio_x = if wrap { 0 } else { col * pitch };
    let studio_y = 7 + (n / columns + i32::from(wrap)) * 64;
    let legacy_y = studio_y + if studio_x == 0 { 41 } else { 54 };
    let full = legacy_y + 36 + if s.avatars.legacy { ((legacy + columns - 1) / columns) * 64 } else { 0 };
    Grid { columns, pitch, studio_x, studio_y, legacy_y, full }
}

pub fn height(s: &State, w: i32) -> i32 {
    146 + layout(s, w).full.min(220) + if err(s).is_empty() { 0 } else { 32 }
}

fn err(s: &State) -> &str {
    if !s.avatars.error.is_empty() { return &s.avatars.error; }
    s.setting_sections.get(&s.setting_cat).map_or("", |sec| &sec.error)
}

fn choice(p: &mut Canvas, s: &mut State, c: Colors, b: R, index: Option<usize>) {
    let id = index.map_or_else(String::new, |i| s.avatars.frames[i].id.clone());
    let active = s.avatars.profiles.get(&s.setting_cat).map_or("", |a| a.frame.id.as_str()) == id;
    let hot = ui::link(s, b, AvatarCommand("frame", id));
    if hot || active {
        p.round(b.pad(-2), 30, c.tint);
        p.round(b, 28, if index.is_none() && active { c.danger } else { c.accent });
    }
    p.round(b.pad(2), 26, c.surface);
    p.gradient_round(b.center(34), 17, c.tint, c.surface);
    if let Some(index) = index {
        p.icon("user", b.center(13), c.muted);
        frame(p, b.pad(4), &s.avatars.frames[index]);
    } else {
        p.icon("ban", b.center(16), c.sub);
    }
}

pub fn controls(p: &mut Canvas, s: &mut State, c: Colors, area: R) {
    let (x, top, w) = (area.x, area.y, area.w);
    let role = s.setting_cat.clone();
    p.text(r(x, top, w, 17), if role == "babe" { tr("v3.ui.d7f06e60") } else { tr("ui.settings.labels.avatar") }, 13, MEDIUM, c.sub, LEFT);
    profile(p, c, r(x, top + 23, 72, 72), &role, s.avatars.profiles.get(&role), None);
    let wide = w >= 350;
    let bw = if wide { (w - 94) / 2 } else { w - 86 };
    let pick = r(x + 86, top + if wide { 40 } else { 22 }, bw, if wide { 37 } else { 33 });
    let clear = if wide { r(pick.right() + 8, pick.y, w - 94 - bw, 37) } else { r(pick.x, top + 62, bw, 33) };
    for (b, action, label) in [(pick, "pick", tr("v3.ui.18104edf")), (clear, "clear", tr("v3.ui.6fcc9ef6"))] {
        let hot = ui::link(s, b, AvatarCommand(action, String::new()));
        p.panel(b, 5, if c.dark { c.line } else { 0xd4d5d9 },
            if hot { c.hover } else if c.dark { c.raised } else { 0xe3e4e6 });
        let mut left = b.x + 17;
        if action == "pick" {
            p.icon("photo", r(left, b.y + (b.h - 14) / 2, 14, 14), c.ink);
            left += 22;
        }
        p.text(r(left, b.y, b.right() - left - 6, b.h), label, 14, NORMAL, c.ink, LEFT);
    }
    p.text(r(x, top + 109, w, 17), if role == "babe" { tr("v3.ui.b56ed3c1") } else { tr("v3.ui.9756ba06") }, 13, MEDIUM, c.sub, LEFT);

    let grid = layout(s, w);
    let surface = r(x, top + 132, w, grid.full.min(220));
    p.panel(surface, 10, c.line, if c.dark { c.raised } else { 0xe3e4e6 });
    s.avatars.grid_rect = surface;
    s.avatars.grid_max = grid.full - surface.h;
    s.avatars.grid_scroll = s.avatars.grid_scroll.clamp(0, s.avatars.grid_max);
    let base = surface.y - s.avatars.grid_scroll;
    let hit_start = s.hits.len();
    p.with_clip(surface.pad(1), |p| {
        let cell = |i: i32, y: i32| r(x + 7 + i % grid.columns * grid.pitch, y + i / grid.columns * 64, 56, 56);
        choice(p, s, c, cell(0, base + 7), None);
        let mut regular = 1;
        let mut legacy = 0;
        for index in 0..s.avatars.frames.len() {
            let b = if s.avatars.frames[index].group == "legacy" {
                if !s.avatars.legacy { continue; }
                let b = cell(legacy, base + grid.legacy_y + 32);
                legacy += 1;
                b
            } else {
                let b = cell(regular, base + 7);
                regular += 1;
                b
            };
            if b.bottom() + 6 > surface.y && b.y - 6 < surface.bottom() { choice(p, s, c, b, Some(index)); }
        }
        let button = r(x + 7 + grid.studio_x, base + grid.studio_y + if grid.studio_x == 0 { 0 } else { 11 }, (2 * grid.pitch - 8).min(w - 14), 33);
        let hot = ui::link(s, button, AvatarStudio(role));
        p.panel(button, 9, if hot { c.accent } else { c.line }, if c.dark { c.surface } else { 0xd6d8db });
        let label = tr("v3.ui.fbfbe3bc");
        let icon_x = button.x + ((button.w - p.width_of(label, 13, NORMAL) - 18) / 2).max(3);
        p.icon("wand", r(icon_x, button.y + 10, 13, 13), c.sub);
        p.text(r(icon_x + 18, button.y, button.right() - icon_x - 20, 33), label, 13, NORMAL, c.ink, LEFT);
        let details = r(x + 7, base + grid.legacy_y, w - 14, 29);
        let hot = ui::link(s, details, AvatarLegacy);
        p.icon(if s.avatars.legacy { "chevron-down" } else { "chevron-right" }, r(x + 10, details.y + 9, 10, 10), c.sub);
        p.text(r(x + 24, details.y, w - 32, details.h), tr("v3.ui.d6a557b2"), 12, NORMAL, if hot { c.accent } else { c.sub }, LEFT);
    });
    ui::clip_hits(s, hit_start, surface);
    ui::panels::list_scrollbar(p, c, surface, grid.full, s.avatars.grid_scroll);
    if !err(s).is_empty() {
        p.text(r(x, surface.bottom() + 4, w, 30), tr(err(s)), 12, NORMAL, c.danger, WRAP);
    }
}

pub fn relationship(p: &mut Canvas, s: &mut State, c: Colors, b: R, draw: bool) -> i32 {
    let (x, w) = (b.x, b.w);
    let mut y = b.y + 12;
    let text_h = |p: &mut Canvas, text: &str, width: i32| p.prose(r(0, 0, width, 20), text, 12, NORMAL, None).max(19);
    if s.chat_ext.babe_unavailable {
        if draw { p.text(r(x, y, w, 22), tr("ui.tui.relationshipUnavailable"), 12, NORMAL, c.muted, LEFT); }
        y += 32;
    } else {
        if draw {
            p.text(r(x, y, w - 38, 17), tr("ui.tui.relationshipTitle"), 11, MEDIUM, c.sub, LEFT);
            p.text(r(x, y + 21, w - 38, 19), ui::chat::babe_stage_label(&s.babe_stage), 14, SEMIBOLD, c.ink, LEFT);
            let subtitle = format!("{} {} · {}", tr("v3.ui.105b00a9"), s.chat_ext.babe_days, ui::chat::babe_mood_label(&s.babe_mood));
            p.text(r(x, y + 56, w - 38, 19), &subtitle, 12, NORMAL, c.muted, LEFT);
            p.icon("heart", r(b.right() - 30, y + 18, 30, 30), c.sub);
        }
        y += 92;
        let metrics = [(tr("v3.ui.5c8bf670"), s.babe_affection), (tr("v3.ui.5d540fae"), s.babe_trust), (tr("v3.ui.2dc2a01e"), s.babe_familiarity)];
        let cols = if w >= 360 { 3 } else { 1 };
        if draw {
            let cw = (w + 12) / cols;
            for (i, (label, n)) in metrics.into_iter().enumerate() {
                let cell = r(x + (i as i32 % cols) * cw, y + (i as i32 / cols) * 62, cw - 12, 56);
                p.panel(cell, 12, c.line, c.raised);
                p.text(r(cell.x + 14, cell.y + 10, cell.w - 58, 20), label, 12, NORMAL, c.sub, LEFT);
                p.text(r(cell.right() - 48, cell.y + 10, 34, 20), &format!("{n:.0}"), 12, SEMIBOLD, c.ink, RIGHT);
                p.progress_bar(r(cell.x + 14, cell.y + 37, cell.w - 28, 6), (n / 100.).clamp(0., 1.), c.line, c.accent);
            }
        }
        y += (3 / cols) * 62 + 17;
        if !s.chat_ext.babe_next_hint.is_empty() {
            let hint = tr("v3.ui.c16728eb");
            let h = text_h(p, hint, w);
            if draw {
                p.text(r(x, y, w, 20), tr(&s.chat_ext.babe_next_hint), 13, SEMIBOLD, c.ink, LEFT);
                p.text(r(x, y + 27, w, h), hint, 12, NORMAL, c.muted, WRAP);
            }
            y += h + 52;
        }
        let mut left = x;
        for milestone in &s.chat_ext.babe_milestones {
            let label = format!("{} · {}", ui::chat::babe_stage_label(&milestone.stage), milestone.date);
            let width = (p.width_of(&label, 12, NORMAL) + 20).min(w);
            if left + width > b.right() { left = x; y += 31; }
            if draw {
                let pill = r(left, y, width, 24);
                p.round(pill, 12, c.tint);
                p.text(pill, &label, 12, NORMAL, c.sub, CENTER);
            }
            left += width + 8;
        }
        if left > x { y += 36; }
        if draw { p.text(r(x, y, w, 21), tr("v3.ui.2e9438c9"), 16, SEMIBOLD, c.ink, LEFT); }
        y += 27;
        if s.chat_ext.babe_memories.is_empty() {
            let empty = tr("v3.ui.1f8479b9");
            let h = text_h(p, empty, w);
            if draw { p.text(r(x, y, w, h), empty, 12, NORMAL, c.muted, WRAP); }
            y += h;
        }
        let memories = std::mem::take(&mut s.chat_ext.babe_memories);
        for memory in &memories {
            let h = text_h(p, &memory.content, w - 100).max(24);
            if draw {
                let label = match memory.kind.as_str() {
                    "promise" => tr("v3.ui.b480148b"), "preference" => tr("v3.ui.4c2f37b5"),
                    "boundary" => tr("v3.ui.8f822073"), _ => tr("v3.ui.e23cdc36"),
                };
                p.panel(r(x, y, w, h + 38), 9, c.line, c.surface);
                p.text(r(x + 12, y + 7, w - 98, 17), label, 11, MEDIUM, c.muted, LEFT);
                let body = r(x + 12, y + 26, w - 100, h);
                let target = InlineTarget::BabeMemoryEdit(memory.id.clone());
                if s.inline_target.as_ref() == Some(&target) {
                    s.inline_rect = body;
                    ui::icon_btn(p, s, c, r(b.right() - 76, y + 12, 30, 30), BabeMemorySave(memory.id.clone()), "check", 16);
                    ui::icon_btn(p, s, c, r(b.right() - 40, y + 12, 30, 30), CancelInline, "x", 16);
                } else {
                    p.text(body, &memory.content, 12, NORMAL, c.ink, WRAP);
                    ui::icon_btn(p, s, c, r(b.right() - 76, y + 12, 30, 30), InlineFocus(target, memory.content.clone()), "pencil", 15);
                    ui::icon_btn(p, s, c, r(b.right() - 40, y + 12, 30, 30), BabeMemoryDelete(memory.id.clone()), "trash", 15);
                }
            }
            y += h + 46;
        }
        s.chat_ext.babe_memories = memories;
        y += 20;
    }
    let note = tr("v3.ui.1b5f9938");
    let note_h = text_h(p, note, w);
    if draw {
        p.text(r(x, y, w, note_h), note, 12, NORMAL, c.muted, WRAP);
        let label = tr("v3.ui.f5d2fc6a");
        let width = (p.width_of(label, 14, NORMAL) + 59).min(w);
        ui::settings::secondary(p, s, c, r(x, y + note_h, width, 37), BabeResetRel, Some("refresh"), label);
    }
    y + note_h + 51 - b.y
}

fn edit(p: &mut Canvas, s: &mut State, c: Colors, b: R, target: InlineTarget, value: String, hint: &str) {
    let active = s.inline_target.as_ref() == Some(&target);
    let hot = ui::link(s, b, InlineFocus(target, value.clone()));
    p.panel(b, 10, if hot || active { c.accent } else { c.line }, if c.dark { c.surface } else { 0xedeef0 });
    if active { s.inline_rect = b.pad(8); }
    else if value.is_empty() { p.text(b.pad(9), hint, 14, NORMAL, c.muted, WRAP); }
    else { p.text(b.pad(9), &value, 14, NORMAL, c.ink, WRAP); }
}

fn primary(p: &mut Canvas, s: &mut State, c: Colors, b: R, action: &'static str, label: &str) {
    let hot = !s.avatars.busy && s.avatars.local && ui::link(s, b, AvatarCommand(action, String::new()));
    p.round(b, 6, if !s.avatars.local || s.avatars.busy { c.muted } else if hot { c.accent } else { c.primary });
    p.text(b, label, 14, MEDIUM, c.primary_fg, CENTER);
}

pub fn studio(p: &mut Canvas, s: &mut State, c: Colors, w: i32, h: i32, lift: i32) {
    let width = (w * 94 / 100).min(610);
    let inner = width - 46;
    let cols = if width >= 540 { 5 } else { ((inner + 10) / 86).max(1) };
    let curated = s.avatars.frames.iter().filter(|a| a.group == "curated").count() as i32;
    let library = s.avatars.presets.len() as i32;
    let slot_h = 118;
    let save = if s.avatars.draft.is_some() { 52 } else { 0 };
    let show_status = s.avatars.busy || !s.avatars.error.is_empty() || !s.avatars.local || save > 0;
    let status_h = if show_status { 34 } else { 0 };
    let stacked = w < 540;
    let right_width = if stacked { inner - 32 } else { inner - 176 };
    let cost = tr("v3.ui.3689a2a1");
    let cost_h = if p.width_of(cost, 12, NORMAL) > right_width {
        p.prose(r(0, 0, right_width, 20), cost, 12, NORMAL, None)
    } else { 17 };
    let compose_h = 159 + cost_h + if stacked { 144 } else { 0 };
    let grid_h = (curated + cols - 1) / cols * (slot_h + 10);
    let body_h = 105 + compose_h + 43 + save + status_h + grid_h + 40 + (library * 56).max(16);
    let height = (h * 88 / 100).min(body_h + 46);
    let card = r((w - width) / 2, (h - height) / 2 + lift, width, height);
    let clip = card.pad(16);
    p.shadow_modal(card, 20, c.dark);
    p.panel(card, 20, c.line, c.surface);
    ui::link(s, card, Noop);
    let first = s.hits.len();
    s.modal_scroll = s.modal_scroll.clamp(0, (body_h + 14 - clip.h).max(0));
    let top = card.y + 23 - s.modal_scroll;
    let x = card.x + 23;
    let role = s.avatars.role.clone();
    p.with_clip(clip, |p| {
        p.icon("wand", r(x, top + 10, 19, 19), c.ink);
        p.text(r(x + 25, top, inner - 70, 39), tr("v3.ui.fbfbe3bc"), 18, SEMIBOLD, c.ink, LEFT);
        let close = r(x + inner - 41, top, 41, 39);
        let hot = ui::link(s, close, CloseModal);
        p.round(close, 10, if hot { c.hover } else if c.dark { c.tint } else { 0xe7e8eb });
        p.icon("x", close.center(17), c.accent);
        let half = (inner - 10) / 2;
        let secondary = if c.dark { c.surface } else { 0xedeef0 };
        for (kind, label) in [(false, match role.as_str() { "user" => "User", "babe" => "Babe", _ => "AI" }),
                              (true, if s.avatars.is_frame { tr("v3.ui.9756ba06") } else { tr("ui.settings.labels.avatar") })] {
            let b = r(if kind { x + half + 10 } else { x }, top + 53, half, 38);
            let hot = ui::link(s, b, AvatarSelect(kind));
            p.panel(b, 10, if hot { c.accent } else { c.line }, secondary);
            p.text(r(b.x + 10, b.y, b.w - 36, b.h), label, 14, NORMAL, c.ink, LEFT);
            p.icon("chevron-down", r(b.right() - 24, b.y + 12, 14, 14), c.sub);
        }
        let compose = r(x, top + 105, inner, compose_h);
        p.round(compose, 14, if c.dark { c.raised } else { 0xe3e4e6 });
        let portrait = if stacked { r(x + (inner - 110) / 2, compose.y + 28, 110, 110) }
            else { r(x + 28, compose.y + (compose.h - 110) / 2, 110, 110) };
        profile(p, c, portrait, &role,
            s.avatars.profiles.get(&role), s.avatars.draft.as_ref().map(|a| (a, s.avatars.is_frame)));
        let right = r(compose.right() - right_width - 16, compose.y + if stacked { 160 } else { 16 }, right_width, 74);
        edit(p, s, c, right, InlineTarget::AvatarPrompt, s.avatars.prompt.clone(), tr("v3.ui.d8819429"));
        let generate = tr("v3.ui.b8a3f851");
        let gw = (p.width_of(generate, 14, MEDIUM) + 36).min(right.w);
        primary(p, s, c, r(right.x, right.bottom() + 10, gw, 35), "generate", generate);
        p.text(r(right.x, right.bottom() + 53, right.w, cost_h + 2), cost, 12, NORMAL, c.sub, WRAP);
        let mut y = compose.bottom() + 14;
        if s.avatars.draft.is_some() {
            let label = tr("v3.ui.ce135198");
            let bw = (p.width_of(label, 14, MEDIUM) + 38).min(inner / 2);
            edit(p, s, c, r(x, y, inner - bw - 10, 38), InlineTarget::AvatarName, s.avatars.name.clone(), tr("v3.ui.a32b088c"));
            primary(p, s, c, r(x + inner - bw, y, bw, 38), "save", label);
            y += save;
        }
        let status = if !s.avatars.error.is_empty() { &s.avatars.error }
            else if !s.avatars.local { tr("v3.ui.dbacf6c4") }
            else if s.avatars.busy { tr("v3.ui.1cac8ac7") }
            else if s.avatars.draft.is_some() { tr("v3.ui.95cc215d") }
            else { "" };
        if show_status {
            p.text(r(x, y, inner, status_h), status, 12, NORMAL, if s.avatars.error.is_empty() { c.accent } else { c.danger }, WRAP);
            y += status_h;
        }
        p.text(r(x, y, inner, 20), tr("v3.ui.910dc059"), 14, SEMIBOLD, c.ink, LEFT);
        y += 29;
        let assets = std::mem::take(&mut s.avatars.frames);
        for (index, a) in assets.iter().filter(|a| a.group == "curated").enumerate() {
            let i = index as i32;
            let left = i % cols * (inner + 10) / cols;
            let right = (i % cols + 1) * (inner + 10) / cols;
            let cell = r(x + left, y + (i / cols) * (slot_h + 10), right - left - 10, slot_h);
            if cell.bottom() < clip.y || cell.y > clip.bottom() { continue; }
            let hot = ui::link(s, cell, AvatarCommand("frame", a.id.clone()));
            let active = s.avatars.profiles.get(&role).is_some_and(|profile| profile.frame.id == a.id);
            p.panel(cell, 10, if hot || active { c.accent } else { c.line }, if active { c.tint } else { secondary });
            let image = r(cell.x, cell.y + 11, cell.w, 74).center(74.min(cell.w - 4));
            bitmap(p, image, a, false);
            p.text(r(cell.x + 4, cell.y + 88, cell.w - 8, 21), tr(&a.name), 13, NORMAL, if active { c.accent } else { c.ink }, CENTER);
        }
        s.avatars.frames = assets;
        y += grid_h + 8;
        p.text(r(x, y, inner, 20), tr("v3.ui.7c663572"), 14, SEMIBOLD, c.ink, LEFT);
        y += 32;
        let presets = std::mem::take(&mut s.avatars.presets);
        if presets.is_empty() { p.text(r(x, y, inner, 16), tr("v3.ui.5fd41ae5"), 12, NORMAL, c.sub, LEFT); }
        for preset in &presets {
            if y + 40 >= clip.y && y < clip.bottom() {
                let edit_target = InlineTarget::AvatarRename(preset.id.clone());
                let editing = s.inline_target.as_ref() == Some(&edit_target);
                let kind = if preset.kind == "frame" { tr("v3.ui.9756ba06") } else { tr("ui.settings.labels.avatar") };
                let kw = (p.width_of(kind, 12, NORMAL) + 16).min(inner / 4);
                p.text(r(x, y, kw, 38), kind, 12, NORMAL, c.sub, LEFT);
                edit(p, s, c, r(x + kw, y, inner - kw - 122, 38), edit_target, preset.name.clone(), tr("v3.ui.a32b088c"));
                let bx = x + inner - 114;
                ui::icon_btn(p, s, c, r(bx, y + 2, 34, 34), AvatarCommand("apply", preset.id.clone()), "circle-check", 18);
                let rename = if editing { AvatarCommand("rename", preset.id.clone()) }
                    else { InlineFocus(InlineTarget::AvatarRename(preset.id.clone()), preset.name.clone()) };
                ui::icon_btn(p, s, c, r(bx + 40, y + 2, 34, 34), rename, if editing { "device-floppy" } else { "edit" }, 17);
                ui::icon_btn(p, s, c, r(bx + 80, y + 2, 34, 34), AvatarCommand("delete", preset.id.clone()), "trash", 17);
            }
            y += 56;
        }
        s.avatars.presets = presets;
    });
    if s.inline_rect.y < clip.y || s.inline_rect.bottom() > clip.bottom() { s.inline_rect = R::default(); }
    ui::clip_hits(s, first, clip);
    ui::panels::list_scrollbar(p, c, clip, body_h + 14, s.modal_scroll);
}
