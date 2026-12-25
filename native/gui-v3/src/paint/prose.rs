//! Shared wrapping and block layout for the transcript, history and settings assistant.
use super::*;

const PROSE_LINE: u32 = DT_LEFT | DT_VCENTER | DT_SINGLELINE;

impl Canvas {
    // The rectangle describes one line. The drawing and measuring paths share break points.
    pub fn prose(&mut self, a: R, text: &str, size: i32, weight: i32, ink: Option<Ink>) -> i32 {
        self.prose_face(a, text, size, weight, ink, false)
    }

    pub fn prose_face(&mut self, a: R, text: &str, size: i32, weight: i32, ink: Option<Ink>, mono: bool) -> i32 {
        let mut line = a;
        let cache_weight = if mono { -weight } else { weight };
        let mut base = 0;
        for paragraph in text.split('\n') {
            let offset_in_text = base;
            base += paragraph.len() + 1;
            let rest = paragraph.trim_end_matches('\r');
            if rest.is_empty() {
                line.y += a.h;
                continue;
            }
            let hash = WrapCache::hash(rest, line.w, size, cache_weight);
            let idx = if let Some(found) = self.wrap_cache.find(hash, rest, line.w, size, cache_weight) {
                found
            } else {
                let mut computed = Vec::new();
                let mut offset = 0usize;
                let mut rem = rest;
                while !rem.is_empty() {
                    let len = self.line_break(rem, line.w, size, weight, mono);
                    computed.push((offset, offset + len));
                    let next_rem = if mono { &rem[len..] } else { rem[len..].trim_start_matches([' ', '\t']) };
                    offset += rest.len() - offset - next_rem.len();
                    rem = next_rem;
                }
                self.wrap_cache.insert(hash, rest, line.w, size, cache_weight, computed)
            };
            let slices = self.wrap_cache.take_lines(hash, idx);
            if let Some(color) = ink {
                for &(start, end) in &slices {
                    let py = self.scale(line.y);
                    let ph = self.scale(line.h);
                    if py + ph > self.clip.top && py < self.clip.bottom {
                        let slice = &rest[start..end];
                        self.transcript_line(line, slice, offset_in_text + start, (size, weight, mono));
                        if mono { self.mono_text(line, slice, size, weight, color, PROSE_LINE); }
                        else { self.text(line, slice, size, weight, color, PROSE_LINE); }
                    }
                    line.y += a.h;
                }
            } else {
                line.y += a.h * slices.len() as i32;
            }
            self.wrap_cache.put_lines(hash, idx, slices);
        }
        if ink.is_some() { self.transcript.skip(text.len() + 1); }
        line.y - a.y
    }
}

/// Characters forbidden at the start of a wrapped line (CJK Kinsoku Shori head rules).
pub(super) fn is_kinsoku_head(ch: char) -> bool {
    matches!(
        ch,
        '。' | '，' | '、' | '！' | '？' | '；' | '：' | '）' | '】' | '》' | '」' | '』' | '”'
            | '’' | '〉' | '〕' | '］' | '｝' | '…' | '—' | '·' | '％' | '‰' | '℃' | '℉'
            | '.' | ',' | '!' | '?' | ';' | ':' | ')' | ']' | '}' | '%'
    )
}

/// Opening brackets/quotes forbidden at the end of a wrapped line (CJK Kinsoku Shori tail rules).
pub(super) fn is_kinsoku_tail(ch: char) -> bool {
    matches!(ch, '（' | '【' | '《' | '「' | '『' | '“' | '‘' | '〈' | '〔' | '［' | '｛' | '(' | '[' | '{')
}

/// Adjusts a candidate byte split `lo` inside `rest` to honor Kinsoku Shori rules
/// so closing punctuation like `。` never orphans alone on a new line.
pub(super) fn adjust_kinsoku_break(rest: &str, mut lo: usize) -> usize {
    if lo == 0 || lo >= rest.len() {
        return lo;
    }
    // Never strand a closing/trailing punctuation mark at the start of the next line:
    // pull the preceding character onto the next line with it (up to 3 chars).
    let mut pulled = 0usize;
    while pulled < 3 && rest[lo..].chars().next().is_some_and(is_kinsoku_head) {
        if let Some((prev_pos, _)) = rest[..lo].char_indices().next_back()
            && prev_pos > 0
        {
            lo = prev_pos;
            pulled += 1;
        } else {
            break;
        }
    }
    // Never leave an opening bracket/quote stranded at the end of the current line.
    while let Some((prev_pos, ch)) = rest[..lo].char_indices().next_back()
        && is_kinsoku_tail(ch)
        && prev_pos > 0
    {
        lo = prev_pos;
    }
    lo
}

impl Canvas {
    pub(super) fn line_break(&mut self, rest: &str, width: i32, size: i32, weight: i32, mono: bool) -> usize {
        let sample = &rest[..rest.floor_char_boundary(2048)];
        let limit_px = self.scale(width).max(1);
        let lo = self.fit_chars_px(sample, limit_px, size, weight, mono);
        if lo >= sample.len() {
            return sample.len();
        }
        if lo == 0 {
            return rest.ceil_char_boundary(1);
        }
        if rest[lo..].starts_with(char::is_whitespace) {
            return lo;
        }
        // Keep Latin words intact where possible; honor CJK kinsoku shori punctuation rules.
        let line = &rest[..lo];
        if let Some((pos, _)) = line
            .char_indices()
            .rev()
            .find(|(_, ch)| ch.is_whitespace() || *ch >= '\u{2e80}')
            && line.as_bytes()[pos].is_ascii_whitespace()
            && pos > 0
        {
            return pos;
        }
        if mono { lo } else { adjust_kinsoku_break(rest, lo) }
    }
}
