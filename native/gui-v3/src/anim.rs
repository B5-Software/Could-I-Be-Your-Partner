// SPDX-License-Identifier: GPL-3.0-or-later
//! Demand-driven 60 FPS easing engine for pure-Rust GUI V3.
//! Runs only while values are in flight (0% idle CPU).
use crate::state::{Action, Modal, Popover};
use crate::ui_types::DockPanel;
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hash, Hasher};
use std::mem::Discriminant;
use std::time::Instant;

#[derive(Default)]
struct IdentityHasher(u64);

impl Hasher for IdentityHasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut h = 0xcbf2_9ce4_8422_2325u64 ^ self.0;
        for &b in bytes {
            h ^= b as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
        self.0 = h;
    }
    #[inline]
    fn write_u64(&mut self, i: u64) {
        self.0 = i;
    }
}

type TweenMap = HashMap<u64, Tween, BuildHasherDefault<IdentityHasher>>;

struct FadeState {
    last_id: u64,
    alpha: f32,
    dur_ms: f32,
}

type FadeMap = HashMap<u64, FadeState, BuildHasherDefault<IdentityHasher>>;

struct FnvHasher(u64);

impl FnvHasher {
    const OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    #[inline]
    fn new() -> Self {
        Self(Self::OFFSET)
    }
    #[inline]
    fn mix_byte(&mut self, b: u8) {
        self.0 ^= b as u64;
        self.0 = self.0.wrapping_mul(Self::PRIME);
    }
}

impl Hasher for FnvHasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.mix_byte(b);
        }
    }
}

#[inline]
pub const fn anim_key(tag: &str) -> u64 {
    let bytes = tag.as_bytes();
    let mut h = FnvHasher::OFFSET;
    let mut i = 0;
    while i < bytes.len() {
        h ^= bytes[i] as u64;
        h = h.wrapping_mul(FnvHasher::PRIME);
        i += 1;
    }
    h
}

#[inline]
pub fn anim_key_i(tag: &str, a: i64, b: i64) -> u64 {
    let mut h = FnvHasher::new();
    h.write(tag.as_bytes());
    h.mix_byte(0xff);
    h.write(&a.to_le_bytes());
    h.write(&b.to_le_bytes());
    h.finish()
}

#[inline]
pub fn anim_key_str(tag: &str, s: &str) -> u64 {
    let mut h = FnvHasher::new();
    h.write(tag.as_bytes());
    h.mix_byte(0xff);
    h.write(s.as_bytes());
    h.finish()
}

#[inline]
pub fn anim_key_str_i(tag: &str, s: &str, n: i64) -> u64 {
    let mut h = FnvHasher::new();
    h.write(tag.as_bytes());
    h.mix_byte(0xff);
    h.write(s.as_bytes());
    h.mix_byte(0xfe);
    h.write(&n.to_le_bytes());
    h.finish()
}

#[inline]
pub fn anim_key_btn(disc: Discriminant<Action>, extra: &str, x: i32, y: i32) -> u64 {
    let mut h = FnvHasher::new();
    disc.hash(&mut h);
    h.mix_byte(0xff);
    h.write(extra.as_bytes());
    h.mix_byte(0xfe);
    h.write(&(x / 16).to_le_bytes());
    h.write(&(y / 16).to_le_bytes());
    h.finish()
}

struct Tween {
    cur: f32,
    target: f32,
    dur_ms: f32,
    last_frame: u64,
    px: bool,
    remove_at_zero: bool,
}

pub struct AnimTargets {
    pub sidebar_w: f32,
    pub inspector_w: f32,
    pub todo_t: f32,
    pub code_ai_w: f32,
    pub dock_w: f32,
    pub modal_open: bool,
    pub popover_open: bool,
    pub effort_pos: f32,
    pub dragging_effort: bool,
    pub has_busy_pulse: bool,
}

pub struct Anim {
    last: Instant,
    pub sidebar_w: f32,
    pub inspector_w: f32,
    pub todo_t: f32,
    pub code_ai_w: f32,
    pub dock_w: f32,
    pub closing_dock: Option<DockPanel>,
    pub modal_t: f32,
    pub closing_modal: Option<Modal>,
    pub popover_t: f32,
    pub closing_popover: Option<Popover>,
    pub effort_pos: f32,
    pub page_fade: f32,
    pub pulse_phase: f32,
    tweens: TweenMap,
    hover_tweens: TweenMap,
    fades: FadeMap,
    dirty: bool,
    snap_frame: bool,
    frame_seq: u64,
    scroll_rem: f32,
    scroll_frac: f32,
    scroll_tau_ms: f32,
    pub scroll_half_carry: i32,
    pub scroll_step: i32,
    pub scroll_origin: (i32, i32),
    pub term_cursor_on: bool,
    pub term_blink_at: Instant,
}

impl Default for Anim {
    fn default() -> Self {
        Self::new()
    }
}

fn smooth(cur: f32, target: f32, dt_ms: f32, duration_ms: f32) -> (f32, bool) {
    let diff = target - cur;
    if diff.abs() < 0.001 {
        return (target, false);
    }
    let tau = (duration_ms / 4.2).max(1.0);
    let k = 1.0 - (-dt_ms / tau).exp();
    let next = cur + diff * k;
    if (target - next).abs() < 0.001 {
        (target, false)
    } else {
        (next, true)
    }
}

fn smooth_px(cur: f32, target: f32, dt_ms: f32, duration_ms: f32) -> (f32, bool) {
    let diff = target - cur;
    if diff.abs() < 0.25 {
        return (target, false);
    }
    let tau = (duration_ms / 4.2).max(1.0);
    let k = 1.0 - (-dt_ms / tau).exp();
    let next = cur + diff * k;
    if (target - next).abs() < 0.25 {
        (target, false)
    } else {
        (next, true)
    }
}

impl Anim {
    pub fn new() -> Self {
        let now = Instant::now();
        Self {
            last: now,
            sidebar_w: 264.0,
            inspector_w: 0.0,
            todo_t: 0.0,
            code_ai_w: 396.0,
            dock_w: 0.0,
            closing_dock: None,
            modal_t: 0.0,
            closing_modal: None,
            popover_t: 0.0,
            closing_popover: None,
            effort_pos: 0.0,
            page_fade: 1.0,
            pulse_phase: 0.0,
            tweens: TweenMap::default(),
            hover_tweens: TweenMap::default(),
            fades: FadeMap::default(),
            dirty: false,
            snap_frame: false,
            frame_seq: 0,
            scroll_rem: 0.0,
            scroll_frac: 0.0,
            scroll_tau_ms: 55.0,
            scroll_half_carry: 0,
            scroll_step: 0,
            scroll_origin: (0, 0),
            term_cursor_on: true,
            term_blink_at: now,
        }
    }

    pub fn restart_clock(&mut self) {
        self.last = Instant::now();
    }

    pub fn clear_scroll(&mut self) {
        self.scroll_rem = 0.0;
        self.scroll_frac = 0.0;
        self.scroll_step = 0;
        self.scroll_half_carry = 0;
    }

    pub fn queue_scroll(&mut self, delta: i32, origin: (i32, i32), precision: bool) {
        if (self.scroll_origin.0 - origin.0).abs() > 24
            || (self.scroll_origin.1 - origin.1).abs() > 24
            || (self.scroll_rem != 0.0 && (self.scroll_rem > 0.0) != (delta > 0))
        {
            self.clear_scroll();
        }
        self.scroll_origin = origin;
        self.scroll_tau_ms = if precision { 18.0 } else { 55.0 };
        self.scroll_rem = (self.scroll_rem + delta as f32).clamp(-1800.0, 1800.0);
    }

    pub fn trigger_page_fade(&mut self) {
        self.clear_scroll();
        self.page_fade = 0.0;
        self.last = Instant::now();
    }

    pub fn begin_frame(&mut self, snap: bool) {
        self.snap_frame = snap;
        self.frame_seq = self.frame_seq.wrapping_add(1);
    }

    pub fn take_dirty(&mut self) -> bool {
        std::mem::take(&mut self.dirty)
    }

    pub fn pulse(&self) -> f32 {
        if self.snap_frame {
            1.0
        } else {
            0.5 + 0.5 * (self.pulse_phase * std::f32::consts::TAU).sin()
        }
    }

    fn tween_impl(&mut self, key: u64, target: f32, dur_ms: f32, px: bool) -> f32 {
        let eps = if px { 0.25 } else { 0.001 };
        if self.snap_frame {
            if let Some(tw) = self.tweens.get_mut(&key) {
                tw.cur = target;
                tw.target = target;
                tw.last_frame = self.frame_seq;
                tw.px = px;
            }
            return target;
        }
        if let Some(tw) = self.tweens.get_mut(&key) {
            tw.last_frame = self.frame_seq;
            tw.dur_ms = dur_ms;
            tw.px = px;
            if (tw.target - target).abs() > eps * 0.5 {
                tw.target = target;
                self.dirty = true;
            } else if (tw.target - tw.cur).abs() >= eps {
                self.dirty = true;
            }
            tw.cur
        } else {
            // Initialize settled on first observation so cold startup causes 0 idle CPU.
            self.tweens.insert(
                key,
                Tween {
                    cur: target,
                    target,
                    dur_ms,
                    last_frame: self.frame_seq,
                    px,
                    remove_at_zero: false,
                },
            );
            target
        }
    }

    pub fn tween(&mut self, key: u64, target: f32, dur_ms: f32) -> f32 {
        self.tween_impl(key, target, dur_ms, false)
    }

    pub fn tween_px(&mut self, key: u64, target: f32, dur_ms: f32) -> f32 {
        self.tween_impl(key, target, dur_ms, true)
    }

    fn tween_sparse(&mut self, key: u64, on: bool, dur_ms: f32, settle_on_cold: bool) -> f32 {
        if self.snap_frame {
            return if on { 1.0 } else { 0.0 };
        }
        if !on {
            if let Some(tw) = self.tweens.get_mut(&key) {
                tw.target = 0.0;
                tw.last_frame = self.frame_seq;
                tw.dur_ms = dur_ms;
                tw.remove_at_zero = true;
                if tw.cur >= 0.001 {
                    self.dirty = true;
                }
                tw.cur
            } else {
                0.0
            }
        } else if let Some(tw) = self.tweens.get_mut(&key) {
            tw.target = 1.0;
            tw.last_frame = self.frame_seq;
            tw.dur_ms = dur_ms;
            tw.remove_at_zero = true;
            if tw.cur <= 0.999 {
                self.dirty = true;
            }
            tw.cur
        } else {
            let init = if settle_on_cold && self.frame_seq <= 1 {
                1.0
            } else {
                self.dirty = true;
                0.0
            };
            self.tweens.insert(
                key,
                Tween {
                    cur: init,
                    target: 1.0,
                    dur_ms,
                    last_frame: self.frame_seq,
                    px: false,
                    remove_at_zero: true,
                },
            );
            init
        }
    }

    #[inline]
    pub fn has_hover_tweens(&self) -> bool {
        !self.hover_tweens.is_empty()
    }

    pub fn fade_on_change(&mut self, key: u64, active_id: u64, dur_ms: f32) -> f32 {
        if self.snap_frame {
            self.fades.insert(
                key,
                FadeState {
                    last_id: active_id,
                    alpha: 1.0,
                    dur_ms,
                },
            );
            return 1.0;
        }
        if let Some(f) = self.fades.get_mut(&key) {
            if f.last_id != active_id {
                f.last_id = active_id;
                f.alpha = 0.0;
                f.dur_ms = dur_ms;
                self.dirty = true;
                return 0.0;
            }
            if f.alpha < 0.999 {
                self.dirty = true;
            }
            f.alpha
        } else {
            // Cold first sight starts settled to keep idle CPU at 0 ms.
            self.fades.insert(
                key,
                FadeState {
                    last_id: active_id,
                    alpha: 1.0,
                    dur_ms,
                },
            );
            1.0
        }
    }

    pub fn tween_hover(&mut self, key: u64, hot: bool, dur_ms: f32) -> f32 {
        if self.snap_frame {
            return if hot { 1.0 } else { 0.0 };
        }
        if !hot {
            if self.hover_tweens.is_empty() {
                return 0.0;
            }
            if let Some(tw) = self.hover_tweens.get_mut(&key) {
                tw.target = 0.0;
                tw.last_frame = self.frame_seq;
                tw.dur_ms = dur_ms;
                tw.remove_at_zero = true;
                if tw.cur >= 0.001 {
                    self.dirty = true;
                }
                tw.cur
            } else {
                0.0
            }
        } else if let Some(tw) = self.hover_tweens.get_mut(&key) {
            tw.target = 1.0;
            tw.last_frame = self.frame_seq;
            tw.dur_ms = dur_ms;
            tw.remove_at_zero = true;
            if tw.cur <= 0.999 {
                self.dirty = true;
            }
            tw.cur
        } else {
            self.dirty = true;
            self.hover_tweens.insert(
                key,
                Tween {
                    cur: 0.0,
                    target: 1.0,
                    dur_ms,
                    last_frame: self.frame_seq,
                    px: false,
                    remove_at_zero: true,
                },
            );
            0.0
        }
    }

    pub fn tween_active(&mut self, key: u64, active: bool, dur_ms: f32) -> f32 {
        if self.snap_frame {
            if active {
                self.tweens.insert(
                    key,
                    Tween {
                        cur: 1.0,
                        target: 1.0,
                        dur_ms,
                        last_frame: self.frame_seq,
                        px: false,
                        remove_at_zero: true,
                    },
                );
                return 1.0;
            } else {
                self.tweens.remove(&key);
                return 0.0;
            }
        }
        self.tween_sparse(key, active, dur_ms, true)
    }

    /// Reads the current value of an existing tween without altering its target.
    pub fn peek_tween(&self, key: u64, default: f32) -> f32 {
        self.tweens.get(&key).map(|tw| tw.cur).unwrap_or(default)
    }

    /// Ephemeral reveal tween for hover tooltips/popovers drawn only while visible.
    pub fn tween_enter(&mut self, key: u64, target: f32, dur_ms: f32) -> f32 {
        if self.snap_frame {
            return target;
        }
        if let Some(tw) = self.tweens.get_mut(&key) {
            let gap = self.frame_seq.wrapping_sub(tw.last_frame);
            tw.last_frame = self.frame_seq;
            tw.dur_ms = dur_ms;
            tw.target = target;
            tw.px = false;
            if gap > 2 {
                tw.cur = 0.0;
                self.dirty = true;
                return 0.0;
            }
            if (tw.target - tw.cur).abs() >= 0.001 {
                self.dirty = true;
            }
            tw.cur
        } else {
            self.tweens.insert(
                key,
                Tween {
                    cur: 0.0,
                    target,
                    dur_ms,
                    last_frame: self.frame_seq,
                    px: false,
                    remove_at_zero: false,
                },
            );
            self.dirty = true;
            0.0
        }
    }

    pub fn begin_close_modal(&mut self, m: Modal) {
        if m != Modal::None {
            self.closing_modal = Some(m);
            self.last = Instant::now();
        }
    }

    pub fn begin_close_popover(&mut self, p: Popover) {
        if p != Popover::None {
            self.closing_popover = Some(p);
            self.last = Instant::now();
        }
    }

    pub fn begin_close_dock(&mut self, d: DockPanel) {
        if d != DockPanel::None {
            self.closing_dock = Some(d);
            self.last = Instant::now();
        }
    }

    pub fn snap(&mut self, targets: AnimTargets) {
        self.sidebar_w = targets.sidebar_w;
        self.inspector_w = targets.inspector_w;
        self.todo_t = targets.todo_t;
        self.code_ai_w = targets.code_ai_w;
        self.dock_w = targets.dock_w;
        if targets.dock_w <= 0.0 {
            self.closing_dock = None;
        }
        self.modal_t = if targets.modal_open { 1.0 } else { 0.0 };
        if !targets.modal_open {
            self.closing_modal = None;
        }
        self.popover_t = if targets.popover_open { 1.0 } else { 0.0 };
        if !targets.popover_open {
            self.closing_popover = None;
        }
        self.effort_pos = targets.effort_pos;
        self.page_fade = 1.0;
        for tw in self.tweens.values_mut() {
            tw.cur = tw.target;
        }
        self.tweens.retain(|_, tw| !(tw.remove_at_zero && tw.target == 0.0));
        for tw in self.hover_tweens.values_mut() {
            tw.cur = tw.target;
        }
        self.hover_tweens.retain(|_, tw| tw.target > 0.0);
        for f in self.fades.values_mut() {
            f.alpha = 1.0;
        }
        self.dirty = false;
        self.clear_scroll();
        self.last = Instant::now();
    }

    pub fn tick(&mut self, targets: AnimTargets, enabled: bool) -> bool {
        let now = Instant::now();
        let dt_ms = (now.saturating_duration_since(self.last).as_secs_f32() * 1000.0).clamp(1.0, 50.0);
        self.last = now;
        if !enabled {
            self.snap(targets);
            return false;
        }
        let mut moving = false;
        let (sw, m) = smooth_px(self.sidebar_w, targets.sidebar_w, dt_ms, 180.0);
        self.sidebar_w = sw;
        moving |= m;

        let (iw, m) = smooth_px(self.inspector_w, targets.inspector_w, dt_ms, 180.0);
        self.inspector_w = iw;
        moving |= m;

        let (tt, m) = smooth(self.todo_t, targets.todo_t, dt_ms, 180.0);
        self.todo_t = tt;
        moving |= m;

        let (cw, m) = smooth_px(self.code_ai_w, targets.code_ai_w, dt_ms, 180.0);
        self.code_ai_w = cw;
        moving |= m;

        let (dw, m) = smooth_px(self.dock_w, targets.dock_w, dt_ms, 180.0);
        self.dock_w = dw;
        if targets.dock_w <= 0.0 && !m {
            self.closing_dock = None;
        }
        moving |= m;

        let modal_target = if targets.modal_open { 1.0 } else { 0.0 };
        let modal_dur = if targets.modal_open { 180.0 } else { 150.0 };
        let (mt, m) = smooth(self.modal_t, modal_target, dt_ms, modal_dur);
        self.modal_t = mt;
        if !targets.modal_open && !m {
            self.closing_modal = None;
        }
        moving |= m;

        let pop_target = if targets.popover_open { 1.0 } else { 0.0 };
        let pop_dur = if targets.popover_open { 150.0 } else { 120.0 };
        let (pt, m) = smooth(self.popover_t, pop_target, dt_ms, pop_dur);
        self.popover_t = pt;
        if !targets.popover_open && !m {
            self.closing_popover = None;
        }
        moving |= m;

        if targets.dragging_effort {
            self.effort_pos = targets.effort_pos;
        } else {
            let (ep, m) = smooth(self.effort_pos, targets.effort_pos, dt_ms, 160.0);
            self.effort_pos = ep;
            moving |= m;
        }

        let (pf, m) = smooth(self.page_fade, 1.0, dt_ms, 160.0);
        self.page_fade = pf;
        moving |= m;

        let mut evict_zero = false;
        for tw in self.tweens.values_mut() {
            let (next, m) = if tw.px {
                smooth_px(tw.cur, tw.target, dt_ms, tw.dur_ms)
            } else {
                smooth(tw.cur, tw.target, dt_ms, tw.dur_ms)
            };
            tw.cur = next;
            if tw.remove_at_zero && tw.target == 0.0 && tw.cur == 0.0 {
                evict_zero = true;
            }
            moving |= m;
        }
        if evict_zero {
            self.tweens.retain(|_, tw| !(tw.remove_at_zero && tw.target == 0.0 && tw.cur == 0.0));
        }
        if !self.hover_tweens.is_empty() {
            let mut evict_hover = false;
            for tw in self.hover_tweens.values_mut() {
                let (next, m) = smooth(tw.cur, tw.target, dt_ms, tw.dur_ms);
                tw.cur = next;
                if tw.remove_at_zero && tw.target == 0.0 && tw.cur == 0.0 {
                    evict_hover = true;
                }
                moving |= m;
            }
            if evict_hover {
                self.hover_tweens.retain(|_, tw| !(tw.remove_at_zero && tw.target == 0.0 && tw.cur == 0.0));
            }
        }
        for f in self.fades.values_mut() {
            if f.alpha < 1.0 {
                let (next, m) = smooth(f.alpha, 1.0, dt_ms, f.dur_ms);
                f.alpha = next;
                moving |= m;
            }
        }
        if self.tweens.len() > 192 {
            let seq = self.frame_seq;
            self.tweens.retain(|_, tw| {
                let eps = if tw.px { 0.25 } else { 0.001 };
                (tw.target - tw.cur).abs() >= eps || seq.wrapping_sub(tw.last_frame) <= 120
            });
        }

        if targets.has_busy_pulse {
            self.pulse_phase = (self.pulse_phase + dt_ms / 1200.0) % 1.0;
            moving = true;
        }

        // Sub-pixel exponential smooth scroll (zero quantization stall at 144/165Hz).
        if self.scroll_rem.abs() > 0.01 {
            let k = 1.0 - (-dt_ms / self.scroll_tau_ms.max(10.0)).exp();
            let take = if self.scroll_rem.abs() < 0.75 {
                self.scroll_rem
            } else {
                self.scroll_rem * k
            };
            self.scroll_rem -= take;
            self.scroll_frac += take;
            let mut whole = self.scroll_frac.trunc() as i32;
            self.scroll_frac -= whole as f32;
            if self.scroll_rem.abs() < 0.25 && whole == 0 {
                whole = self.scroll_frac.round() as i32;
                self.scroll_rem = 0.0;
                self.scroll_frac = 0.0;
            }
            self.scroll_step = whole;
            moving |= self.scroll_rem.abs() > 0.01;
        } else {
            self.scroll_step = 0;
        }

        moving
    }

    pub fn tick_cursor(&mut self) -> bool {
        let now = Instant::now();
        if now.saturating_duration_since(self.term_blink_at).as_millis() >= 530 {
            self.term_cursor_on = !self.term_cursor_on;
            self.term_blink_at = now;
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anim_converges_and_stops() {
        let mut a = Anim::new();
        a.modal_t = 0.0;
        let targets = AnimTargets {
            sidebar_w: 264.0,
            inspector_w: 308.0,
            todo_t: 1.0,
            code_ai_w: 396.0,
            dock_w: 0.0,
            modal_open: true,
            popover_open: true,
            effort_pos: 0.75,
            dragging_effort: false,
            has_busy_pulse: false,
        };
        let mut settled = false;
        for _ in 0..80 {
            a.last = Instant::now() - std::time::Duration::from_millis(16);
            if !a.tick(
                AnimTargets {
                    sidebar_w: targets.sidebar_w,
                    inspector_w: targets.inspector_w,
                    todo_t: targets.todo_t,
                    code_ai_w: targets.code_ai_w,
                    dock_w: targets.dock_w,
                    modal_open: targets.modal_open,
                    popover_open: targets.popover_open,
                    effort_pos: targets.effort_pos,
                    dragging_effort: targets.dragging_effort,
                    has_busy_pulse: targets.has_busy_pulse,
                },
                true,
            ) {
                settled = true;
                break;
            }
        }
        assert!(settled);
        assert_eq!(a.modal_t, 1.0);
        assert_eq!(a.todo_t, 1.0);
        assert_eq!(a.effort_pos, 0.75);
        assert_eq!(a.inspector_w, 308.0);
    }

    #[test]
    fn anim_keyed_tweens_init_settled_and_converge_smoothly() {
        let mut a = Anim::new();
        let k = anim_key("toggle_test");
        a.begin_frame(false);
        assert_eq!(a.tween(k, 1.0, 160.0), 1.0);
        assert!(!a.take_dirty(), "first observation must start settled");

        a.begin_frame(false);
        assert_eq!(a.tween(k, 0.0, 160.0), 1.0);
        assert!(a.take_dirty(), "target flip must mark anim dirty");

        let targets = AnimTargets {
            sidebar_w: 264.0,
            inspector_w: 0.0,
            todo_t: 0.0,
            code_ai_w: 396.0,
            dock_w: 0.0,
            modal_open: false,
            popover_open: false,
            effort_pos: 0.0,
            dragging_effort: false,
            has_busy_pulse: false,
        };
        let mut seen_mid = false;
        let mut settled = false;
        for _ in 0..80 {
            a.last = Instant::now() - std::time::Duration::from_millis(7);
            let moving = a.tick(
                AnimTargets {
                    sidebar_w: targets.sidebar_w,
                    inspector_w: targets.inspector_w,
                    todo_t: targets.todo_t,
                    code_ai_w: targets.code_ai_w,
                    dock_w: targets.dock_w,
                    modal_open: targets.modal_open,
                    popover_open: targets.popover_open,
                    effort_pos: targets.effort_pos,
                    dragging_effort: targets.dragging_effort,
                    has_busy_pulse: targets.has_busy_pulse,
                },
                true,
            );
            a.begin_frame(false);
            let v = a.tween(k, 0.0, 160.0);
            if v > 0.05 && v < 0.95 {
                seen_mid = true;
            }
            assert!((0.0..=1.0).contains(&v), "tween overshot: {v}");
            if !moving {
                settled = true;
                break;
            }
        }
        assert!(seen_mid, "expected smooth intermediate tween frames at 144Hz");
        assert!(settled, "tween must settle cleanly");
        assert_eq!(a.peek_tween(k, -1.0), 0.0);

        // Ephemeral reveal tween starts at 0 and resets after gap > 2 frames.
        let ek = anim_key("ephemeral_tip");
        a.begin_frame(false);
        assert_eq!(a.tween_enter(ek, 1.0, 130.0), 0.0);
        assert!(a.take_dirty());
        a.last = Instant::now() - std::time::Duration::from_millis(40);
        let _ = a.tick(
            AnimTargets {
                sidebar_w: 264.0,
                inspector_w: 0.0,
                todo_t: 0.0,
                code_ai_w: 396.0,
                dock_w: 0.0,
                modal_open: false,
                popover_open: false,
                effort_pos: 0.0,
                dragging_effort: false,
                has_busy_pulse: false,
            },
            true,
        );
        a.begin_frame(false);
        assert!(a.tween_enter(ek, 1.0, 130.0) > 0.1);
        for _ in 0..4 {
            a.begin_frame(false);
        }
        assert_eq!(a.tween_enter(ek, 1.0, 130.0), 0.0);

        // Snap frame resolves immediately without setting dirty.
        a.begin_frame(true);
        let _ = a.take_dirty();
        assert_eq!(a.tween(k, 1.0, 160.0), 1.0);
        assert!(!a.take_dirty());

        // Sparse hover tween must not insert when unhovered and must auto-evict at 0.
        let mut h = Anim::new();
        let hk = anim_key("hover_sparse");
        h.begin_frame(false);
        assert_eq!(h.tween_hover(hk, false, 120.0), 0.0);
        assert!(h.hover_tweens.is_empty(), "unhovered tween_hover must not allocate");
        assert!(!h.take_dirty());

        h.begin_frame(false);
        assert_eq!(h.tween_hover(hk, true, 120.0), 0.0);
        assert_eq!(h.hover_tweens.len(), 1);
        assert!(h.take_dirty());
        h.last = Instant::now() - std::time::Duration::from_millis(40);
        let _ = h.tick(
            AnimTargets {
                sidebar_w: 264.0,
                inspector_w: 0.0,
                todo_t: 0.0,
                code_ai_w: 396.0,
                dock_w: 0.0,
                modal_open: false,
                popover_open: false,
                effort_pos: 0.0,
                dragging_effort: false,
                has_busy_pulse: false,
            },
            true,
        );
        h.begin_frame(false);
        assert!(h.tween_hover(hk, false, 120.0) > 0.1);
        for _ in 0..80 {
            h.last = Instant::now() - std::time::Duration::from_millis(7);
            if !h.tick(
                AnimTargets {
                    sidebar_w: 264.0,
                    inspector_w: 0.0,
                    todo_t: 0.0,
                    code_ai_w: 396.0,
                    dock_w: 0.0,
                    modal_open: false,
                    popover_open: false,
                    effort_pos: 0.0,
                    dragging_effort: false,
                    has_busy_pulse: false,
                },
                true,
            ) {
                break;
            }
        }
        assert!(h.hover_tweens.is_empty(), "settled hover tween must auto-evict");
    }

    #[test]
    fn fade_on_change_starts_settled_and_fades_on_id_change() {
        let mut a = Anim::new();
        let fk = anim_key("settings_cat_fade");
        a.begin_frame(false);
        assert_eq!(a.fade_on_change(fk, 1, 240.0), 1.0);
        assert!(!a.take_dirty(), "first sight must start settled");

        a.begin_frame(false);
        assert_eq!(a.fade_on_change(fk, 2, 240.0), 0.0);
        assert!(a.take_dirty(), "id change must trigger fade");

        let mut seen_mid = false;
        let mut settled = false;
        for _ in 0..100 {
            a.last = Instant::now() - std::time::Duration::from_millis(7);
            let moving = a.tick(
                AnimTargets {
                    sidebar_w: 264.0,
                    inspector_w: 0.0,
                    todo_t: 0.0,
                    code_ai_w: 396.0,
                    dock_w: 0.0,
                    modal_open: false,
                    popover_open: false,
                    effort_pos: 0.0,
                    dragging_effort: false,
                    has_busy_pulse: false,
                },
                true,
            );
            a.begin_frame(false);
            let v = a.fade_on_change(fk, 2, 240.0);
            if v > 0.05 && v < 0.95 {
                seen_mid = true;
            }
            if !moving {
                settled = true;
                break;
            }
        }
        assert!(seen_mid, "expected smooth intermediate fade frames");
        assert!(settled, "fade must settle cleanly");
        assert_eq!(a.fade_on_change(fk, 2, 240.0), 1.0);

        a.begin_frame(true);
        let _ = a.take_dirty();
        assert_eq!(a.fade_on_change(fk, 3, 240.0), 1.0);
        assert!(!a.take_dirty());
    }

    #[test]
    fn smooth_scroll_delivers_full_delta_without_quantization_stall_at_144hz() {
        for (dt_ms, delta, precision) in [(7u64, 120i32, false), (16u64, 120i32, false), (7u64, 24i32, true), (7u64, -120i32, false)] {
            let mut a = Anim::new();
            a.queue_scroll(delta, (500, 400), precision);
            let mut delivered = 0i32;
            let mut steps = 0usize;
            let targets = AnimTargets {
                sidebar_w: 264.0,
                inspector_w: 0.0,
                todo_t: 0.0,
                code_ai_w: 396.0,
                dock_w: 0.0,
                modal_open: false,
                popover_open: false,
                effort_pos: 0.0,
                dragging_effort: false,
                has_busy_pulse: false,
            };
            for _ in 0..160 {
                a.last = Instant::now() - std::time::Duration::from_millis(dt_ms);
                let moving = a.tick(
                    AnimTargets {
                        sidebar_w: targets.sidebar_w,
                        inspector_w: targets.inspector_w,
                        todo_t: targets.todo_t,
                        code_ai_w: targets.code_ai_w,
                        dock_w: targets.dock_w,
                        modal_open: targets.modal_open,
                        popover_open: targets.popover_open,
                        effort_pos: targets.effort_pos,
                        dragging_effort: targets.dragging_effort,
                        has_busy_pulse: targets.has_busy_pulse,
                    },
                    true,
                );
                delivered += a.scroll_step;
                steps += 1;
                if !moving {
                    break;
                }
            }
            assert_eq!(delivered, delta, "dt={dt_ms} delta={delta} precision={precision} lost units");
            assert!(steps >= 3, "expected multi-frame smooth scroll for dt={dt_ms} delta={delta}, got {steps} steps");
        }
    }
}
