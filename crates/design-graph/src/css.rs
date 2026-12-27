//! Translates a node into CSS declarations, as a recommendation for implementers.
//! The design graph itself stays free of CSS.

use crate::{Graph, GraphError};
use figma_core::schema::{Node, Paint, TextStyle};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Default, Serialize)]
pub struct Css {
    pub declarations: BTreeMap<String, String>,
    /// Where CSS cannot say exactly what Figma says.
    pub notes: Vec<String>,
    /// What the declarations leave out or only approximate. Whoever uses them has to say so.
    pub lost: Vec<String>,
}

fn px(v: f64) -> String {
    if v == 0.0 { return "0".into(); }
    let r = (v * 1000.0).round() / 1000.0;
    format!("{r}px")
}
fn sides(v: [f64; 4]) -> String {
    let [a, b, c, d] = v.map(px);
    if a == b && b == c && c == d { a }
    else if a == c && b == d { format!("{a} {b}") }
    else { format!("{a} {b} {c} {d}") }
}

/// Figma gradients run between two free handles, and a third one says how they are skewed;
/// CSS ones span the box at an angle. Stops are projected onto the CSS line so colours land on
/// the same pixels.
fn linear_gradient(p: &Paint, w: f64, h: f64) -> Option<String> {
    let g = p.gradient.as_ref()?;
    let (a, b) = (g.handles.first()?, g.handles.get(1)?);
    let (ax, ay, dx, dy) = (a.x * w, a.y * h, (b.x - a.x) * w, (b.y - a.y) * h);
    // Lines of equal colour run towards the third handle, which is only at a right angle to the
    // gradient as long as the box was never stretched.
    let across = g.handles.get(2).map(|c| ((c.x - a.x) * w, (c.y - a.y) * h)).filter(|(x, y)| x.hypot(*y) > 1e-6).unwrap_or((-dy, dx));
    let (mut ux, mut uy) = (across.1, -across.0);
    let len = ux.hypot(uy);
    if len < 1e-9 { return None; }
    (ux, uy) = (ux / len, uy / len);
    let reach = dx * ux + dy * uy;
    if reach.abs() < 1e-9 { return None; }
    if reach < 0.0 { (ux, uy) = (-ux, -uy); }
    let css_len = (w * ux).abs() + (h * uy).abs();
    let stops: Vec<String> = g.stops.iter().map(|s| {
        let along = (ax + dx * s.position - w / 2.0) * ux + (ay + dy * s.position - h / 2.0) * uy;
        let pct = (along / css_len + 0.5) * 100.0;
        format!("{} {}%", s.hex, (pct * 100.0).round() / 100.0 + 0.0)
    }).collect();
    let deg = ux.atan2(-uy).to_degrees().rem_euclid(360.0);
    Some(format!("linear-gradient({}deg, {})", (deg * 100.0).round() / 100.0 + 0.0, stops.join(", ")))
}

fn channels(hex: &str) -> [f64; 4] {
    let at = |i: usize| hex.get(i..i + 2).and_then(|v| u8::from_str_radix(v, 16).ok()).unwrap_or(255) as f64;
    [at(1), at(3), at(5), at(7)]
}
fn colour_at(stops: &[(f64, String)], t: f64) -> String {
    let next = stops.iter().position(|s| s.0 >= t).unwrap_or(stops.len() - 1);
    let (a, b) = (&stops[next.saturating_sub(1)], &stops[next]);
    let k = if b.0 - a.0 < 1e-9 { 1.0 } else { ((t - a.0) / (b.0 - a.0)).clamp(0.0, 1.0) };
    let (x, y) = (channels(&a.1), channels(&b.1));
    let mix: Vec<String> = (0..4).map(|i| format!("{:02X}", (x[i] + (y[i] - x[i]) * k).round() as u8)).collect();
    format!("#{}{}", mix[..3].concat(), if mix[3] == "FF" { "" } else { &mix[3] })
}

/// Radial gradients whose handles lie along the axes, and angular ones. CSS cannot tilt an ellipse.
fn css_gradient(p: &Paint, w: f64, h: f64) -> Option<String> {
    let g = p.gradient.as_ref()?;
    let at = |i: usize| g.handles.get(i).map(|v| (v.x * w, v.y * h));
    let ((cx, cy), (ax, ay), (bx, by)) = (at(0)?, at(1)?, at(2)?);
    let ((ax, ay), (bx, by)) = ((ax - cx, ay - cy), (bx - cx, by - cy));
    let (r1, r2) = (ax.hypot(ay), bx.hypot(by));
    let r = |v: f64| (v * 100.0).round() / 100.0 + 0.0;
    let stops = |unit: &str, whole: f64| g.stops.iter().map(|s| format!("{} {}{unit}", s.hex, r(s.position * whole))).collect::<Vec<_>>().join(", ");
    if r1 < 1e-6 || r2 < 1e-6 { return None; }
    if p.kind == "gradient_angular" {
        // Mirrored: it would run anticlockwise, which CSS has no word for.
        if ax * by - ay * bx <= 0.0 { return None; }
        let from = ax.atan2(-ay).to_degrees().rem_euclid(360.0);
        let head = format!("conic-gradient(from {}deg at {} {}, ", r(from), px(cx), px(cy));
        if (r1 - r2).abs() < 0.5 && (ax * bx + ay * by).abs() < 0.01 * r1 * r2 { return Some(format!("{head}{})", stops("deg", 360.0))); }
        // Stretched with its box, so colours turn faster along the short side. CSS turns evenly;
        // extra stops at the angles where the colours really are make up for it.
        let known: Vec<(f64, String)> = g.stops.iter().map(|s| (s.position, s.hex.clone())).collect();
        if known.is_empty() { return None; }
        let mut turns: Vec<f64> = (0..=48).map(|i| i as f64 / 48.0).chain(known.iter().map(|s| s.0)).collect();
        turns.sort_by(f64::total_cmp);
        turns.dedup_by(|x, y| (*x - *y).abs() < 1e-6);
        let list: Vec<String> = turns.iter().map(|t| {
            let (sin, cos) = (t * std::f64::consts::TAU).sin_cos();
            let on_screen = (cos * ax + sin * bx).atan2(-(cos * ay + sin * by)).to_degrees();
            let deg = if *t > 0.999_999 { 360.0 } else { (on_screen - from).rem_euclid(360.0) };
            format!("{} {}deg", colour_at(&known, *t), r(if *t < 1e-6 { 0.0 } else { deg }))
        }).collect();
        return Some(format!("{head}{})", list.join(", ")));
    }
    let (rx, ry) = if ay.abs() < 0.5 && bx.abs() < 0.5 { (r1, r2) } else if ax.abs() < 0.5 && by.abs() < 0.5 { (r2, r1) } else if (r1 - r2).abs() < 0.5 { (r1, r1) } else { return None };
    Some(format!("radial-gradient({} {} at {} {}, {})", px(rx), px(ry), px(cx), px(cy), stops("%", 100.0)))
}

fn text_css(t: &TextStyle, d: &mut BTreeMap<String, String>, notes: &mut Vec<String>) {
    let mut set = |k: &str, v: String| { d.insert(k.into(), v); };
    if let Some(f) = &t.font_family { set("font-family", format!("\"{f}\"")); }
    if let Some(w) = t.font_weight { set("font-weight", format!("{w}")); }
    if let Some(s) = t.font_size { set("font-size", px(s)); }
    if t.italic { set("font-style", "italic".into()); }
    if t.letter_spacing != 0.0 { set("letter-spacing", px(t.letter_spacing)); }
    if let Some(l) = t.line_height_px {
        set("line-height", px(l));
        if t.line_height_unit.as_deref() == Some("intrinsic_%") {
            notes.push("line height is the font's own (Auto) in Figma; the px value is what Figma computed".into());
        }
    }
    if let Some(c) = &t.hex { set("color", c.clone()); }
    match t.text_case.as_deref() {
        Some("upper") => set("text-transform", "uppercase".into()),
        Some("lower") => set("text-transform", "lowercase".into()),
        Some("title") => set("text-transform", "capitalize".into()),
        Some("small_caps") => set("font-variant-caps", "small-caps".into()),
        Some("small_caps_forced") => set("font-variant-caps", "all-small-caps".into()),
        _ => {}
    }
    match t.decoration.as_deref() {
        Some("strikethrough") => set("text-decoration-line", "line-through".into()),
        Some(x) => set("text-decoration-line", x.into()),
        None => {}
    }
}

impl Graph {
    fn follows_absolute(&self, n: &Node) -> bool {
        self.parent(n).is_some_and(|p| self.children(p).take_while(|k| k.id != n.id).any(|k| k.effective_visible && self.is_absolute_positioned(k)))
    }

    pub fn css(&self, id: &str) -> Result<Css, GraphError> {
        let n = self.get(id)?;
        let mut c = Css::default();
        self.box_css(n, &mut c);
        self.paint_css(n, &mut c);
        if let Some(t) = &n.typography {
            text_css(&t.base, &mut c.declarations, &mut c.notes);
            if let Some(a) = t.align_horizontal.as_deref() {
                let v = if a == "justified" { "justify" } else { a };
                c.declarations.insert("text-align".into(), v.into());
            }
            if n.inferences.iter().any(|i| i.property == "direction") {
                c.declarations.insert("direction".into(), "rtl".into());
                c.notes.push("direction is inferred from the text".into());
            }
            if t.runs.len() > 1 {
                c.notes.push(format!("mixed formatting: {} runs, see typography.runs; these are the base styles", t.runs.len()));
            }
            if t.truncation || t.auto_resize == "truncate" {
                c.declarations.insert("text-overflow".into(), "ellipsis".into());
                c.declarations.insert("overflow".into(), "hidden".into());
            }
        }
        Ok(c)
    }

    fn box_css(&self, n: &Node, c: &mut Css) {
        let l = &n.layout;
        let mut set = |k: &str, v: String| { c.declarations.insert(k.into(), v); };
        let align = |a: &str| match a {
            "center" => "center", "max" => "flex-end", "space_between" => "space-between", "baseline" => "baseline", _ => "flex-start",
        };
        if l.mode == "horizontal" || l.mode == "vertical" {
            set("display", "flex".into());
            set("flex-direction", if l.mode == "horizontal" { "row" } else { "column" }.into());
            set("justify-content", align(l.main_axis_align.as_deref().unwrap_or("min")).into());
            set("align-items", align(l.cross_axis_align.as_deref().unwrap_or("min")).into());
            if l.wrap { set("flex-wrap", "wrap".into()); }
            if l.main_axis_align.as_deref() != Some("space_between") {
                let cross = l.cross_axis_spacing.filter(|_| l.wrap);
                if l.item_spacing > 0.0 || cross.is_some() {
                    let main = l.item_spacing.max(0.0);
                    set("gap", match cross {
                        Some(x) if l.mode == "horizontal" => format!("{} {}", px(x), px(main)),
                        Some(x) => format!("{} {}", px(main), px(x)),
                        None => px(main),
                    });
                }
            }
        }
        if l.mode == "grid" {
            set("display", "grid".into());
            for (prop, key) in [("grid-template-columns", "columnsSizing"), ("grid-template-rows", "rowsSizing")] {
                if let Some(v) = l.grid.get(key).and_then(|v| v.as_str()) { set(prop, v.into()); }
            }
            for (prop, key) in [("row-gap", "rowGap"), ("column-gap", "columnGap")] {
                if let Some(v) = l.grid.get(key).and_then(|v| v.as_f64()) { set(prop, px(v)); }
            }
        }
        if l.mode != "none" && l.padding.iter().any(|p| *p != 0.0) { set("padding", sides(l.padding)); }
        let size = n.geometry.size.map(|s| (s.x, s.y)).or(n.geometry.absolute_bounds.map(|b| (b.width, b.height)));
        let parent = self.parent(n).map(|p| p.layout.mode.as_str()).unwrap_or("none");
        if let Some((w, h)) = size {
            for (prop, main, sizing, v) in [
                ("width", "horizontal", l.sizing_horizontal.as_deref(), w),
                ("height", "vertical", l.sizing_vertical.as_deref(), h),
            ] {
                match sizing {
                    Some("hug") => {}
                    // The frame being built has no parent here to fill.
                    Some("fill") if self.parent(n).is_none() => set(prop, px(v)),
                    Some("fill") if parent == main => { set("flex", "1 1 0".into()); set(&format!("min-{prop}"), "0".into()); }
                    Some("fill") => set("align-self", "stretch".into()),
                    _ => {
                        set(prop, px(v));
                        // Figma never shrinks a fixed child; a flex container does by default.
                        if parent == main && !self.is_absolute_positioned(n) { set("flex-shrink", "0".into()); }
                    }
                }
            }
        }
        for (k, v) in [("min-width", l.min_width), ("max-width", l.max_width), ("min-height", l.min_height), ("max-height", l.max_height)] {
            if let Some(v) = v { set(k, px(v)); }
        }
        if self.is_absolute_positioned(n) {
            if let Some(r) = n.geometry.parent_relative {
                set("position", "absolute".into());
                let (mut x, mut y) = (r.x, r.y);
                // Bounds of something turned are no use to CSS, which turns the box itself. The
                // transform has its corner; inside a group it is relative to the frame around it.
                let turned = |g: &figma_core::schema::Geometry| g.absolute_rotation.is_some_and(|r| r.abs() > 0.01);
                let mirrored = n.geometry.scale.is_some_and(|s| s.0 < 0.0 || s.1 < 0.0);
                let up = self.parent(n);
                if let (true, false, Some(t)) = (turned(&n.geometry) || up.is_some_and(|p| turned(&p.geometry)), mirrored, n.geometry.relative_transform) {
                    let g = up.filter(|p| p.node_type == "GROUP").and_then(|p| p.geometry.relative_transform);
                    (x, y) = (t.0[0][2] - g.map_or(0.0, |g| g.0[0][2]), t.0[1][2] - g.map_or(0.0, |g| g.0[1][2]));
                    if n.geometry.rotation.is_some_and(|r| r.abs() > 0.01) { set("transform-origin", "0 0".into()); }
                }
                set("left", px(x));
                set("top", px(y));
            }
        }
        // `position` also lifts a box above later siblings, so those need it too to stay on top.
        else if self.children(n).any(|k| k.effective_visible && self.is_absolute_positioned(k)) || self.follows_absolute(n) { set("position", "relative".into()); }
        // The first layer is on top here, against the order of the markup.
        if l.reverse_z { set("isolation", "isolate".into()); }
        if let Some(p) = self.parent(n).filter(|p| p.layout.reverse_z) {
            set("z-index", format!("{}", self.children(p).skip_while(|k| k.id != n.id).count()));
        }
        if let Some(a) = l.aspect_ratio { set("aspect-ratio", format!("{}", (a * 10000.0).round() / 10000.0)); }
        if n.geometry.clips_content { set("overflow", "hidden".into()); }
        if let Some(r) = n.geometry.rotation.filter(|r| r.abs() > 0.01) {
            set("transform", format!("rotate({}deg)", (r * 100.0).round() / 100.0));
            c.notes.push("rotated: width and height are the size before turning".into());
        }
        if l.item_spacing < 0.0 {
            c.notes.push(format!("item spacing is {}px; CSS gap cannot be negative, use negative margins", l.item_spacing));
        }
        let borders = n.style.stroke_weights.is_some_and(|w| w.iter().any(|v| *v > 0.0));
        if l.mode != "none" && borders && !l.strokes_included {
            c.notes.push("Figma strokes take no layout space here; a CSS border does. Use an inset box-shadow or reduce padding".into());
        }
    }

    fn paint_css(&self, n: &Node, c: &mut Css) {
        let s = &n.style;
        let size = n.geometry.size.map(|s| (s.x, s.y)).or(n.geometry.absolute_bounds.map(|b| (b.width, b.height))).unwrap_or((0.0, 0.0));
        let mut notes = Vec::new();
        let mut lost = Vec::new();
        let mut set = |k: &str, v: String| { c.declarations.insert(k.into(), v); };
        let is_text = n.typography.is_some();
        if n.assets.iter().any(|a| a.kind == "vector") {
            // Its fill colours a shape, not a box: a background would paint a rectangle.
            for (prop, paints) in [("fill", &s.fills), ("stroke", &s.strokes)] {
                if let Some(h) = paints.iter().rev().find(|p| p.visible).and_then(|p| p.hex.clone()) { set(prop, h); }
            }
            if s.opacity < 1.0 { set("opacity", format!("{}", (s.opacity * 1000.0).round() / 1000.0)); }
            c.notes.push("a vector shape: export it as SVG; fill and stroke apply to its path".into());
            return;
        }
        if n.node_type == "ELLIPSE" { set("border-radius", "50%".into()); }
        let visible: Vec<&Paint> = s.fills.iter().filter(|p| p.visible).collect();
        if !is_text {
            // CSS lists backgrounds top first, Figma bottom first.
            let mut layers = Vec::new();
            for (i, p) in visible.iter().enumerate().rev() {
                match p.kind.as_str() {
                    "solid" => {
                        let h = p.hex.clone().unwrap_or_default();
                        if i == 0 { set("background-color", h) } else { layers.push(format!("linear-gradient({h}, {h})")) }
                    }
                    "gradient_linear" => layers.extend(linear_gradient(p, size.0, size.1)),
                    "gradient_radial" | "gradient_angular" if css_gradient(p, size.0, size.1).is_some() => layers.extend(css_gradient(p, size.0, size.1)),
                    "image" => notes.push(format!("image fill {} ({})", p.image.as_ref().and_then(|i| i.image_ref.as_deref()).unwrap_or("?"),
                        p.image.as_ref().and_then(|i| i.scale_mode.as_deref()).unwrap_or("fill"))),
                    k => lost.push(format!("{k} fill has no direct CSS translation here")),
                }
            }
            if !layers.is_empty() { set("background-image", layers.join(", ")); }
        } else if let Some(p) = visible.iter().rev().find(|p| p.kind != "solid") {
            let image = if p.kind == "gradient_linear" { linear_gradient(p, size.0, size.1) } else { css_gradient(p, size.0, size.1) };
            if let (Some(i), 1) = (image, visible.len()) {
                set("background-image", i);
                set("background-clip", "text".into());
                set("-webkit-text-fill-color", "transparent".into());
            } else { lost.push(format!("text is filled with {}{}", p.kind, if visible.len() > 1 { " among other fills" } else { "" })); }
        }
        if let Some(r) = s.corner_radii.filter(|r| r.iter().any(|v| *v > 0.0)) {
            set("border-radius", if r.iter().all(|v| *v == r[0]) { px(r[0]) } else { r.map(px).join(" ") });
            if s.corner_smoothing > 0.0 { lost.push(format!("corner smoothing {} is not reproducible with border-radius", s.corner_smoothing)); }
        }
        let stroke = s.strokes.iter().rev().find(|p| p.visible);
        if let (Some(p), Some(w), false) = (stroke, s.stroke_weights, is_text) {
            if let Some(h) = &p.hex {
                set("border-color", h.clone());
                set("border-style", if s.stroke_dashes.is_empty() { "solid" } else { "dashed" }.into());
                set("border-width", sides(w));
            } else { lost.push(format!("{} stroke has no direct CSS border", p.kind)); }
            if s.stroke_align.as_deref().is_some_and(|a| a != "inside") {
                notes.push(format!("stroke is {}-aligned; it extends beyond the box, unlike a CSS border", s.stroke_align.as_deref().unwrap_or("")));
            }
            if !s.stroke_dashes.is_empty() { lost.push(format!("dash pattern {:?} is approximated by `dashed`", s.stroke_dashes)); }
        }
        let mut shadows = Vec::new();
        for e in s.effects.iter().filter(|e| e.visible).rev() {
            let r = e.radius.unwrap_or(0.0);
            match e.kind.as_str() {
                "drop_shadow" | "inner_shadow" => {
                    let o = e.offset.unwrap_or(figma_core::raw::Vector { x: 0.0, y: 0.0 });
                    let inset = if e.kind == "inner_shadow" { "inset " } else { "" };
                    let spread = e.spread.filter(|v| *v != 0.0 && !is_text).map(|v| format!(" {}", px(v))).unwrap_or_default();
                    shadows.push(format!("{inset}{} {} {}{spread} {}", px(o.x), px(o.y), px(r), e.hex.as_deref().unwrap_or("#000000")));
                }
                // Figma's blur radius is about twice the CSS standard deviation.
                "layer_blur" => { set("filter", format!("blur({})", px(r / 2.0))); }
                "background_blur" => { set("backdrop-filter", format!("blur({})", px(r / 2.0))); }
                k => lost.push(format!("{k} effect has no CSS equivalent")),
            }
        }
        if !shadows.is_empty() { set(if is_text { "text-shadow" } else { "box-shadow" }, shadows.join(", ")); }
        if s.opacity < 1.0 { set("opacity", format!("{}", (s.opacity * 1000.0).round() / 1000.0)); }
        if let Some(b) = &s.blend_mode { set("mix-blend-mode", b.replace('_', "-")); }
        if let Some(m) = &s.masked_by { notes.push(format!("masked by sibling {m}")); }
        c.notes.extend(notes);
        c.lost = lost;
    }
}
