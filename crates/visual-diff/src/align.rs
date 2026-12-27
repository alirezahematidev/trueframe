//! Diagnoses offsets and scale errors. Nothing here changes a measurement.

use image::RgbImage;
use rayon::prelude::*;
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Alignment {
    /// Shift of the actual image relative to the reference that explains most of the
    /// difference. (0, 0) when no shift helps.
    pub offset: (i32, i32),
    /// Mean luma error over the overlap, before and after undoing `offset`.
    pub error_unaligned: f64,
    pub error_aligned: f64,
    /// Actual size divided by reference size.
    pub scale: (f64, f64),
    /// Set when both axes differ by the same common device pixel ratio.
    pub likely_device_pixel_ratio: Option<f64>,
}

pub fn diagnose(a: &RgbImage, b: &RgbImage, max: u32) -> Alignment {
    let luma = |i: &RgbImage| -> Vec<i32> {
        i.pixels().map(|p| (54 * p[0] as i32 + 183 * p[1] as i32 + 19 * p[2] as i32) >> 8).collect()
    };
    let (la, lb) = (luma(a), luma(b));
    let (aw, ah, bw, bh) = (a.width() as i64, a.height() as i64, b.width() as i64, b.height() as i64);
    // Mean |a(x, y) - b(x + dx, y + dy)| where both exist, sampled every `step` pixels.
    let error = |dx: i64, dy: i64, step: usize| -> f64 {
        let (x0, x1) = (0.max(-dx), aw.min(bw - dx));
        let (y0, y1) = (0.max(-dy), ah.min(bh - dy));
        if x1 <= x0 || y1 <= y0 { return f64::MAX; }
        let (mut s, mut n) = (0u64, 0u64);
        for y in (y0..y1).step_by(step) {
            for x in (x0..x1).step_by(step) {
                s += (la[(y * aw + x) as usize] - lb[((y + dy) * bw + x + dx) as usize]).unsigned_abs() as u64;
                n += 1;
            }
        }
        s as f64 / n as f64
    };
    let m = max as i64;
    // Odd, so sampling does not lock onto even-sized patterns.
    let step = if aw * ah > 400_000 { 3 } else { 1 };
    let best = (-m..=m).into_par_iter().flat_map_iter(|dy| (-m..=m).map(move |dx| (dx, dy)))
        .map(|(dx, dy)| (error(dx, dy, step), dx.abs() + dy.abs(), dx, dy))
        // Ties go to the smallest shift.
        .min_by(|p, q| p.0.total_cmp(&q.0).then(p.1.cmp(&q.1)));
    let unaligned = error(0, 0, 1);
    let (dx, dy) = best.map_or((0, 0), |b| (b.2, b.3));
    let aligned = error(dx, dy, 1);
    // A real shift removes most of the error; anything less is chance.
    let (offset, aligned) = if aligned < unaligned * 0.6 { ((dx as i32, dy as i32), aligned) } else { ((0, 0), unaligned) };
    let scale = (bw as f64 / aw as f64, bh as f64 / ah as f64);
    let likely = [0.5, 1.5, 2.0, 3.0].into_iter().find(|r| (scale.0 - r).abs() < 0.01 && (scale.1 - r).abs() < 0.01);
    Alignment { offset, error_unaligned: unaligned, error_aligned: aligned, scale, likely_device_pixel_ratio: likely }
}
