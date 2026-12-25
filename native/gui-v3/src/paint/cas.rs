// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;
use crate::ui_types::{CasObject, CasPanel};

#[derive(PartialEq)]
struct Key {
    stamp: u64,
    size: (i32, i32, i32),
    colors: (Ink, Ink, Ink),
    bounds: [f64; 4],
    space: Option<[f64; 7]>,
}

pub(super) struct Graph {
    key: Key,
    map: sk::Pixmap,
}

fn paint(ink: Ink, a: u8) -> sk::Paint<'static> {
    let mut p = sk::Paint {
        anti_alias: true,
        ..Default::default()
    };
    p.set_color_rgba8(ink as u8, (ink >> 8) as u8, (ink >> 16) as u8, a);
    p
}

fn mark(map: &mut sk::Pixmap, x: f32, y: f32, radius: f32, ink: Ink) {
    if let Some(dot) = sk::PathBuilder::from_circle(x, y, radius) {
        map.fill_path(
            &dot,
            &paint(ink, 255),
            sk::FillRule::Winding,
            sk::Transform::identity(),
            None,
        );
    }
}

fn stroke(map: &mut sk::Pixmap, path: &sk::Path, color: Ink, width: f32, dash: bool) {
    let style = sk::Stroke {
        width,
        line_cap: sk::LineCap::Round,
        line_join: sk::LineJoin::Round,
        dash: if dash {
            sk::StrokeDash::new(vec![width * 3., width * 2.], 0.)
        } else {
            None
        },
        ..Default::default()
    };
    map.stroke_path(
        path,
        &paint(color, 255),
        &style,
        sk::Transform::identity(),
        None,
    );
}

fn plane(map: &mut sk::Pixmap, panel: &CasPanel, c: Colors, d: f32) {
    let [x0, x1, y0, y1] = panel.bounds;
    let (w, h) = (map.width() as f64, map.height() as f64);
    let project = |p: &[f64; 2]| {
        (
            ((p[0] - x0) * w / (x1 - x0)).clamp(-4. * w, 5. * w) as f32,
            ((y1 - p[1]) * h / (y1 - y0)).clamp(-4. * h, 5. * h) as f32,
        )
    };
    for obj in &panel.scene.objects {
        if !obj.visible || obj.kind.ends_with("3d") {
            continue;
        }
        let ink = parse_hex_color(&obj.color).unwrap_or(c.accent);
        let mut pb = sk::PathBuilder::new();
        for line in &obj.paths {
            let Some(start) = line.first() else {
                continue;
            };
            let (sx, sy) = project(start);
            pb.move_to(sx, sy);
            let mut last = (sx, sy);
            for p in &line[1..] {
                let (x, y) = project(p);
                if (x - last.0).abs() + (y - last.1).abs() < 0.15 {
                    continue;
                }
                pb.line_to(x, y);
                last = (x, y);
            }
            if obj.kind == "vector" {
                let angle = (sy - last.1).atan2(sx - last.0);
                for offset in [-0.46, 0.46] {
                    pb.move_to(last.0, last.1);
                    pb.line_to(
                        last.0 + 10. * d * (angle + offset).cos(),
                        last.1 + 10. * d * (angle + offset).sin(),
                    );
                }
            }
        }
        if let Some(path) = pb.finish() {
            if matches!(obj.kind.as_str(), "integral" | "polygon") {
                map.fill_path(
                    &path,
                    &paint(ink, (obj.alpha.clamp(0., 1.) * 255.) as u8),
                    sk::FillRule::EvenOdd,
                    sk::Transform::identity(),
                    None,
                );
            }
            stroke(map, &path, ink, obj.width.clamp(0.6, 9.) * d, obj.dashed);
        }
        for pt in &obj.markers {
            let (x, y) = project(pt);
            if x < 0. || x > w as f32 || y < 0. || y > h as f32 {
                continue;
            }
            let radius = if obj.kind == "point" { 4.3 } else { 2.9 };
            mark(map, x, y, (radius + 1.) * d, c.surface);
            mark(map, x, y, radius * d, ink);
        }
    }
}

struct Projector {
    yaw: (f32, f32),
    pitch: (f32, f32),
    origin: [f32; 2],
    centre: [f32; 2],
    scale: f32,
}
impl Projector {
    fn new(panel: &CasPanel, w: f32, h: f32) -> Self {
        let [a, b, c, d, yaw, pitch, zoom] = panel.space;
        let span = (b - a).max(d - c).max(0.0001) as f32;
        Self {
            yaw: (yaw as f32).sin_cos(),
            pitch: (pitch as f32).sin_cos(),
            origin: [w / 2., h / 2.],
            centre: [((a + b) * 0.5) as f32, ((c + d) * 0.5) as f32],
            scale: w.min(h) * 0.78 * zoom.clamp(0.1, 20.) as f32 / span,
        }
    }
    fn project(&self, [x, y, z]: [f32; 3]) -> [f32; 3] {
        let (x, y) = (x - self.centre[0], y - self.centre[1]);
        let (s, c) = self.yaw;
        let (sp, cp) = self.pitch;
        let (x, y) = (x * c - y * s, x * s + y * c);
        [
            self.origin[0] + x * self.scale,
            self.origin[1] - (z * cp + y * sp) * self.scale,
            z * sp - y * cp,
        ]
    }
}

fn space(map: &mut sk::Pixmap, panel: &CasPanel, c: Colors, dpi: f32) {
    let [a, b, c0, d, ..] = panel.space.map(|n| n as f32);
    let pr = Projector::new(panel, map.width() as f32, map.height() as f32);
    let mut grid = sk::PathBuilder::new();
    for i in 0..=10 {
        let (x, y) = (a + (b - a) * i as f32 / 10., c0 + (d - c0) * i as f32 / 10.);
        for [p, q] in [[[a, y, 0.], [b, y, 0.]], [[x, c0, 0.], [x, d, 0.]]] {
            let [x, y, _] = pr.project(p);
            grid.move_to(x, y);
            let [x, y, _] = pr.project(q);
            grid.line_to(x, y);
        }
    }
    if let Some(path) = grid.finish() {
        stroke(map, &path, c.line, 0.75 * dpi, false);
    }
    for (axis, ink) in [
        ([[a, 0., 0.], [b, 0., 0.]], 0xe26765),
        ([[0., c0, 0.], [0., d, 0.]], 0x22a887),
        ([[0., 0., (a - b) / 2.], [0., 0., (b - a) / 2.]], 0x5891e7),
    ] {
        let mut pb = sk::PathBuilder::new();
        let [x, y, _] = pr.project(axis[0]);
        let [u, v, _] = pr.project(axis[1]);
        pb.move_to(x, y);
        pb.line_to(u, v);
        if let Some(path) = pb.finish() {
            stroke(map, &path, ink, 1.4 * dpi, false);
        }
    }
    // Sort together across solids, not just within each individual mesh.
    let mut faces: Vec<(f32, &CasObject, &[[f32; 3]])> = vec![];
    for o in &panel.scene.objects {
        if !o.visible {
            continue;
        }
        for face in &o.mesh {
            let z = face.iter().map(|p| pr.project(*p)[2]).sum::<f32>() / face.len() as f32;
            faces.push((z, o, face));
        }
    }
    faces.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    for (_, obj, face) in faces {
        let color = parse_hex_color(&obj.color).unwrap_or(c.accent);
        let [x, y, _] = pr.project(face[0]);
        if face.len() == 1 {
            mark(map, x, y, 4.5 * dpi, color);
            continue;
        }
        let mut pb = sk::PathBuilder::new();
        pb.move_to(x, y);
        for p in &face[1..] {
            let [u, v, _] = pr.project(*p);
            pb.line_to(u, v);
        }
        if face.len() > 2 {
            pb.close();
        }
        let Some(path) = pb.finish() else {
            continue;
        };
        if face.len() == 2 {
            stroke(
                map,
                &path,
                color,
                obj.width.clamp(0.7, 10.) * dpi,
                obj.dashed,
            );
        } else {
            let (p, q, r) = (face[0], face[1], face[2]);
            let u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
            let v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
            let n = [
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            ];
            let light = (n[0] * 0.35 + n[1] * 0.52 + n[2] * 0.78).abs()
                / n[0].hypot(n[1]).hypot(n[2]).max(1e-9);
            let surface = mix_color(color, 0xffffff, light * 0.44);
            map.fill_path(
                &path,
                &paint(surface, 226),
                sk::FillRule::Winding,
                sk::Transform::identity(),
                None,
            );
            stroke(map, &path, mix_color(color, c.ink, 0.16), 0.68 * dpi, false);
        }
    }
}

pub fn number(value: f64) -> String {
    if value.abs() < 1e-12 {
        return "0".into();
    }
    if value.abs() < 0.001 || value.abs() >= 100000. {
        return format!("{value:.2e}");
    }
    format!("{value:.4}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .into()
}

fn ticks(start: f64, end: f64, available: i32) -> Vec<(f64, i32)> {
    let ideal = (end - start) / f64::from((available / 62).max(2));
    if !ideal.is_finite() || ideal <= 0. {
        return vec![];
    }
    let scale = 10f64.powf(ideal.log10().floor());
    let step = [1., 2., 5., 10.]
        .into_iter()
        .map(|s| s * scale)
        .find(|s| *s >= ideal)
        .unwrap_or(ideal);
    let first = (start / step).ceil() * step;
    (0..80)
        .map(|n| first + f64::from(n) * step)
        .take_while(|&v| v <= end)
        .map(|v| {
            (
                v,
                ((v - start) * f64::from(available) / (end - start)).round() as i32,
            )
        })
        .collect()
}

impl Canvas {
    pub fn cas_graph(&mut self, area: R, cas: &CasPanel, c: Colors) {
        let rect = self.rect(area);
        let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
        if area.w < 64 || area.h < 64 || w <= 0 || h <= 0 {
            return;
        }
        let key = Key {
            stamp: cas.stamp,
            size: (w, h, self.dpi),
            colors: (c.bg, c.line, c.accent),
            bounds: cas.bounds,
            space: (cas.tab == 2).then_some(cas.space),
        };
        self.with_clip(area, |p| {
            let [a, b, c0, d] = cas.bounds;
            if cas.tab == 1 && b > a && d > c0 {
                let x_ticks = ticks(a, b, area.w);
                let y_ticks = ticks(c0, d, area.h);
                let x_axis = area.x + ((-a / (b - a) * area.w as f64) as i32).clamp(4, area.w - 44);
                let y_axis = area.y + ((d / (d - c0) * area.h as f64) as i32).clamp(2, area.h - 18);
                for &(v, dx) in &x_ticks {
                    p.fill(
                        r(area.x + dx, area.y, 1, area.h),
                        if v.abs() < 1e-10 {
                            c.muted
                        } else {
                            c.line_light
                        },
                    );
                }
                for &(v, dy) in &y_ticks {
                    p.fill(
                        r(area.x, area.bottom() - dy, area.w, 1),
                        if v.abs() < 1e-10 {
                            c.muted
                        } else {
                            c.line_light
                        },
                    );
                }
                for (v, dx) in x_ticks {
                    if dx > 12 && dx < area.w - 12 && v.abs() > 1e-10 {
                        p.mono_text(
                            r(area.x + dx - 29, y_axis + 1, 58, 15),
                            &number(v),
                            10,
                            NORMAL,
                            c.muted,
                            CENTER,
                        );
                    }
                }
                for (v, dy) in y_ticks {
                    if dy > 7 && dy < area.h - 7 {
                        p.mono_text(
                            r(x_axis + 5, area.bottom() - dy - 8, 58, 16),
                            &number(v),
                            10,
                            NORMAL,
                            c.muted,
                            LEFT,
                        );
                    }
                }
            }
            let graph = if let Some(g) = p.graph.take().filter(|g| g.key == key) {
                g
            } else {
                let Some(mut map) = sk::Pixmap::new(w as u32, h as u32) else {
                    return;
                };
                let dpi = p.dpi as f32 / 96.;
                if cas.tab == 2 {
                    space(&mut map, cas, c, dpi);
                } else {
                    plane(&mut map, cas, c, dpi);
                }
                Graph { key, map }
            };
            p.blit_pixmap_premul(&graph.map, rect.left, rect.top);
            p.graph = Some(graph);
        });
    }
}

impl Canvas {
    pub fn export_plot(cas: &CasPanel, path: &std::path::Path, c: Colors) -> bool {
        let (w, h) = (cas.plot.w, cas.plot.h);
        if w < 64 || h < 64 {
            return false;
        }
        let Some(mut p) = Self::new(w * 2, h * 2, 192) else {
            return false;
        };
        let area = r(0, 0, w, h);
        p.fill(area, c.surface);
        p.cas_graph(area, cas, c);
        p.save(&path.to_string_lossy()).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pan_and_zoom_keep_the_point_under_the_cursor() {
        let mut cas = CasPanel {
            plot: r(200, 80, 400, 260),
            bounds: crate::ui_types::CAS_BOUNDS,
            tab: 1,
            ..Default::default()
        };
        let point = cas.coords(386, 170);
        cas.zoom(0.8, 386, 170);
        assert!(
            cas.coords(386, 170)
                .iter()
                .zip(point)
                .all(|(a, b)| (a - b).abs() < 1e-10)
        );
        assert!(ticks(-2.4, 4.9, 400).len() >= 3);
    }
}
