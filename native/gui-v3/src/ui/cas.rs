// SPDX-License-Identifier: GPL-3.0-or-later
use crate::{i18n::tr, paint::*, state::*, ui, ui_types::*};
use Action::*;

pub fn width(active: DockPanel, w: i32) -> i32 {
    match active {
        DockPanel::Cas => 500.min(if w < 880 { w } else { w * 47 / 100 }),
        DockPanel::None => 0,
        _ => 360.min(if w < 880 { w } else { w * 34 / 100 }),
    }
}

const EXAMPLES: [(&str, &str); 7] = [
    ("core.caspanel.559b3cec", "diff(sin(x^2), x)"),
    ("core.caspanel.b3e2659e", "integrate(x*exp(x), x)"),
    (
        "core.caspanel.c9fc06f2",
        "solve(x^3 - 6x^2 + 11x - 6 = 0, x)",
    ),
    ("core.caspanel.eb6a71d7", "factor(x^4 - 1)"),
    ("core.caspanel.0c010c02", "limit(sin(x)/x, x, 0)"),
    ("core.caspanel.c719b98a", "series(cos(x), x, 0, 6)"),
    ("core.caspanel.f1a2f6df", "eigenvalues([[4,1],[2,3]])"),
];
const TWO: [(&str, &str); 4] = [
    ("sin(x)", "sin(x)"),
    ("x² + y² = 9", "x^2+y^2=9"),
    ("∫ sin(x)", "Integral(sin(x),0,pi)"),
    ("△ ABC", "A=(-3,-2); B=(3,-2); C=(0,3); Polygon(A,B,C)"),
];
const THREE: [(&str, &str); 3] = [
    ("sin(x) cos(y)", "z=sin(x)*cos(y)"),
    ("x² + y² + z² = 9", "x^2+y^2+z^2=9"),
    ("(cos t, sin t, t)", "Curve(2*cos(t),2*sin(t),t/3,t,-9,9)"),
];

fn small(p: &mut Canvas, s: &mut State, c: Colors, b: R, action: Action, name: &str) {
    let hover = ui::link(s, b, action);
    if hover {
        p.round(b, 5, c.hover);
    }
    p.text(
        b,
        name,
        11,
        MEDIUM,
        if hover { c.accent } else { c.sub },
        CENTER,
    );
}

fn editor(p: &mut Canvas, s: &mut State, c: Colors, b: R, tab: u8) -> i32 {
    let slider = s.dock.cas.slider_editor;
    let target = if slider {
        InlineTarget::CasSlider
    } else {
        match tab {
            1 => InlineTarget::CasPlot2d,
            2 => InlineTarget::CasPlot3d,
            _ => InlineTarget::CasExpr,
        }
    };
    let val = if slider {
        "a, -5, 5, 0.1, 1".to_owned()
    } else {
        s.dock.cas.inputs[tab as usize].clone()
    };
    let focused = s.inline_target.as_ref() == Some(&target);
    let inp = r(b.x, b.y, b.w - 74, 34);
    p.panel(inp, 8, if focused { c.accent } else { c.line }, c.surface);
    if focused {
        s.set_inline(r(inp.x + 9, inp.y + 6, inp.w - 18, 22), c.surface);
    } else {
        let placeholder = match tab {
            1 => "sin(x); A=(2,1); Circle(A,2)",
            2 => "z = sin(x)*cos(y)",
            _ => tr("v3.ui.c4527859"),
        };
        ui::link(s, inp, InlineFocus(target, val.clone()));
        p.mono_text(
            inp.pad(7),
            if val.is_empty() { placeholder } else { &val },
            12,
            NORMAL,
            if val.is_empty() { c.muted } else { c.ink },
            LEFT,
        );
    }
    let label = if slider {
        tr("v3.cas.add")
    } else if tab == 0 {
        tr("core.caspanel.compute")
    } else {
        tr("v3.ui.f1930bc3")
    };
    ui::pill_btn(
        p,
        s,
        c,
        r(inp.right() + 6, b.y, 68, 34),
        CasEval,
        None,
        label,
        true,
    );
    let (mut x, mut y) = (b.x, b.y + 41);
    if slider {
        p.text(
            r(x, y, b.w - 28, 24),
            tr("v3.cas.sliderHelp"),
            11,
            NORMAL,
            c.muted,
            LEFT,
        );
        ui::icon_btn(p, s, c, r(b.right() - 24, y, 24, 24), CasAddSlider, "x", 13);
    } else {
        let examples: &[(&str, &str)] = match tab {
            1 => &TWO,
            2 => &THREE,
            _ => &EXAMPLES,
        };
        for &(key, expr) in examples {
            let label = if tab == 0 { tr(key) } else { key };
            let w = (p.width_of(label, 11, MEDIUM) + 20).min(b.w);
            if x + w > b.right() {
                x = b.x;
                y += 29;
            }
            let chip = r(x, y, w, 24);
            let hot = ui::link(s, chip, CasQuick(expr.into()));
            p.round(chip, 12, if hot { c.active } else { c.surface });
            p.text(
                chip,
                label,
                11,
                MEDIUM,
                if hot { c.accent } else { c.sub },
                CENTER,
            );
            x += w + 5;
        }
    }
    y + 32
}

pub fn render(p: &mut Canvas, s: &mut State, c: Colors, b: R) {
    let tab = s.dock.cas.tab;
    let tw = (b.w - 8) / 3;
    for (i, label) in [
        tr("v3.ui.3294fc7d"),
        tr("v3.ui.fc5b6585"),
        tr("v3.ui.36940cef"),
    ]
    .into_iter()
    .enumerate()
    {
        let area = r(b.x + i as i32 * (tw + 4), b.y, tw, 29);
        let hot = ui::link(s, area, CasTab(i as u8));
        if tab as usize == i {
            p.round(area, 7, c.active);
        } else if hot {
            p.round(area, 7, c.hover);
        }
        p.text(
            area,
            label,
            12,
            SEMIBOLD,
            if i == tab as usize { c.ink } else { c.sub },
            CENTER,
        );
    }
    let mut top = editor(p, s, c, r(b.x, b.y + 39, b.w, 68), tab);
    let cas = &s.dock.cas;
    if !cas.error.is_empty() {
        let h = p
            .prose(
                r(b.x + 8, top + 3, b.w - 16, 17),
                &cas.error,
                12,
                NORMAL,
                None,
            )
            .min(51);
        p.text(
            r(b.x + 8, top + 3, b.w - 16, h),
            &cas.error,
            12,
            NORMAL,
            c.danger,
            WRAP,
        );
        top += h + 10;
    } else if !cas.saved.is_empty() {
        p.text(
            r(b.x + 6, top, b.w - 12, 21),
            &cas.saved,
            11,
            NORMAL,
            c.sub,
            LEFT,
        );
        top += 25;
    }
    let bottom = b.bottom() - 38;
    let body = r(b.x, top, b.w, (bottom - top).max(0));
    s.dock.cas.plot = R::default();
    if tab == 0 {
        notebook(p, s, c, body);
    } else {
        graph(p, s, c, body);
    }
    let y = bottom + 9;
    p.fill(r(b.x, bottom, b.w, 1), c.line_light);
    let mut x = b.x;
    for (id, key, icon) in [
        ("open", "v3.cas.open", "folder-open"),
        ("save", "v3.cas.save", "device-floppy"),
    ] {
        let label = tr(key);
        let w = p.width_of(label, 12, MEDIUM) + 40;
        if b.w < 400 {
            ui::icon_btn(p, s, c, r(x, y, 28, 28), CasFile(id), icon, 16);
            x += 32;
        } else {
            ui::pill_btn(
                p,
                s,
                c,
                r(x, y, w, 28),
                CasFile(id),
                Some(icon),
                label,
                false,
            );
            x += w + 6;
        }
    }
    for (id, label) in [("latex", "TeX"), ("svg", "SVG"), ("png", "PNG")] {
        if (id == "svg" && tab != 1) || (id == "png" && tab == 0) {
            continue;
        }
        small(p, s, c, r(x, y, 38, 28), CasFile(id), label);
        x += 40;
    }
    let label = if s.dock.cas.confirm_clear {
        tr("v3.cas.confirm")
    } else if tab == 0 {
        tr("v3.cas.clear")
    } else {
        tr("v3.cas.clearScene")
    };
    let w = (p.width_of(label, 12, MEDIUM) + 22).min((b.right() - x).max(32));
    let area = r(b.right() - w, y, w, 28);
    if ui::link(s, area, CasClear) || s.dock.cas.confirm_clear {
        p.layer(area, 6, c.danger, 23);
    }
    p.text(area, label, 12, MEDIUM, c.danger, CENTER);
}

fn notebook(p: &mut Canvas, s: &mut State, c: Colors, b: R) {
    let scene = s.dock.cas.scene.clone();
    let scroll = s.dock.cas.scroll;
    let mut y = b.y - scroll;
    let start = s.hits.len();
    let w = b.w - 8;
    p.with_clip(b, |p| {
        if !scene.variables.is_empty() {
            let vars = scene.variables.join("    ·    ");
            let area = r(b.x + 8, y + 4, w - 16, 17);
            y += p.prose_face(area, &vars, 12, NORMAL, Some(c.sub), true) + 14;
        }
        if scene.history.is_empty() {
            p.icon("math", r(b.x + (w - 34) / 2, y + 46, 34, 34), c.muted);
            p.text(
                r(b.x + 16, y + 90, w - 32, 60),
                tr("v3.cas.empty"),
                13,
                NORMAL,
                c.muted,
                CENTER_WRAP,
            );
        }
        for h in &scene.history {
            let inner = w - 24;
            let input = r(b.x + 12, y + 11, inner - 76, 19);
            let input_h = p
                .prose_face(input, &h.input, 12, NORMAL, None, true)
                .max(22);
            let math = p.formula(&h.latex, true, 18, inner, c.ink);
            let out = r(b.x + 12, y + input_h + 21, inner, 22);
            let out_h = math.as_ref().map_or_else(
                || p.prose_face(out, &h.exact, 14, MEDIUM, None, true),
                |v| v.height.max(22),
            );
            let numeric = !h.numeric.is_empty() && h.numeric != h.exact;
            let mut after = out.y + out_h + if numeric { 26 } else { 5 };
            let expanded = s.dock.cas.expanded.contains(&h.id);
            let steps = h.steps.join("\n");
            let steps_rect = r(b.x + 12, after + 28, inner, 18);
            if !steps.is_empty() {
                after += 28;
                if expanded {
                    after += p.prose(steps_rect, &steps, 12, NORMAL, None) + 6;
                }
            }
            let bottom = after + 40;
            if y < b.bottom() && bottom > b.y {
                p.panel(r(b.x, y, w, bottom - y), 10, c.line, c.surface);
                p.prose_face(input, &h.input, 12, NORMAL, Some(c.sub), true);
                for (dim, x) in [(2, b.x + w - 76), (3, b.x + w - 42)] {
                    small(
                        p,
                        s,
                        c,
                        r(x, y + 8, 32, 24),
                        CasPlot(dim, h.exact.clone()),
                        if dim == 2 { "2D" } else { "3D" },
                    );
                }
                if let Some(f) = math {
                    p.draw_formula(&f, r(out.x, out.y, out.w, out_h));
                } else {
                    p.prose_face(out, &h.exact, 14, MEDIUM, Some(c.ink), true);
                }
                if numeric {
                    p.mono_text(
                        r(out.x, out.y + out_h + 3, inner, 22),
                        &format!("≈ {}", h.numeric),
                        12,
                        NORMAL,
                        c.sub,
                        LEFT,
                    );
                }
                if !steps.is_empty() {
                    let title = format!(
                        "{}  {} ({})",
                        if expanded { "⌄" } else { "›" },
                        tr("core.caspanel.13826d30"),
                        h.steps.len()
                    );
                    let rect = r(out.x, steps_rect.y - 28, inner, 27);
                    let hot = ui::link(s, rect, CasToggleSteps(h.id.clone()));
                    p.text(
                        rect,
                        &title,
                        12,
                        MEDIUM,
                        if hot { c.accent } else { c.sub },
                        LEFT,
                    );
                    if expanded {
                        p.prose(steps_rect, &steps, 12, NORMAL, Some(c.sub));
                    }
                }
                p.fill(r(out.x, after, inner, 1), c.line_light);
                small(
                    p,
                    s,
                    c,
                    r(out.x, after + 6, 72, 26),
                    InlineFocus(InlineTarget::CasExpr, h.input.clone()),
                    tr("v3.cas.edit"),
                );
                if !h.latex.is_empty() {
                    small(
                        p,
                        s,
                        c,
                        r(out.x + 77, after + 6, 92, 26),
                        CasCopy(h.latex.clone()),
                        tr("v3.cas.copyTex"),
                    );
                }
                ui::icon_btn(
                    p,
                    s,
                    c,
                    r(b.x + w - 38, after + 6, 26, 26),
                    CasCopy(h.exact.clone()),
                    "copy",
                    14,
                );
            }
            y = bottom + 9;
        }
    });
    ui::clip_hits(s, start, b);
    finish_scroll(p, s, c, b, y - b.y + scroll);
}

fn finish_scroll(p: &mut Canvas, s: &mut State, c: Colors, b: R, h: i32) {
    let cas = &mut s.dock.cas;
    cas.viewport = b;
    cas.limit = (h - b.h).max(0);
    cas.scroll = cas.scroll.clamp(0, cas.limit);
    if b.h > 24 {
        ui::panels::list_scrollbar(p, c, b, h, cas.scroll);
    }
}

fn graph(p: &mut Canvas, s: &mut State, c: Colors, b: R) {
    let tab = s.dock.cas.tab;
    let scene = s.dock.cas.scene.clone();
    let visible = |o: &&CasObject| o.kind.ends_with("3d") == (tab == 2);
    let count = scene.objects.iter().filter(visible).count() + scene.sliders.len();
    let list_h = ((count as i32 * 35 + 8).min(b.h * 38 / 100)).max(8);
    let available = (b.h - 47 - list_h).max(0);
    let graph = if tab == 1 {
        // Equal units on both axes. Preserve the requested world rectangle.
        let [x0, x1, y0, y1] = s.dock.cas.bounds;
        let ratio = ((x1 - x0) / (y1 - y0)).clamp(0.01, 100.);
        let h = (10. + f64::from(b.w - 10) / ratio).round() as i32;
        let w = (10. + f64::from(available - 10) * ratio).round() as i32;
        let w = w.clamp(0, b.w);
        r(b.x + (b.w - w) / 2, b.y, w, h.min(available))
    } else {
        r(b.x, b.y, b.w, available)
    };
    let plot = graph.pad(5);
    s.dock.cas.plot = plot;
    if graph.h >= 64 {
        p.panel(graph, 9, c.line, c.surface);
        p.cas_graph(plot, &s.dock.cas, c);
        let hot = ui::link(s, plot, CasGraph);
        if !scene.objects.iter().filter(visible).any(|o| o.visible) {
            let label = if tab == 1 {
                tr("v3.cas.empty2d")
            } else {
                tr("v3.cas.empty3d")
            };
            let w = (p.width_of(label, 13, MEDIUM) + 24).min(plot.w - 6);
            let box_rect = r(plot.x + (plot.w - w) / 2, plot.y + plot.h / 2 - 16, w, 32);
            p.round(box_rect, 8, c.bg);
            p.text(box_rect, label, 13, MEDIUM, c.sub, CENTER);
        }
        let note = if tab == 2 {
            format!(
                "{}   {:.0}%",
                tr("v3.cas.orbit"),
                s.dock.cas.space[6] * 100.
            )
        } else if hot {
            let [x, y] = s.dock.cas.coords(s.mouse.0, s.mouse.1);
            format!("x {}    y {}", cas_number(x), cas_number(y))
        } else {
            tr("core.caspanel.28fe750b").to_owned()
        };
        let a = r(
            plot.x + 4,
            plot.y + 4,
            (p.width_of(&note, 11, NORMAL) + 14).min(plot.w - 8),
            20,
        );
        p.layer(a, 5, c.bg, 228);
        p.text(a, &note, 11, NORMAL, c.sub, CENTER);
    }
    let y = graph.bottom() + 6;
    ui::icon_btn(p, s, c, r(b.x, y, 28, 28), CasZoom(80), "zoom-in", 16);
    ui::icon_btn(
        p,
        s,
        c,
        r(b.x + 32, y, 28, 28),
        CasZoom(125),
        "zoom-out",
        16,
    );
    small(
        p,
        s,
        c,
        r(b.x + 64, y, 90, 28),
        CasResetView,
        tr("core.caspanel.89c9eeaf"),
    );
    ui::pill_btn(
        p,
        s,
        c,
        r(b.right() - 104, y, 104, 28),
        CasAddSlider,
        Some("plus"),
        tr("v3.cas.slider"),
        false,
    );
    let list = r(b.x, y + 35, b.w, (b.bottom() - y - 35).max(0));
    let start = s.hits.len();
    let scroll = s.dock.cas.scroll;
    let mut y = list.y - scroll;
    let end = list.right() - 10;
    p.with_clip(list, |p| {
        for (i, sl) in scene.sliders.iter().enumerate() {
            let value = match &s.dock.cas.drag {
                Some(CasDrag::Slider(current, _)) if sl.name == current.name => current.value,
                _ => sl.value,
            };
            let ratio = (value - sl.min) / (sl.max - sl.min).max(1e-12);
            let a = r(list.x + 124, y + 3, list.w - 178, 26);
            if y + 34 > list.y && y < list.bottom() {
                let title = format!("{} = {}", sl.name, cas_number(value));
                p.mono_text(r(list.x + 6, y, 108, 32), &title, 12, MEDIUM, c.ink, LEFT);
                ui::link(s, a, Action::CasSlider(i));
                p.progress_bar(r(a.x, a.y + 11, a.w, 5), ratio as f32, c.line, c.accent);
                p.round(
                    r(a.x + (ratio * f64::from(a.w)) as i32 - 7, a.y + 6, 14, 14),
                    7,
                    c.accent,
                );
                ui::icon_btn(
                    p,
                    s,
                    c,
                    r(end - 24, y + 4, 24, 24),
                    CasRemoveSlider(sl.name.clone()),
                    "x",
                    13,
                );
            }
            y += 35;
        }
        for obj in scene.objects.iter().filter(visible) {
            if y + 34 > list.y && y < list.bottom() {
                let color = parse_hex_color(&obj.color).unwrap_or(c.accent);
                let ink = if obj.visible { c.ink } else { c.muted };
                let dot = r(list.x + 3, y + 4, 25, 25);
                let next = [
                    "#e5488b", "#3984e4", "#20ab8b", "#d97706", "#8b5cf6", "#19a5ce",
                ];
                let idx = next
                    .iter()
                    .position(|&v| v == obj.color)
                    .map_or(0, |i| (i + 1) % next.len());
                let hot = ui::link(
                    s,
                    dot,
                    CasStyle(obj.id.clone(), "color".into(), next[idx].into()),
                );
                p.round(dot.pad(if hot { 4 } else { 6 }), 9, color);
                let invalid = obj.visible
                    && obj.paths.is_empty()
                    && obj.mesh.is_empty()
                    && obj.markers.is_empty();
                let label = if !obj.error.is_empty() {
                    format!("{} · {}", obj.label, obj.error)
                } else if invalid {
                    format!("{} · {}", obj.label, tr("v3.cas.noSample"))
                } else {
                    obj.label.clone()
                };
                p.text(
                    r(list.x + 33, y, list.w - 139, 32),
                    &label,
                    12,
                    NORMAL,
                    if invalid { c.danger } else { ink },
                    LEFT,
                );
                if obj.kind != "point" && tab == 1 {
                    small(
                        p,
                        s,
                        c,
                        r(end - 90, y + 3, 28, 26),
                        CasStyle(obj.id.clone(), "dashed".into(), (!obj.dashed).to_string()),
                        if obj.dashed { "– –" } else { "──" },
                    );
                }
                ui::icon_btn(
                    p,
                    s,
                    c,
                    r(end - 59, y + 3, 26, 26),
                    CasStyle(obj.id.clone(), "visible".into(), (!obj.visible).to_string()),
                    if obj.visible { "eye" } else { "eye-off" },
                    15,
                );
                ui::icon_btn(
                    p,
                    s,
                    c,
                    r(end - 28, y + 3, 26, 26),
                    CasDelete(obj.id.clone()),
                    "trash",
                    14,
                );
                p.fill(r(list.x + 5, y + 33, list.w - 16, 1), c.line_light);
            }
            y += 35;
        }
    });
    ui::clip_hits(s, start, list);
    finish_scroll(p, s, c, list, y - list.y + scroll);
}
