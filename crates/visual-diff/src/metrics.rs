use crate::color::{ciede2000, to_lab};
use image::RgbImage;
use rayon::prelude::*;
use serde::Serialize;
use std::collections::HashMap;

/// Per-pixel results over the union of both images. Every score, for the whole image
/// or one region, is an aggregate of these maps.
pub struct Maps {
    pub width: usize,
    pub height: usize,
    /// Largest channel difference; 255 where only one image has a pixel.
    pub channel: Vec<u8>,
    /// Sum over the three channels, for the mean absolute error.
    pub total: Vec<u16>,
    pub delta_e: Vec<f32>,
    pub ssim: Vec<f32>,
    pub edge_ref: Vec<bool>,
    pub edge_act: Vec<bool>,
    /// Pixels above the Delta E threshold.
    pub mismatch: Vec<bool>,
    /// Pixels that no number may count.
    pub ignored: Option<Vec<bool>>,
}

/// Delta E given to pixels that exist in only one image: the black-white distance.
const MISSING_DELTA_E: f32 = 100.0;

impl Maps {
    pub fn new(a: &RgbImage, b: &RgbImage, threshold: f32, ignored: Option<Vec<bool>>) -> Maps {
        let (w, h) = (a.width().max(b.width()) as usize, a.height().max(b.height()) as usize);
        let at = |img: &RgbImage, x: usize, y: usize| -> Option<[u8; 3]> {
            (x < img.width() as usize && y < img.height() as usize).then(|| img.get_pixel(x as u32, y as u32).0)
        };
        let mut channel = vec![0u8; w * h];
        let mut total = vec![0u16; w * h];
        let mut delta_e = vec![0f32; w * h];
        channel.par_chunks_mut(w).zip(total.par_chunks_mut(w)).zip(delta_e.par_chunks_mut(w)).enumerate()
            .for_each(|(y, ((ch, tot), de))| {
                // UI images reuse few colour pairs, and CIEDE2000 is slow.
                let mut cache: HashMap<([u8; 3], [u8; 3]), f32> = HashMap::new();
                for x in 0..w {
                    match (at(a, x, y), at(b, x, y)) {
                        (Some(p), Some(q)) if p == q => {}
                        (Some(p), Some(q)) => {
                            let d = [0, 1, 2].map(|c| p[c].abs_diff(q[c]));
                            ch[x] = d[0].max(d[1]).max(d[2]);
                            tot[x] = d.iter().map(|v| *v as u16).sum();
                            de[x] = *cache.entry((p, q)).or_insert_with(|| ciede2000(to_lab(p), to_lab(q)) as f32);
                        }
                        (None, None) => {}
                        _ => {
                            ch[x] = 255;
                            tot[x] = 765;
                            de[x] = MISSING_DELTA_E;
                        }
                    }
                }
            });
        let (la, lb) = (luma(a, w, h), luma(b, w, h));
        let (ssim, (edge_ref, edge_act)) = rayon::join(
            || {
                let mut s = ssim_maps(&la, &lb, w, h).0;
                for y in 0..h {
                    for x in 0..w {
                        if at(a, x, y).is_some() != at(b, x, y).is_some() { s[y * w + x] = 0.0; }
                    }
                }
                s
            },
            || rayon::join(|| edge_map(&la, w, h), || edge_map(&lb, w, h)),
        );
        if let Some(m) = &ignored {
            // Also where only one of the images has a pixel.
            for i in (0..w * h).filter(|i| m[*i]) { (channel[i], total[i], delta_e[i]) = (0, 0, 0.0); }
        }
        let mismatch = delta_e.iter().map(|d| *d > threshold).collect();
        Maps { width: w, height: h, channel, total, delta_e, ssim, edge_ref, edge_act, mismatch, ignored }
    }
    pub fn counts(&self, i: usize) -> bool {
        self.ignored.as_ref().is_none_or(|m| !m[i])
    }
    pub fn counted(&self) -> usize {
        self.ignored.as_ref().map_or(self.delta_e.len(), |m| m.iter().filter(|v| !**v).count())
    }
    /// 1 when everything is left out: nothing was found to differ.
    pub fn mean_ssim(&self) -> f64 {
        let n = self.counted();
        if n == 0 { return 1.0; }
        self.ssim.iter().enumerate().filter(|(i, _)| self.counts(*i)).map(|(_, v)| *v as f64).sum::<f64>() / n as f64
    }
}

/// Rec. 709 luma. Outside the image it is 0; callers score those pixels explicitly.
fn luma(img: &RgbImage, w: usize, h: usize) -> Vec<f32> {
    let mut out = vec![0f32; w * h];
    for (x, y, p) in img.enumerate_pixels() {
        out[y as usize * w + x as usize] = 0.2126 * p[0] as f32 + 0.7152 * p[1] as f32 + 0.0722 * p[2] as f32;
    }
    out
}

fn kernel() -> [f32; 11] {
    let mut k = [0f32; 11];
    for (i, v) in k.iter_mut().enumerate() {
        *v = (-((i as f32 - 5.0).powi(2)) / (2.0 * 1.5 * 1.5)).exp();
    }
    let s: f32 = k.iter().sum();
    k.map(|v| v / s)
}

/// Separable Gaussian (11 taps, sigma 1.5) with edges clamped.
fn blur(src: &[f32], w: usize, h: usize) -> Vec<f32> {
    let k = kernel();
    let mut tmp = vec![0f32; w * h];
    tmp.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let s = &src[y * w..(y + 1) * w];
        for (x, v) in row.iter_mut().enumerate() {
            *v = k.iter().enumerate().map(|(i, c)| c * s[(x + i).saturating_sub(5).min(w - 1)]).sum();
        }
    });
    let mut out = vec![0f32; w * h];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (i, c) in k.iter().enumerate() {
            let sy = (y + i).saturating_sub(5).min(h - 1);
            for (v, s) in row.iter_mut().zip(&tmp[sy * w..(sy + 1) * w]) { *v += c * s; }
        }
    });
    out
}

/// SSIM per pixel, and its contrast-structure part alone (for MS-SSIM).
fn ssim_maps(a: &[f32], b: &[f32], w: usize, h: usize) -> (Vec<f32>, Vec<f32>) {
    const C1: f32 = 6.5025; // (0.01 * 255)^2
    const C2: f32 = 58.5225; // (0.03 * 255)^2
    let mul = |x: &[f32], y: &[f32]| -> Vec<f32> { x.iter().zip(y).map(|(p, q)| p * q).collect() };
    let inputs = [a.to_vec(), b.to_vec(), mul(a, a), mul(b, b), mul(a, b)];
    let m: Vec<Vec<f32>> = inputs.par_iter().map(|v| blur(v, w, h)).collect();
    (0..w * h).into_par_iter().map(|i| {
        let (ma, mb) = (m[0][i], m[1][i]);
        let (va, vb, cov) = (m[2][i] - ma * ma, m[3][i] - mb * mb, m[4][i] - ma * mb);
        let cs = (2.0 * cov + C2) / (va + vb + C2);
        ((2.0 * ma * mb + C1) / (ma * ma + mb * mb + C1) * cs, cs)
    }).unzip()
}

/// Five-scale MS-SSIM with the weights of Wang et al. (2003).
pub fn ms_ssim(a: &RgbImage, b: &RgbImage) -> Option<f64> {
    const WEIGHTS: [f64; 5] = [0.0448, 0.2856, 0.3001, 0.2363, 0.1333];
    if a.dimensions() != b.dimensions() || a.width().min(a.height()) < 176 {
        return None;
    }
    let (mut w, mut h) = (a.width() as usize, a.height() as usize);
    let (mut x, mut y) = (luma(a, w, h), luma(b, w, h));
    let mean = |v: &[f32]| v.iter().map(|x| *x as f64).sum::<f64>() / v.len() as f64;
    let mut score = 1.0;
    for (i, weight) in WEIGHTS.iter().enumerate() {
        let (s, cs) = ssim_maps(&x, &y, w, h);
        score *= mean(if i == 4 { &s } else { &cs }).max(0.0).powf(*weight);
        let half = |v: &[f32]| -> Vec<f32> {
            (0..h / 2).flat_map(|r| (0..w / 2).map(move |c| (r, c)))
                .map(|(r, c)| (v[2 * r * w + 2 * c] + v[2 * r * w + 2 * c + 1] + v[(2 * r + 1) * w + 2 * c] + v[(2 * r + 1) * w + 2 * c + 1]) / 4.0)
                .collect()
        };
        (x, y) = (half(&x), half(&y));
        (w, h) = (w / 2, h / 2);
    }
    Some(score)
}

/// Sobel magnitude above a fixed level. Low enough to see light grey borders on white.
fn edge_map(l: &[f32], w: usize, h: usize) -> Vec<bool> {
    const LEVEL: f32 = 24.0;
    let at = |x: isize, y: isize| l[y.clamp(0, h as isize - 1) as usize * w + x.clamp(0, w as isize - 1) as usize];
    let mut out = vec![false; w * h];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (x, v) in row.iter_mut().enumerate() {
            let (x, y) = (x as isize, y as isize);
            let gx = at(x + 1, y - 1) + 2.0 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2.0 * at(x - 1, y) - at(x - 1, y + 1);
            let gy = at(x - 1, y + 1) + 2.0 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2.0 * at(x, y - 1) - at(x + 1, y - 1);
            *v = gx.hypot(gy) > LEVEL;
        }
    });
    out
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exact {
    pub total_pixels: usize,
    pub different_pixels: usize,
    pub different_percent: f64,
    /// Pixels present in only one of the images.
    pub unmatched_pixels: usize,
    /// 0 to 255, averaged over pixels and channels.
    pub mean_absolute_error: f64,
    pub max_channel_difference: u8,
    /// Red, green, blue, over the area both images cover.
    pub mean_absolute_error_by_channel: [f64; 3],
    /// Percent of pixels whose largest channel difference exceeds each level.
    pub percent_over_level: Vec<(u8, f64)>,
}

pub fn exact(a: &RgbImage, b: &RgbImage, m: &Maps) -> Exact {
    let n = m.counted();
    let different = m.channel.iter().filter(|v| **v > 0).count();
    let (w, h) = (a.width().min(b.width()), a.height().min(b.height()));
    let mut sums = [0u64; 3];
    for y in 0..h {
        for x in 0..w {
            let (p, q) = (a.get_pixel(x, y), b.get_pixel(x, y));
            for c in 0..3 { sums[c] += p[c].abs_diff(q[c]) as u64; }
        }
    }
    let shared = (0..h as usize).map(|y| (0..w as usize).filter(|x| m.counts(y * m.width + x)).count()).sum::<usize>().max(1) as f64;
    let covered = |i: &RgbImage| i.width() as usize * i.height() as usize;
    let pct = |c: usize| 100.0 * c as f64 / n.max(1) as f64;
    Exact {
        total_pixels: n,
        different_pixels: different,
        different_percent: pct(different),
        unmatched_pixels: covered(a) + covered(b) - 2 * (w as usize * h as usize),
        mean_absolute_error: m.total.iter().map(|v| *v as f64).sum::<f64>() / (3 * n.max(1)) as f64,
        max_channel_difference: m.channel.iter().copied().max().unwrap_or(0),
        mean_absolute_error_by_channel: sums.map(|s| s as f64 / shared),
        percent_over_level: [2, 8, 16, 32, 64, 128].map(|l| (l, pct(m.channel.iter().filter(|v| **v > l).count()))).to_vec(),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorDiff {
    pub mean_delta_e: f64,
    pub max_delta_e: f64,
    pub p95_delta_e: f64,
    pub threshold: f64,
    pub over_threshold_percent: f64,
}

pub fn color(m: &Maps, threshold: f32) -> ColorDiff {
    let mut s: Vec<f32> = m.delta_e.iter().enumerate().filter(|(i, _)| m.counts(*i)).map(|(_, v)| *v).collect();
    if s.is_empty() { s.push(0.0); }
    let n = s.len();
    let k = (n * 95 / 100).min(n - 1);
    let p95 = *s.select_nth_unstable_by(k, f32::total_cmp).1;
    ColorDiff {
        mean_delta_e: m.delta_e.iter().map(|v| *v as f64).sum::<f64>() / n as f64,
        max_delta_e: m.delta_e.iter().copied().fold(0.0, f32::max) as f64,
        p95_delta_e: p95 as f64,
        threshold: threshold as f64,
        over_threshold_percent: 100.0 * m.mismatch.iter().filter(|v| **v).count() as f64 / n as f64,
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edges {
    /// Share of reference edges found within 1px in the actual image.
    pub recall: f64,
    /// Share of actual edges that exist within 1px in the reference.
    pub precision: f64,
    /// Harmonic mean of the two; 1 when neither image has edges.
    pub similarity: f64,
}

pub fn edges(m: &Maps) -> Edges {
    let whole = (0, 0, m.width, m.height);
    edges_in(m, whole)
}

/// `area` is `(x0, y0, x1, y1)` in pixels, end exclusive.
pub(crate) fn edges_in(m: &Maps, area: (usize, usize, usize, usize)) -> Edges {
    let near = |map: &[bool], x: usize, y: usize| {
        (y.saturating_sub(1)..=(y + 1).min(m.height - 1))
            .any(|v| (x.saturating_sub(1)..=(x + 1).min(m.width - 1)).any(|u| map[v * m.width + u]))
    };
    let share = |of: &[bool], within: &[bool]| {
        let (mut n, mut hit) = (0usize, 0usize);
        for y in area.1..area.3 {
            for x in area.0..area.2 {
                if of[y * m.width + x] && m.counts(y * m.width + x) {
                    n += 1;
                    hit += near(within, x, y) as usize;
                }
            }
        }
        (n > 0).then_some(hit as f64 / n as f64)
    };
    let (r, p) = (share(&m.edge_ref, &m.edge_act), share(&m.edge_act, &m.edge_ref));
    // One side having no edges at all is a total miss, unless neither has any.
    let (r, p) = match (r, p) { (None, None) => (1.0, 1.0), (r, p) => (r.unwrap_or(0.0), p.unwrap_or(0.0)) };
    Edges { recall: r, precision: p, similarity: if r + p > 0.0 { 2.0 * r * p / (r + p) } else { 0.0 } }
}
