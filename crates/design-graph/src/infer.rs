//! Heuristics. Everything here writes to `inferences`, never to a fact.

use crate::Graph;
use figma_core::schema::{Inference, Node};
use geometry::Rect;
use serde_json::{json, Value};

const VECTOR_TYPES: &[&str] = &["VECTOR", "BOOLEAN_OPERATION", "STAR", "LINE", "ELLIPSE", "REGULAR_POLYGON", "RECTANGLE"];

pub fn run(g: &mut Graph) {
    let found: Vec<Vec<Inference>> = g.nodes.iter().map(|n| {
        let mut v = Vec::new();
        v.extend(stack(g, n));
        v.extend(icon(g, n));
        v.extend(direction(n));
        v
    }).collect();
    for (n, i) in g.nodes.iter_mut().zip(found) {
        n.inferences = i;
    }
}

fn inference(property: &str, value: Value, rule: &str, confidence: f64) -> Inference {
    Inference { property: property.into(), value, rule: rule.into(), confidence }
}

/// A container without auto layout whose children still form a row or a column.
fn stack(g: &Graph, n: &Node) -> Option<Inference> {
    if n.layout.mode != "none" || !matches!(n.node_type.as_str(), "FRAME" | "GROUP" | "COMPONENT" | "INSTANCE") {
        return None;
    }
    let own = n.geometry.absolute_bounds?;
    let rects: Vec<Rect> = g.children(n).filter(|c| c.visible).filter_map(|c| c.geometry.absolute_bounds).collect();
    if rects.len() < 2 {
        return None;
    }
    let gaps = |start: fn(&Rect) -> f64, end: fn(&Rect) -> f64| -> Option<Vec<f64>> {
        let mut r = rects.clone();
        r.sort_by(|a, b| start(a).total_cmp(&start(b)));
        let g: Vec<f64> = r.windows(2).map(|w| start(&w[1]) - end(&w[0])).collect();
        g.iter().all(|v| *v >= -0.5).then_some(g)
    };
    let column = gaps(|r| r.y, Rect::bottom);
    let row = gaps(|r| r.x, Rect::right);
    let (mode, gaps) = match (row, column) {
        // Children on a diagonal satisfy both; that is not a stack.
        (Some(_), Some(_)) => return None,
        (Some(g), None) => ("horizontal", g),
        (None, Some(g)) => ("vertical", g),
        (None, None) => return Some(inference("layout.mode", json!("overlay"), "children overlap on both axes", 0.8)),
    };
    let (lo, hi) = gaps.iter().fold((f64::MAX, f64::MIN), |(l, h), v| (l.min(*v), h.max(*v)));
    let even = hi - lo <= 1.0;
    let same = |f: fn(&Rect) -> f64| rects.iter().all(|r| (f(r) - f(&rects[0])).abs() <= 1.0);
    let align = if mode == "vertical" {
        [("min", same(|r| r.x)), ("center", same(|r| r.x + r.width / 2.0)), ("max", same(Rect::right))]
    } else {
        [("min", same(|r| r.y)), ("center", same(|r| r.y + r.height / 2.0)), ("max", same(Rect::bottom))]
    }.into_iter().find(|(_, ok)| *ok).map(|(a, _)| a);
    let first = rects.iter().fold((f64::MAX, f64::MAX), |(x, y), r| (x.min(r.x), y.min(r.y)));
    let value = json!({
        "mode": mode, "gap": if even { json!(lo) } else { Value::Null }, "gaps": gaps,
        "crossAxisAlign": align, "offset": [first.0 - own.x, first.1 - own.y],
    });
    let confidence = match (even, align.is_some()) { (true, true) => 0.9, (true, false) | (false, true) => 0.7, _ => 0.5 };
    Some(inference("layout", value, "children are ordered without overlap on one axis", confidence))
}

fn icon(g: &Graph, n: &Node) -> Option<Inference> {
    let b = n.geometry.absolute_bounds?;
    if !matches!(n.node_type.as_str(), "FRAME" | "GROUP" | "COMPONENT" | "INSTANCE")
        || n.child_ids.is_empty() || b.width > 64.0 || b.height > 64.0 {
        return None;
    }
    let parts: Vec<&Node> = g.subtree(&n.id).ok()?.into_iter().skip(1).filter(|c| c.effective_visible).collect();
    let is_shape = |c: &&Node| VECTOR_TYPES.contains(&c.node_type.as_str());
    let containers_ok = parts.iter().all(|c| is_shape(c) || !c.child_ids.is_empty());
    // Rectangles alone are more likely a placeholder or a divider.
    let has_vector = parts.iter().any(|c| matches!(c.node_type.as_str(), "VECTOR" | "BOOLEAN_OPERATION" | "STAR"));
    // A small box with its own background or blur is a control holding an icon, not an icon.
    let paints = |x: &Node| x.style.fills.iter().chain(&x.style.strokes).any(|p| p.visible) || x.style.effects.iter().any(|e| e.visible);
    // Report the outermost icon only.
    let nested = g.parent(n).is_some_and(|p| {
        p.child_ids.len() == 1 && !paints(p) && p.geometry.absolute_bounds.is_some_and(|pb| pb.width <= 64.0 && pb.height <= 64.0)
            && matches!(p.node_type.as_str(), "FRAME" | "GROUP" | "COMPONENT" | "INSTANCE")
    });
    (containers_ok && has_vector && !nested && !paints(n))
        .then(|| inference("role", json!("icon"), "at most 64px, paints nothing itself and holds only vector shapes", 0.85))
}

/// Direction of the first strongly directional character (Unicode rule P2).
fn direction(n: &Node) -> Option<Inference> {
    let t = n.typography.as_ref()?;
    let strong = t.characters.chars().find(|c| c.is_alphabetic())?;
    let rtl = matches!(strong as u32, 0x0590..=0x08FF | 0xFB1D..=0xFDFF | 0xFE70..=0xFEFF | 0x10800..=0x10FFF | 0x1E800..=0x1EFFF);
    rtl.then(|| inference("direction", json!("rtl"), "first strong character is right-to-left", 0.95))
}
