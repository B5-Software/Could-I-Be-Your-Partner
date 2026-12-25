// SPDX-License-Identifier: GPL-3.0-or-later
//! Native pointer capture and keyboard behavior for the painted transcript.
use super::*;

pub(super) const SELECTION_SCROLL: usize = 610;

impl App {
    pub(super) fn begin_selection(&mut self, x: i32, y: i32, word: bool) -> bool {
        if !self.s.over_transcript(x, y)
            || !matches!(self.s.hit(x, y), None | Some(Action::ToolDetail(_))) {
            return false;
        }
        let Some(p) = self.canvas.as_mut() else { return false };
        if word {
            let Some(selection) = p.select_word(x, y) else { return false };
            self.s.chat_ext.selection = selection;
            self.down = None;
        } else {
            let Some(point) = p.text_point(x, y, false) else { return false };
            self.s.chat_ext.selection.begin(point, pressed(VK_SHIFT));
            unsafe { SetCapture(self.hwnd); }
        }
        self.s.mouse = (x, y);
        self.s.anim.clear_scroll();
        focus_wnd(self.hwnd);
        self.request_frame();
        true
    }

    pub(super) fn extend_selection(&mut self, x: i32, y: i32) {
        let b = self.s.chat;
        let was_out = self.s.mouse.1 < b.y || self.s.mouse.1 >= b.bottom();
        self.s.mouse = (x, y);
        let outside = y < b.y || y >= b.bottom();
        unsafe {
            SetCursor(LoadCursorW(null_mut(), IDC_IBEAM));
            if outside && !was_out { SetTimer(self.hwnd, SELECTION_SCROLL, 24, None); }
            if !outside && was_out { KillTimer(self.hwnd, SELECTION_SCROLL); }
        }
        if let Some(point) = self.canvas.as_mut().and_then(|p| p.text_point(x, y, true))
            && self.s.chat_ext.selection.extend(point)
        {
            self.request_frame();
        }
    }

    pub(super) fn scroll_selection(&mut self) {
        let (x, y) = self.s.mouse;
        let b = self.s.chat;
        if !self.s.chat_ext.selection.dragging || b.h <= 0 || self.s.modal != Modal::None
            || (b.y..b.bottom()).contains(&y) {
            unsafe { KillTimer(self.hwnd, SELECTION_SCROLL); }
            return;
        }
        let delta = if y < b.y { b.y - y + 4 } else { b.bottom() - y - 4 };
        if let Some(p) = self.canvas.as_mut() {
            ui::chat::scroll(p, &mut self.s, delta.clamp(-48, 48));
        }
        self.extend_selection(x, y);
        self.request_frame();
    }

    pub(super) fn finish_selection(&mut self) {
        self.s.chat_ext.selection.dragging = false;
        unsafe {
            KillTimer(self.hwnd, SELECTION_SCROLL);
            if GetCapture() == self.hwnd { ReleaseCapture(); }
        }
        if self.s.chat_ext.selection.selected() { self.down = None; }
    }

    pub(super) fn selection_shortcut(&mut self, key: u16) -> bool {
        if !self.s.chat_ext.selection.active() || self.s.modal != Modal::None || self.s.popover != Popover::None {
            return false;
        }
        match key {
            VK_ESCAPE => {
                if self.s.chat_ext.selection.dragging { self.finish_selection(); }
                self.s.chat_ext.selection = TextSelection::default();
                if self.s.input.w > 0 { focus_wnd(self.edit); }
                self.request_frame();
            }
            65 if pressed(VK_CONTROL) => self.invoke(Action::SelectAllText),
            67 if pressed(VK_CONTROL) && self.s.chat_ext.selection.selected() => self.invoke(Action::CopySelection),
            _ => return false,
        }
        true
    }
}
