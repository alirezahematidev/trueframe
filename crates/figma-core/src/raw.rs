use geometry::{Affine, Rect};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub type Extra = BTreeMap<String, Value>;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Color {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    #[serde(default = "one")]
    pub a: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Vector {
    pub x: f64,
    pub y: f64,
}

fn one() -> f64 {
    1.0
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paint {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default = "yes")]
    pub visible: bool,
    #[serde(default = "one")]
    pub opacity: f64,
    pub blend_mode: Option<String>,
    pub color: Option<Color>,
    pub gradient_handle_positions: Option<Vec<Vector>>,
    pub gradient_stops: Option<Vec<GradientStop>>,
    pub scale_mode: Option<String>,
    pub image_transform: Option<Affine>,
    pub scaling_factor: Option<f64>,
    pub rotation: Option<f64>,
    pub image_ref: Option<String>,
    pub gif_ref: Option<String>,
    pub filters: Option<BTreeMap<String, f64>>,
    pub bound_variables: Option<Value>,
    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GradientStop {
    pub position: f64,
    pub color: Color,
    pub bound_variables: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Effect {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default = "yes")]
    pub visible: bool,
    pub radius: Option<f64>,
    pub color: Option<Color>,
    pub blend_mode: Option<String>,
    pub offset: Option<Vector>,
    pub spread: Option<f64>,
    pub show_shadow_behind_node: Option<bool>,
    pub bound_variables: Option<Value>,
    #[serde(flatten)]
    pub extra: Extra,
}

/// All fields optional: the same shape is used for full styles and for overrides.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeStyle {
    pub font_family: Option<String>,
    pub font_post_script_name: Option<String>,
    pub font_style: Option<String>,
    pub italic: Option<bool>,
    pub font_weight: Option<f64>,
    pub font_size: Option<f64>,
    pub text_case: Option<String>,
    pub text_decoration: Option<String>,
    pub text_auto_resize: Option<String>,
    pub text_truncation: Option<String>,
    pub max_lines: Option<f64>,
    pub text_align_horizontal: Option<String>,
    pub text_align_vertical: Option<String>,
    pub letter_spacing: Option<f64>,
    pub line_height_px: Option<f64>,
    pub line_height_percent: Option<f64>,
    pub line_height_percent_font_size: Option<f64>,
    pub line_height_unit: Option<String>,
    pub paragraph_spacing: Option<f64>,
    pub paragraph_indent: Option<f64>,
    pub list_spacing: Option<f64>,
    pub fills: Option<Vec<Paint>>,
    pub hyperlink: Option<Value>,
    pub opentype_flags: Option<BTreeMap<String, f64>>,
    pub semantic_weight: Option<String>,
    pub semantic_italic: Option<String>,
    pub is_override_over_text_style: Option<bool>,
    pub bound_variables: Option<Value>,
    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StrokeWeights {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Constraints {
    pub horizontal: String,
    pub vertical: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Path {
    pub path: String,
    pub winding_rule: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentProperty {
    #[serde(rename = "type")]
    pub kind: String,
    pub value: Value,
    pub bound_variables: Option<Value>,
    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Override {
    pub id: String,
    #[serde(default)]
    pub overridden_fields: Vec<String>,
}

/// One node of `GET /v1/files/:key` with its `children` already detached.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default = "yes")]
    pub visible: bool,
    pub locked: Option<bool>,
    pub rotation: Option<f64>,

    pub absolute_bounding_box: Option<Rect>,
    pub absolute_render_bounds: Option<Rect>,
    pub relative_transform: Option<Affine>,
    pub size: Option<Vector>,
    pub constraints: Option<Constraints>,
    pub clips_content: Option<bool>,
    pub preserve_ratio: Option<bool>,
    pub target_aspect_ratio: Option<Vector>,

    pub layout_mode: Option<String>,
    pub layout_wrap: Option<String>,
    pub layout_sizing_horizontal: Option<String>,
    pub layout_sizing_vertical: Option<String>,
    pub primary_axis_sizing_mode: Option<String>,
    pub counter_axis_sizing_mode: Option<String>,
    pub primary_axis_align_items: Option<String>,
    pub counter_axis_align_items: Option<String>,
    pub counter_axis_align_content: Option<String>,
    pub padding_left: Option<f64>,
    pub padding_right: Option<f64>,
    pub padding_top: Option<f64>,
    pub padding_bottom: Option<f64>,
    pub item_spacing: Option<f64>,
    pub counter_axis_spacing: Option<f64>,
    pub layout_positioning: Option<String>,
    pub layout_align: Option<String>,
    pub layout_grow: Option<f64>,
    pub item_reverse_z_index: Option<bool>,
    pub strokes_included_in_layout: Option<bool>,
    pub min_width: Option<f64>,
    pub max_width: Option<f64>,
    pub min_height: Option<f64>,
    pub max_height: Option<f64>,
    pub overflow_direction: Option<String>,
    pub scroll_behavior: Option<String>,
    pub grid_row_count: Option<f64>,
    pub grid_column_count: Option<f64>,
    pub grid_row_gap: Option<f64>,
    pub grid_column_gap: Option<f64>,
    pub grid_columns_sizing: Option<String>,
    pub grid_rows_sizing: Option<String>,
    pub grid_row_span: Option<f64>,
    pub grid_column_span: Option<f64>,
    pub grid_row_anchor_index: Option<f64>,
    pub grid_column_anchor_index: Option<f64>,
    pub grid_child_horizontal_align: Option<String>,
    pub grid_child_vertical_align: Option<String>,

    pub opacity: Option<f64>,
    pub blend_mode: Option<String>,
    pub is_mask: Option<bool>,
    pub mask_type: Option<String>,
    pub fills: Option<Vec<Paint>>,
    pub strokes: Option<Vec<Paint>>,
    pub stroke_weight: Option<f64>,
    pub individual_stroke_weights: Option<StrokeWeights>,
    pub stroke_align: Option<String>,
    pub stroke_join: Option<String>,
    pub stroke_cap: Option<String>,
    pub stroke_miter_angle: Option<f64>,
    pub stroke_dashes: Option<Vec<f64>>,
    pub corner_radius: Option<f64>,
    pub rectangle_corner_radii: Option<[f64; 4]>,
    pub corner_smoothing: Option<f64>,
    pub effects: Option<Vec<Effect>>,
    pub fill_geometry: Option<Vec<Path>>,
    pub stroke_geometry: Option<Vec<Path>>,
    pub arc_data: Option<Value>,
    pub boolean_operation: Option<String>,

    pub characters: Option<String>,
    pub style: Option<TypeStyle>,
    pub character_style_overrides: Option<Vec<u32>>,
    pub style_override_table: Option<BTreeMap<String, TypeStyle>>,
    pub line_types: Option<Vec<String>>,
    pub line_indentations: Option<Vec<u32>>,

    pub component_id: Option<String>,
    pub component_properties: Option<BTreeMap<String, ComponentProperty>>,
    pub component_property_definitions: Option<Value>,
    pub component_property_references: Option<BTreeMap<String, String>>,
    pub overrides: Option<Vec<Override>>,
    pub is_exposed_instance: Option<bool>,
    pub exposed_instances: Option<Vec<String>>,

    pub styles: Option<BTreeMap<String, String>>,
    pub bound_variables: Option<Value>,
    pub explicit_variable_modes: Option<BTreeMap<String, String>>,

    /// Legacy duplicates of `fills` on frames and pages.
    pub background: Option<Value>,
    pub background_color: Option<Color>,

    /// Set by PixelForge, not Figma, on nodes from a provider that reports only some
    /// properties. Says what is missing, so absence is not read as "none".
    pub pixelforge_partial: Option<String>,

    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentMeta {
    pub key: Option<String>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub component_set_id: Option<String>,
    #[serde(default)]
    pub remote: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleMeta {
    pub key: Option<String>,
    #[serde(default)]
    pub name: String,
    pub style_type: Option<String>,
    #[serde(default)]
    pub remote: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Variable {
    pub id: String,
    pub name: String,
    pub key: Option<String>,
    pub variable_collection_id: String,
    pub resolved_type: String,
    #[serde(default)]
    pub values_by_mode: BTreeMap<String, Value>,
    #[serde(default)]
    pub remote: bool,
    #[serde(default)]
    pub code_syntax: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariableCollection {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub modes: Vec<VariableMode>,
    pub default_mode_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariableMode {
    pub mode_id: String,
    pub name: String,
}

/// The `meta` object of `GET /v1/files/:key/variables/local`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariablesMeta {
    #[serde(default)]
    pub variables: BTreeMap<String, Variable>,
    #[serde(default)]
    pub variable_collections: BTreeMap<String, VariableCollection>,
    /// Set by PixelForge, not Figma: variables a source knows of but could not name, and why.
    #[serde(default)]
    pub pixelforge_unnamed: BTreeMap<String, String>,
}
