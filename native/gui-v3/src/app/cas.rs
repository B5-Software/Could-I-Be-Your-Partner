// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;
use crate::ui_types::{CasDrag, CasSlider, DockPanel};

impl App {
    pub(super) fn cas_editing(&self) -> bool {
        matches!(
            self.s.inline_target,
            Some(
                InlineTarget::CasExpr
                    | InlineTarget::CasSlider
                    | InlineTarget::CasPlot2d
                    | InlineTarget::CasPlot3d
            )
        )
    }
    pub(super) fn cas_blur(&mut self) {
        if !self.cas_editing() {
            return;
        }
        if self.s.inline_target != Some(InlineTarget::CasSlider) {
            let cas = &mut self.s.dock.cas;
            cas.inputs[cas.tab as usize] = contents(self.inline);
        }
        self.s.inline_target = None;
        self.s.dock.cas.slider_editor = false;
    }
    pub(super) fn cas_submit(&mut self, tab: u8, text: String) {
        if text.is_empty() {
            return;
        }
        self.s.dock.cas.inputs[tab as usize] = text.clone();
        self.s.dock.cas.tab = tab;
        self.s.dock.cas.error.clear();
        if tab == 0 {
            self.send_raw(json!({"op":"cas_eval","expr":text}));
        } else {
            self.send_raw(json!({"op":"cas_plot","dim":tab+1,"expr":text}));
        }
    }

    pub(super) fn cas_slider(&mut self, input: &str) {
        let mut fields = input
            .split([',', '，', ' ', '\t'])
            .filter(|x| !x.is_empty());
        let name = fields.next().unwrap_or_default();
        let args = fields
            .map(str::parse::<f64>)
            .collect::<Result<Vec<_>, _>>()
            .unwrap_or_default();
        let valid = matches!(args.as_slice(),[min,max,step,value] if min<max && *step>0. && value>=min && value<=max)
            && args.iter().all(|n| n.is_finite())
            && !name.is_empty()
            && !name.starts_with(|c: char| c.is_numeric())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !valid {
            self.s.dock.cas.error = tr("v3.cas.sliderHelp").into();
            self.invoke(Action::InlineFocus(InlineTarget::CasSlider, input.into()));
            return;
        }
        self.s.dock.cas.slider_editor = false;
        self.send_raw(json!({"op":"cas_slider","slider":{"name":name,"min":args[0],"max":args[1],"step":args[2],"value":args[3]}}));
    }

    pub(super) fn cas_view(&mut self) {
        if self.s.dock.cas.tab == 2 {
            let [_, _, _, _, yaw, pitch, zoom] = self.s.dock.cas.space;
            self.send_raw(
                json!({"op":"cas_viewport","viewport3d":{"yaw":yaw,"pitch":pitch,"zoom":zoom}}),
            );
        } else {
            let [a, b, c, d] = self.s.dock.cas.bounds;
            self.send_raw(
                json!({"op":"cas_viewport","viewport2d":{"xMin":a,"xMax":b,"yMin":c,"yMax":d}}),
            );
        }
    }

    pub(super) fn cas_wheel(&mut self, delta: i32) -> bool {
        let (x, y) = self.s.mouse;
        if self.s.dock.active != DockPanel::Cas
            || self.s.showing_overlay()
            || !self.s.dock.cas.plot.hit(x, y)
        {
            return false;
        }
        self.s
            .dock
            .cas
            .zoom(0.82f64.powf(f64::from(delta) / 120.), x, y);
        unsafe {
            SetTimer(self.hwnd, CAS_VIEW, 90, None);
        }
        self.request_frame();
        true
    }
    pub(super) fn cas_start_drag(&mut self, x: i32, y: i32) -> bool {
        if self.s.dock.active != DockPanel::Cas || self.s.showing_overlay() {
            return false;
        }
        let cas = &mut self.s.dock.cas;
        let drag = match self.down {
            Some(Action::CasGraph) => CasDrag::Graph(x, y),
            Some(Action::CasSlider(i)) => {
                let Some(sl) = cas.scene.sliders.get(i) else {
                    return false;
                };
                let Some(&(rect, _)) = self
                    .s
                    .hits
                    .iter()
                    .find(|(b, a)| *a == Action::CasSlider(i) && b.hit(x, y))
                else {
                    return false;
                };
                CasDrag::Slider(sl.clone(), rect)
            }
            _ => return false,
        };
        cas.drag = Some(drag);
        self.down = None;
        self.s.anim.clear_scroll();
        unsafe {
            SetCapture(self.hwnd);
        }
        self.cas_move(x, y)
    }
    pub(super) fn cas_move(&mut self, x: i32, y: i32) -> bool {
        let cas = &mut self.s.dock.cas;
        match cas.drag.as_mut() {
            None => return false,
            Some(CasDrag::Graph(px, py)) => {
                let (dx, dy) = (f64::from(x - *px), f64::from(y - *py));
                (*px, *py) = (x, y);
                if cas.tab == 2 {
                    cas.space[4] += dx * 0.012;
                    cas.space[5] = (cas.space[5] - dy * 0.012).clamp(-1.56, 1.56);
                } else {
                    let [a, b, c, d] = cas.bounds;
                    let u = dx * (b - a) / f64::from(cas.plot.w.max(1));
                    let v = dy * (d - c) / f64::from(cas.plot.h.max(1));
                    cas.bounds = [a - u, b - u, c + v, d + v];
                }
            }
            Some(CasDrag::Slider(sl, rect)) => {
                sl.value = slider_value(sl, f64::from(x - rect.x) / f64::from(rect.w.max(1)));
            }
        }
        self.s.mouse = (x, y);
        self.request_frame();
        true
    }
    pub(super) fn cas_finish_drag(&mut self) {
        match self.s.dock.cas.drag.take() {
            Some(CasDrag::Slider(sl, _)) => {
                self.send_raw(json!({"op":"cas_slider","slider":sl}));
            }
            Some(CasDrag::Graph(..)) => self.cas_view(),
            None => return,
        }
        unsafe {
            ReleaseCapture();
        }
        self.request_frame();
    }
    pub(super) fn cas_file(&mut self, kind: &str) {
        match kind {
            "open" => {
                if let Some(path) = rfd::FileDialog::new()
                    .add_filter("CIBYP-CAS", &["json"])
                    .pick_file()
                {
                    self.send_raw(json!({"op":"cas_open","path":path}));
                }
            }
            "png" => {
                if let Some(path) = rfd::FileDialog::new()
                    .add_filter("PNG", &["png"])
                    .set_file_name("CIBYP-CAS.png")
                    .save_file()
                {
                    let c = colors_with_background(self.s.dark, self.s.accent, self.s.bg_color);
                    let ok = Canvas::export_plot(&self.s.dock.cas, &path, c);
                    if ok {
                        self.s.dock.cas.saved = path.to_string_lossy().into_owned();
                    } else {
                        self.s.dock.cas.error = tr("v3.cas.saveFailed").into();
                    }
                }
            }
            "save" => {
                self.send_raw(json!({"op":"cas_save","workspace":self.s.workspace}));
            }
            _ => {
                self.send_raw(
                    json!({"op":"cas_export","format":kind,"workspace":self.s.workspace}),
                );
            }
        }
    }
}

fn slider_value(sl: &CasSlider, position: f64) -> f64 {
    let step = sl.step.max(1e-9);
    let v = (position.clamp(0., 1.) * (sl.max - sl.min) / step).round() * step + sl.min;
    ((v * 1e10).round() / 1e10).clamp(sl.min, sl.max)
}
