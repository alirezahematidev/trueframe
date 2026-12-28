//! Turns raw Figma JSON into normalized nodes.
//!
//! A node that cannot be understood is kept with its raw data and a warning; one
//! malformed node never costs the rest of the document.

mod easing;
mod motion;
mod prototype;
mod text;
mod tokens;

pub use tokens::Variables;

use figma_core::raw::{self, ComponentMeta, Extra, StyleMeta};
use figma_core::schema::*;
use geometry::{Affine, Rect};
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// Largest disagreement, in px, between Figma's bounds and ones computed from transforms.
const GEOMETRY_TOLERANCE: f64 = 0.75;

#[derive(Default)]
pub struct Context {
    pub components: BTreeMap<String, ComponentMeta>,
    pub component_sets: BTreeMap<String, ComponentMeta>,
    pub styles: BTreeMap<String, StyleMeta>,
    /// `None` when Figma did not provide variables (they need an Enterprise plan).
    pub variables: Option<Variables>,
}

/// What a node inherits from its ancestors.
#[derive(Clone)]
struct Inherited {
    parent_id: Option<String>,
    parent_bounds: Option<Rect>,
    parent_auto_layout: bool,
    /// Transform of the direct parent.
    parent_transform: Option<Affine>,
    /// Transform of the nearest ancestor that is not a group or boolean operation.
    container_transform: Option<Affine>,
    visible: bool,
    opacity: f64,
    instance: Option<String>,
    modes: BTreeMap<String, String>,
    depth: usize,
}

pub fn parse_tree(root: Value, ctx: &Context) -> Vec<Node> {
    let mut out = Vec::new();
    let inherited = Inherited {
        parent_id: None,
        parent_bounds: None,
        parent_auto_layout: false,
        parent_transform: None,
        container_transform: None,
        visible: true,
        opacity: 1.0,
        instance: None,
        modes: BTreeMap::new(),
        depth: 0,
    };
    visit(root, 0, None, &inherited, ctx, &mut out);
    out
}

fn visit(
    mut value: Value,
    z_index: usize,
    masked_by: Option<String>,
    up: &Inherited,
    ctx: &Context,
    out: &mut Vec<Node>,
) -> Option<String> {
    let children = match value.as_object_mut().and_then(|o| o.remove("children")) {
        Some(Value::Array(c)) => c,
        _ => Vec::new(),
    };
    let raw_node: raw::Node = match serde_json::from_value(value.clone()) {
        Ok(n) => n,
        Err(e) => {
            // Without an ID the node cannot be referenced, but its children still can be.
            let id = value.get("id")?.as_str()?.to_string();
            let minimal = json!({
                "id": id,
                "name": value.get("name").and_then(Value::as_str).unwrap_or(""),
                "type": value.get("type").and_then(Value::as_str).unwrap_or("UNKNOWN"),
            });
            let mut n: raw::Node = serde_json::from_value(minimal).expect("minimal node is valid");
            n.extra.insert("__parseError".into(), Value::String(e.to_string()));
            n
        }
    };

    let mut warnings = Vec::new();
    let is_document = matches!(raw_node.kind.as_str(), "DOCUMENT" | "CANVAS");
    let transparent = matches!(raw_node.kind.as_str(), "GROUP" | "BOOLEAN_OPERATION");
    let geometry = parse_geometry(&raw_node, up, is_document, &mut warnings);
    let mut modes = up.modes.clone();
    modes.extend(raw_node.explicit_variable_modes.clone().unwrap_or_default());

    let id = raw_node.id.clone();
    let opacity = raw_node.opacity.unwrap_or(1.0);
    let visible = up.visible && raw_node.visible;
    let layout = parse_layout(&raw_node, up.parent_auto_layout, &mut warnings);
    let down = Inherited {
        parent_id: Some(id.clone()),
        parent_bounds: geometry.absolute_bounds,
        parent_auto_layout: layout.mode != "none",
        parent_transform: if is_document { Some(Affine::IDENTITY) } else { geometry.absolute_transform },
        container_transform: if is_document {
            Some(Affine::IDENTITY)
        } else if transparent {
            up.container_transform
        } else {
            geometry.absolute_transform
        },
        visible,
        opacity: up.opacity * opacity,
        instance: if raw_node.kind == "INSTANCE" { Some(id.clone()) } else { up.instance.clone() },
        modes: modes.clone(),
        depth: up.depth + 1,
    };

    let mut style = parse_style(&raw_node, ctx, &mut warnings);
    style.effective_opacity = down.opacity;
    style.masked_by = masked_by;
    let typography = (raw_node.kind == "TEXT").then(|| text::parse(&raw_node, &mut warnings));
    let component = parse_component(&raw_node, up, ctx, &mut warnings);
    let tokens = tokens::bindings(&value, &modes, ctx.variables.as_ref());
    // Without variables no binding resolves. That is one fact about the design, stated in its
    // summary, and says nothing about how well this node was understood.
    let said = |t: &TokenBinding| ctx.variables.as_ref().is_none_or(|v| v.is_unnamed(&t.variable_id));
    for t in tokens.iter().filter(|t| !said(t) && t.unresolved_reason.is_some()) {
        warn(
            &mut warnings,
            "unresolved_variable",
            Some(&t.property),
            format!("{}: {}", t.variable_id, t.unresolved_reason.as_deref().unwrap_or("")),
        );
    }
    let interactions = prototype::interactions(&value, &mut warnings);
    let motion = motion::read(&value, &mut warnings);
    unsupported(&raw_node.extra, "", &mut warnings);
    if let Some(missing) = &raw_node.pixelforge_partial {
        // Everything else would only repeat that the source did not report it.
        warnings.retain(|w| w.code == "parse_failed");
        warn(&mut warnings, "partial_source", None, format!("the source did not report: {missing}"));
    }

    let confidence = warnings
        .iter()
        .map(|w| match w.code.as_str() {
            "parse_failed" => 0.0,
            "partial_source" => 0.4,
            "unsupported_property" => 0.95,
            _ => 0.9,
        })
        .product();
    let index = out.len();
    out.push(Node {
        id: id.clone(),
        node_type: raw_node.kind.clone(),
        name: raw_node.name.clone(),
        parent_id: up.parent_id.clone(),
        child_ids: Vec::new(),
        depth: up.depth,
        z_index,
        visible: raw_node.visible,
        effective_visible: visible,
        assets: parse_assets(&raw_node, geometry.arc.is_some()),
        geometry,
        layout,
        style,
        typography,
        component,
        tokens,
        annotations: prototype::annotations(&value),
        interactions,
        motion,
        inferences: Vec::new(),
        warnings,
        confidence,
        raw: value,
    });

    // A mask applies to the siblings painted after it, until the next mask.
    let mut mask: Option<String> = None;
    let mut child_ids = Vec::with_capacity(children.len());
    for (z, child) in children.into_iter().enumerate() {
        let is_mask = child.get("isMask").and_then(Value::as_bool).unwrap_or(false);
        let masked_by = if is_mask { None } else { mask.clone() };
        match visit(child, z, masked_by, &down, ctx, out) {
            Some(cid) => {
                if is_mask {
                    mask = Some(cid.clone());
                }
                child_ids.push(cid);
            }
            None => warn(
                &mut out[index].warnings,
                "child_without_id",
                Some("children"),
                format!("child {z} has no usable ID and was skipped"),
            ),
        }
    }
    out[index].child_ids = child_ids;
    Some(id)
}

pub(crate) fn warn(w: &mut Vec<Warning>, code: &str, property: Option<&str>, message: String) {
    w.push(Warning { code: code.into(), property: property.map(Into::into), message });
}

/// Known fields with no effect on how a node looks or is laid out. `interactions`, `annotations`
/// and `pixelforgeMotion` are read by `prototype` and `motion`.
const NON_VISUAL: &[&str] = &[
    "pluginData", "sharedPluginData", "exportSettings", "interactions", "transitionNodeID",
    "transitionDuration", "transitionEasing", "prototypeStartNodeID", "prototypeDevice",
    "flowStartingPoints", "devStatus", "annotations", "measurements", "sectionContentsHidden",
    "layoutGrids", "documentationLinks", "isFixed", "layoutVersion",
    // The editable form of a path. `fillGeometry` and `strokeGeometry` hold its outline.
    "vectorNetwork", "pixelforgeMotion",
];

/// Fields that say nothing while they hold their default.
fn is_default(key: &str, v: &Value) -> bool {
    key == "complexStrokeProperties" && v.get("strokeType").and_then(Value::as_str) == Some("BASIC")
}

fn unsupported(extra: &Extra, prefix: &str, w: &mut Vec<Warning>) {
    for (k, v) in extra {
        if k == "__parseError" {
            warn(w, "parse_failed", None, format!("node could not be parsed: {}", v.as_str().unwrap_or("")));
        } else if !NON_VISUAL.contains(&k.as_str()) && !v.is_null() && !is_default(k, v) {
            let path = format!("{prefix}{k}");
            let message = format!("`{path}` is not modelled; its value is kept in the raw node");
            warn(w, "unsupported_property", Some(&path), message);
        }
    }
}

fn parse_geometry(n: &raw::Node, up: &Inherited, is_document: bool, w: &mut Vec<Warning>) -> Geometry {
    let mut g = Geometry {
        absolute_bounds: n.absolute_bounding_box,
        render_bounds: n.absolute_render_bounds,
        size: n.size,
        relative_transform: n.relative_transform,
        constraints: n.constraints.as_ref().map(|c| (c.horizontal.to_lowercase(), c.vertical.to_lowercase())),
        clips_content: n.clips_content.unwrap_or(false),
        arc: n.arc_data.clone().filter(|a| {
            let v = |k| a.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            v("innerRadius") > 0.0 || ((v("endingAngle") - v("startingAngle")).abs() - std::f64::consts::TAU).abs() > 1e-3
        }),
        boolean_operation: n.boolean_operation.as_ref().map(|s| s.to_lowercase()),
        ..Default::default()
    };
    if is_document {
        return g;
    }
    if let (Some(b), Some(p)) = (g.absolute_bounds, up.parent_bounds) {
        g.parent_relative = Some(b.translated(-p.x, -p.y));
    }
    let Some(bounds) = g.absolute_bounds else {
        // Hidden nodes legitimately come back without bounds.
        if n.visible && up.visible {
            warn(w, "missing_geometry", Some("absoluteBoundingBox"), "Figma returned no bounds for a visible node".into());
        }
        return g;
    };
    let (Some(rel), Some(size)) = (n.relative_transform, n.size) else {
        // Only `geometry=paths` responses carry transforms.
        if n.rotation.is_some_and(|r| r.abs() > 1e-6) {
            warn(w, "missing_transform", Some("relativeTransform"),
                "node is rotated but its transform was not fetched; bounds are the rotated box, not its size".into());
        }
        return g;
    };
    g.rotation = Some(rel.rotation_degrees());
    g.scale = Some(rel.scale());

    let fits = |t: &Affine| t.bounds_of(size.x, size.y).approx_eq(&bounds, GEOMETRY_TOLERANCE);
    // Figma expresses transforms relative to the nearest non-group container. Checking
    // against the reported bounds keeps this right if a response uses the direct parent.
    let candidates = [up.container_transform, up.parent_transform];
    let absolute = candidates.iter().flatten().map(|p| p.compose(&rel)).find(|t| fits(t));
    g.absolute_transform = Some(absolute.unwrap_or_else(|| {
        if candidates.iter().any(Option::is_some) {
            warn(w, "geometry_mismatch", Some("relativeTransform"),
                "bounds computed from transforms disagree with absoluteBoundingBox; the reported bounds were used".into());
        }
        // Subtree root, or a mismatch: keep the linear part and pin it to the known bounds.
        let mut t = rel;
        t.0[0][2] = 0.0;
        t.0[1][2] = 0.0;
        let b = t.bounds_of(size.x, size.y);
        Affine::translation(bounds.x - b.x, bounds.y - b.y).compose(&t)
    }));
    let t = g.absolute_transform.expect("set above");
    g.corners = Some(t.corners(size.x, size.y));
    g.absolute_rotation = Some(t.rotation_degrees());
    g
}

fn parse_layout(n: &raw::Node, parent_auto: bool, w: &mut Vec<Warning>) -> Layout {
    let lower = |s: &Option<String>| s.as_ref().map(|s| s.to_lowercase());
    let mode = match n.layout_mode.as_deref() {
        None | Some("NONE") => "none",
        Some("HORIZONTAL") => "horizontal",
        Some("VERTICAL") => "vertical",
        Some("GRID") => "grid",
        Some(other) => {
            warn(w, "unknown_value", Some("layoutMode"), format!("unknown layout mode {other}"));
            "none"
        }
    };
    let auto = mode != "none";
    // Figma omits alignment when it is the default.
    let or_min = |s: &Option<String>| if auto { lower(s).or(Some("min".into())) } else { None };
    let mut grid = BTreeMap::new();
    for (k, v) in [
        ("rows", n.grid_row_count), ("columns", n.grid_column_count),
        ("rowGap", n.grid_row_gap), ("columnGap", n.grid_column_gap),
        ("rowSpan", n.grid_row_span), ("columnSpan", n.grid_column_span),
        ("rowIndex", n.grid_row_anchor_index), ("columnIndex", n.grid_column_anchor_index),
    ] {
        if let Some(v) = v {
            grid.insert(k.to_string(), json!(v));
        }
    }
    for (k, v) in [
        ("columnsSizing", &n.grid_columns_sizing), ("rowsSizing", &n.grid_rows_sizing),
        ("alignX", &n.grid_child_horizontal_align), ("alignY", &n.grid_child_vertical_align),
    ] {
        if let Some(v) = v {
            grid.insert(k.to_string(), json!(v));
        }
    }
    // Older responses carry only the per-axis sizing modes.
    let legacy = |main: bool| {
        if !auto || mode == "grid" { return None; }
        let m = if main { &n.primary_axis_sizing_mode } else { &n.counter_axis_sizing_mode };
        Some(if m.as_deref() == Some("FIXED") { "fixed" } else { "hug" }.to_string())
    };
    Layout {
        mode: mode.into(),
        wrap: n.layout_wrap.as_deref() == Some("WRAP"),
        main_axis_align: or_min(&n.primary_axis_align_items),
        cross_axis_align: or_min(&n.counter_axis_align_items),
        cross_axis_content: lower(&n.counter_axis_align_content),
        item_spacing: n.item_spacing.unwrap_or(0.0),
        cross_axis_spacing: n.counter_axis_spacing,
        padding: [n.padding_top, n.padding_right, n.padding_bottom, n.padding_left].map(|p| p.unwrap_or(0.0)),
        sizing_horizontal: lower(&n.layout_sizing_horizontal).or_else(|| legacy(mode == "horizontal")),
        sizing_vertical: lower(&n.layout_sizing_vertical).or_else(|| legacy(mode == "vertical")),
        absolute_in_auto_layout: parent_auto && n.layout_positioning.as_deref() == Some("ABSOLUTE"),
        min_width: n.min_width,
        max_width: n.max_width,
        min_height: n.min_height,
        max_height: n.max_height,
        reverse_z: n.item_reverse_z_index.unwrap_or(false),
        strokes_included: n.strokes_included_in_layout.unwrap_or(false),
        overflow_scroll: lower(&n.overflow_direction).filter(|s| s != "none"),
        scroll_behavior: lower(&n.scroll_behavior).filter(|s| s != "scrolls"),
        aspect_ratio: n.target_aspect_ratio.filter(|a| a.y > 0.0).map(|a| a.x / a.y),
        grid,
    }
}

fn parse_paint(p: &raw::Paint, path: &str, w: &mut Vec<Warning>) -> Paint {
    unsupported(&p.extra, &format!("{path}."), w);
    let gradient = p.kind.starts_with("GRADIENT_").then(|| Gradient {
        handles: p.gradient_handle_positions.clone().unwrap_or_default(),
        stops: p.gradient_stops.iter().flatten()
            .map(|s| GradientStop { position: s.position, hex: hex(&s.color, p.opacity) }).collect(),
    });
    if !matches!(p.kind.as_str(), "SOLID" | "IMAGE" | "VIDEO") && gradient.is_none() {
        warn(w, "unknown_value", Some(path), format!("paint type {} is not modelled", p.kind));
    }
    Paint {
        kind: p.kind.to_lowercase(),
        visible: p.visible,
        opacity: p.opacity,
        blend_mode: p.blend_mode.as_ref().map(|b| b.to_lowercase()).filter(|b| b != "normal"),
        hex: p.color.as_ref().map(|c| hex(c, p.opacity)),
        color: p.color,
        gradient,
        image: matches!(p.kind.as_str(), "IMAGE" | "VIDEO").then(|| ImageFill {
            image_ref: p.image_ref.clone(),
            scale_mode: p.scale_mode.as_ref().map(|s| s.to_lowercase()),
            transform: p.image_transform,
            scaling_factor: p.scaling_factor,
            rotation: p.rotation,
            filters: p.filters.clone().unwrap_or_default(),
        }),
    }
}

fn parse_style(n: &raw::Node, ctx: &Context, w: &mut Vec<Warning>) -> Style {
    let paints = |ps: &Option<Vec<raw::Paint>>, slot: &str, w: &mut Vec<Warning>| -> Vec<Paint> {
        ps.iter().flatten().enumerate().map(|(i, p)| parse_paint(p, &format!("{slot}[{i}]"), w)).collect()
    };
    let fills = paints(&n.fills, "fills", w);
    let strokes = paints(&n.strokes, "strokes", w);
    let effects = n.effects.iter().flatten().enumerate().map(|(i, e)| {
        let path = format!("effects[{i}]");
        unsupported(&e.extra, &format!("{path}."), w);
        if !matches!(e.kind.as_str(), "DROP_SHADOW" | "INNER_SHADOW" | "LAYER_BLUR" | "BACKGROUND_BLUR") {
            warn(w, "unknown_value", Some(&path), format!("effect type {} is not modelled", e.kind));
        }
        Effect {
            kind: e.kind.to_lowercase(),
            visible: e.visible,
            radius: e.radius,
            hex: e.color.as_ref().map(|c| hex(c, 1.0)),
            offset: e.offset,
            spread: e.spread,
            blend_mode: e.blend_mode.as_ref().map(|b| b.to_lowercase()).filter(|b| b != "normal"),
        }
    }).collect();
    let stroke_weights = if strokes.is_empty() { None } else {
        n.individual_stroke_weights.as_ref().map(|s| [s.top, s.right, s.bottom, s.left])
            .or(n.stroke_weight.map(|s| [s; 4]))
    };
    let shared_styles = n.styles.iter().flatten().map(|(slot, id)| {
        let meta = ctx.styles.get(id);
        if meta.is_none() {
            warn(w, "unresolved_style", Some(slot), format!("style {id} has no metadata in the response"));
        }
        SharedStyle {
            slot: slot.clone(), id: id.clone(),
            name: meta.map(|m| m.name.clone()), key: meta.and_then(|m| m.key.clone()),
        }
    }).collect();
    let paths = |ps: &Option<Vec<raw::Path>>| ps.iter().flatten().map(|p| p.path.clone()).collect();
    Style {
        opacity: n.opacity.unwrap_or(1.0),
        effective_opacity: 1.0,
        blend_mode: n.blend_mode.as_ref().map(|b| b.to_lowercase()).filter(|b| b != "pass_through" && b != "normal"),
        fills,
        stroke_align: (!strokes.is_empty()).then(|| n.stroke_align.as_ref().map(|s| s.to_lowercase())).flatten(),
        strokes,
        stroke_weights,
        stroke_cap: n.stroke_cap.as_ref().map(|s| s.to_lowercase()),
        stroke_join: n.stroke_join.as_ref().map(|s| s.to_lowercase()),
        stroke_dashes: n.stroke_dashes.clone().unwrap_or_default(),
        stroke_miter_angle: n.stroke_miter_angle,
        corner_radii: n.rectangle_corner_radii.or(n.corner_radius.map(|r| [r; 4])),
        corner_smoothing: n.corner_smoothing.unwrap_or(0.0),
        effects,
        is_mask: n.is_mask.unwrap_or(false),
        mask_type: n.mask_type.as_ref().map(|s| s.to_lowercase()),
        masked_by: None,
        fill_paths: paths(&n.fill_geometry),
        stroke_paths: paths(&n.stroke_geometry),
        shared_styles,
    }
}

fn parse_component(n: &raw::Node, up: &Inherited, ctx: &Context, w: &mut Vec<Warning>) -> Option<Component> {
    let role = match n.kind.as_str() {
        "INSTANCE" => "instance",
        "COMPONENT" => "component",
        "COMPONENT_SET" => "component_set",
        _ => return None,
    };
    let component_id = if role == "instance" { n.component_id.clone() } else { Some(n.id.clone()) };
    let meta = component_id.as_ref().and_then(|id| match role {
        "component_set" => ctx.component_sets.get(id),
        _ => ctx.components.get(id),
    });
    if role == "instance" && meta.is_none() {
        warn(w, "unresolved_component", Some("componentId"),
            format!("main component {} has no metadata in the response", component_id.as_deref().unwrap_or("(none)")));
    }
    let set_id = meta.and_then(|m| m.component_set_id.clone());
    let properties = n.component_properties.iter().flatten().map(|(k, p)| {
        let (name, id) = match k.rsplit_once('#') {
            Some((name, id)) => (name.to_string(), Some(id.to_string())),
            None => (k.clone(), None),
        };
        ComponentProperty { name, id, kind: p.kind.to_lowercase(), value: p.value.clone() }
    }).collect();
    Some(Component {
        role: role.into(),
        component_name: meta.map(|m| m.name.clone()).or_else(|| (role != "instance").then(|| n.name.clone())),
        component_key: meta.and_then(|m| m.key.clone()),
        component_set_key: set_id.as_ref().and_then(|id| ctx.component_sets.get(id)).and_then(|m| m.key.clone())
            .or_else(|| if role == "component_set" { meta.and_then(|m| m.key.clone()) } else { None }),
        component_set_name: set_id.as_ref().and_then(|id| ctx.component_sets.get(id)).map(|m| m.name.clone()),
        component_set_id: set_id,
        description: meta.map(|m| m.description.clone()).filter(|d| !d.is_empty()),
        remote: meta.map(|m| m.remote),
        component_id,
        properties,
        property_definitions: n.component_property_definitions.clone(),
        overrides: n.overrides.iter().flatten()
            .map(|o| Override { id: o.id.clone(), fields: o.overridden_fields.clone() }).collect(),
        parent_instance: if role == "instance" { up.instance.clone() } else { None },
    })
}

/// A partial or hollow ellipse has no CSS box, so it counts as a vector.
fn parse_assets(n: &raw::Node, is_arc: bool) -> Vec<AssetRef> {
    let mut out = Vec::new();
    for p in n.fills.iter().flatten().chain(n.strokes.iter().flatten()) {
        let mode = p.scale_mode.as_ref().map(|s| s.to_lowercase());
        if let Some(r) = &p.image_ref {
            out.push(AssetRef { kind: "image".into(), reference: r.clone(), scale_mode: mode.clone() });
        }
        if let Some(r) = &p.gif_ref {
            out.push(AssetRef { kind: "gif".into(), reference: r.clone(), scale_mode: mode });
        }
    }
    if matches!(n.kind.as_str(), "VECTOR" | "BOOLEAN_OPERATION" | "STAR" | "REGULAR_POLYGON" | "LINE")
        || (n.kind == "ELLIPSE" && is_arc) {
        out.push(AssetRef { kind: "vector".into(), reference: n.id.clone(), scale_mode: None });
    }
    out
}

#[cfg(test)]
mod tests;
