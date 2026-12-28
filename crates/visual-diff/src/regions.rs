use crate::metrics::{edges_in, Maps};
use crate::{NamedRegion, Options};
use geometry::Rect;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mismatch {
    pub rect: Rect,
    pub pixels: usize,
    pub mean_delta_e: f64,
    pub max_delta_e: f64,
    /// Sum of Delta E, so a large faint area and a small strong one can be ranked.
    pub weight: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegionScore {
    pub id: String,
    /// The part of the region inside the image, on whole pixels.
    pub rect: Rect,
    pub different_percent: f64,
    pub over_threshold_percent: f64,
    pub mean_absolute_error: f64,
    pub mean_delta_e: f64,
    pub max_delta_e: f64,
    pub ssim: f64,
    pub edge_similarity: f64,
    /// Share of the region that was left out. The other numbers are about the rest.
    pub ignored_percent: f64,
}

/// Groups mismatched pixels, joining those within `merge_distance`. Returns the
/// heaviest regions and how many there were in all.
pub fn find(m: &Maps, o: &Options) -> (Vec<Mismatch>, usize) {
    // Union-find over a coarse grid: cells one merge distance wide, 8-connected.
    let cell = o.merge_distance.max(1) as usize;
    let (cw, ch) = (m.width.div_ceil(cell), m.height.div_ceil(cell));
    let mut parent: Vec<usize> = (0..cw * ch).collect();
    let mut on = vec![false; cw * ch];
    for (i, _) in m.mismatch.iter().enumerate().filter(|(_, v)| **v) {
        on[(i / m.width / cell) * cw + (i % m.width) / cell] = true;
    }
    fn root(p: &mut [usize], mut i: usize) -> usize {
        while p[i] != i {
            p[i] = p[p[i]];
            i = p[i];
        }
        i
    }
    for y in 0..ch {
        for x in 0..cw {
            if !on[y * cw + x] { continue; }
            for (dx, dy) in [(-1isize, 0isize), (-1, -1), (0, -1), (1, -1)] {
                let (nx, ny) = (x as isize + dx, y as isize + dy);
                if nx < 0 || ny < 0 || nx >= cw as isize { continue; }
                let j = ny as usize * cw + nx as usize;
                if on[j] {
                    let (a, b) = (root(&mut parent, y * cw + x), root(&mut parent, j));
                    parent[a] = b;
                }
            }
        }
    }
    struct Acc { x0: usize, y0: usize, x1: usize, y1: usize, n: usize, sum: f64, max: f64 }
    let mut groups: std::collections::BTreeMap<usize, Acc> = Default::default();
    for (i, _) in m.mismatch.iter().enumerate().filter(|(_, v)| **v) {
        let (x, y) = (i % m.width, i / m.width);
        let r = root(&mut parent, (y / cell) * cw + x / cell);
        let d = m.delta_e[i] as f64;
        let g = groups.entry(r).or_insert(Acc { x0: x, y0: y, x1: x, y1: y, n: 0, sum: 0.0, max: 0.0 });
        (g.x0, g.y0, g.x1, g.y1) = (g.x0.min(x), g.y0.min(y), g.x1.max(x), g.y1.max(y));
        g.n += 1;
        g.sum += d;
        g.max = g.max.max(d);
    }
    let mut out: Vec<Mismatch> = groups.into_values().filter(|g| g.n >= o.min_region_pixels as usize).map(|g| Mismatch {
        rect: Rect::new(g.x0 as f64, g.y0 as f64, (g.x1 - g.x0 + 1) as f64, (g.y1 - g.y0 + 1) as f64),
        pixels: g.n, mean_delta_e: g.sum / g.n as f64, max_delta_e: g.max, weight: g.sum,
    }).collect();
    out.sort_by(|a, b| b.weight.total_cmp(&a.weight));
    let total = out.len();
    out.truncate(o.max_regions);
    (out, total)
}

/// Regions entirely outside the image, or without a pixel that counts, are not scored.
pub fn score(m: &Maps, named: &[NamedRegion]) -> Vec<RegionScore> {
    use rayon::prelude::*;
    named.par_iter().filter_map(|r| {
        let clamp = |v: f64, hi: usize| v.clamp(0.0, hi as f64) as usize;
        let (x0, y0) = (clamp(r.rect.x.floor(), m.width), clamp(r.rect.y.floor(), m.height));
        let (x1, y1) = (clamp(r.rect.right().ceil(), m.width), clamp(r.rect.bottom().ceil(), m.height));
        if x1 <= x0 || y1 <= y0 { return None; }
        let (mut diff, mut over, mut tot, mut de, mut max, mut ssim) = (0usize, 0usize, 0u64, 0f64, 0f32, 0f64);
        let mut n = 0usize;
        for y in y0..y1 {
            for i in (y * m.width + x0..y * m.width + x1).filter(|i| m.counts(*i)) {
                n += 1;
                diff += (m.channel[i] > 0) as usize;
                over += m.mismatch[i] as usize;
                tot += m.total[i] as u64;
                de += m.delta_e[i] as f64;
                max = max.max(m.delta_e[i]);
                ssim += m.ssim[i] as f64;
            }
        }
        if n == 0 { return None; }
        let ignored_percent = 100.0 * (1.0 - n as f64 / ((x1 - x0) * (y1 - y0)) as f64);
        let n = n as f64;
        Some(RegionScore {
            id: r.id.clone(),
            rect: Rect::new(x0 as f64, y0 as f64, (x1 - x0) as f64, (y1 - y0) as f64),
            different_percent: 100.0 * diff as f64 / n,
            over_threshold_percent: 100.0 * over as f64 / n,
            mean_absolute_error: tot as f64 / (3.0 * n),
            mean_delta_e: de / n,
            max_delta_e: max as f64,
            ssim: ssim / n,
            edge_similarity: edges_in(m, (x0, y0, x1, y1)).similarity,
            ignored_percent,
        })
    }).collect()
}
