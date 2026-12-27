//! sRGB to CIE Lab (D65) and CIEDE2000.

pub type Lab = [f64; 3];

pub fn to_lab(rgb: [u8; 3]) -> Lab {
    let lin = |v: u8| {
        let c = v as f64 / 255.0;
        if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    };
    let [r, g, b] = rgb.map(lin);
    let f = |t: f64| if t > 216.0 / 24389.0 { t.cbrt() } else { (24389.0 / 27.0 * t + 16.0) / 116.0 };
    let x = f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047);
    let y = f(0.2126729 * r + 0.7151522 * g + 0.0721750 * b);
    let z = f((0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883);
    [116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z)]
}

/// Sharma, Wu and Dalal's formulation of CIEDE2000, with unit weights.
pub fn ciede2000(p: Lab, q: Lab) -> f64 {
    let pow7 = |v: f64| v.powi(7);
    let k = 25f64.powi(7);
    let c_mean = (p[1].hypot(p[2]) + q[1].hypot(q[2])) / 2.0;
    let g = 0.5 * (1.0 - (pow7(c_mean) / (pow7(c_mean) + k)).sqrt());
    let (a1, a2) = (p[1] * (1.0 + g), q[1] * (1.0 + g));
    let (c1, c2) = (a1.hypot(p[2]), a2.hypot(q[2]));
    let hue = |a: f64, b: f64| if a == 0.0 && b == 0.0 { 0.0 } else { b.atan2(a).to_degrees().rem_euclid(360.0) };
    let (h1, h2) = (hue(a1, p[2]), hue(a2, q[2]));

    let dl = q[0] - p[0];
    let dc = c2 - c1;
    let grey = c1 * c2 == 0.0;
    let dh = if grey { 0.0 } else {
        let d = h2 - h1;
        if d > 180.0 { d - 360.0 } else if d < -180.0 { d + 360.0 } else { d }
    };
    let dhh = 2.0 * (c1 * c2).sqrt() * (dh / 2.0).to_radians().sin();

    let l = (p[0] + q[0]) / 2.0;
    let c = (c1 + c2) / 2.0;
    let h = if grey { h1 + h2 }
        else if (h1 - h2).abs() <= 180.0 { (h1 + h2) / 2.0 }
        else if h1 + h2 < 360.0 { (h1 + h2 + 360.0) / 2.0 }
        else { (h1 + h2 - 360.0) / 2.0 };
    let cos = |d: f64| d.to_radians().cos();
    let t = 1.0 - 0.17 * cos(h - 30.0) + 0.24 * cos(2.0 * h) + 0.32 * cos(3.0 * h + 6.0) - 0.20 * cos(4.0 * h - 63.0);
    let l50 = (l - 50.0).powi(2);
    let sl = 1.0 + 0.015 * l50 / (20.0 + l50).sqrt();
    let sc = 1.0 + 0.045 * c;
    let sh = 1.0 + 0.015 * c * t;
    let theta = 30.0 * (-((h - 275.0) / 25.0).powi(2)).exp();
    let rt = -2.0 * (pow7(c) / (pow7(c) + k)).sqrt() * (2.0 * theta).to_radians().sin();
    let (x, y, z) = (dl / sl, dc / sc, dhh / sh);
    (x * x + y * y + z * z + rt * y * z).max(0.0).sqrt()
}
