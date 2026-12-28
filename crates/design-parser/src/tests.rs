use super::*;

fn parse(v: Value) -> Vec<Node> {
    parse_tree(v, &Context::default())
}
fn find<'a>(ns: &'a [Node], id: &str) -> &'a Node {
    ns.iter().find(|n| n.id == id).unwrap()
}
fn codes(n: &Node) -> Vec<&str> {
    n.warnings.iter().map(|w| w.code.as_str()).collect()
}
fn bbox(x: f64, y: f64, w: f64, h: f64) -> Value {
    json!({"x": x, "y": y, "width": w, "height": h})
}

#[test]
fn unknown_properties_are_reported_and_kept() {
    let ns = parse(json!({
        "id": "1:1", "name": "F", "type": "FRAME", "absoluteBoundingBox": bbox(0., 0., 10., 10.),
        "holographic": {"level": 3}, "pluginData": {},
        "fills": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}, "shimmer": true}]
    }));
    let props: Vec<_> = ns[0].warnings.iter().filter_map(|w| w.property.as_deref()).collect();
    assert_eq!(props, ["fills[0].shimmer", "holographic"]);
    assert_eq!(ns[0].raw["holographic"]["level"], 3);
    assert!(ns[0].confidence < 1.0);
}

#[test]
fn a_malformed_node_does_not_lose_its_siblings_or_children() {
    let ns = parse(json!({
        "id": "1:1", "type": "FRAME", "absoluteBoundingBox": bbox(0., 0., 10., 10.),
        "children": [
            {"id": "1:2", "type": "FRAME", "opacity": "not a number", "children": [
                {"id": "1:3", "type": "TEXT", "characters": "hi", "style": {}, "absoluteBoundingBox": bbox(0., 0., 1., 1.)}
            ]},
            {"id": "1:4", "type": "RECTANGLE", "absoluteBoundingBox": bbox(0., 0., 1., 1.)}
        ]
    }));
    assert_eq!(ns.len(), 4);
    assert!(codes(find(&ns, "1:2")).contains(&"parse_failed"));
    assert_eq!(find(&ns, "1:2").confidence, 0.0);
    assert_eq!(find(&ns, "1:3").parent_id.as_deref(), Some("1:2"));
    assert_eq!(ns[0].child_ids, ["1:2", "1:4"]);
}

#[test]
fn rotated_child_inside_a_group_uses_the_container_transform() {
    // The group sits at (100,100), but its child's transform is relative to the frame.
    let r = Affine::translation(150.0, 100.0).compose(&Affine::rotation_deg(90.0));
    let b = r.bounds_of(40.0, 20.0).translated(1000.0, 0.0);
    let ns = parse(json!({
        "id": "0:1", "type": "CANVAS", "children": [{
            "id": "1:1", "type": "FRAME", "absoluteBoundingBox": bbox(1000., 0., 400., 400.),
            "relativeTransform": [[1, 0, 1000], [0, 1, 0]], "size": {"x": 400, "y": 400},
            "children": [{
                "id": "1:2", "type": "GROUP", "absoluteBoundingBox": bbox(1100., 100., 200., 200.),
                "relativeTransform": [[1, 0, 100], [0, 1, 100]], "size": {"x": 200, "y": 200},
                "children": [{
                    "id": "1:3", "type": "RECTANGLE", "relativeTransform": r.0, "size": {"x": 40, "y": 20},
                    "absoluteBoundingBox": bbox(b.x, b.y, b.width, b.height)
                }]
            }]
        }]
    }));
    let n = find(&ns, "1:3");
    assert!(codes(n).is_empty(), "{:?}", n.warnings);
    assert!((n.geometry.absolute_rotation.unwrap() - 90.0).abs() < 1e-6);
    let c = n.geometry.corners.unwrap()[0];
    assert!((c.x - 1150.0).abs() < 1e-6 && (c.y - 100.0).abs() < 1e-6, "{c:?}");
    assert_eq!(n.geometry.size.unwrap().x, 40.0);
}

#[test]
fn contradictory_geometry_is_flagged_and_pinned_to_the_reported_bounds() {
    let ns = parse(json!({
        "id": "0:1", "type": "CANVAS", "children": [{
            "id": "1:1", "type": "FRAME", "absoluteBoundingBox": bbox(50., 60., 100., 100.),
            "relativeTransform": [[1, 0, 0], [0, 1, 0]], "size": {"x": 100, "y": 100}
        }]
    }));
    let n = find(&ns, "1:1");
    assert_eq!(codes(n), ["geometry_mismatch"]);
    let c = n.geometry.corners.unwrap()[0];
    assert_eq!((c.x, c.y), (50.0, 60.0));
}

#[test]
fn a_subtree_root_is_placed_without_its_ancestors() {
    let ns = parse(json!({
        "id": "9:9", "type": "FRAME", "absoluteBoundingBox": bbox(500., 700., 100., 50.),
        "relativeTransform": [[1, 0, 20], [0, 1, 30]], "size": {"x": 100, "y": 50}
    }));
    assert!(ns[0].warnings.is_empty());
    let c = ns[0].geometry.corners.unwrap()[0];
    assert_eq!((c.x, c.y), (500.0, 700.0));
}

#[test]
fn mixed_typography_stays_split_into_runs() {
    let ns = parse(json!({
        "id": "1:1", "type": "TEXT", "characters": "قیمت 👍 ok", "absoluteBoundingBox": bbox(0., 0., 9., 9.),
        "fills": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 0, "a": 1}}],
        "style": {"fontFamily": "Vazirmatn", "fontWeight": 400, "fontSize": 14, "letterSpacing": 0.2, "lineHeightUnit": "INTRINSIC_%"},
        // The emoji is two UTF-16 units; trailing base-style entries are omitted.
        "characterStyleOverrides": [2, 2, 2, 2, 0, 3, 3],
        "styleOverrideTable": {
            "2": {"fontWeight": 700, "fills": [{"type": "SOLID", "opacity": 0.5, "color": {"r": 1, "g": 0, "b": 0, "a": 1}}]},
            "3": {"fontSize": 20}
        }
    }));
    let t = ns[0].typography.as_ref().unwrap();
    let runs: Vec<_> = t.runs.iter().map(|r| (r.text.as_str(), r.start, r.end)).collect();
    assert_eq!(runs, [("قیمت", 0, 4), (" ", 4, 5), ("👍", 5, 7), (" ok", 7, 10)]);
    assert_eq!(t.runs[0].style.font_weight, Some(700.0));
    assert_eq!(t.runs[0].style.hex.as_deref(), Some("#FF000080"));
    // Unset override fields come from the base style.
    assert_eq!(t.runs[0].style.font_family.as_deref(), Some("Vazirmatn"));
    assert_eq!(t.runs[2].style.font_size, Some(20.0));
    assert_eq!(t.runs[3].style.hex.as_deref(), Some("#000000"));
    assert!(ns[0].warnings.is_empty());
}

#[test]
fn visibility_opacity_and_masks_follow_the_tree() {
    let b = bbox(0., 0., 1., 1.);
    let ns = parse(json!({
        "id": "1:1", "type": "FRAME", "opacity": 0.5, "absoluteBoundingBox": b, "children": [
            {"id": "a", "type": "RECTANGLE", "absoluteBoundingBox": b},
            {"id": "m", "type": "ELLIPSE", "isMask": true, "absoluteBoundingBox": b},
            {"id": "b", "type": "FRAME", "opacity": 0.5, "visible": false, "children": [{"id": "c", "type": "TEXT", "style": {}}]}
        ]
    }));
    assert_eq!(find(&ns, "a").style.masked_by, None);
    assert_eq!(find(&ns, "b").style.masked_by.as_deref(), Some("m"));
    let c = find(&ns, "c");
    assert!(c.visible && !c.effective_visible);
    assert_eq!(c.style.effective_opacity, 0.25);
    assert!(c.warnings.is_empty(), "hidden nodes may lack bounds");
}

fn variables() -> Variables {
    Variables(serde_json::from_value(json!({
        "variables": {
            "V:1": {"id": "V:1", "name": "color/primary", "variableCollectionId": "C:sem", "resolvedType": "COLOR",
                "valuesByMode": {"light": {"type": "VARIABLE_ALIAS", "id": "V:2"}, "dark": {"type": "VARIABLE_ALIAS", "id": "V:3"}}},
            "V:2": {"id": "V:2", "name": "blue/600", "variableCollectionId": "C:prim", "resolvedType": "COLOR",
                "valuesByMode": {"p": {"r": 0, "g": 0, "b": 1, "a": 1}}},
            "V:3": {"id": "V:3", "name": "blue/300", "variableCollectionId": "C:prim", "resolvedType": "COLOR",
                "valuesByMode": {"p": {"r": 0.5, "g": 0.5, "b": 1, "a": 1}}},
            "V:loop": {"id": "V:loop", "name": "loop", "variableCollectionId": "C:prim", "resolvedType": "FLOAT",
                "valuesByMode": {"p": {"type": "VARIABLE_ALIAS", "id": "V:loop"}}}
        },
        "variableCollections": {
            "C:sem": {"id": "C:sem", "name": "Semantic", "defaultModeId": "light", "modes": [{"modeId": "light", "name": "Light"}, {"modeId": "dark", "name": "Dark"}]},
            "C:prim": {"id": "C:prim", "name": "Primitives", "defaultModeId": "p", "modes": [{"modeId": "p", "name": "Value"}]}
        }
    })).unwrap())
}

#[test]
fn variables_resolve_through_aliases_in_the_inherited_mode() {
    let ctx = Context { variables: Some(variables()), ..Default::default() };
    let b = bbox(0., 0., 1., 1.);
    let fill = |id: &str| json!([{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 0, "a": 1},
        "boundVariables": {"color": {"type": "VARIABLE_ALIAS", "id": id}}}]);
    let ns = parse_tree(json!({
        "id": "1", "type": "FRAME", "absoluteBoundingBox": b, "fills": fill("V:1"), "children": [
            {"id": "2", "type": "FRAME", "explicitVariableModes": {"C:sem": "dark"}, "absoluteBoundingBox": b, "children": [
                {"id": "3", "type": "RECTANGLE", "absoluteBoundingBox": b, "fills": fill("V:1")},
                {"id": "4", "type": "RECTANGLE", "absoluteBoundingBox": b, "boundVariables": {"itemSpacing": {"type": "VARIABLE_ALIAS", "id": "V:loop"}}},
                {"id": "5", "type": "RECTANGLE", "absoluteBoundingBox": b, "fills": fill("V:gone")}
            ]}
        ]
    }), &ctx);
    let t = &find(&ns, "1").tokens[0];
    assert_eq!((t.property.as_str(), t.value.as_ref().unwrap()), ("fills[0].color", &json!("#0000FF")));
    assert_eq!(t.alias_chain, ["V:1", "V:2"]);
    let t = &find(&ns, "3").tokens[0];
    assert_eq!((t.mode.as_deref(), t.value.as_ref().unwrap()), (Some("Dark"), &json!("#8080FF")));
    for (id, reason) in [("4", "alias cycle"), ("5", "not in the file")] {
        let n = find(&ns, id);
        assert!(n.tokens[0].value.is_none());
        assert!(n.tokens[0].unresolved_reason.as_ref().unwrap().contains(reason));
        assert_eq!(codes(n), ["unresolved_variable"]);
    }
}

#[test]
fn unavailable_variables_are_never_guessed() {
    let ns = parse(json!({
        "id": "1", "type": "FRAME", "absoluteBoundingBox": bbox(0., 0., 1., 1.), "paddingLeft": 16,
        "boundVariables": {"paddingLeft": {"type": "VARIABLE_ALIAS", "id": "V:1"}}
    }));
    let t = &ns[0].tokens[0];
    assert_eq!((t.value.as_ref(), t.unresolved_reason.is_some()), (None, true));
    assert!(ns[0].warnings.is_empty(), "stated once for the design, not on every node");
    assert_eq!(ns[0].confidence, 1.0);
}

#[test]
fn instances_carry_component_metadata_and_nesting() {
    let ctx: Context = Context {
        components: serde_json::from_value(json!({"10:1": {"key": "k", "name": "Type=Primary, Size=Large", "description": "", "componentSetId": "10:0", "remote": true}})).unwrap(),
        component_sets: serde_json::from_value(json!({"10:0": {"key": "s", "name": "Button"}})).unwrap(),
        ..Default::default()
    };
    let b = bbox(0., 0., 1., 1.);
    let ns = parse_tree(json!({
        "id": "1", "type": "INSTANCE", "componentId": "10:1", "absoluteBoundingBox": b,
        "componentProperties": {"Label#4:0": {"type": "TEXT", "value": "Buy"}, "Type": {"type": "VARIANT", "value": "Primary"}},
        "overrides": [{"id": "I1;2", "overriddenFields": ["characters"]}],
        "children": [{"id": "I1;5", "type": "INSTANCE", "componentId": "99:9", "absoluteBoundingBox": b}]
    }), &ctx);
    let c = ns[0].component.as_ref().unwrap();
    assert_eq!(c.component_set_name.as_deref(), Some("Button"));
    assert_eq!(c.component_set_key.as_deref(), Some("s"));
    assert_eq!((c.properties[0].name.as_str(), c.properties[0].id.as_deref()), ("Label", Some("4:0")));
    assert_eq!(c.overrides[0].fields, ["characters"]);
    let inner = &ns[1];
    assert_eq!(inner.component.as_ref().unwrap().parent_instance.as_deref(), Some("1"));
    assert_eq!(codes(inner), ["unresolved_component"]);
}

#[test]
fn layout_defaults_and_multiple_paints() {
    let ns = parse(json!({
        "id": "1", "type": "FRAME", "layoutMode": "HORIZONTAL", "paddingTop": 8, "paddingLeft": 16, "itemSpacing": 12,
        "layoutSizingHorizontal": "FILL", "absoluteBoundingBox": bbox(0., 0., 1., 1.),
        "strokes": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 0, "a": 1}}],
        "strokeWeight": 1, "individualStrokeWeights": {"top": 0, "right": 0, "bottom": 2, "left": 0},
        "rectangleCornerRadii": [1, 2, 3, 4],
        "fills": [
            {"type": "SOLID", "color": {"r": 1, "g": 1, "b": 1, "a": 1}},
            {"type": "GRADIENT_LINEAR", "opacity": 0.5, "gradientHandlePositions": [{"x": 0, "y": 0}, {"x": 1, "y": 0}, {"x": 0, "y": 1}],
             "gradientStops": [{"position": 0, "color": {"r": 0, "g": 0, "b": 0, "a": 1}}, {"position": 1, "color": {"r": 0, "g": 0, "b": 0, "a": 0}}]}
        ],
        "children": [{"id": "2", "type": "FRAME", "layoutPositioning": "ABSOLUTE", "absoluteBoundingBox": bbox(0., 0., 1., 1.)}]
    }));
    let n = &ns[0];
    assert_eq!(n.layout.padding, [8.0, 0.0, 0.0, 16.0]);
    assert_eq!(n.layout.main_axis_align.as_deref(), Some("min"));
    assert_eq!((n.layout.sizing_horizontal.as_deref(), n.layout.sizing_vertical.as_deref()), (Some("fill"), Some("hug")));
    assert_eq!(n.style.stroke_weights, Some([0.0, 0.0, 2.0, 0.0]));
    assert_eq!(n.style.corner_radii, Some([1.0, 2.0, 3.0, 4.0]));
    assert_eq!(n.style.fills[1].gradient.as_ref().unwrap().stops[0].hex, "#00000080");
    assert!(ns[1].layout.absolute_in_auto_layout);
}

/// Shapes seen in real responses that this parser first got wrong.
#[test]
fn repeated_bindings_and_default_fields_are_not_noise() {
    let alias = json!({"type": "VARIABLE_ALIAS", "id": "V:1"});
    let paint = json!([{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 0, "a": 1}, "boundVariables": {"color": alias}}]);
    let ns = parse(json!({
        "id": "1", "type": "FRAME", "absoluteBoundingBox": bbox(0., 0., 1., 1.), "fills": paint, "background": paint, "strokes": paint, "strokeWeight": 1,
        "boundVariables": {"fills": [alias], "strokes": [alias], "itemSpacing": alias},
        "complexStrokeProperties": {"strokeType": "BASIC"},
        "children": [
            {"id": "2", "type": "VECTOR", "absoluteBoundingBox": bbox(0., 0., 1., 1.), "vectorNetwork": {"vertices": []}, "complexStrokeProperties": {"strokeType": "DYNAMIC"}},
            {"id": "3", "type": "ELLIPSE", "absoluteBoundingBox": bbox(0., 0., 1., 1.), "arcData": {"startingAngle": 0, "endingAngle": std::f64::consts::TAU, "innerRadius": 0}},
            {"id": "4", "type": "ELLIPSE", "absoluteBoundingBox": bbox(0., 0., 1., 1.), "arcData": {"startingAngle": 0, "endingAngle": 3.1, "innerRadius": 0.5}}
        ]
    }));
    let mut props: Vec<_> = find(&ns, "1").tokens.iter().map(|t| t.property.as_str()).collect();
    props.sort();
    assert_eq!(props, ["fills[0].color", "itemSpacing", "strokes[0].color"]);
    assert!(codes(find(&ns, "1")).is_empty());
    assert_eq!(codes(find(&ns, "2")), ["unsupported_property"], "a stroke style we cannot draw is still reported");
    assert!(find(&ns, "3").geometry.arc.is_none() && find(&ns, "3").assets.is_empty());
    assert!(find(&ns, "4").geometry.arc.is_some());
    assert_eq!(find(&ns, "4").assets[0].kind, "vector");
}

#[test]
fn a_prototype_is_read_with_its_times_and_curves() {
    let node = |interactions: Value, more: Value| {
        let mut v = json!({"id": "1:1", "type": "FRAME", "name": "Button", "absoluteBoundingBox": bbox(0., 0., 10., 10.), "interactions": interactions});
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        parse(v).remove(0)
    };
    let go = |navigation: &str, transition: Value| json!({"type": "NODE", "destinationId": "2:1", "navigation": navigation, "transition": transition});
    // As Figma answered for a real file: seconds here, and milliseconds in the older field.
    let n = node(json!([{"trigger": {"type": "ON_HOVER"}, "actions": [go("CHANGE_TO", json!({"type": "SMART_ANIMATE", "easing": {"type": "EASE_OUT"}, "duration": 0.05000000074505806}))]}]),
        json!({"transitionNodeID": "2:1", "transitionDuration": 50, "transitionEasing": "EASE_OUT"}));
    let a = &n.interactions[0].actions[0];
    assert_eq!((n.interactions[0].trigger.as_str(), a.kind.as_str(), a.destination_id.as_deref()), ("hover", "change_to", Some("2:1")));
    let t = a.transition.as_ref().unwrap();
    assert_eq!((t.kind.as_str(), t.duration_ms, t.easing.css.as_str(), t.easing.exact), ("smart_animate", 50.0, "ease-out", true));
    assert!(n.warnings.is_empty(), "{:?}", n.warnings);

    // As documented, in milliseconds. And one that is really that short.
    let ms = |d: f64, legacy: f64| node(json!([{"trigger": {"type": "ON_CLICK"}, "actions": [go("NAVIGATE", json!({"type": "PUSH", "direction": "LEFT", "duration": d, "easing": {"type": "LINEAR"}}))]}]),
        json!({"transitionNodeID": "2:1", "transitionDuration": legacy})).interactions[0].actions[0].transition.clone().unwrap();
    assert_eq!((ms(300.0, 300.0).duration_ms, ms(5.0, 5.0).duration_ms, ms(0.3, 300.0).duration_ms), (300.0, 5.0, 300.0));
    assert_eq!(ms(300.0, 300.0).direction.as_deref(), Some("left"));

    let n = node(json!([
        {"trigger": {"type": "AFTER_TIMEOUT", "timeout": 0.8}, "actions": [{"type": "BACK"}, null]},
        {"trigger": {"type": "ON_KEY_DOWN", "device": "KEYBOARD", "keyCodes": [27]}, "actions": [{"type": "CLOSE"}]},
        {"trigger": {"type": "ON_CLICK"}, "action": {"type": "URL", "url": "https://example.com", "openInNewTab": true}},
        {"trigger": {"type": "ON_CLICK"}, "actions": [{"type": "SET_VARIABLE", "variableId": "V"}, {"type": "TELEPORT"}]},
        {"trigger": {"type": "ON_CLICK"}, "actions": []}, {"trigger": null, "actions": []},
    ]), json!({}));
    let kinds: Vec<_> = n.interactions.iter().map(|i| (i.trigger.as_str(), i.actions.iter().map(|a| a.kind.as_str()).collect::<Vec<_>>())).collect();
    assert_eq!(kinds, [("delay", vec!["back"]), ("key", vec!["close"]), ("click", vec!["url"]), ("click", vec!["set_variable", "unknown"])]);
    assert_eq!((n.interactions[0].delay_ms, &n.interactions[1].key_codes[..]), (Some(800.0), &[27][..]));
    assert!(n.interactions[2].actions[0].new_tab);
    // What is not modelled is kept, and said.
    assert_eq!(n.interactions[3].actions[0].detail.as_ref().unwrap()["variableId"], "V");
    assert_eq!(codes(&n), ["unknown_value"]);
}

#[test]
fn springs_and_curves_become_css() {
    let css = |e: Value, ms: f64| easing::easing(&e, ms, &mut Vec::new());
    let c = css(json!({"type": "CUSTOM_CUBIC_BEZIER", "easingFunctionCubicBezier": {"x1": 0.2, "y1": -0.33333333, "x2": 0.4, "y2": 1.5}}), 200.0);
    assert_eq!((c.css.as_str(), c.exact), ("cubic-bezier(0.2, -0.3333, 0.4, 1.5)", true));
    let values = |e: Easing| -> Vec<f64> { e.css["linear(".len()..e.css.len() - 1].split(", ").map(|n| n.parse().unwrap()).collect() };
    let bouncy = values(css(json!({"type": "CUSTOM_SPRING", "easingFunctionSpring": {"mass": 1, "stiffness": 600, "damping": 15}}), 800.0));
    assert_eq!((bouncy[0], *bouncy.last().unwrap()), (0.0, 1.0));
    assert!(bouncy.iter().any(|v| *v > 1.2), "it overshoots");
    let stiff = values(css(json!({"type": "CUSTOM_SPRING", "easingFunctionSpring": {"mass": 1, "stiffness": 100, "damping": 40}}), 2000.0));
    assert!(stiff.windows(2).all(|p| p[0] <= p[1]), "one with much damping does not");
    // Named by Figma, whose numbers it does not publish.
    assert!(!css(json!({"type": "GENTLE"}), 500.0).exact);
}

#[test]
fn annotations_are_kept_as_written() {
    let ns = parse(json!({"id": "1:1", "type": "FRAME", "absoluteBoundingBox": bbox(0., 0., 10., 10.), "annotations": [
        {"label": "Sticky on scroll", "properties": [{"type": "width"}, {"type": "itemSpacing"}]},
        {"label": "x", "labelMarkdown": "**x**", "category": "Behaviour"}, {"label": " ", "properties": []},
    ]}));
    assert_eq!(ns[0].annotations, [
        Annotation { label: Some("Sticky on scroll".into()), properties: vec!["width".into(), "itemSpacing".into()], category: None },
        Annotation { label: Some("**x**".into()), properties: vec![], category: Some("Behaviour".into()) },
    ]);
    assert!(ns[0].warnings.is_empty());
}

#[test]
fn a_variable_that_could_not_be_named_says_why_and_costs_no_confidence() {
    let ctx = Context { variables: Some(Variables(serde_json::from_value(json!({
        "variables": {"V:1": {"id": "V:1", "name": "color/bg", "variableCollectionId": "", "resolvedType": "COLOR", "valuesByMode": {"": {"r": 1, "g": 1, "b": 1, "a": 1}}}},
        "variableCollections": {"": {"id": "", "name": "", "defaultModeId": "", "modes": [{"modeId": "", "name": ""}]}},
        "pixelforgeUnnamed": {"V:2": "two names are possible"},
    })).unwrap())), ..Default::default() };
    let bound = |id: &str| json!({"type": "VARIABLE_ALIAS", "id": id});
    let ns = parse_tree(json!({"id": "1:1", "type": "FRAME", "absoluteBoundingBox": bbox(0., 0., 10., 10.), "boundVariables": {"fills": [bound("V:1")], "itemSpacing": bound("V:2"), "opacity": bound("V:3")}}), &ctx);
    let t = |p: &str| ns[0].tokens.iter().find(|t| t.property == p).unwrap();
    assert_eq!((t("fills[0]").name.as_deref(), t("fills[0]").collection.as_deref(), t("fills[0]").mode.as_deref()), (Some("color/bg"), None, None));
    assert_eq!(t("fills[0]").value, Some(json!("#FFFFFF")));
    assert_eq!(t("itemSpacing").unresolved_reason.as_deref(), Some("two names are possible"));
    assert_eq!(codes(&ns[0]), ["unresolved_variable"], "only for the one nobody knows");
}

#[test]
fn keyframes_become_the_css_properties_they_move() {
    let key = |at: f64, value: f64, easing: &str| json!({"timelinePosition": at, "value": value, "easing": {"type": easing}});
    let binding = |base: f64, op: &str, keys: Vec<Value>| json!({"baseValue": base, "timelineDuration": 2, "tracks": [{"id": "t", "keyframeOperation": op, "keyframes": keys}]});
    let motion = |animations: Value| parse(json!({"id": "1:1", "type": "FRAME", "absoluteBoundingBox": bbox(0., 0., 10., 10.), "pixelforgeMotion": {"animations": animations, "loop": "loop"}})).remove(0);
    let n = motion(json!({
        "OPACITY": binding(1., "SET", vec![key(1., 1., "LINEAR"), key(0., 0., "EASE_OUT")]),
        "TRANSLATION_X": binding(40., "SET", vec![key(0., 20., "EASE_OUT"), key(0.5, 40., "LINEAR")]),
        "TRANSLATION_Y": binding(8., "OFFSET", vec![key(0., 16., "EASE_OUT"), key(0.5, 0., "LINEAR")]),
        "ROTATION": binding(0., "OFFSET", vec![key(0., 0., "HOLD"), key(2., 90., "LINEAR")]),
        "WIDTH": binding(100., "SCALE", vec![key(0., 0.5, "LINEAR"), key(2., 1., "LINEAR")]),
        "PATH_TRIM_END": binding(1., "SET", vec![key(0., 0., "LINEAR")]), "fills": [{"tracks": []}], "strokes": [],
    }));
    let m = n.motion.unwrap();
    assert_eq!((&m["durationMs"], &m["loop"]), (&json!(2000.0), &json!("loop")));
    assert_eq!(m["notRead"], json!(["fills", "path_trim_end"]));
    let track = |p: &str| m["tracks"].as_array().unwrap().iter().find(|t| t["property"] == p).unwrap()["keyframes"].as_array().unwrap()
        .iter().map(|k| format!("{}: {} {}", k["atMs"], k["value"].as_str().unwrap(), k["easing"]["css"].as_str().unwrap())).collect::<Vec<_>>();
    assert_eq!(track("opacity"), ["0.0: 0 ease-out", "1000.0: 1 linear"]);
    assert_eq!(track("translate"), ["0.0: -20px 16px ease-out", "500.0: 0px 0px linear"]);
    assert_eq!(track("rotate"), ["0.0: 0deg step-end", "2000.0: -90deg linear"]);
    assert_eq!(track("width"), ["0.0: 50px linear", "2000.0: 100px linear"]);

    // Axes that move at their own pace are sampled, and are where they should be in between.
    let m = motion(json!({
        "SCALE_X": binding(1., "SET", vec![key(0., 0., "LINEAR"), key(2., 1., "LINEAR")]),
        "SCALE_Y": binding(1., "SET", vec![key(1., 0., "LINEAR"), key(2., 1., "LINEAR")]),
    })).motion.unwrap();
    let k = &m["tracks"][0]["keyframes"];
    assert_eq!((k.as_array().unwrap().len(), &k[20]["value"], &k[30]["value"], &k[40]["value"]), (41, &json!("0.5 0"), &json!("0.75 0.5"), &json!("1 1")));
    assert!(motion(json!({})).motion.is_none());
}

#[test]
fn curves_have_the_values_css_gives_them() {
    use easing::Curve;
    let c = Curve::Bezier(0.42, 0.0, 0.58, 1.0);
    assert!((c.at(0.5) - 0.5).abs() < 1e-6 && (c.at(0.25) - 0.1292).abs() < 1e-3, "{}", c.at(0.25));
    assert_eq!((Curve::Hold.at(0.99), Curve::Hold.at(1.0), Curve::Samples(vec![0.0, 2.0, 1.0]).at(0.75)), (0.0, 1.0, 1.5));
}
