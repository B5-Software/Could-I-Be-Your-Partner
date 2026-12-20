// SPDX-License-Identifier: GPL-3.0-or-later
//! Decode an explicitly opened local attachment off the window thread.
use resvg::{tiny_skia as sk, usvg};
use std::{fs::File, io::Read, path::Path};

pub struct Preview {
    pub original: Vec<u8>,
    pub bitmap: sk::Pixmap,
}

const MAX_BYTES: u64 = 100 * 1024 * 1024;

pub fn load(path: &Path) -> Option<Preview> {
    let mut original = Vec::new();
    File::open(path)
        .ok()?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut original)
        .ok()?;
    if original.len() as u64 > MAX_BYTES {
        return None;
    }
    let mut bitmap = if path.extension()?.eq_ignore_ascii_case("svg") {
        let tree = usvg::Tree::from_data(&original, &usvg::Options::default()).ok()?;
        let size = tree.size().to_int_size();
        if size.width() > 4096 || size.height() > 4096 {
            return None;
        }
        let mut map = sk::Pixmap::new(size.width(), size.height())?;
        resvg::render(&tree, sk::Transform::identity(), &mut map.as_mut());
        map
    } else {
        let mut reader = image::ImageReader::new(std::io::Cursor::new(&original))
            .with_guessed_format()
            .ok()?;
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(8192);
        limits.max_image_height = Some(8192);
        limits.max_alloc = Some(128 * 1024 * 1024);
        reader.limits(limits);
        let mut img = reader.decode().ok()?.into_rgba8();
        let size = sk::IntSize::from_wh(img.width(), img.height())?;
        for pixel in img.pixels_mut() {
            let a = pixel[3] as u16;
            for channel in &mut pixel.0[..3] {
                *channel = ((*channel as u16 * a + 127) / 255) as u8;
            }
        }
        sk::Pixmap::from_vec(img.into_raw(), size)?
    };
    for pixel in bitmap.data_mut().as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
    }
    Some(Preview { original, bitmap })
}
