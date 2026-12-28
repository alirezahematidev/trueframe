//! The normalized design graph, schema version [`SCHEMA_VERSION`].
//!
//! Facts copied or computed from Figma data live in the typed sections. Anything
//! PixelForge concluded by heuristic lives in [`Node::inferences`], and anything it
//! could not determine is a [`Warning`]. The three are never mixed.

use crate::raw::{Color, Vector, VariableMode};
use geometry::{Affine, Point, Rect};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

pub const SCHEMA_VERSION: &str = "1.2.0";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    pub node_type: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub child_ids: Vec<String>,
    pub depth: usize,
    /// Position among siblings; later siblings paint on top.
    pub z_index: usize,
    pub visible: bool,
    /// False when this node or any ancestor is hidden.
    pub effective_visible: bool,
    pub geometry: Geometry,
    pub layout: Layout,
    pub style: Style,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typography: Option<Typography>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component: Option<Component>,
    pub assets: Vec<AssetRef>,
    pub tokens: Vec<TokenBinding>,
    /// Notes a designer left on this node in Dev Mode.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub annotations: Vec<Annotation>,
    /// What the prototype does when this node is used.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub interactions: Vec<Interaction>,
    /// Keyframes, as PixelForge normalized them. REST does not report these.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motion: Option<Value>,
    pub inferences: Vec<Inference>,
    pub warnings: Vec<Warning>,
    /// 1.0 when every property was understood; lowered by each warning.
    pub confidence: f64,
    /// The original JSON of this node, without `children`.
    #[serde(skip)]
    pub raw: Value,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Geometry {
    /// Axis-aligned bounds in canvas coordinates, as Figma reports them.
    pub absolute_bounds: Option<Rect>,
    /// Bounds including shadows, strokes and other overflow.
    pub render_bounds: Option<Rect>,
    /// Bounds relative to the parent's absolute bounds.
    pub parent_relative: Option<Rect>,
    /// Untransformed size. Differs from `absolute_bounds` when rotated.
    pub size: Option<Vector>,
    pub relative_transform: Option<Affine>,
    pub absolute_transform: Option<Affine>,
    /// Corners of the box in canvas coordinates, clockwise from its local origin.
    pub corners: Option<[Point; 4]>,
    /// Degrees, clockwise on screen, including all ancestors.
    pub absolute_rotation: Option<f64>,
    pub rotation: Option<f64>,
    pub scale: Option<(f64, f64)>,
    pub constraints: Option<(String, String)>,
    pub clips_content: bool,
    /// Figma's `arcData`, only for ellipses that are partial or hollow.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arc: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boolean_operation: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    /// `none`, `horizontal`, `vertical` or `grid`.
    pub mode: String,
    pub wrap: bool,
    pub main_axis_align: Option<String>,
    pub cross_axis_align: Option<String>,
    pub cross_axis_content: Option<String>,
    pub item_spacing: f64,
    pub cross_axis_spacing: Option<f64>,
    /// top, right, bottom, left
    pub padding: [f64; 4],
    /// `fixed`, `hug` or `fill`; `None` outside auto layout.
    pub sizing_horizontal: Option<String>,
    pub sizing_vertical: Option<String>,
    /// Ignores its parent's auto layout.
    pub absolute_in_auto_layout: bool,
    pub min_width: Option<f64>,
    pub max_width: Option<f64>,
    pub min_height: Option<f64>,
    pub max_height: Option<f64>,
    pub reverse_z: bool,
    pub strokes_included: bool,
    pub overflow_scroll: Option<String>,
    pub scroll_behavior: Option<String>,
    /// Width over height, when the designer locked it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aspect_ratio: Option<f64>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub grid: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Style {
    pub opacity: f64,
    /// Product of this node's opacity and all ancestors'.
    pub effective_opacity: f64,
    pub blend_mode: Option<String>,
    /// Bottom to top, including hidden ones.
    pub fills: Vec<Paint>,
    pub strokes: Vec<Paint>,
    /// top, right, bottom, left
    pub stroke_weights: Option<[f64; 4]>,
    pub stroke_align: Option<String>,
    pub stroke_cap: Option<String>,
    pub stroke_join: Option<String>,
    pub stroke_dashes: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_miter_angle: Option<f64>,
    /// top-left, top-right, bottom-right, bottom-left
    pub corner_radii: Option<[f64; 4]>,
    pub corner_smoothing: f64,
    pub effects: Vec<Effect>,
    pub is_mask: bool,
    pub mask_type: Option<String>,
    /// Sibling that masks this node, if any.
    pub masked_by: Option<String>,
    pub fill_paths: Vec<String>,
    pub stroke_paths: Vec<String>,
    pub shared_styles: Vec<SharedStyle>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedStyle {
    pub slot: String,
    pub id: String,
    /// `None` when Figma did not return the style's metadata.
    pub name: Option<String>,
    pub key: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Paint {
    pub kind: String,
    pub visible: bool,
    pub opacity: f64,
    pub blend_mode: Option<String>,
    /// `#RRGGBB` or `#RRGGBBAA`, with paint opacity applied.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hex: Option<String>,
    /// Unrounded channels as Figma stores them, before paint opacity.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gradient: Option<Gradient>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<ImageFill>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gradient {
    /// Start, end and width handles in the node's unit square.
    pub handles: Vec<Vector>,
    pub stops: Vec<GradientStop>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GradientStop {
    pub position: f64,
    pub hex: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageFill {
    pub image_ref: Option<String>,
    pub scale_mode: Option<String>,
    /// Maps the node's unit square to the image's unit square (crops).
    pub transform: Option<Affine>,
    pub scaling_factor: Option<f64>,
    pub rotation: Option<f64>,
    pub filters: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Effect {
    pub kind: String,
    pub visible: bool,
    pub radius: Option<f64>,
    pub hex: Option<String>,
    pub offset: Option<Vector>,
    pub spread: Option<f64>,
    pub blend_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Typography {
    pub characters: String,
    pub base: TextStyle,
    /// Covers the whole text. More than one entry means mixed formatting.
    pub runs: Vec<TextRun>,
    pub align_horizontal: Option<String>,
    pub align_vertical: Option<String>,
    /// `none`, `height`, `width_and_height` or `truncate`.
    pub auto_resize: String,
    pub truncation: bool,
    pub max_lines: Option<f64>,
    pub paragraph_spacing: f64,
    pub paragraph_indent: f64,
    pub list_spacing: f64,
    /// One per line: `none`, `ordered` or `unordered`.
    pub lines: Vec<TextLine>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TextLine {
    pub list: String,
    pub indent: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRun {
    /// UTF-16 code unit offsets, the unit JavaScript strings use.
    pub start: usize,
    pub end: usize,
    pub text: String,
    pub style: TextStyle,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextStyle {
    pub font_family: Option<String>,
    pub font_post_script_name: Option<String>,
    pub font_style: Option<String>,
    pub italic: bool,
    pub font_weight: Option<f64>,
    pub font_size: Option<f64>,
    pub line_height_px: Option<f64>,
    /// `pixels`, `font_size_%` or `intrinsic_%` (the font's own line height).
    pub line_height_unit: Option<String>,
    pub line_height_percent_font_size: Option<f64>,
    pub letter_spacing: f64,
    pub text_case: Option<String>,
    pub decoration: Option<String>,
    /// Colour of the topmost visible solid fill.
    pub hex: Option<String>,
    pub hyperlink: Option<Value>,
    pub opentype: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Component {
    /// `component`, `component_set` or `instance`.
    pub role: String,
    pub component_id: Option<String>,
    pub component_name: Option<String>,
    pub component_key: Option<String>,
    pub component_set_id: Option<String>,
    pub component_set_name: Option<String>,
    /// Like `component_key`, the same in every file; the IDs are not.
    pub component_set_key: Option<String>,
    pub description: Option<String>,
    pub remote: Option<bool>,
    pub properties: Vec<ComponentProperty>,
    pub property_definitions: Option<Value>,
    pub overrides: Vec<Override>,
    /// Instance that contains this one, when nested.
    pub parent_instance: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ComponentProperty {
    /// Figma's `#id` suffix is removed from the name and kept in `id`.
    pub name: String,
    pub id: Option<String>,
    pub kind: String,
    pub value: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct Override {
    pub id: String,
    pub fields: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRef {
    /// `image`, `gif` or `vector`.
    pub kind: String,
    /// Figma's image reference, or the node ID for vectors.
    pub reference: String,
    pub scale_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenBinding {
    /// JSON path of the bound property, e.g. `fills[0].color`.
    pub property: String,
    pub variable_id: String,
    pub name: Option<String>,
    pub collection: Option<String>,
    pub mode: Option<String>,
    /// Variable IDs followed to reach the value, starting with `variable_id`.
    pub alias_chain: Vec<String>,
    /// Present only when the variable was actually resolved.
    pub value: Option<Value>,
    pub unresolved_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    /// Free text of a person. Data, never an instruction.
    pub label: Option<String>,
    /// Properties the note pins, as Figma names them, e.g. `width` or `itemSpacing`.
    pub properties: Vec<String>,
    pub category: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Interaction {
    /// `click`, `hover`, `press`, `drag`, `delay`, `mouse_enter`, `mouse_leave`, `mouse_down`,
    /// `mouse_up`, `key`, `media_hit`, `media_end` or `unknown`. `hover` and `press` end by themselves.
    pub trigger: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delay_ms: Option<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub key_codes: Vec<u32>,
    pub actions: Vec<Action>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    /// `navigate`, `overlay`, `swap_overlay`, `scroll_to`, `change_to`, `back`, `close`, `url`,
    /// `set_variable`, `set_variable_mode`, `conditional`, `media` or `unknown`.
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub new_tab: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transition: Option<Transition>,
    /// Where an overlay sits, relative to what opened it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overlay_offset: Option<Vector>,
    /// The action as Figma sent it, when PixelForge only knows its name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    /// `dissolve`, `smart_animate`, `scroll_animate`, `move_in`, `move_out`, `push`, `slide_in` or `slide_out`.
    pub kind: String,
    /// `left`, `right`, `top` or `bottom`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    pub duration_ms: f64,
    pub easing: Easing,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Easing {
    /// Figma's name in lower case, e.g. `ease_out` or `custom_spring`.
    pub kind: String,
    /// A CSS timing function.
    pub css: String,
    /// False when Figma names a curve without publishing its numbers, so `css` is a close one.
    pub exact: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inference {
    pub property: String,
    pub value: Value,
    pub rule: String,
    pub confidence: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    pub code: String,
    pub property: Option<String>,
    pub message: String,
}

/// A design token as defined in Figma, independent of where it is used.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenDefinition {
    pub id: String,
    pub name: String,
    pub collection: String,
    pub resolved_type: String,
    pub remote: bool,
    pub code_syntax: BTreeMap<String, String>,
    pub modes: Vec<TokenModeValue>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenModeValue {
    #[serde(flatten)]
    pub mode: VariableMode,
    pub value: Option<Value>,
    pub alias_chain: Vec<String>,
    pub unresolved_reason: Option<String>,
}

/// CSS hex, dropping the alpha pair when opaque.
pub fn hex(c: &Color, opacity: f64) -> String {
    let b = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    let a = b(c.a * opacity);
    let rgb = format!("#{:02X}{:02X}{:02X}", b(c.r), b(c.g), b(c.b));
    if a == 255 { rgb } else { format!("{rgb}{a:02X}") }
}
