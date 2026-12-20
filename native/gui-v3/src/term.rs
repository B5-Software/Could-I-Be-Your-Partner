// SPDX-License-Identifier: GPL-3.0-or-later
//! Pure-Rust xterm-256color VT/ANSI terminal screen buffer for real-time node-pty streams.
use std::collections::VecDeque;

const MAX_SCROLLBACK: usize = 2000;

/// Exact V2 xterm palette (Catppuccin Mocha / Light from 15-terminal-modal.js:37-63).
pub const ANSI_DARK: [u32; 16] = [
    0x1e1e2e, 0xf38ba8, 0xa6e3a1, 0xf9e2af, 0x89b4fa, 0xcba6f7, 0x94e2d5, 0xcdd6f4,
    0x585b70, 0xf38ba8, 0xa6e3a1, 0xf9e2af, 0x89b4fa, 0xcba6f7, 0x94e2d5, 0xffffff,
];
pub const ANSI_LIGHT: [u32; 16] = [
    0x1e1e2e, 0xd20f39, 0x40a02b, 0xdf8e1d, 0x1e66f5, 0x8839ef, 0x179299, 0x1e1e2e,
    0x7c7f93, 0xd20f39, 0x40a02b, 0xdf8e1d, 0x1e66f5, 0x8839ef, 0x179299, 0x000000,
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TermColor {
    DefaultFg,
    DefaultBg,
    Indexed(u8),
    Rgb(u32),
}

impl TermColor {
    pub fn resolve(self, dark: bool) -> u32 {
        match self {
            TermColor::DefaultFg => if dark { 0xcdd6f4 } else { 0x1e1e2e },
            TermColor::DefaultBg => if dark { 0x1e1e2e } else { 0xffffff },
            TermColor::Indexed(idx) => xterm_256(idx, dark),
            TermColor::Rgb(rgb) => rgb,
        }
    }
}

fn xterm_256(idx: u8, dark: bool) -> u32 {
    if idx < 16 {
        return if dark { ANSI_DARK[idx as usize] } else { ANSI_LIGHT[idx as usize] };
    }
    if idx < 232 {
        let n = idx - 16;
        let r = n / 36;
        let g = (n / 6) % 6;
        let b = n % 6;
        let lvl = |v: u8| if v == 0 { 0u32 } else { 55 + 40 * v as u32 };
        return (lvl(r) << 16) | (lvl(g) << 8) | lvl(b);
    }
    let gray = 8 + (idx - 232) as u32 * 10;
    (gray << 16) | (gray << 8) | gray
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct TermCell {
    pub ch: char,
    pub fg: TermColor,
    pub bg: TermColor,
    pub bold: bool,
    pub dim: bool,
    pub italic: bool,
    pub underline: bool,
    pub inverse: bool,
    pub wide: bool,
    pub wide_cont: bool,
}

impl Default for TermCell {
    fn default() -> Self {
        Self {
            ch: ' ',
            fg: TermColor::DefaultFg,
            bg: TermColor::DefaultBg,
            bold: false,
            dim: false,
            italic: false,
            underline: false,
            inverse: false,
            wide: false,
            wide_cont: false,
        }
    }
}

#[derive(Clone, Debug)]
enum ParseState {
    Ground,
    Esc,
    Csi(String),
    Osc(String),
    OscEsc(String),
    Charset,
}

pub fn is_wide_char(ch: char) -> bool {
    let c = ch as u32;
    matches!(
        c,
        0x1100..=0x115F
            | 0x2E80..=0x303E
            | 0x3041..=0x33BF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xA000..=0xA4CF
            | 0xAC00..=0xD7A3
            | 0xF900..=0xFAFF
            | 0xFE10..=0xFE19
            | 0xFE30..=0xFE6F
            | 0xFF00..=0xFF60
            | 0xFFE0..=0xFFE6
            | 0x20000..=0x2FFFD
            | 0x30000..=0x3FFFD
    )
}

pub struct TermScreen {
    pub cols: usize,
    pub rows: usize,
    pub grid: Vec<Vec<TermCell>>,
    pub scrollback: VecDeque<Vec<TermCell>>,
    alt_grid: Option<Vec<Vec<TermCell>>>,
    alt_cursor: (usize, usize),
    pub row: usize,
    pub col: usize,
    saved_cursor: (usize, usize),
    scroll_top: usize,
    scroll_bottom: usize,
    pub cursor_visible: bool,
    wrap_pending: bool,
    pub scroll_offset: usize,
    pub title: String,
    pub end_offset: usize,
    pub exited: bool,
    pub exit_code: Option<i32>,
    cur_fg: TermColor,
    cur_bg: TermColor,
    cur_bold: bool,
    cur_dim: bool,
    cur_italic: bool,
    cur_underline: bool,
    cur_inverse: bool,
    state: ParseState,
}

impl TermScreen {
    pub fn new(cols: usize, rows: usize) -> Self {
        let cols = cols.max(10);
        let rows = rows.max(4);
        Self {
            cols,
            rows,
            grid: vec![vec![TermCell::default(); cols]; rows],
            scrollback: VecDeque::new(),
            alt_grid: None,
            alt_cursor: (0, 0),
            row: 0,
            col: 0,
            saved_cursor: (0, 0),
            scroll_top: 0,
            scroll_bottom: rows - 1,
            cursor_visible: true,
            wrap_pending: false,
            scroll_offset: 0,
            title: String::new(),
            end_offset: 0,
            exited: false,
            exit_code: None,
            cur_fg: TermColor::DefaultFg,
            cur_bg: TermColor::DefaultBg,
            cur_bold: false,
            cur_dim: false,
            cur_italic: false,
            cur_underline: false,
            cur_inverse: false,
            state: ParseState::Ground,
        }
    }

    fn blank_cell(&self) -> TermCell {
        TermCell {
            fg: TermColor::DefaultFg,
            bg: self.cur_bg,
            ..Default::default()
        }
    }

    fn cur_cell(&self, ch: char, wide: bool) -> TermCell {
        TermCell {
            ch,
            fg: self.cur_fg,
            bg: self.cur_bg,
            bold: self.cur_bold,
            dim: self.cur_dim,
            italic: self.cur_italic,
            underline: self.cur_underline,
            inverse: self.cur_inverse,
            wide,
            wide_cont: false,
        }
    }

    pub fn feed(&mut self, data: &str) {
        for ch in data.chars() {
            let st = std::mem::replace(&mut self.state, ParseState::Ground);
            match st {
                ParseState::Ground => match ch {
                    '\x1b' => self.state = ParseState::Esc,
                    '\r' => {
                        self.col = 0;
                        self.wrap_pending = false;
                    }
                    '\n' | '\x0b' | '\x0c' => {
                        self.line_feed();
                        self.wrap_pending = false;
                    }
                    '\x08' => {
                        if self.col > 0 {
                            self.col -= 1;
                        }
                        self.wrap_pending = false;
                    }
                    '\t' => {
                        let next = ((self.col / 8) + 1) * 8;
                        self.col = next.min(self.cols - 1);
                        self.wrap_pending = false;
                    }
                    '\x07' | '\x00'..='\x06' | '\x0e'..='\x1a' | '\x1c'..='\x1f' => {}
                    _ => self.put_char(ch),
                },
                ParseState::Esc => match ch {
                    '[' => self.state = ParseState::Csi(String::new()),
                    ']' => self.state = ParseState::Osc(String::new()),
                    '(' | ')' | '*' | '+' => self.state = ParseState::Charset,
                    '7' => self.saved_cursor = (self.row, self.col),
                    '8' => {
                        let (r, c) = self.saved_cursor;
                        self.row = r.min(self.rows - 1);
                        self.col = c.min(self.cols - 1);
                        self.wrap_pending = false;
                    }
                    'M' => {
                        if self.row == self.scroll_top {
                            self.scroll_down(1);
                        } else if self.row > 0 {
                            self.row -= 1;
                        }
                        self.wrap_pending = false;
                    }
                    'c' => {
                        let (c, r) = (self.cols, self.rows);
                        *self = Self::new(c, r);
                    }
                    _ => {}
                },
                ParseState::Charset => {}
                ParseState::Csi(mut buf) => {
                    if ('@'..='~').contains(&ch) {
                        self.dispatch_csi(&buf, ch);
                    } else if buf.len() < 128 {
                        buf.push(ch);
                        self.state = ParseState::Csi(buf);
                    }
                }
                ParseState::Osc(mut buf) => match ch {
                    '\x07' => self.dispatch_osc(&buf),
                    '\x1b' => self.state = ParseState::OscEsc(buf),
                    _ => {
                        if buf.len() < 256 {
                            buf.push(ch);
                        }
                        self.state = ParseState::Osc(buf);
                    }
                },
                ParseState::OscEsc(buf) => {
                    if ch == '\\' {
                        self.dispatch_osc(&buf);
                    }
                }
            }
        }
    }

    fn put_char(&mut self, ch: char) {
        let wide = is_wide_char(ch);
        let width = if wide { 2 } else { 1 };
        if self.wrap_pending || self.col + width > self.cols {
            self.col = 0;
            self.line_feed();
            self.wrap_pending = false;
        }
        let cell = self.cur_cell(ch, wide);
        if self.row < self.rows && self.col < self.cols {
            self.grid[self.row][self.col] = cell;
            if wide && self.col + 1 < self.cols {
                let cont = TermCell { bg: self.cur_bg, wide_cont: true, ..Default::default() };
                self.grid[self.row][self.col + 1] = cont;
            }
        }
        self.col += width;
        if self.col >= self.cols {
            self.col = self.cols - 1;
            self.wrap_pending = true;
        }
    }

    fn line_feed(&mut self) {
        if self.row == self.scroll_bottom {
            self.scroll_up(1, self.alt_grid.is_none() && self.scroll_top == 0);
        } else if self.row + 1 < self.rows {
            self.row += 1;
        }
    }

    fn scroll_up(&mut self, n: usize, keep_scrollback: bool) {
        let top = self.scroll_top.min(self.rows - 1);
        let bot = self.scroll_bottom.min(self.rows - 1);
        if top > bot {
            return;
        }
        for _ in 0..n {
            let line = self.grid.remove(top);
            if keep_scrollback {
                self.scrollback.push_back(line);
                if self.scrollback.len() > MAX_SCROLLBACK {
                    self.scrollback.pop_front();
                }
                if self.scroll_offset > 0 {
                    self.scroll_offset = (self.scroll_offset + 1).min(self.scrollback.len());
                }
            }
            self.grid.insert(bot, vec![self.blank_cell(); self.cols]);
        }
    }

    fn scroll_down(&mut self, n: usize) {
        let top = self.scroll_top.min(self.rows - 1);
        let bot = self.scroll_bottom.min(self.rows - 1);
        if top > bot {
            return;
        }
        for _ in 0..n {
            self.grid.remove(bot);
            self.grid.insert(top, vec![self.blank_cell(); self.cols]);
        }
    }

    fn dispatch_osc(&mut self, buf: &str) {
        if let Some(rest) = buf.strip_prefix("0;").or_else(|| buf.strip_prefix("2;")) {
            self.title = rest.chars().take(60).collect();
        }
    }

    fn dispatch_csi(&mut self, raw: &str, cmd: char) {
        let private = raw.starts_with('?');
        let params_str = raw.trim_start_matches(['?', '>', '!', ' ']);
        let params: Vec<usize> = if params_str.is_empty() {
            Vec::new()
        } else {
            params_str
                .split(';')
                .map(|p| p.parse::<usize>().unwrap_or(0))
                .collect()
        };
        let p = |i: usize, def: usize| {
            let v = params.get(i).copied().unwrap_or(0);
            if v == 0 { def } else { v }
        };
        let p_raw = |i: usize| params.get(i).copied().unwrap_or(0);

        if private {
            match cmd {
                'h' => {
                    for &code in &params {
                        match code {
                            25 => self.cursor_visible = true,
                            1049 | 47 | 1047 if self.alt_grid.is_none() => {
                                self.alt_cursor = (self.row, self.col);
                                let old = std::mem::replace(
                                    &mut self.grid,
                                    vec![vec![TermCell::default(); self.cols]; self.rows],
                                );
                                self.alt_grid = Some(old);
                                self.row = 0;
                                self.col = 0;
                                self.scroll_offset = 0;
                                self.wrap_pending = false;
                            }
                            _ => {}
                        }
                    }
                }
                'l' => {
                    for &code in &params {
                        match code {
                            25 => self.cursor_visible = false,
                            1049 | 47 | 1047 => {
                                if let Some(prev) = self.alt_grid.take() {
                                    self.grid = prev;
                                    let (r, c) = self.alt_cursor;
                                    self.row = r.min(self.rows - 1);
                                    self.col = c.min(self.cols - 1);
                                    self.wrap_pending = false;
                                }
                            }
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
            return;
        }

        match cmd {
            'A' => {
                self.row = self.row.saturating_sub(p(0, 1));
                self.wrap_pending = false;
            }
            'B' => {
                self.row = (self.row + p(0, 1)).min(self.rows - 1);
                self.wrap_pending = false;
            }
            'C' => {
                self.col = (self.col + p(0, 1)).min(self.cols - 1);
                self.wrap_pending = false;
            }
            'D' => {
                self.col = self.col.saturating_sub(p(0, 1));
                self.wrap_pending = false;
            }
            'E' => {
                self.row = (self.row + p(0, 1)).min(self.rows - 1);
                self.col = 0;
                self.wrap_pending = false;
            }
            'F' => {
                self.row = self.row.saturating_sub(p(0, 1));
                self.col = 0;
                self.wrap_pending = false;
            }
            'G' => {
                self.col = p(0, 1).saturating_sub(1).min(self.cols - 1);
                self.wrap_pending = false;
            }
            'd' => {
                self.row = p(0, 1).saturating_sub(1).min(self.rows - 1);
                self.wrap_pending = false;
            }
            'H' | 'f' => {
                self.row = p(0, 1).saturating_sub(1).min(self.rows - 1);
                self.col = p(1, 1).saturating_sub(1).min(self.cols - 1);
                self.wrap_pending = false;
            }
            'J' => {
                let blank = self.blank_cell();
                match p_raw(0) {
                    0 => {
                        for c in self.col..self.cols {
                            self.grid[self.row][c] = blank;
                        }
                        for r in (self.row + 1)..self.rows {
                            self.grid[r].fill(blank);
                        }
                    }
                    1 => {
                        for r in 0..self.row {
                            self.grid[r].fill(blank);
                        }
                        for c in 0..=self.col.min(self.cols - 1) {
                            self.grid[self.row][c] = blank;
                        }
                    }
                    2 => {
                        for row in &mut self.grid {
                            row.fill(blank);
                        }
                    }
                    3 => {
                        for row in &mut self.grid {
                            row.fill(blank);
                        }
                        self.scrollback.clear();
                        self.scroll_offset = 0;
                    }
                    _ => {}
                }
            }
            'K' => {
                let blank = self.blank_cell();
                match p_raw(0) {
                    0 => {
                        for c in self.col..self.cols {
                            self.grid[self.row][c] = blank;
                        }
                    }
                    1 => {
                        for c in 0..=self.col.min(self.cols - 1) {
                            self.grid[self.row][c] = blank;
                        }
                    }
                    2 => self.grid[self.row].fill(blank),
                    _ => {}
                }
            }
            'L' => {
                let n = p(0, 1).min(self.scroll_bottom + 1 - self.row);
                for _ in 0..n {
                    if self.scroll_bottom < self.rows {
                        self.grid.remove(self.scroll_bottom);
                        self.grid.insert(self.row, vec![self.blank_cell(); self.cols]);
                    }
                }
            }
            'M' => {
                let n = p(0, 1).min(self.scroll_bottom + 1 - self.row);
                for _ in 0..n {
                    self.grid.remove(self.row);
                    self.grid
                        .insert(self.scroll_bottom, vec![self.blank_cell(); self.cols]);
                }
            }
            '@' => {
                let n = p(0, 1).min(self.cols - self.col);
                let blank = self.blank_cell();
                let row = &mut self.grid[self.row];
                for _ in 0..n {
                    row.pop();
                    row.insert(self.col, blank);
                }
            }
            'P' => {
                let n = p(0, 1).min(self.cols - self.col);
                let blank = self.blank_cell();
                let row = &mut self.grid[self.row];
                for _ in 0..n {
                    row.remove(self.col);
                    row.push(blank);
                }
            }
            'X' => {
                let n = p(0, 1).min(self.cols - self.col);
                let blank = self.blank_cell();
                for c in self.col..(self.col + n) {
                    self.grid[self.row][c] = blank;
                }
            }
            'S' => self.scroll_up(p(0, 1), false),
            'T' => self.scroll_down(p(0, 1)),
            'r' => {
                let top = p(0, 1).saturating_sub(1).min(self.rows - 1);
                let bot = if params.len() >= 2 && params[1] > 0 {
                    params[1].saturating_sub(1).min(self.rows - 1)
                } else {
                    self.rows - 1
                };
                if top < bot {
                    self.scroll_top = top;
                    self.scroll_bottom = bot;
                }
                self.row = 0;
                self.col = 0;
            }
            's' => self.saved_cursor = (self.row, self.col),
            'u' => {
                let (r, c) = self.saved_cursor;
                self.row = r.min(self.rows - 1);
                self.col = c.min(self.cols - 1);
                self.wrap_pending = false;
            }
            'm' => self.apply_sgr(&params),
            _ => {}
        }
    }

    fn apply_sgr(&mut self, params: &[usize]) {
        if params.is_empty() {
            self.reset_sgr();
            return;
        }
        let mut i = 0;
        while i < params.len() {
            match params[i] {
                0 => self.reset_sgr(),
                1 => self.cur_bold = true,
                2 => self.cur_dim = true,
                3 => self.cur_italic = true,
                4 => self.cur_underline = true,
                7 => self.cur_inverse = true,
                22 => {
                    self.cur_bold = false;
                    self.cur_dim = false;
                }
                23 => self.cur_italic = false,
                24 => self.cur_underline = false,
                27 => self.cur_inverse = false,
                30..=37 => self.cur_fg = TermColor::Indexed((params[i] - 30) as u8),
                39 => self.cur_fg = TermColor::DefaultFg,
                40..=47 => self.cur_bg = TermColor::Indexed((params[i] - 40) as u8),
                49 => self.cur_bg = TermColor::DefaultBg,
                90..=97 => self.cur_fg = TermColor::Indexed((params[i] - 90 + 8) as u8),
                100..=107 => self.cur_bg = TermColor::Indexed((params[i] - 100 + 8) as u8),
                38 | 48 => {
                    let is_fg = params[i] == 38;
                    if i + 2 < params.len() && params[i + 1] == 5 {
                        let c = TermColor::Indexed(params[i + 2].min(255) as u8);
                        if is_fg { self.cur_fg = c } else { self.cur_bg = c }
                        i += 2;
                    } else if i + 4 < params.len() && params[i + 1] == 2 {
                        let r = params[i + 2].min(255) as u32;
                        let g = params[i + 3].min(255) as u32;
                        let b = params[i + 4].min(255) as u32;
                        let c = TermColor::Rgb((r << 16) | (g << 8) | b);
                        if is_fg { self.cur_fg = c } else { self.cur_bg = c }
                        i += 4;
                    }
                }
                _ => {}
            }
            i += 1;
        }
    }

    fn reset_sgr(&mut self) {
        self.cur_fg = TermColor::DefaultFg;
        self.cur_bg = TermColor::DefaultBg;
        self.cur_bold = false;
        self.cur_dim = false;
        self.cur_italic = false;
        self.cur_underline = false;
        self.cur_inverse = false;
    }

    pub fn resize(&mut self, cols: usize, rows: usize) {
        let cols = cols.max(10);
        let rows = rows.max(4);
        if cols == self.cols && rows == self.rows {
            return;
        }
        for line in &mut self.grid {
            line.resize(cols, TermCell::default());
        }
        if rows > self.rows {
            self.grid
                .resize(rows, vec![TermCell::default(); cols]);
        } else {
            let excess = self.rows - rows;
            for _ in 0..excess {
                if self.alt_grid.is_none() && self.grid.len() > self.row + 1 {
                    self.grid.pop();
                } else {
                    let top = self.grid.remove(0);
                    if self.alt_grid.is_none() {
                        self.scrollback.push_back(top);
                        if self.scrollback.len() > MAX_SCROLLBACK {
                            self.scrollback.pop_front();
                        }
                    }
                    self.row = self.row.saturating_sub(1);
                }
            }
        }
        self.cols = cols;
        self.rows = rows;
        self.row = self.row.min(rows - 1);
        self.col = self.col.min(cols - 1);
        self.scroll_top = 0;
        self.scroll_bottom = rows - 1;
        self.wrap_pending = false;
        self.scroll_offset = self.scroll_offset.min(self.scrollback.len());
    }

    pub fn scroll_lines(&mut self, delta: i32) {
        if delta > 0 {
            self.scroll_offset = (self.scroll_offset + delta as usize).min(self.scrollback.len());
        } else {
            self.scroll_offset = self.scroll_offset.saturating_sub((-delta) as usize);
        }
    }

    pub fn visible_rows(&self) -> Vec<&[TermCell]> {
        let sb_len = self.scrollback.len();
        let off = self.scroll_offset.min(sb_len);
        let mut out = Vec::with_capacity(self.rows);
        if off > 0 {
            let start = sb_len - off;
            let take_sb = off.min(self.rows);
            for i in start..(start + take_sb) {
                out.push(self.scrollback[i].as_slice());
            }
            let take_grid = self.rows - take_sb;
            for r in 0..take_grid.min(self.grid.len()) {
                out.push(self.grid[r].as_slice());
            }
        } else {
            for row in &self.grid {
                out.push(row.as_slice());
            }
        }
        out
    }

    pub fn visible_text(&self) -> String {
        self.visible_rows()
            .into_iter()
            .map(|row| {
                row.iter()
                    .filter(|c| !c.wide_cont)
                    .map(|c| c.ch)
                    .collect::<String>()
                    .trim_end()
                    .to_owned()
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sgr_cursor_erase_altscreen_and_scrollback() {
        let mut s = TermScreen::new(40, 6);
        s.feed("\x1b[32;1mOK\x1b[0m \x1b[38;5;196mR\x1b[38;2;10;20;30mT\x1b[0m");
        assert_eq!(s.grid[0][0].ch, 'O');
        assert_eq!(s.grid[0][0].fg, TermColor::Indexed(2));
        assert!(s.grid[0][0].bold);
        assert_eq!(s.grid[0][3].fg, TermColor::Indexed(196));
        assert_eq!(s.grid[0][4].fg, TermColor::Rgb((10 << 16) | (20 << 8) | 30));

        // Carriage return overwrite & erase line
        s.feed("\rHI\x1b[K");
        assert_eq!(s.grid[0][0].ch, 'H');
        assert_eq!(s.grid[0][1].ch, 'I');
        assert_eq!(s.grid[0][2].ch, ' ');

        // Alt screen save/restore
        s.feed("\x1b[?1049hALT\x1b[?1049l");
        assert_eq!(s.grid[0][0].ch, 'H');

        // Scrollback
        for i in 0..10 {
            s.feed(&format!("\r\nline{i}"));
        }
        assert!(s.scrollback.len() >= 4);
        s.scroll_lines(2);
        assert_eq!(s.scroll_offset, 2);
        assert!(!s.visible_text().is_empty());

        // Erase display
        s.feed("\x1b[2J\x1b[H");
        assert_eq!(s.grid[0][0].ch, ' ');
    }
}
