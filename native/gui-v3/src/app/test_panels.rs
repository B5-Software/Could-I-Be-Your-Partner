// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;
use crate::{state::TerminalItem, ui_types::DockPanel};

impl App {
    pub(super) fn test_terminal_pages(&mut self) {
        let saved = std::mem::take(&mut self.s.terminals);
        let current = self.s.terminal_selected.clone();
        self.s.terminals = (0..24)
            .map(|n| TerminalItem {
                id: n.to_string(),
                title: format!("PowerShell / {}", n + 1),
                ..Default::default()
            })
            .collect();
        self.s.terminal_selected = "0".into();
        self.export_shot("v3-native-terminal-many.png");
        let next = self.s.hits.iter().find_map(|(b, a)| match a {
            Action::TerminalSelect(id) if b.w == 27 => Some(id.clone()),
            _ => None,
        });
        if let Some(id) = next {
            self.s.terminal_selected = id.clone();
            self.export_shot("v3-native-terminal-next.png");
            if !self
                .s
                .hits
                .iter()
                .any(|(b, a)| b.w > 27 && a == &Action::TerminalSelect(id.clone()))
                || !self
                    .s
                    .hits
                    .iter()
                    .any(|(b, a)| b.w == 27 && a == &Action::TerminalSelect("0".into()))
            {
                self.test_errors
                    .push("Missing active or previous terminal tab on page 2".into());
            }
        } else {
            self.test_errors
                .push("Missing terminal page controls".into());
        }
        self.s.terminal_selected = current;
        self.s.terminals = saved;
    }

    pub(super) fn test_panels(&mut self) {
        if self.test_step > 60 && !self.s.dock.cas.error.is_empty() {
            self.test_errors.push(format!(
                "CAS step {}: {}",
                self.test_step, self.s.dock.cas.error
            ));
            self.test_step = 67;
        }
        match self.test_step {
            60 => {
                self.invoke(Action::InlineFocus(
                    InlineTarget::SessionTitle,
                    self.s.title.clone(),
                ));
                change(self.inline, "CAS notebook");
                self.handle(WM_LBUTTONDOWN, 0, 1 + (74 << 16));
                self.down = None;
                if self.s.title != "CAS notebook" || self.s.inline_target.is_some() {
                    self.test_errors
                        .push("Click outside did not save the title".into());
                }
                self.invoke(Action::DockOpen(DockPanel::Cas));
                self.test_step = 61;
            }
            61 => {
                if self.s.dock.cas.stamp == 0 {
                    return;
                }
                self.invoke(Action::CasQuick("diff(sin(x^2),x)".into()));
                self.test_step = 62;
            }
            62 => {
                if self.s.dock.cas.scene.history.is_empty() {
                    return;
                }
                let entry = &self.s.dock.cas.scene.history[0];
                if !entry.exact.contains("cos") || entry.steps.is_empty() {
                    self.test_errors.push("Missing derivative".into());
                }
                self.invoke(Action::CasToggleSteps(entry.id.clone()));
                self.invoke(Action::CasQuick("integrate(x^2, x, 0, 1)".into()));
                self.test_step = 63;
            }
            63 => {
                if self.s.dock.cas.scene.history.len() < 2 {
                    return;
                }
                self.export_shot("v3-native-cas.png");
                self.invoke(Action::CasTab(1));
                self.invoke(Action::CasAddSlider);
                self.invoke(Action::CasEval);
                self.test_step = 64;
            }
            64 => {
                if self.s.dock.cas.scene.sliders.is_empty() {
                    return;
                }
                self.invoke(Action::CasQuick(
                    "a*sin(x); A=(2,1); Circle(A,2); x^2/16+y^2/4=1".into(),
                ));
                self.test_step = 65;
            }
            65 => {
                if self.s.dock.cas.scene.objects.len() != 4 {
                    return;
                }
                if self.s.dock.cas.scene.objects[3].paths.len() < 25 {
                    self.test_errors.push("Missing implicit plot".into());
                }
                self.export_shot("v3-native-cas-plane.png");
                let panel = &self.s.dock.cas;
                let [a, b, c, d] = panel.bounds;
                if ((b - a) / f64::from(panel.plot.w) - (d - c) / f64::from(panel.plot.h)).abs()
                    > 0.0005
                {
                    self.test_errors
                        .push("CAS axis scaling distorted circles".into());
                }
                if let Some(root) = &self.profile_dir
                    && !Canvas::export_plot(
                        panel,
                        &root.join("v3-native-cas-export.png"),
                        colors(self.s.dark),
                    )
                {
                    self.test_errors.push("CAS PNG export failed".into());
                }
                self.invoke(Action::CasPlot(3, "z=2*sin(x)*cos(y)".into()));
                self.test_step = 66;
            }
            66 => {
                if self.s.dock.cas.scene.objects.len() < 5 {
                    return;
                }
                if self.s.dock.cas.scene.objects[4].mesh.len() < 500 {
                    self.test_errors.push("Missing surface mesh".into());
                }
                self.export_shot("v3-native-cas-space.png");
                let plot = self.s.dock.cas.plot;
                let before = self.s.dock.cas.space;
                let (x, y) = (plot.x + plot.w / 2, plot.y + plot.h / 2);
                self.down = self.s.hit(x, y);
                if !self.cas_start_drag(x, y)
                    || !self.cas_move(x + 45, y + 15)
                    || before[4] == self.s.dock.cas.space[4]
                {
                    self.test_errors.push("CAS view cannot rotate".into());
                }
                self.cas_finish_drag();
                self.test_step = 67;
            }
            _ => {
                self.invoke(Action::DockMinimize);
                self.s
                    .dock
                    .minimized
                    .extend([DockPanel::Spreadsheet, DockPanel::Canvas]);
                self.export_shot("v3-native-minimized.png");
                self.s.dock.minimized.clear();
                self.open_modal(Modal::MessageManager);
                self.test_step = 10;
            }
        }
    }
}
