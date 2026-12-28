//! Keyframes, turned into the CSS properties they move.
//!
//! REST does not report them. They come from PixelForge's plugin, in the shape Figma's plugin API
//! uses, or already normalized from the desktop app. What has no CSS here is named, not dropped.

use crate::easing::{curve, Curve};
use figma_core::schema::Warning;
use serde_json::{json, Value};
use std::collections::BTreeSet;

struct Key {
    ms: f64,
    value: f64,
    /// Leads to the next one.
    curve: Curve,
    exact: bool,
    kind: String,
}
type Track = Vec<Key>;

pub fn read(node: &Value, w: &mut Vec<Warning>) -> Option<Value> {
    let m = node.get("pixelforgeMotion").filter(|m| m.is_object())?;
    if m.get("tracks").is_some() {
        return Some(trusted(m));
    }
    let animations = m.get("animations")?.as_object().filter(|a| !a.is_empty())?;
    let mut not_read = BTreeSet::new();
    let mut duration: f64 = 0.0;
    let mut found: Vec<(&str, f64, Track)> = Vec::new();
    for (field, binding) in animations {
        let Some(tracks) = binding.get("tracks").and_then(Value::as_array).filter(|t| !t.is_empty()) else {
            // Paints and effects hold a list of bindings.
            if !(binding.is_null() || binding.as_array().is_some_and(Vec::is_empty)) {
                not_read.insert(field.to_lowercase());
            }
            continue;
        };
        duration = duration.max(binding.get("timelineDuration").and_then(Value::as_f64).unwrap_or(0.0) * 1000.0);
        let base = binding.get("baseValue").and_then(Value::as_f64);
        // Several tracks on one property add up, in a way that Figma does not document.
        match (tracks.as_slice(), known(field)) {
            ([one], Some(rest)) => match keys(one, base.unwrap_or(rest), w) {
                Some(k) => found.push((field, base.unwrap_or(rest), k)),
                None => { not_read.insert(field.to_lowercase()); }
            },
            _ => { not_read.insert(field.to_lowercase()); }
        }
    }
    duration = duration.max(found.iter().flat_map(|(_, _, t)| t).map(|k| k.ms).fold(0.0, f64::max));
    let mut tracks = Vec::new();
    let mut take = |names: &[&str]| -> Vec<Option<(f64, Track)>> {
        names.iter().map(|n| found.iter().position(|(f, _, _)| f == n).map(|i| { let (_, b, t) = found.remove(i); (b, t) })).collect()
    };
    // CSS moves both axes with one property.
    for (names, property, rest, write) in [
        (["TRANSLATION_X", "TRANSLATION_Y"], "translate", 0.0, (|x, y| format!("{}px {}px", n(x), n(y))) as fn(f64, f64) -> String),
        (["SCALE_X", "SCALE_Y"], "scale", 1.0, |x, y| format!("{} {}", n(x), n(y))),
    ] {
        let own = |v: f64, base: f64| if property == "translate" { v - base } else { v / if base == 0.0 { 1.0 } else { base } };
        let pair: Vec<Option<Track>> = take(&names).into_iter().map(|t| t.map(|(b, keys)| keys.into_iter().map(|k| Key { value: own(k.value, b), ..k }).collect())).collect();
        if pair.iter().any(Option::is_some) {
            tracks.push(both(property, &pair, rest, duration, write));
        }
    }
    for (field, base, t) in found {
        let (property, value): (&str, Box<dyn Fn(f64) -> String>) = match field {
            "OPACITY" => ("opacity", Box::new(n)),
            // Figma turns counter-clockwise, CSS clockwise.
            "ROTATION" => ("rotate", Box::new(move |v| format!("{}deg", n(base - v)))),
            "SCALE_XY" => ("scale", Box::new(n)),
            "WIDTH" => ("width", Box::new(px)),
            "HEIGHT" => ("height", Box::new(px)),
            "CORNER_RADIUS" => ("border-radius", Box::new(px)),
            "STROKE_WEIGHT" => ("border-width", Box::new(px)),
            "STACK_SPACING" => ("gap", Box::new(px)),
            "STACK_PADDING_TOP" => ("padding-top", Box::new(px)),
            "STACK_PADDING_RIGHT" => ("padding-right", Box::new(px)),
            "STACK_PADDING_BOTTOM" => ("padding-bottom", Box::new(px)),
            _ => ("padding-left", Box::new(px)),
        };
        tracks.push(json!({ "property": property, "keyframes": t.iter().map(|k| frame(k.ms, value(k.value), &k.curve, &k.kind, k.exact)).collect::<Vec<_>>() }));
    }
    let from = |key: &str| m.get(key).cloned().unwrap_or(Value::Null);
    Some(trusted(&json!({
        "durationMs": n(duration).parse::<f64>().unwrap_or(duration), "loop": from("loop"), "transformOrigin": from("transformOrigin"),
        "source": m.get("source").and_then(Value::as_str).unwrap_or("plugin"), "tracks": tracks, "notRead": not_read,
    })))
}

/// Functions that only compute. None of them can load anything.
const FUNCTIONS: [&str; 41] = [
    "calc", "min", "max", "clamp", "rotate", "rotatex", "rotatey", "rotatez", "rotate3d", "scale", "scalex", "scaley", "scalez", "scale3d", "translate", "translatex", "translatey", "translatez", "translate3d",
    "skew", "skewx", "skewy", "matrix", "matrix3d", "perspective", "blur", "brightness", "contrast", "saturate", "opacity", "drop-shadow", "hue-rotate", "rgb", "rgba", "hsl", "hsla", "oklch", "oklab", "color",
    "inset", "circle",
];
/// Whether a text is one value of CSS and nothing else. What a design says ends up in somebody's stylesheet.
fn is_value(v: &str, functions: &[&str]) -> bool {
    let mut depth = 0i32;
    let mut word = String::new();
    for c in v.chars() {
        match c {
            '(' => {
                if !word.is_empty() && !functions.contains(&word.to_lowercase().as_str()) {
                    return false;
                }
                depth += 1;
            }
            ')' => depth -= 1,
            _ if c.is_ascii_alphanumeric() || " .,%#+-*/".contains(c) => {}
            _ => return false,
        }
        if depth < 0 {
            return false;
        }
        if c.is_ascii_alphanumeric() || c == '-' { word.push(c) } else { word.clear() }
    }
    depth == 0 && !v.trim().is_empty() && v.len() <= 300 && !v.contains("/*")
}
fn is_easing(v: &str) -> bool {
    let plain = ["linear", "ease", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"].contains(&v);
    plain || (is_value(v, &["cubic-bezier", "steps", "linear"]) && v.ends_with(')'))
}
/// An animation as it was described, without whatever is no plain CSS. That is named as not read.
fn trusted(m: &Value) -> Value {
    let text = |v: Option<&Value>, ok: &dyn Fn(&str) -> bool| v.and_then(Value::as_str).filter(|s| ok(s)).map(str::to_owned);
    let number = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|x| *x >= 0.0 && *x < 86_400_000.0);
    let mut not_read: Vec<Value> = m.get("notRead").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(Value::is_string).collect();
    let mut tracks = Vec::new();
    for t in m.get("tracks").and_then(Value::as_array).into_iter().flatten() {
        let property = text(t.get("property"), &|p| p.len() <= 60 && p.starts_with(|c: char| c.is_ascii_alphabetic()) && p.chars().all(|c| c.is_ascii_alphabetic() || c == '-'));
        let keyframes: Option<Vec<Value>> = t.get("keyframes").and_then(Value::as_array).filter(|k| !k.is_empty()).and_then(|k| k.iter().map(|k| {
            let e = k.get("easing")?;
            Some(json!({
                "atMs": number(k.get("atMs"))?, "value": text(k.get("value"), &|v| is_value(v, &FUNCTIONS))?,
                "easing": { "kind": e.get("kind").and_then(Value::as_str).unwrap_or("custom"), "css": text(e.get("css"), &is_easing)?, "exact": e.get("exact").and_then(Value::as_bool).unwrap_or(false) },
            }))
        }).collect());
        match (property, keyframes) {
            (Some(property), Some(keyframes)) => tracks.push(json!({ "property": property, "keyframes": keyframes })),
            (Some(property), None) => not_read.push(json!(format!("{property}, because its values are not plain CSS"))),
            _ => not_read.push(json!("something that is no property of CSS")),
        }
    }
    json!({
        "durationMs": number(m.get("durationMs")).unwrap_or(0.0), "loop": text(m.get("loop"), &|l| ["once", "loop", "boomerang"].contains(&l)),
        "transformOrigin": text(m.get("transformOrigin"), &|v| is_value(v, &["calc"])), "source": m.get("source").and_then(Value::as_str).unwrap_or("plugin"),
        "tracks": tracks, "notRead": not_read,
    })
}

/// The value a property has when nothing moves it. `None` for one that is not read.
fn known(field: &str) -> Option<f64> {
    Some(match field {
        "OPACITY" | "SCALE_X" | "SCALE_Y" | "SCALE_XY" => 1.0,
        "TRANSLATION_X" | "TRANSLATION_Y" | "ROTATION" | "WIDTH" | "HEIGHT" | "CORNER_RADIUS" | "STROKE_WEIGHT" | "STACK_SPACING"
        | "STACK_PADDING_TOP" | "STACK_PADDING_RIGHT" | "STACK_PADDING_BOTTOM" | "STACK_PADDING_LEFT" => 0.0,
        _ => return None,
    })
}
fn n(v: f64) -> String {
    let v = (v * 1000.0).round() / 1000.0;
    if v == 0.0 { "0".into() } else { v.to_string() }
}
fn px(v: f64) -> String {
    format!("{}px", n(v))
}
fn frame(ms: f64, value: String, c: &Curve, kind: &str, exact: bool) -> Value {
    json!({ "atMs": (ms * 100.0).round() / 100.0, "value": value, "easing": { "kind": kind, "css": c.css(), "exact": exact } })
}

fn keys(track: &Value, base: f64, w: &mut Vec<Warning>) -> Option<Track> {
    let operation = track.get("keyframeOperation").and_then(Value::as_str).unwrap_or("SET");
    let mut raw: Vec<(f64, f64, &Value)> = track.get("keyframes")?.as_array()?.iter()
        .map(|k| Some((k.get("timelinePosition")?.as_f64()? * 1000.0, k.get("value")?.as_f64()?, k.get("easing").unwrap_or(&Value::Null))))
        .collect::<Option<_>>()?;
    raw.sort_by(|a, b| a.0.total_cmp(&b.0));
    if raw.is_empty() {
        return None;
    }
    let next: Vec<f64> = raw.iter().skip(1).map(|k| k.0).collect();
    Some(raw.into_iter().enumerate().map(|(i, (ms, value, e))| {
        let (curve, exact) = curve(e, next.get(i).map_or(0.0, |n| n - ms), w);
        let value = match operation { "OFFSET" => base + value, "SCALE" => base * value, _ => value };
        Key { ms, value, curve, exact, kind: e.get("type").and_then(Value::as_str).unwrap_or("LINEAR").to_lowercase() }
    }).collect())
}

fn at(t: &Track, ms: f64) -> f64 {
    let after = t.iter().position(|k| k.ms > ms);
    match after {
        Some(0) => t[0].value,
        None => t[t.len() - 1].value,
        Some(i) => {
            let (a, b) = (&t[i - 1], &t[i]);
            a.value + (b.value - a.value) * a.curve.at((ms - a.ms) / (b.ms - a.ms))
        }
    }
}

/// Two axes in one property. Where they do not move in step, they are sampled.
fn both(property: &str, pair: &[Option<Track>], rest: f64, duration: f64, write: fn(f64, f64) -> String) -> Value {
    let value = |i: usize, ms: f64| pair[i].as_ref().map_or(rest, |t| at(t, ms));
    let lead = pair.iter().flatten().next().expect("one of them moves");
    let in_step = pair.iter().flatten().all(|t| t.len() == lead.len() && t.iter().zip(lead).all(|(a, b)| (a.ms - b.ms).abs() < 0.01 && a.curve == b.curve));
    let frames: Vec<Value> = if in_step {
        lead.iter().map(|k| frame(k.ms, write(value(0, k.ms), value(1, k.ms)), &k.curve, &k.kind, k.exact)).collect()
    } else {
        let exact = pair.iter().flatten().flatten().all(|k| k.exact);
        (0..=40).map(|i| f64::from(i) / 40.0 * duration).map(|ms| frame(ms, write(value(0, ms), value(1, ms)), &Curve::Linear, "sampled", exact)).collect()
    };
    json!({ "property": property, "keyframes": frames })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_is_a_value_and_nothing_more() {
        for ok in ["1", "-0.5", "12px", "rotate(45deg) scale(1.2)", "0px 4px 8px rgba(0, 0, 0, 0.2)", "#2563EB", "calc(100% - 4px)", "50% 50%"] {
            assert!(is_value(ok, &FUNCTIONS), "{ok}");
        }
        for bad in ["1; } body { color: red", "url(https://a.test)", "URL(x)", "image-set(x)", "var(--x)", "1)", "(1", "", "\"x\"", "a\\b", "1 /* x", "@import x", "1\n}"] {
            assert!(!is_value(bad, &FUNCTIONS), "{bad}");
        }
        assert!(is_easing("cubic-bezier(0.4, 0, 0.2, 1)") && is_easing("ease-in") && !is_easing("ease; }") && !is_easing("nonsense") && !is_easing("rotate(1)"));
    }

    #[test]
    fn what_is_no_css_is_named_and_left_out() {
        let easing = json!({ "kind": "linear", "css": "linear", "exact": true });
        let track = |property: &str, value: &str| json!({ "property": property, "keyframes": [{ "atMs": 0, "value": value, "easing": easing }] });
        let node = json!({ "pixelforgeMotion": { "durationMs": 500, "loop": "loop", "transformOrigin": "0 0; }", "source": "figma-desktop", "notRead": ["fills"],
            "tracks": [track("opacity", "1"), track("color", "url(x)"), track("x: y; }", "1")] } });
        let m = read(&node, &mut Vec::new()).unwrap();
        assert_eq!(m["tracks"].as_array().unwrap().len(), 1);
        assert_eq!(m["transformOrigin"], Value::Null);
        assert_eq!(m["notRead"], json!(["fills", "color, because its values are not plain CSS", "something that is no property of CSS"]));
    }
}
