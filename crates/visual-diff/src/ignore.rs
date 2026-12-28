//! Areas whose pixels say nothing about the implementation, such as a placeholder picture
//! where the page shows a real one. They are left out of every number, never counted as equal.

use geometry::Rect;
use serde::Deserialize;

/// A box with rounded corners, or an ellipse, in image pixels.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Shape {
    pub rect: Rect,
    /// Top left, top right, bottom right, bottom left.
    #[serde(default)]
    pub radii: [f64; 4],
    #[serde(default)]
    pub ellipse: bool,
}

/// What lies in all of `within` and in none of `except`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Area {
    pub within: Vec<Shape>,
    #[serde(default)]
    pub except: Vec<Shape>,
}

/// Pixels on the edge of a shape mix its content with what is around it.
const EDGE: f64 = 1.0;

impl Shape {
    /// `grow` moves the outline outwards, or inwards when negative.
    fn holds(&self, x: f64, y: f64, grow: f64) -> bool {
        let r = &self.rect;
        let (x0, y0, x1, y1) = (r.x - grow, r.y - grow, r.right() + grow, r.bottom() + grow);
        if x < x0 || y < y0 || x > x1 || y > y1 { return false; }
        let inside = |cx: f64, cy: f64, rx: f64, ry: f64| rx <= 0.0 || ry <= 0.0 || ((x - cx) / rx).powi(2) + ((y - cy) / ry).powi(2) <= 1.0;
        if self.ellipse { return inside((x0 + x1) / 2.0, (y0 + y1) / 2.0, (x1 - x0) / 2.0, (y1 - y0) / 2.0); }
        let most = (x1 - x0).min(y1 - y0) / 2.0;
        let [tl, tr, br, bl] = self.radii.map(|v| if v > 0.0 { (v + grow).clamp(0.0, most) } else { 0.0 });
        if x < x0 + tl && y < y0 + tl { return inside(x0 + tl, y0 + tl, tl, tl); }
        if x > x1 - tr && y < y0 + tr { return inside(x1 - tr, y0 + tr, tr, tr); }
        if x > x1 - br && y > y1 - br { return inside(x1 - br, y1 - br, br, br); }
        if x < x0 + bl && y > y1 - bl { return inside(x0 + bl, y1 - bl, bl, bl); }
        true
    }
}

/// One flag per pixel. `None` when nothing is left out.
pub fn mask(areas: &[Area], w: usize, h: usize) -> Option<Vec<bool>> {
    let mut out = vec![false; w * h];
    for a in areas.iter().filter(|a| !a.within.is_empty()) {
        let edge = |f: fn(f64, f64) -> f64, of: fn(&Rect) -> f64, start: f64| a.within.iter().map(|s| of(&s.rect)).fold(start, f);
        let clamp = |v: f64, hi: usize| v.clamp(0.0, hi as f64) as usize;
        let (x0, y0) = (clamp((edge(f64::max, |r| r.x, 0.0) - EDGE).floor(), w), clamp((edge(f64::max, |r| r.y, 0.0) - EDGE).floor(), h));
        let (x1, y1) = (clamp((edge(f64::min, |r| r.right(), w as f64) + EDGE).ceil(), w), clamp((edge(f64::min, |r| r.bottom(), h as f64) + EDGE).ceil(), h));
        for y in y0..y1 {
            for x in x0..x1 {
                let (cx, cy) = (x as f64 + 0.5, y as f64 + 0.5);
                if a.within.iter().all(|s| s.holds(cx, cy, EDGE)) && !a.except.iter().any(|s| s.holds(cx, cy, -EDGE)) { out[y * w + x] = true; }
            }
        }
    }
    out.contains(&true).then_some(out)
}
