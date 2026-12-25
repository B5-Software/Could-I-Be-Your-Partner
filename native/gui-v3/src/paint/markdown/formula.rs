// SPDX-License-Identifier: GPL-3.0-or-later
//! Shared native TeX renderer for the notebook, inline math and display blocks.
use super::super::{Canvas, Ink, R, sk};
use ratex_layout::{LayoutOptions, layout, to_display_list, validate_layout};
use ratex_types::{color::Color, math_style::MathStyle};
use std::{cell::RefCell, collections::VecDeque, rc::Rc};

pub struct Formula {
    sprite: sk::Pixmap,
    pub width: i32,
    pub height: i32,
}

#[derive(PartialEq)]
struct Key {
    text: String,
    display: bool,
    dpi: i32,
    size: i32,
    max: i32,
    ink: Ink,
}
#[derive(Default)]
struct Cache {
    entries: VecDeque<(Key, Option<Rc<Formula>>)>,
    bytes: usize,
}

thread_local! {
    static CACHE: RefCell<Cache> = RefCell::new(Cache::default());
}

fn sane_input(text: &str) -> bool {
    if text.is_empty() || text.len() > 16384 {
        return false;
    }
    let mut depth = 0_u32;
    for byte in text.bytes() {
        if byte == b'{' {
            depth += 1;
        }
        if byte == b'}' {
            depth = depth.saturating_sub(1);
        }
        if depth > 64 {
            return false;
        }
    }
    true
}

fn render(k: &Key) -> Option<Formula> {
    let style = if k.display {
        MathStyle::Display
    } else {
        MathStyle::Text
    };
    let ink = Color {
        r: ((k.ink >> 16) & 255) as f32 / 255.0,
        g: ((k.ink >> 8) & 255) as f32 / 255.0,
        b: (k.ink & 255) as f32 / 255.0,
        a: 1.0,
    };
    let ast = ratex_parser::parse(&k.text).ok()?;
    let root = layout(
        &ast,
        &LayoutOptions::default().with_style(style).with_color(ink),
    );
    validate_layout(&root).ok()?;
    let list = to_display_list(&root);
    let dpr = k.dpi as f32 / 96.;
    let size = (k.size as f32).min((k.max - 4) as f32 / (list.width as f32).max(0.01));
    if !size.is_finite() || size < 7. || list.width <= 0. {
        return None;
    }
    let (w, h) = (
        (list.width as f32 * size + 4.) * dpr,
        ((list.height + list.depth) as f32 * size + 4.) * dpr,
    );
    if w * h > 1_500_000.0 || h > 2048.0 {
        return None;
    }
    let bytes = ratex_render::render_to_png(
        &list,
        &ratex_render::RenderOptions {
            font_size: size,
            padding: 1.5,
            background_color: Color {
                a: 0.,
                ..Color::WHITE
            },
            device_pixel_ratio: dpr,
            ..Default::default()
        },
    )
    .ok()?;
    let mut sprite = sk::Pixmap::decode_png(&bytes).ok()?;
    for pixel in sprite.data_mut().as_chunks_mut::<4>().0 {
        pixel.swap(0, 2); // DIB is BGRA.
    }
    let width = (sprite.width() as f32 / dpr).ceil() as i32;
    let height = (sprite.height() as f32 / dpr).ceil() as i32;
    Some(Formula {
        sprite,
        width,
        height,
    })
}

impl Canvas {
    pub fn formula(
        &self,
        expr: &str,
        display: bool,
        size: i32,
        max: i32,
        ink: Ink,
    ) -> Option<Rc<Formula>> {
        if max < 8 || !sane_input(expr) {
            return None;
        }
        let key = Key {
            text: expr.to_owned(),
            display,
            dpi: self.dpi,
            size,
            max,
            ink,
        };
        CACHE.with(|cell| {
            let mut cache = cell.borrow_mut();
            if let Some(index) = cache.entries.iter().position(|(k, _)| *k == key) {
                let entry = cache.entries.remove(index)?;
                let result = entry.1.clone();
                cache.entries.push_front(entry);
                return result;
            }
            let result = render(&key).map(Rc::new);
            let bytes = |key: &Key, f: &Option<Rc<Formula>>| {
                key.text.len() + f.as_ref().map_or(0, |v| v.sprite.data().len())
            };
            cache.bytes += bytes(&key, &result);
            cache.entries.push_front((key, result.clone()));
            while cache.bytes > 6 * 1024 * 1024 || cache.entries.len() > 192 {
                let (key, old) = cache.entries.pop_back()?;
                cache.bytes -= bytes(&key, &old);
            }
            result
        })
    }

    pub fn draw_formula(&mut self, formula: &Formula, area: R) {
        let area = R {
            w: area.w.min(formula.width),
            ..area
        };
        self.with_clip(area, |p| {
            p.blit_pixmap_premul(
                &formula.sprite,
                p.scale(area.x),
                p.scale(area.y + (area.h - formula.height) / 2),
            );
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tex_typesets_fractions_integrals_alignments_and_matrices_with_transparency() {
        for expr in [
            r"\frac{1}{2}",
            r"\int_{-\infty}^\infty e^{-x^2}\, dx = \sqrt{\pi}",
            r"\begin{aligned}a&=b\\ c&=d\end{aligned}",
            r"\begin{pmatrix}x&y\\2&3\end{pmatrix}",
            r"\sum_{i=1}^n i=\frac{n(n+1)}2",
            r"\ce{H2O}",
        ] {
            let f = render(&Key {
                text: expr.into(),
                display: true,
                dpi: 144,
                size: 20,
                max: 480,
                ink: 0xd0402d,
            })
            .unwrap_or_else(|| panic!("{expr}"));
            assert!(f.height > 10 && f.width <= 480);
            assert!(f.sprite.pixels().iter().any(|p| p.alpha() == 0));
            assert!(
                f.sprite
                    .pixels()
                    .iter()
                    .any(|p| p.alpha() > 100 && p.blue() > p.red())
            );
        }
        assert!(!sane_input(&"{".repeat(100)));
    }
}
