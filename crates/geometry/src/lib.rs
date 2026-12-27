//! Axis-aligned rectangles and 2D affine transforms, in Figma's conventions
//! (y grows downwards, matrices are the top two rows of a 3x3).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self { x, y, width, height }
    }
    pub fn right(&self) -> f64 {
        self.x + self.width
    }
    pub fn bottom(&self) -> f64 {
        self.y + self.height
    }
    pub fn area(&self) -> f64 {
        self.width.max(0.0) * self.height.max(0.0)
    }
    /// Overlapping area as a rectangle; `None` when they only touch or are apart.
    pub fn intersection(&self, o: &Rect) -> Option<Rect> {
        let (x, y) = (self.x.max(o.x), self.y.max(o.y));
        let (r, b) = (self.right().min(o.right()), self.bottom().min(o.bottom()));
        (r > x && b > y).then(|| Rect::new(x, y, r - x, b - y))
    }
    pub fn contains_rect(&self, o: &Rect, tol: f64) -> bool {
        o.x >= self.x - tol
            && o.y >= self.y - tol
            && o.right() <= self.right() + tol
            && o.bottom() <= self.bottom() + tol
    }
    pub fn iou(&self, o: &Rect) -> f64 {
        let i = self.intersection(o).map_or(0.0, |r| r.area());
        let u = self.area() + o.area() - i;
        if u > 0.0 { i / u } else { 0.0 }
    }
    pub fn approx_eq(&self, o: &Rect, tol: f64) -> bool {
        (self.x - o.x).abs() <= tol
            && (self.y - o.y).abs() <= tol
            && (self.width - o.width).abs() <= tol
            && (self.height - o.height).abs() <= tol
    }
    pub fn translated(&self, dx: f64, dy: f64) -> Rect {
        Rect::new(self.x + dx, self.y + dy, self.width, self.height)
    }
}

/// `[[a, c, tx], [b, d, ty]]`: x' = a·x + c·y + tx, y' = b·x + d·y + ty.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Affine(pub [[f64; 3]; 2]);

impl Affine {
    pub const IDENTITY: Affine = Affine([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]);

    pub fn translation(x: f64, y: f64) -> Self {
        Affine([[1.0, 0.0, x], [0.0, 1.0, y]])
    }
    /// Clockwise on screen, because y points down.
    pub fn rotation_deg(deg: f64) -> Self {
        let (s, c) = deg.to_radians().sin_cos();
        Affine([[c, -s, 0.0], [s, c, 0.0]])
    }
    pub fn apply(&self, p: Point) -> Point {
        let m = &self.0;
        Point {
            x: m[0][0] * p.x + m[0][1] * p.y + m[0][2],
            y: m[1][0] * p.x + m[1][1] * p.y + m[1][2],
        }
    }
    /// `self ∘ inner`: applies `inner` first. parent.then_local(child) is child-to-world.
    pub fn compose(&self, inner: &Affine) -> Affine {
        let (a, b) = (&self.0, &inner.0);
        let mut m = [[0.0; 3]; 2];
        for (r, row) in m.iter_mut().enumerate() {
            for (c, v) in row.iter_mut().enumerate() {
                *v = a[r][0] * b[0][c] + a[r][1] * b[1][c] + if c == 2 { a[r][2] } else { 0.0 };
            }
        }
        Affine(m)
    }
    pub fn determinant(&self) -> f64 {
        self.0[0][0] * self.0[1][1] - self.0[0][1] * self.0[1][0]
    }
    pub fn inverse(&self) -> Option<Affine> {
        let d = self.determinant();
        if d.abs() < 1e-12 {
            return None;
        }
        let m = &self.0;
        let (a, c, b, e) = (m[1][1] / d, -m[0][1] / d, -m[1][0] / d, m[0][0] / d);
        Some(Affine([
            [a, c, -(a * m[0][2] + c * m[1][2])],
            [b, e, -(b * m[0][2] + e * m[1][2])],
        ]))
    }
    pub fn rotation_degrees(&self) -> f64 {
        let d = self.0[1][0].atan2(self.0[0][0]).to_degrees();
        if d.abs() < 1e-6 { 0.0 } else { d }
    }
    pub fn scale(&self) -> (f64, f64) {
        let m = &self.0;
        let sx = m[0][0].hypot(m[1][0]);
        // The sign carries a mirror flip.
        (sx, if sx > 0.0 { self.determinant() / sx } else { 0.0 })
    }
    pub fn is_axis_aligned(&self) -> bool {
        self.0[0][1].abs() < 1e-6 && self.0[1][0].abs() < 1e-6
    }
    /// The four corners of a `w`×`h` box, clockwise from its local origin.
    pub fn corners(&self, w: f64, h: f64) -> [Point; 4] {
        [(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)].map(|(x, y)| self.apply(Point { x, y }))
    }
    pub fn bounds_of(&self, w: f64, h: f64) -> Rect {
        let c = self.corners(w, h);
        let f = |g: fn(&Point) -> f64| {
            c.iter().map(g).fold((f64::MAX, f64::MIN), |(lo, hi), v| (lo.min(v), hi.max(v)))
        };
        let ((x0, x1), (y0, y1)) = (f(|p| p.x), f(|p| p.y));
        Rect::new(x0, y0, x1 - x0, y1 - y0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_rotation_composes() {
        let parent = Affine::translation(100.0, 50.0).compose(&Affine::rotation_deg(90.0));
        let child = Affine::translation(10.0, 0.0);
        let p = parent.compose(&child).apply(Point { x: 0.0, y: 0.0 });
        assert!((p.x - 100.0).abs() < 1e-9 && (p.y - 60.0).abs() < 1e-9, "{p:?}");
    }

    #[test]
    fn rotated_bounds_match_trigonometry() {
        let b = Affine::rotation_deg(45.0).bounds_of(100.0, 100.0);
        let d = 100.0 * 2f64.sqrt();
        assert!((b.width - d).abs() < 1e-9 && (b.height - d).abs() < 1e-9);
        assert!((b.x + d / 2.0).abs() < 1e-9);
    }

    #[test]
    fn inverse_round_trips() {
        let t = Affine::translation(7.0, -3.0).compose(&Affine::rotation_deg(33.0));
        let p = Point { x: 12.5, y: 99.0 };
        let q = t.inverse().unwrap().apply(t.apply(p));
        assert!((q.x - p.x).abs() < 1e-9 && (q.y - p.y).abs() < 1e-9);
        assert!(Affine([[0.0; 3]; 2]).inverse().is_none());
    }

    #[test]
    fn mirror_is_a_negative_scale() {
        let (sx, sy) = Affine([[-1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]).scale();
        assert_eq!((sx, sy), (1.0, -1.0));
    }

    #[test]
    fn touching_rects_do_not_intersect() {
        let a = Rect::new(0.0, 0.0, 10.0, 10.0);
        assert!(a.intersection(&Rect::new(10.0, 0.0, 5.0, 5.0)).is_none());
        assert!((a.iou(&Rect::new(5.0, 0.0, 10.0, 10.0)) - 1.0 / 3.0).abs() < 1e-9);
    }
}
