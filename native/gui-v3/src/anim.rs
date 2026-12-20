// SPDX-License-Identifier: GPL-3.0-or-later
//! Demand-driven 60 FPS easing engine for pure-Rust GUI V3.
//! Runs only while values are in flight (0% idle CPU).
use crate::state::Modal;
use std::time::Instant;

pub struct AnimTargets {
    pub sidebar_w: f32,
    pub inspector_w: f32,
    pub todo_t: f32,
    pub code_ai_w: f32,
    pub modal_open: bool,
    pub popover_open: bool,
    pub effort_pos: f32,
    pub dragging_effort: bool,
}

pub struct Anim {
    last: Instant,
    pub sidebar_w: f32,
    pub inspector_w: f32,
    pub todo_t: f32,
    pub code_ai_w: f32,
    pub modal_t: f32,
    pub closing_modal: Option<Modal>,
    pub popover_t: f32,
    pub effort_pos: f32,
    pub page_fade: f32,
    pub scroll_delta_rem: i32,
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
    if diff.abs() < 0.002 {
        return (target, false);
    }
    let tau = (duration_ms / 4.2).max(1.0);
    let k = 1.0 - (-dt_ms / tau).exp();
    let next = cur + diff * k;
    if (target - next).abs() < 0.002 {
        (target, false)
    } else {
        (next, true)
    }
}

fn smooth_px(cur: f32, target: f32, dt_ms: f32, duration_ms: f32) -> (f32, bool) {
    let diff = target - cur;
    if diff.abs() < 0.4 {
        return (target, false);
    }
    let tau = (duration_ms / 4.2).max(1.0);
    let k = 1.0 - (-dt_ms / tau).exp();
    let next = cur + diff * k;
    if (target - next).abs() < 0.4 {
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
            modal_t: 0.0,
            closing_modal: None,
            popover_t: 0.0,
            effort_pos: 0.0,
            page_fade: 1.0,
            scroll_delta_rem: 0,
            scroll_step: 0,
            scroll_origin: (0, 0),
            term_cursor_on: true,
            term_blink_at: now,
        }
    }

    pub fn restart_clock(&mut self) {
        self.last = Instant::now();
    }

    pub fn queue_scroll(&mut self, delta: i32, origin: (i32, i32)) {
        if (self.scroll_origin.0 - origin.0).abs() > 20
            || (self.scroll_origin.1 - origin.1).abs() > 20
            || self.scroll_delta_rem.signum() != delta.signum()
        {
            self.scroll_delta_rem = 0;
        }
        self.scroll_origin = origin;
        self.scroll_delta_rem = (self.scroll_delta_rem + delta).clamp(-1200, 1200);
    }

    pub fn trigger_page_fade(&mut self) {
        self.scroll_delta_rem = 0;
        self.page_fade = 0.0;
        self.last = Instant::now();
    }

    pub fn begin_close_modal(&mut self, m: Modal) {
        if m != Modal::None {
            self.closing_modal = Some(m);
            self.last = Instant::now();
        }
    }

    pub fn snap(&mut self, targets: AnimTargets) {
        self.sidebar_w = targets.sidebar_w;
        self.inspector_w = targets.inspector_w;
        self.todo_t = targets.todo_t;
        self.code_ai_w = targets.code_ai_w;
        self.modal_t = if targets.modal_open { 1.0 } else { 0.0 };
        if !targets.modal_open {
            self.closing_modal = None;
        }
        self.popover_t = if targets.popover_open { 1.0 } else { 0.0 };
        self.effort_pos = targets.effort_pos;
        self.page_fade = 1.0;
        self.scroll_delta_rem = 0;
        self.scroll_step = 0;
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

        let modal_target = if targets.modal_open { 1.0 } else { 0.0 };
        let modal_dur = if targets.modal_open { 180.0 } else { 150.0 };
        let (mt, m) = smooth(self.modal_t, modal_target, dt_ms, modal_dur);
        self.modal_t = mt;
        if !targets.modal_open && !m {
            self.closing_modal = None;
        }
        moving |= m;

        let pop_target = if targets.popover_open { 1.0 } else { 0.0 };
        let (pt, m) = smooth(self.popover_t, pop_target, dt_ms, 140.0);
        self.popover_t = pt;
        moving |= m;

        if targets.dragging_effort {
            self.effort_pos = targets.effort_pos;
        } else {
            let (ep, m) = smooth(self.effort_pos, targets.effort_pos, dt_ms, 160.0);
            self.effort_pos = ep;
            moving |= m;
        }

        let (pf, m) = smooth(self.page_fade, 1.0, dt_ms, 140.0);
        self.page_fade = pf;
        moving |= m;

        // Deliver the whole wheel delta once, in even steps for half-speed lists.
        let remaining = self.scroll_delta_rem;
        let amount = remaining.abs() as f32 * (1.0 - (-dt_ms / 38.0).exp());
        let step = ((amount / 2.0).round() as i32 * 2).max(2);
        self.scroll_step = remaining.clamp(-step, step);
        self.scroll_delta_rem -= self.scroll_step;
        moving |= self.scroll_delta_rem != 0;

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
            modal_open: true,
            popover_open: true,
            effort_pos: 0.75,
            dragging_effort: false,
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
                    modal_open: targets.modal_open,
                    popover_open: targets.popover_open,
                    effort_pos: targets.effort_pos,
                    dragging_effort: targets.dragging_effort,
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
}
