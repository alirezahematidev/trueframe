use crate::{image_io::{flatten, load}, DiffError, NamedRegion};
use std::path::Path;

/// Lightness of each cell of a grid laid over a region, 0 to 255, row by row. `None` where the region lies outside
/// the image. It tells whether two things of different sizes have a similar shape. It is no measure of a difference:
/// for that, images are never resized.
pub fn sample(path: &Path, regions: &[NamedRegion], columns: u32, rows: u32) -> Result<Vec<Option<Vec<u8>>>, DiffError> {
    let img = flatten(&load(path)?.0, [255; 3]);
    let (w, h) = (img.width() as f64, img.height() as f64);
    let (columns, rows) = (columns.clamp(1, 64), rows.clamp(1, 64));
    Ok(regions.iter().map(|r| {
        let (x0, y0) = (r.rect.x.max(0.0), r.rect.y.max(0.0));
        let (x1, y1) = ((r.rect.x + r.rect.width).min(w), (r.rect.y + r.rect.height).min(h));
        if x1 - x0 < 1.0 || y1 - y0 < 1.0 { return None; }
        // At least one pixel for each cell, also where a cell is smaller than one.
        let span = |from: f64, to: f64, i: u32, n: u32, max: f64| {
            let step = (to - from) / n as f64;
            let a = (from + step * i as f64).floor().min(max - 1.0) as u32;
            (a, ((from + step * (i + 1) as f64).ceil().min(max) as u32).max(a + 1))
        };
        let mut out = Vec::with_capacity((columns * rows) as usize);
        for j in 0..rows {
            let (ya, yb) = span(y0, y1, j, rows, h);
            for i in 0..columns {
                let (xa, xb) = span(x0, x1, i, columns, w);
                let mut sum = 0.0;
                for y in ya..yb { for x in xa..xb { let p = img.get_pixel(x, y); sum += 0.2126 * p[0] as f64 + 0.7152 * p[1] as f64 + 0.0722 * p[2] as f64; } }
                out.push((sum / ((yb - ya) as f64 * (xb - xa) as f64)).round() as u8);
            }
        }
        Some(out)
    }).collect())
}
