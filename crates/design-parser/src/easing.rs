//! Figma's timing curves, as CSS and as numbers.

use crate::warn;
use figma_core::schema::{Easing, Warning};
use serde_json::Value;

/// A curve that can be asked for its value at any point of its time.
#[derive(Debug, Clone, PartialEq)]
pub enum Curve {
    Linear,
    /// Stays, and jumps at the end.
    Hold,
    Bezier(f64, f64, f64, f64),
    /// Evenly spaced values from 0 to 1. What a spring becomes.
    Samples(Vec<f64>),
}

const EASE: Curve = Curve::Bezier(0.25, 0.1, 0.25, 1.0);
const EASE_IN: Curve = Curve::Bezier(0.42, 0.0, 1.0, 1.0);
const EASE_OUT: Curve = Curve::Bezier(0.0, 0.0, 0.58, 1.0);
const EASE_IN_OUT: Curve = Curve::Bezier(0.42, 0.0, 0.58, 1.0);

fn short(v: f64, digits: f64) -> f64 {
    let v = (v * digits).round() / digits;
    if v == 0.0 { 0.0 } else { v }
}

impl Curve {
    pub fn css(&self) -> String {
        match self {
            c if *c == EASE => "ease".into(),
            c if *c == EASE_IN => "ease-in".into(),
            c if *c == EASE_OUT => "ease-out".into(),
            c if *c == EASE_IN_OUT => "ease-in-out".into(),
            Curve::Linear => "linear".into(),
            Curve::Hold => "step-end".into(),
            Curve::Bezier(x1, y1, x2, y2) => {
                let n = |v: &f64| short(*v, 10_000.0);
                format!("cubic-bezier({}, {}, {}, {})", n(x1), n(y1), n(x2), n(y2))
            }
            Curve::Samples(v) => format!("linear({})", v.iter().map(|v| short(*v, 1000.0).to_string()).collect::<Vec<_>>().join(", ")),
        }
    }

    /// `t` from 0 to 1.
    pub fn at(&self, t: f64) -> f64 {
        let t = t.clamp(0.0, 1.0);
        match self {
            Curve::Linear => t,
            Curve::Hold => if t < 1.0 { 0.0 } else { 1.0 },
            Curve::Bezier(x1, y1, x2, y2) => {
                let b = |p1: f64, p2: f64, s: f64| 3.0 * p1 * s * (1.0 - s).powi(2) + 3.0 * p2 * s * s * (1.0 - s) + s.powi(3);
                let (mut low, mut high) = (0.0, 1.0);
                for _ in 0..40 {
                    let mid = (low + high) / 2.0;
                    if b(*x1, *x2, mid) < t { low = mid } else { high = mid }
                }
                b(*y1, *y2, (low + high) / 2.0)
            }
            Curve::Samples(v) => {
                let x = t * (v.len() - 1) as f64;
                let i = (x as usize).min(v.len() - 2);
                v[i] + (v[i + 1] - v[i]) * (x - i as f64)
            }
        }
    }
}

/// One of Figma's curves over a duration. False when Figma names it without publishing its numbers.
pub fn curve(e: &Value, duration_ms: f64, w: &mut Vec<Warning>) -> (Curve, bool) {
    let part = |of: &str, key: &str| e.get(of).and_then(|c| c.get(key)).and_then(Value::as_f64).filter(|n| n.is_finite());
    let seconds = duration_ms / 1000.0;
    match e.get("type").and_then(Value::as_str).unwrap_or("LINEAR") {
        "LINEAR" => (Curve::Linear, true),
        "HOLD" => (Curve::Hold, true),
        "EASE_IN" => (EASE_IN, true),
        "EASE_OUT" => (EASE_OUT, true),
        "EASE_IN_AND_OUT" => (EASE_IN_OUT, true),
        "EASE_IN_BACK" => (Curve::Bezier(0.3, -0.05, 0.7, -0.5), false),
        "EASE_OUT_BACK" => (Curve::Bezier(0.45, 1.45, 0.8, 1.0), false),
        "EASE_IN_AND_OUT_BACK" => (Curve::Bezier(0.7, -0.4, 0.4, 1.4), false),
        "GENTLE" => (spring(1.0, 100.0, 15.0, seconds), false),
        "QUICK" => (spring(1.0, 300.0, 20.0, seconds), false),
        "BOUNCY" => (spring(1.0, 600.0, 15.0, seconds), false),
        "SLOW" => (spring(1.0, 80.0, 20.0, seconds), false),
        "CUSTOM_CUBIC_BEZIER" => {
            let c = |k| part("easingFunctionCubicBezier", k);
            match (c("x1"), c("y1"), c("x2"), c("y2")) {
                (Some(x1), Some(y1), Some(x2), Some(y2)) => (Curve::Bezier(x1.clamp(0.0, 1.0), y1, x2.clamp(0.0, 1.0), y2), true),
                _ => (EASE, false),
            }
        }
        "CUSTOM_SPRING" => {
            let c = |k| part("easingFunctionSpring", k);
            match (c("mass"), c("stiffness"), c("damping"), c("bounce")) {
                (Some(m), Some(k), Some(d), _) if m > 0.0 && k > 0.0 && d >= 0.0 => (spring(m, k, d, seconds), true),
                // Keyframes only say how much it bounces. The spring that comes to rest within the duration.
                (_, _, _, Some(b)) if seconds > 0.0 => {
                    let zeta = (1.0 - b).clamp(0.05, 1.0);
                    let w0 = 6.9 / (zeta * seconds);
                    (spring(1.0, w0 * w0, 2.0 * zeta * w0, seconds), false)
                }
                _ => (EASE_OUT, false),
            }
        }
        other => {
            warn(w, "unknown_value", Some("easing"), format!("unknown easing {other}"));
            (EASE, false)
        }
    }
}

pub fn easing(e: &Value, duration_ms: f64, w: &mut Vec<Warning>) -> Easing {
    let (c, exact) = curve(e, duration_ms, w);
    Easing { kind: e.get("type").and_then(Value::as_str).unwrap_or("LINEAR").to_lowercase(), css: c.css(), exact }
}

/// A damped spring from 0 to 1, released at rest, over the time it is given.
fn spring(mass: f64, stiffness: f64, damping: f64, seconds: f64) -> Curve {
    let w0 = (stiffness / mass).sqrt();
    let zeta = damping / (2.0 * (stiffness * mass).sqrt());
    let at = |t: f64| {
        if (zeta - 1.0).abs() < 1e-6 {
            1.0 - (-w0 * t).exp() * (1.0 + w0 * t)
        } else if zeta < 1.0 {
            let wd = w0 * (1.0 - zeta * zeta).sqrt();
            1.0 - (-zeta * w0 * t).exp() * ((wd * t).cos() + zeta * w0 / wd * (wd * t).sin())
        } else {
            let s = w0 * (zeta * zeta - 1.0).sqrt();
            let (a, b) = (-zeta * w0 + s, -zeta * w0 - s);
            1.0 - (b * (a * t).exp() - a * (b * t).exp()) / (b - a)
        }
    };
    let steps = 32;
    // It ends where it should, also when the duration cuts it short.
    Curve::Samples((0..=steps).map(|i| if i == steps { 1.0 } else { at(seconds * f64::from(i) / f64::from(steps)) }).collect())
}
