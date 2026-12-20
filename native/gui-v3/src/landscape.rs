// SPDX-License-Identifier: GPL-3.0-or-later
//! Procedural ink landscape. Generated only when the welcome illustration's
//! dimensions or palette change. Fixed seed keeps the shoreline still on resize.
use resvg::tiny_skia::Pixmap;

/// Keep the standalone and shared welcome screens on the same original artwork.
pub fn export(dir: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    for (name, dark) in [("alpine-day.png", false), ("alpine-night.png", true)] {
        let mut image = render(1280, 320, dark);
        let mut encoder = png::Encoder::new(
            std::fs::File::create(dir.join(name))?,
            image.width(),
            image.height(),
        );
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut rgb = Vec::with_capacity(1280 * 320 * 3);
        for [b, g, r, _] in image.data_mut().as_chunks::<4>().0 {
            rgb.extend_from_slice(&[*r, *g, *b]);
        }
        encoder.write_header()?.write_image_data(&rgb)?;
    }
    Ok(())
}
type Rgb = [f32; 3];
fn rgb(c: u32) -> Rgb {
    [(c >> 16) as f32, ((c >> 8) & 255) as f32, (c & 255) as f32]
}
fn mix(a: Rgb, b: Rgb, k: f32) -> Rgb {
    let t = k.clamp(0., 1.);
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
}
fn rand(seed: i32) -> f32 {
    let mut n = (seed as u32).wrapping_mul(0x9e3779b9);
    n ^= n >> 16;
    n = n.wrapping_mul(0x7feb352d);
    n ^= n >> 15;
    (n as f32 / u32::MAX as f32) - 0.5
}
fn noise(x: f32) -> f32 {
    let n = x.floor() as i32;
    let f = x - n as f32;
    rand(n) + (rand(n + 1) - rand(n)) * f
}
fn edge(x: f32, seed: f32) -> f32 {
    let t = seed + x;
    0.6 * noise(t * 14.)
        + 0.27 * noise(t * 31.)
        + 0.12 * noise(t * 69.)
        + 0.075 * noise(t * 135.)
        + 0.036 * noise(t * 323.)
        + 0.018 * noise(t * 620.)
}
fn smooth(x: f32) -> f32 {
    let t = x.clamp(0., 1.);
    t * t * (3. - 2. * t)
}
fn stroke(map: &mut Pixmap, a: (f32, f32), b: (f32, f32), weight: f32, color: u32) {
    use resvg::tiny_skia::*;
    let (w, h) = (map.width() as f32, map.height() as f32);
    let mut line = PathBuilder::new();
    line.move_to(w * a.0, h * a.1);
    line.line_to(w * b.0, h * b.1);
    let mut brush = Paint::default();
    brush.set_color_rgba8(color as u8, (color >> 8) as u8, (color >> 16) as u8, 235);
    let pen = Stroke {
        width: (weight * w / 700.).max(0.75),
        line_cap: LineCap::Round,
        ..Default::default()
    };
    if let Some(p) = line.finish() {
        map.stroke_path(&p, &brush, &pen, Transform::default(), None)
    }
}
pub fn render(w: u32, h: u32, dark: bool) -> Pixmap {
    let mut out = Pixmap::new(w, h).unwrap();
    let bg = rgb(crate::paint::colors(dark).bg);
    let (sky, light, sun, lake, peaks) = if dark {
        (
            0x243565,
            0x6676b5,
            0xffedce,
            0x435f9e,
            [0x5368a4, 0x3a538e, 0x273d74, 0x1f3058, 0x121e3c],
        )
    } else {
        (
            0xc9e2ff,
            0xffdfc4,
            0xff9f6c,
            0x9ac5f0,
            [0xc2d2f5, 0xa1bcec, 0x789ee4, 0x557bc7, 0x325199],
        )
    };
    let hills = peaks.map(rgb);
    for ix in 0..w {
        let x = ix as f32 / w as f32;
        let distance = (x - 0.5).abs();
        let left = x < 0.5;
        let dx = (x - 0.506) * w as f32 / h as f32;
        let shores = [
            0.50 + edge(x, 0.2) * 0.39 + 0.12 * (-distance * 8.).exp(),
            0.63 - distance * 0.62 + edge(x, 1.8) * 0.30,
            0.71 - distance * 0.73 + edge(x, 3.1) * 0.38,
            0.80 - distance * 0.77 + edge(x, 4.4) * 0.34,
            0.94 - distance * 0.88 + edge(x, 10.) * 0.25,
        ];
        let horizon = [0.65, 0.657, 0.68, 0.706, 0.752];
        for iy in 0..h {
            let y = iy as f32 / h as f32;
            let n = (iy * w + ix) as usize * 4;
            let glow = (-dx * dx * 2. - (y - 0.49).powi(2) * 12.).exp();
            let dist = (dx * dx + (y - 0.40).powi(2)).sqrt();
            let mut c = mix(rgb(sky), rgb(light), glow + 0.16 * y);
            let haze = (noise(y * 46. + x * 1.9) + noise(y * 9. - x * 3.7) * 0.7).max(0.);
            c = mix(c, rgb(if dark { 0xafbbf3 } else { 0xfff9f6 }), haze * 0.36);
            if dark && rand(n as i32) > 0.497 && y < 0.4 {
                c = rgb(0xe7efff)
            }
            c = mix(c, rgb(sun), ((0.114 - dist) * h as f32).clamp(0., 1.));
            let ripples = noise(y * 92. + (x * 12.).floor() * 0.03);
            if y >= 0.65 {
                c = mix(rgb(lake), rgb(light), glow * 0.86 + ripples * 0.12);
                let strip = rand(iy as i32 * 573);
                let mirror = (dx + strip * 0.13).abs() < 0.066 + strip * 0.138;
                if mirror {
                    c = mix(
                        c,
                        rgb(if dark { 0xebe5dc } else { 0xfff4d8 }),
                        (0.91 - y) * 4.,
                    )
                }
                c = mix(c, rgb(0xffffff), noise(y * 125. + x * 3.).max(0.) * 0.28);
            }
            for i in 0..5 {
                let base = horizon[i] + if left { -0.012 } else { 0.004 };
                let top = shores[i];
                if top >= base {
                    continue;
                }
                let dep = if y > base {
                    base - (y - base) * 1.7 + ripples * 0.043
                } else {
                    y
                };
                if dep < top {
                    continue;
                }
                let fog = ((dep - top) / (base - top + 0.05)).clamp(0., 1.);
                let facet = noise((x + dep * 0.19) * 87.) + noise((x + dep * 0.13) * 27.);
                let mountain = mix(
                    hills[i],
                    rgb(if dark { 0xa2bbff } else { 0xf5faff }),
                    0.36 * fog + 0.05 * facet,
                );
                c = mix(
                    c,
                    mountain,
                    if y > base {
                        (0.38 - (y - base) * 3.).max(0.)
                    } else {
                        1.
                    },
                );
            }
            let fade =
                smooth((1. - ((distance * 1.98).powi(2) + ((y - 0.54) * 1.88).powi(2))) * 1.8)
                    * smooth((1. - y) * 5.4);
            let grain = rand(n as i32 + 78) * 7.;
            c = mix(bg, c.map(|v| v + grain), fade);
            let p = &mut out.data_mut()[n..n + 4];
            p.copy_from_slice(&[c[2] as u8, c[1] as u8, c[0] as u8, 255]);
        }
    }
    let bird = if dark { 0xe3ebff } else { 0x46649c };
    for (x, y, k) in [
        (0.611, 0.29, 1.),
        (0.64, 0.245, 0.7),
        (0.584, 0.244, 0.61),
        (0.655, 0.312, 0.55),
        (0.386, 0.372, 0.42),
    ] {
        stroke(&mut out, (x - 0.009 * k, y - 0.014 * k), (x, y), 1.15, bird);
        stroke(&mut out, (x, y), (x + 0.007 * k, y - 0.023 * k), 1.2, bird);
    }
    // A single sail provides a scale reference in the foreground.
    let hull = if dark { 0xb2c9ff } else { 0x2c4b8b };
    stroke(&mut out, (0.554, 0.765), (0.579, 0.765), 2., hull);
    stroke(&mut out, (0.559, 0.774), (0.575, 0.774), 1.1, hull);
    stroke(&mut out, (0.566, 0.647), (0.566, 0.767), 1., hull);
    for i in 0..18 {
        let y = i as f32 / 18.;
        stroke(
            &mut out,
            (0.564, 0.657 + y * 0.091),
            (0.564 - y * 0.011, 0.657 + y * 0.091),
            1.4,
            0xfff8ed,
        );
        stroke(
            &mut out,
            (0.568, 0.689 + y * 0.059),
            (0.568 + y * 0.009, 0.689 + y * 0.059),
            1.3,
            0xffb278,
        );
    }
    out
}
