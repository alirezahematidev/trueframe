use crate::css::Css;
use super::*;
use geometry::Rect;

fn b(x: f64, y: f64, w: f64, h: f64) -> Value {
    json!({"x": x, "y": y, "width": w, "height": h})
}
fn solid(r: f64, g: f64, bl: f64) -> Value {
    json!([{"type": "SOLID", "color": {"r": r, "g": g, "b": bl, "a": 1}}])
}
fn card(i: usize) -> Value {
    let y = 100.0 * i as f64;
    json!({"id": format!("c{i}"), "name": "Card", "type": "FRAME", "clipsContent": true, "absoluteBoundingBox": b(0., y, 200., 80.), "children": [
        {"id": format!("t{i}"), "name": "Title", "type": "TEXT", "characters": format!("کارت {i}"), "absoluteBoundingBox": b(10., y + 10., 100., 20.),
         "fills": solid(1., 0., 0.), "style": {"fontFamily": "Vazirmatn", "fontWeight": 700, "fontSize": 16}},
        {"id": format!("p{i}"), "name": "Pic", "type": "RECTANGLE", "absoluteBoundingBox": b(150., y + 60., 100., 100.),
         "fills": [{"type": "IMAGE", "imageRef": "img", "scaleMode": "FILL"}]}
    ]})
}
fn graph() -> Graph {
    Graph::build(json!({"name": "F", "version": "7", "document": {"id": "0:0", "type": "DOCUMENT", "children": [
        {"id": "0:1", "type": "CANVAS", "name": "Page", "children": [
            {"id": "f", "name": "Frame", "type": "FRAME", "absoluteBoundingBox": b(0., 0., 200., 300.), "children": [card(0), card(1), card(2)]}
        ]}
    ]}}), None).unwrap()
}
fn ids(p: Page<Row>) -> Vec<String> {
    p.items.into_iter().map(|r| r.id).collect()
}

#[test]
fn queries_combine_conditions() {
    let g = graph();
    let q = |f: Value| ids(g.query(&serde_json::from_value(f).unwrap(), 0, 100).unwrap());
    assert_eq!(q(json!({"color": "#ff0000", "within": "c1"})), ["t1"]);
    assert_eq!(q(json!({"fontFamily": "vazirmatn"})), ["t0", "t1", "t2"]);
    assert_eq!(q(json!({"overlaps": {"x": 0, "y": 100, "width": 5, "height": 5}})), ["f", "c1"]);
    assert_eq!(q(json!({"types": ["text"], "text": "کارت 2"})), ["t2"]);
    assert_eq!(q(json!({"absolutePositioned": true, "types": ["FRAME"]})), ["c0", "c1", "c2"]);
    assert!(serde_json::from_value::<Filter>(json!({"colour": "x"})).is_err(), "typos must not match everything");
}

#[test]
fn paging_covers_everything_once() {
    let g = graph();
    let (mut seen, mut at) = (Vec::new(), Some(0));
    while let Some(o) = at {
        let p = g.tree("0:0", 99, o, 4).unwrap();
        at = p.next_offset;
        seen.extend(ids(p));
    }
    assert_eq!(seen.len(), g.nodes.len());
    assert_eq!(ids(g.tree("0:0", 1, 0, 9).unwrap()), ["0:0", "0:1"]);
}

#[test]
fn regions_are_clipped_and_frame_relative() {
    let r = graph().regions("c1").unwrap();
    let pic = r.iter().find(|r| r.node_id == "p1").unwrap();
    assert_eq!(pic.bounds, Rect::new(150., 60., 100., 100.));
    assert_eq!(pic.visible_bounds, Rect::new(150., 60., 50., 20.));
    assert_eq!(graph().nodes_at("f", 20., 115.).unwrap()[0].node_id, "t1");
}

#[test]
fn repeated_cards_are_found_once() {
    let r = graph().repeated_structures("f", 2, 2).unwrap();
    let r = r.as_array().unwrap();
    assert_eq!(r.len(), 1, "titles repeat only because cards do");
    assert_eq!((r[0]["count"].as_u64(), r[0]["alreadyComponent"].as_bool()), (Some(3), Some(false)));
}

#[test]
fn common_ancestor() {
    let g = graph();
    let nca = |v: &[&str]| g.nearest_common_ancestor(&v.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap().unwrap().id.clone();
    assert_eq!(nca(&["t1", "p1"]), "c1");
    assert_eq!(nca(&["t1", "p2"]), "f");
    assert_eq!(nca(&["t1", "c1"]), "c1");
}

#[test]
fn stacks_and_direction_are_inferences() {
    let g = graph();
    let f = g.get("f").unwrap();
    assert_eq!(f.layout.mode, "none", "the fact is untouched");
    let i = &f.inferences[0];
    assert_eq!((i.value["mode"].as_str(), i.value["gap"].as_f64(), i.confidence), (Some("vertical"), Some(20.0), 0.9));
    assert_eq!(g.get("t0").unwrap().inferences[0].value, "rtl");
}

#[test]
fn assets_are_deduplicated_by_reference() {
    let a = graph().assets("f").unwrap();
    assert_eq!(a.as_array().unwrap().len(), 1);
    assert_eq!(a[0]["usedBy"].as_array().unwrap().len(), 3);
}

#[test]
fn compare_reports_changes_and_missing_children() {
    let mut second = card(1);
    second["children"].as_array_mut().unwrap().pop();
    second["children"][0]["characters"] = json!("other");
    second["id"] = json!("x");
    second["children"][0]["id"] = json!("y");
    let g = Graph::build(json!({"nodes": {"c1": {"document": card(1)}, "x": {"document": second}, "gone": null}}), None).unwrap();
    assert_eq!(g.missing, ["gone"]);
    let d = g.compare("c1", "x").unwrap();
    let d: Vec<_> = d["differences"].as_array().unwrap().iter().map(|d| (d["kind"].as_str().unwrap(), d["property"].as_str())).collect();
    assert_eq!(d, [("changed", Some("characters")), ("only_in_a", None)]);
}

#[test]
fn css_keeps_layout_and_layers() {
    let g = Graph::build(json!({"document": {"id": "r", "type": "FRAME", "layoutMode": "VERTICAL", "itemSpacing": 8, "paddingTop": 4, "paddingBottom": 4,
        "primaryAxisAlignItems": "SPACE_BETWEEN", "layoutSizingHorizontal": "FIXED", "layoutSizingVertical": "HUG", "absoluteBoundingBox": b(0., 0., 100., 100.),
        "fills": [
            {"type": "SOLID", "color": {"r": 1, "g": 1, "b": 1, "a": 1}},
            {"type": "GRADIENT_LINEAR", "gradientHandlePositions": [{"x": 0.5, "y": 0.25}, {"x": 0.5, "y": 0.75}, {"x": 0, "y": 0.25}],
             "gradientStops": [{"position": 0, "color": {"r": 0, "g": 0, "b": 0, "a": 1}}, {"position": 1, "color": {"r": 0, "g": 0, "b": 0, "a": 0}}]}],
        "effects": [{"type": "DROP_SHADOW", "radius": 4, "offset": {"x": 0, "y": 2}, "spread": 1, "color": {"r": 0, "g": 0, "b": 0, "a": 0.5}}],
        "children": [{"id": "k", "type": "FRAME", "layoutSizingVertical": "FILL", "layoutSizingHorizontal": "FILL", "absoluteBoundingBox": b(0., 4., 100., 50.)}]
    }}), None).unwrap();
    let c = g.css("r").unwrap().declarations;
    assert_eq!(c["background-color"], "#FFFFFF");
    assert_eq!(c["background-image"], "linear-gradient(180deg, #000000 25%, #00000000 75%)");
    assert_eq!(c["box-shadow"], "0 2px 4px 1px #00000080");
    assert_eq!((c["padding"].as_str(), c["width"].as_str()), ("4px 0", "100px"));
    assert!(!c.contains_key("gap") && !c.contains_key("height"));
    let k = g.css("k").unwrap().declarations;
    assert_eq!((k["flex"].as_str(), k["align-self"].as_str()), ("1 1 0", "stretch"));
}

#[test]
fn bad_input_is_an_error_not_an_empty_graph() {
    assert!(matches!(Graph::build(json!({"status": 403}), None), Err(GraphError::NoDocument)));
    assert!(matches!(Graph::build(json!({"nodes": {"1:1": null}}), None), Err(GraphError::Empty(_))));
}

#[test]
fn css_draws_shapes_as_shapes() {
    let stops = json!([{"position": 0, "color": {"r": 0, "g": 0, "b": 0, "a": 1}}, {"position": 1, "color": {"r": 1, "g": 1, "b": 1, "a": 1}}]);
    let g = Graph::build(json!({"document": {"id": "r", "type": "FRAME", "layoutMode": "HORIZONTAL", "layoutSizingHorizontal": "FILL", "layoutSizingVertical": "FIXED", "absoluteBoundingBox": b(0., 0., 300., 100.), "children": [
        {"id": "v", "type": "VECTOR", "absoluteBoundingBox": b(0., 0., 10., 10.), "fills": solid(1., 0., 0.)},
        {"id": "e", "type": "ELLIPSE", "absoluteBoundingBox": b(10., 0., 100., 50.), "fills": [{"type": "GRADIENT_RADIAL", "gradientStops": stops,
            "gradientHandlePositions": [{"x": 0.5, "y": 0.5}, {"x": 1, "y": 0.5}, {"x": 0.5, "y": 1}]}]},
        {"id": "a", "type": "RECTANGLE", "layoutPositioning": "ABSOLUTE", "absoluteBoundingBox": b(110., 0., 100., 100.), "fills": [{"type": "GRADIENT_ANGULAR", "gradientStops": stops,
            "gradientHandlePositions": [{"x": 0.5, "y": 0.5}, {"x": 1, "y": 0.5}, {"x": 0.5, "y": 1}]}]}
    ]}}), None).unwrap();
    let css = |id: &str| g.css(id).unwrap().declarations;
    assert_eq!((css("v")["fill"].as_str(), css("v").contains_key("background-color")), ("#FF0000", false));
    assert_eq!(css("e")["border-radius"], "50%");
    assert_eq!(css("e")["background-image"], "radial-gradient(50px 25px at 50px 25px, #000000 0%, #FFFFFF 100%)");
    assert_eq!(css("a")["background-image"], "conic-gradient(from 90deg at 50px 50px, #000000 0deg, #FFFFFF 360deg)");
    assert_eq!((css("e")["flex-shrink"].as_str(), css("a").contains_key("flex-shrink")), ("0", false));
    assert_eq!((css("r")["width"].as_str(), css("r")["position"].as_str()), ("300px", "relative"), "the root fills nothing");
}

#[test]
fn a_painted_control_is_not_an_icon_but_its_content_is() {
    let glyph = json!({"id": "g", "type": "FRAME", "absoluteBoundingBox": b(8., 8., 20., 20.), "children": [{"id": "v", "type": "VECTOR", "absoluteBoundingBox": b(9., 9., 18., 18.), "fills": solid(1., 0., 0.)}]});
    let button = |fills: Value| Graph::build(json!({"document": {"id": "b", "type": "FRAME", "absoluteBoundingBox": b(0., 0., 36., 36.), "fills": fills, "children": [glyph]}}), None).unwrap();
    let icon = |g: &Graph, id: &str| g.get(id).unwrap().inferences.iter().any(|i| i.value == "icon");
    let g = button(solid(0., 0., 0.));
    assert_eq!((icon(&g, "b"), icon(&g, "g")), (false, true));
    let g = button(json!([]));
    assert_eq!((icon(&g, "b"), icon(&g, "g")), (true, false));
}

#[test]
fn css_keeps_paint_order_around_absolute_layers() {
    let kid = |id: &str, pos: &str| json!({"id": id, "type": "FRAME", "layoutPositioning": pos, "absoluteBoundingBox": b(0., 0., 10., 10.)});
    let g = Graph::build(json!({"document": {"id": "r", "type": "FRAME", "layoutMode": "HORIZONTAL", "absoluteBoundingBox": b(0., 0., 30., 10.),
        "children": [kid("before", "AUTO"), kid("layer", "ABSOLUTE"), kid("after", "AUTO")]}}), None).unwrap();
    let position = |id: &str| g.css(id).unwrap().declarations.get("position").cloned();
    assert_eq!([position("before"), position("layer"), position("after")], [None, Some("absolute".into()), Some("relative".into())]);
}

fn css_of(nodes: Value, id: &str) -> Css {
    Graph::build(json!({"document": {"id": "0", "type": "FRAME", "absoluteBoundingBox": b(0., 0., 400., 400.), "children": nodes}}), None).unwrap().css(id).unwrap()
}
fn filled(kind: &str, handles: [(f64, f64); 3], w: f64, h: f64) -> Value {
    json!([{"id": "g", "type": "RECTANGLE", "absoluteBoundingBox": b(0., 0., w, h), "fills": [{"type": kind,
        "gradientHandlePositions": handles.iter().map(|(x, y)| json!({"x": x, "y": y})).collect::<Vec<_>>(),
        "gradientStops": [{"position": 0, "color": {"r": 0, "g": 0, "b": 0, "a": 1}}, {"position": 1, "color": {"r": 1, "g": 1, "b": 1, "a": 1}}]}]}])
}

#[test]
fn a_stretched_gradient_keeps_its_skew() {
    // From corner to corner of a wide box: the other two corners share one colour.
    let c = css_of(filled("GRADIENT_LINEAR", [(0., 0.), (1., 1.), (-0.5, 0.5)], 200., 100.), "g").declarations;
    assert_eq!(c["background-image"], "linear-gradient(153.43deg, #000000 0%, #FFFFFF 100%)");
    // Half of the turn is still half of the colours, but a quarter is not at 45 degrees any more.
    let c = css_of(filled("GRADIENT_ANGULAR", [(0.5, 0.5), (1., 0.5), (0.5, 1.)], 200., 100.), "g").declarations;
    assert!(c["background-image"].contains("#808080 180deg") && c["background-image"].contains("#202020 26.57deg"), "{}", c["background-image"]);
}

#[test]
fn what_css_cannot_say_is_listed() {
    let c = css_of(filled("GRADIENT_DIAMOND", [(0.5, 0.5), (1., 0.5), (0.5, 1.)], 100., 100.), "g");
    assert!(!c.declarations.contains_key("background-image"));
    assert_eq!(c.lost, ["gradient_diamond fill has no direct CSS translation here"]);
}

#[test]
fn groups_place_their_layers_and_a_reversed_stack_stays_reversed() {
    let child = |id: &str, x: f64| json!({"id": id, "type": "RECTANGLE", "absoluteBoundingBox": b(x, 10., 10., 10.)});
    let nodes = json!([
        {"id": "g", "type": "GROUP", "absoluteBoundingBox": b(10., 10., 50., 10.), "children": [child("a", 10.), child("b", 50.)]},
        {"id": "s", "type": "FRAME", "layoutMode": "HORIZONTAL", "itemReverseZIndex": true, "absoluteBoundingBox": b(0., 10., 20., 10.), "children": [child("c", 0.), child("d", 10.)]}
    ]);
    let b = css_of(nodes.clone(), "b").declarations;
    assert_eq!((b["position"].as_str(), b["left"].as_str()), ("absolute", "40px"));
    assert_eq!((css_of(nodes.clone(), "c").declarations["z-index"].as_str(), css_of(nodes, "d").declarations["z-index"].as_str()), ("2", "1"));
}

#[test]
fn a_turned_box_is_placed_by_its_corner() {
    let (s, c) = 30f64.to_radians().sin_cos();
    let nodes = json!([{"id": "r", "type": "RECTANGLE", "size": {"x": 100, "y": 50}, "relativeTransform": [[c, -s, 60.0], [s, c, 20.0]], "absoluteBoundingBox": b(35., 20., 111.6, 93.3)}]);
    let d = css_of(nodes, "r").declarations;
    assert_eq!([&d["left"], &d["top"], &d["transform"], &d["transform-origin"]], ["60px", "20px", "rotate(30deg)", "0 0"]);
}
