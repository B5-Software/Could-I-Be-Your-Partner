// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;
use windows_sys::Win32::UI::Controls::{EM_GETSEL, EM_REPLACESEL, EM_SETSEL};

fn selection(edit: HWND) -> (usize, usize) {
    let (mut start, mut end) = (0u32, 0u32);
    unsafe { SendMessageW(edit, EM_GETSEL, (&mut start as *mut u32) as usize, (&mut end as *mut u32) as isize); }
    (start as usize, end as usize)
}

fn latin_prefix(edit: HWND) -> String {
    let (start, _) = selection(edit);
    let words: Vec<_> = contents(edit).encode_utf16().take(start).collect();
    let text = String::from_utf16_lossy(&words[words.len().saturating_sub(65)..]);
    let prefix = text.rsplit(|c: char| !matches!(c, 'a'..='z' | 'A'..='Z' | 'À'..='ɏ' | '\'' | '-')).next().unwrap_or("");
    if prefix.chars().count() > 64 { String::new() } else { prefix.to_owned() }
}

fn insert(edit: HWND, text: &str, erase: bool, prefix: &str) {
    unsafe {
        if erase {
            let (start, end) = selection(edit);
            if start == end {
                if start == 0 { return; }
                let before: Vec<_> = contents(edit).encode_utf16().take(start).collect();
                let double = before.ends_with(&[13, 10])
                    || matches!(before.last(), Some(0xdc00..=0xdfff));
                SendMessageW(edit, EM_SETSEL, start.saturating_sub(if double { 2 } else { 1 }), end as _);
            }
        } else if !prefix.is_empty() {
            if latin_prefix(edit) != prefix { return; }
            let (start, end) = selection(edit);
            SendMessageW(edit, EM_SETSEL, start.saturating_sub(prefix.encode_utf16().count()), end as _);
        }
        if erase || !text.is_empty() {
            let text = text.replace('\n', "\r\n");
            SendMessageW(edit, EM_REPLACESEL, 1, wide(&text).as_ptr() as isize);
        }
    }
}

fn letter(key: char, shift: bool) -> String {
    if !shift { key.to_string() }
    else if key == 'ß' { "ẞ".into() }
    else { key.to_uppercase().collect() }
}

impl App {
    pub(super) fn ime_asset_roots() -> Vec<PathBuf> {
        let mut roots = Vec::new();
        if let Ok(r) = crate::assets::root() {
            roots.push(r);
        }
        if let Some(res) = std::env::var_os("CIBYP_PACKAGED_RESOURCES") {
            let base = PathBuf::from(res);
            roots.push(base.clone());
            roots.push(base.join("app.asar.unpacked"));
            roots.push(base.join("app"));
        }
        if let Ok(exe) = std::env::current_exe()
            && let Some(exe_dir) = exe.parent()
        {
            roots.push(exe_dir.join("resources").join("app"));
            roots.push(exe_dir.join("app"));
            roots.push(exe_dir.join("../app.asar.unpacked"));
            roots.push(exe_dir.to_path_buf());
        }
        roots.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."));
        roots
    }

    pub(super) fn keyboard_path(profile: Option<&Path>) -> PathBuf {
        Self::monitor_preferences_path(profile).with_file_name("v3-keyboard.json")
    }

    pub(super) fn finish_keyboard_drag(&mut self) {
        if self.s.keyboard.drag.take().is_none() { return; }
        unsafe { ReleaseCapture(); }
        let b = self.s.keyboard.area;
        let path = Self::keyboard_path(self.profile_dir.as_deref());
        if !self.s.preview && let Some(parent) = path.parent() && fs::create_dir_all(parent).is_ok() {
            let _ = fs::write(path, json!([b.x, b.y, b.w, b.h]).to_string());
        }
    }

    fn keyboard_editor(&self) -> HWND {
        unsafe {
            let focus = GetFocus();
            if [self.edit, self.inline, self.find, self.record_edit].contains(&focus) && IsWindowVisible(focus) != 0 {
                return focus;
            }
            if self.s.inline_target.is_some() {
                let target = if self.multiline_form() { self.record_edit } else { self.inline };
                if IsWindowVisible(target) != 0 { return target; }
            }
            if IsWindowVisible(self.edit) != 0 && self.s.modal == Modal::None { return self.edit; }
        }
        null_mut()
    }

    fn keyboard_private(&self, edit: HWND) -> bool {
        edit == self.inline && matches!(self.s.inline_target,
            Some(InlineTarget::Setting(_, true) | InlineTarget::RemotePassword)) ||
            matches!(self.s.inline_target, Some(InlineTarget::FormField(i))
                if self.s.form.fields.get(i).is_some_and(|f| f.secret || f.kind == "password")) ||
            self.s.modal == Modal::RecordEditor && self.s.record.kind == "setting"
                && self.s.setting_fields.iter().any(|f| f.path == self.s.record.id && f.secret)
    }

    // Cancel outstanding predictions and release in-process dictionaries when a
    // page, modal or editor changes so idle memory stays near zero.
    pub(super) fn reset_keyboard_editor(&mut self) {
        let used = self.s.keyboard.editor != 0;
        self.s.keyboard.reset();
        self.s.keyboard.editor = 0;
        if used {
            self.ime.release();
        }
    }

    fn run_native_ime(
        &mut self,
        edit: HWND,
        action: &str,
        key: char,
        index: usize,
        latin_prefix: &str,
    ) {
        let mode = self.s.keyboard.mode.clone();
        let config = self.s.keyboard.config.clone();
        let token = self.s.keyboard.token;
        let shift = self.s.keyboard.shift;
        match self
            .ime
            .apply(action, &mode, &config, token, key, shift, index, latin_prefix)
        {
            Ok(outcome) => {
                if outcome.text != "\n" || edit == self.edit || edit == self.record_edit {
                    insert(edit, &outcome.text, outcome.erase, &outcome.prefix);
                }
                self.s.keyboard.count = outcome.candidates.count;
                self.s.keyboard.candidates = outcome.candidates;
                self.s.keyboard.error.clear();
            }
            Err(err) => {
                self.s.keyboard.error = err;
            }
        }
    }

    pub(super) fn keyboard_action(&mut self, action: &'static str, key: char, index: usize) {
        match action {
            "toggle" => {
                let osk = &mut self.s.keyboard;
                osk.visible = !osk.visible;
                osk.reset();
                osk.editor = 0;
                if !osk.visible {
                    self.ime.release();
                } else {
                    self.ime.configure(&self.s.keyboard.config);
                    self.s.keyboard.count = self.ime.user_word_count();
                }
                return;
            }
            "mode" => {
                let osk = &mut self.s.keyboard;
                osk.mode = match osk.mode.as_str() { "zh" => "en", "en" => "de", _ => "zh" }.into();
                osk.shift = false;
                osk.pad = 0;
                self.reset_keyboard_editor();
                return;
            }
            "schema" => {
                let next = match self.s.keyboard.config.schema.as_str() {
                    "quanpin" => "xiaohe", "xiaohe" => "zrm", "zrm" => "ms", _ => "quanpin",
                };
                self.s.keyboard.config.schema = next.into();
                self.s.keyboard.reset();
                self.ime.configure(&self.s.keyboard.config);
                self.send_raw(json!({"op":"settings_set","path":"ime.schema","value":next}));
                return;
            }
            "shift" => { self.s.keyboard.shift = !self.s.keyboard.shift; return; }
            "pad" => { self.s.keyboard.pad = (self.s.keyboard.pad + 1) % 3; return; }
            "clear" => { self.reset_keyboard_editor(); return; }
            "clear_db" => {
                if self.confirm(tr("v3.ui.d6837e46"), tr("v3.ui.41899f24")) {
                    self.s.keyboard.count = self.ime.clear_db();
                    self.s.keyboard.reset();
                }
                return;
            }
            _ => {}
        }
        let edit = self.keyboard_editor();
        if edit.is_null() { self.s.keyboard.error = tr("v3.ui.5c894053").into(); return; }
        if edit as usize != self.s.keyboard.editor {
            self.s.keyboard.reset();
            self.s.keyboard.editor = edit as usize;
            if matches!(action, "choose" | "forget" | "previous" | "next") { return; }
        }
        if self.keyboard_private(edit) {
            // No learning, composition or prediction in credential controls.
            let text = match action {
                "space" => " ".into(),
                "key" => letter(key, self.s.keyboard.shift),
                _ => String::new(),
            };
            insert(edit, &text, action == "backspace", "");
            return;
        }
        self.s.keyboard.error.clear();
        if self.s.keyboard.mode != "zh" && !matches!(action, "previous" | "next") {
            self.latin_key(edit, action, key, index);
            return;
        }
        self.run_native_ime(edit, action, key, index, "");
    }

    // Keep Latin typing synchronous even on the first dictionary load.
    fn latin_key(&mut self, edit: HWND, action: &str, key: char, index: usize) {
        let osk = &mut self.s.keyboard;
        let candidates = &osk.candidates;
        let digit = key.to_digit(10).and_then(|n| n.checked_sub(1)).map(|n| n as usize);
        let choice = match action {
            "choose" => Some(index),
            "space" | "enter" => Some(candidates.selected),
            "key" => digit.filter(|n| *n < candidates.words.len()),
            "backspace" => None,
            _ => return,
        };
        let word = choice.and_then(|n| candidates.words.get(n))
            .filter(|_| !candidates.preedit.is_empty() && latin_prefix(edit) == candidates.preedit);
        let mut text = word.cloned().unwrap_or_default();
        match action {
            "choose" if word.is_none() => { osk.reset(); return; }
            "space" => text.push(' '),
            "enter" if edit == self.edit || edit == self.record_edit => text.push('\n'),
            "key" if word.is_none() => text = letter(key, osk.shift),
            _ => {}
        }
        insert(edit, &text, action == "backspace", if word.is_some() { &candidates.preedit } else { "" });
        let predict = word.is_none() && matches!(action, "key" | "backspace");
        osk.reset();
        if predict {
            let prefix = latin_prefix(edit);
            if !prefix.is_empty() {
                self.run_native_ime(edit, "prefix", ' ', 0, &prefix);
            }
        }
    }

    pub(super) fn keyboard_result(&mut self, mut f: crate::state::Frame) {
        let edit = self.keyboard_editor();
        let osk = &self.s.keyboard;
        if !osk.visible || edit.is_null() || edit as usize != osk.editor || self.keyboard_private(edit)
            || f.extra.get("token").and_then(|v| v.as_u64()) != Some(osk.token) { return; }
        let erase = f.extra.get("erase").and_then(|v| v.as_bool()).unwrap_or(false);
        let prefix = f.extra.get("prefix").and_then(|v| v.as_str()).unwrap_or_default();
        if f.text != "\n" || edit == self.edit || edit == self.record_edit {
            insert(edit, &f.text, erase, prefix);
        }
        if let Some(raw) = f.extra.remove("keyboard")
            && let Ok(candidates) = serde_json::from_value::<crate::ui_types::KeyboardCandidates>(raw) {
            self.s.keyboard.count = candidates.count;
            self.s.keyboard.candidates = candidates;
        }
    }
}

// A child EDIT always paints above its parent. Cut out just the overlapping
// floating overlay areas, retaining the native caret, selection and IME.
pub(super) fn clip_edit(hwnd: HWND, field: R, overlays: &[(R, u8)], bit: u8, dpi: i32, last: &mut Vec<R>) {
    let mut cuts = Vec::new();
    if field.w > 0 && field.h > 0 {
        for &(ov, mask) in overlays {
            if (mask & bit) == 0 || ov.w <= 0 || ov.h <= 0 { continue; }
            let x = field.x.max(ov.x);
            let y = field.y.max(ov.y);
            let w = field.right().min(ov.right()) - x;
            let h = field.bottom().min(ov.bottom()) - y;
            if w > 0 && h > 0 {
                cuts.push(r(px(x - field.x, dpi), px(y - field.y, dpi), px(w, dpi), px(h, dpi)));
            }
        }
    }
    if *last == cuts { return; }
    *last = cuts;
    unsafe {
        if last.is_empty() { SetWindowRgn(hwnd, null_mut(), 1); return; }
        let region = CreateRectRgn(0, 0, 32767, 32767);
        if region.is_null() { return; }
        for cut in last.iter() {
            let remove = CreateRectRgn(cut.x, cut.y, cut.right(), cut.bottom());
            if !remove.is_null() {
                CombineRgn(region, region, remove, RGN_DIFF);
                DeleteObject(remove);
            }
        }
        if SetWindowRgn(hwnd, region, 1) == 0 { DeleteObject(region); }
    }
}

impl App {
    // The desktop harness uses an isolated profile and never submits these drafts.
    pub(super) fn test_keyboard(&mut self, reference: bool) {
        use Action::{OskCandidate, OskKey};
        if !self.s.keyboard.error.is_empty() {
            self.test_errors.push(format!("IME error in {}: {}", self.test_step, self.s.keyboard.error));
            self.test_step = 56;
        }
        match self.test_step {
            50 => {
                self.key(VK_F8, 2);
                self.export_shot("v3-native-keyboard.png");
                if !self.s.keyboard.visible || !self.s.hits.iter().any(|(_, a)| *a == OskKey("key", 'a')) {
                    self.test_errors.push("F8 did not show clickable keys".into());
                }
                if !std::env::args().any(|arg| arg == "--test-ime") {
                    self.test_step = 56;
                    return;
                }
                self.set_draft("");
                for key in "nihao".chars() { self.invoke(OskKey("key", key)); }
            }
            51 => {
                if !self.s.keyboard.candidates.words.first().is_some_and(|word| word == "\u{4f60}\u{597d}") { return; }
                self.export_shot("v3-native-keyboard-candidates.png");
                self.invoke(OskCandidate(0));
            }
            52 => {
                if contents(self.edit) != "\u{4f60}\u{597d}" { return; }
                self.invoke(OskKey("mode", ' '));
                self.set_draft("🙂 old tail");
                unsafe { SendMessageW(self.edit, EM_SETSEL, 3, 6); }
                for key in "hel".chars() { self.invoke(OskKey("key", key)); }
            }
            53 => {
                if self.s.keyboard.candidates.preedit != "hel" { return; }
                let Some(word) = self.s.keyboard.candidates.words.first().cloned() else {
                    self.test_errors.push("Missing English predictions".into());
                    self.test_step = 56;
                    return;
                };
                self.invoke(OskCandidate(0));
                if contents(self.edit) != format!("🙂 {word} tail") {
                    self.test_errors.push("English completion overwrote surrounding text".into());
                }
                self.invoke(OskKey("mode", ' '));
                self.set_draft("🙂");
                self.invoke(OskKey("backspace", ' '));
                for key in "ha".chars() { self.invoke(OskKey("key", key)); }
            }
            54 => {
                if self.s.keyboard.candidates.preedit != "ha" { return; }
                self.export_shot("v3-native-keyboard-de.png");
                if contents(self.edit) != "ha" || self.s.keyboard.candidates.words.is_empty() {
                    self.test_errors.push(format!("German prediction or UTF-16 deletion failed: {:?}", contents(self.edit)));
                }
                self.invoke(OskKey("shift", ' '));
                self.invoke(OskKey("key", 'ß'));
                self.invoke(OskKey("mode", ' '));
            }
            55 => {
                if contents(self.edit) != "haẞ" || !self.s.keyboard.candidates.words.is_empty() {
                    self.test_errors.push(format!("Unexpected draft or stale German candidate after language change: {:?}", contents(self.edit)));
                }
            }
            _ => {
                if self.s.keyboard.visible { self.key(VK_ESCAPE, 2); }
                if self.s.keyboard.visible { self.test_errors.push("Escape did not dismiss keyboard".into()); }
                self.set_draft(if reference { "Draft survives the switch" } else { "" });
                self.navigate(Page::Code);
                self.test_step = 2;
                return;
            }
        }
        self.test_step += 1;
    }
}
