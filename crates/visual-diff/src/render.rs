use crate::image_io::flatten;
use crate::metrics::Maps;
use crate::{Artifacts, DiffError, Options, Pair};
use image::{Rgb, RgbImage, RgbaImage};
use std::path::Path;

pub fn write(dir: &Path, a: &RgbaImage, b: &RgbaImage, m: &Maps, covered: bool, o: &Options) -> Result<Artifacts, DiffError> {
    std::fs::create_dir_all(dir).map_err(|e| DiffError::Write(dir.display().to_string(), e.to_string()))?;
    let (fa, fb) = (flatten(a, o.background), flatten(b, o.background));
    let (w, h) = (m.width as u32, m.height as u32);
    let px = |i: &RgbImage, x: u32, y: u32| i.get_pixel_checked(x, y).copied();

    // Faded reference with differences from yellow (just visible) to red (Delta E 50+).
    let heatmap = RgbImage::from_fn(w, h, |x, y| {
        let i = (y * w + x) as usize;
        let d = m.delta_e[i];
        if d > o.delta_e_threshold {
            let t = ((d - o.delta_e_threshold) / 50.0).clamp(0.0, 1.0);
            return Rgb([255, (210.0 * (1.0 - t)) as u8, 0]);
        }
        // Stripes: nobody should take this for an area without differences.
        if !m.counts(i) { return if (x + y) / 6 % 2 == 0 { Rgb([214, 219, 232]) } else { Rgb([232, 235, 243]) }; }
        let p = px(&fa, x, y).unwrap_or(Rgb([255; 3]));
        let l = (p[0] as u32 * 54 + p[1] as u32 * 183 + p[2] as u32 * 19) >> 8;
        let v = (200 + l * 55 / 255) as u8;
        Rgb([v, v, v])
    });
    let overlay = RgbImage::from_fn(w, h, |x, y| match (px(&fa, x, y), px(&fb, x, y)) {
        (Some(p), Some(q)) => Rgb([0, 1, 2].map(|c| ((p[c] as u16 + q[c] as u16) / 2) as u8)),
        (Some(p), None) | (None, Some(p)) => p,
        (None, None) => Rgb([255; 3]),
    });
    let mask = RgbImage::from_fn(w, h, |x, y| Rgb([m.channel[(y * w + x) as usize]; 3]));

    let save = |name: &str, img: &RgbImage| -> Result<String, DiffError> {
        let p = dir.join(name).display().to_string();
        img.save(&p).map_err(|e| DiffError::Write(p.clone(), e.to_string()))?;
        Ok(p)
    };
    let covered = if covered { Some(Pair { reference: save("reference.png", &fa)?, actual: save("actual.png", &fb)? }) } else { None };
    Ok(Artifacts { covered, heatmap: save("heatmap.png", &heatmap)?, overlay: save("overlay.png", &overlay)?, mask: save("difference.png", &mask)? })
}
