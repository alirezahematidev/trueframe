//! Reads what a node says and does: annotations, and the interactions of a prototype.

use crate::easing::easing;
use crate::warn;
use figma_core::schema::{Action, Annotation, Interaction, Transition, Warning};
use serde_json::Value;

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(Into::into)
}
fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}
fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

pub fn annotations(node: &Value) -> Vec<Annotation> {
    list(node, "annotations").iter().map(|a| Annotation {
        // The plugin also knows the formatted text, which says the same with more in it.
        label: text(a, "labelMarkdown").or_else(|| text(a, "label")),
        properties: list(a, "properties").iter().filter_map(|p| text(p, "type")).collect(),
        category: text(a, "category"),
    }).filter(|a| a.label.is_some() || !a.properties.is_empty()).collect()
}

pub fn interactions(node: &Value, w: &mut Vec<Warning>) -> Vec<Interaction> {
    // The older field is always in milliseconds. The newer one is documented in milliseconds, but
    // Figma answers in seconds: 0.05 where the older one of the same node says 50.
    let known = text(node, "transitionNodeID").zip(number(node, "transitionDuration"));
    let mut out = Vec::new();
    for i in list(node, "interactions") {
        let Some(t) = i.get("trigger").filter(|t| t.is_object()) else { continue };
        let kind = t.get("type").and_then(Value::as_str).unwrap_or("");
        let trigger = match kind {
            "ON_CLICK" => "click",
            "ON_HOVER" => "hover",
            "ON_PRESS" => "press",
            "ON_DRAG" => "drag",
            "AFTER_TIMEOUT" => "delay",
            "MOUSE_ENTER" => "mouse_enter",
            "MOUSE_LEAVE" => "mouse_leave",
            "MOUSE_DOWN" => "mouse_down",
            "MOUSE_UP" => "mouse_up",
            "ON_KEY_DOWN" => "key",
            "ON_MEDIA_HIT" => "media_hit",
            "ON_MEDIA_END" => "media_end",
            other => {
                warn(w, "unknown_value", Some("interactions"), format!("unknown trigger {other}"));
                "unknown"
            }
        };
        // Older answers have one `action`. A null stands for one Figma no longer has.
        let one = i.get("action").filter(|a| a.is_object());
        let actions: Vec<_> = list(i, "actions").iter().chain(one).filter(|a| a.is_object())
            .map(|a| action(a, &known, w)).collect();
        if actions.is_empty() {
            continue;
        }
        out.push(Interaction {
            trigger: trigger.into(),
            // These are in seconds, like `duration`.
            delay_ms: number(t, "timeout").or_else(|| number(t, "delay")).map(|d| milliseconds(d, None)).filter(|d| *d > 0.0 || trigger == "delay"),
            key_codes: list(t, "keyCodes").iter().filter_map(|k| k.as_u64()?.try_into().ok()).collect(),
            actions,
        });
    }
    out
}

/// Figma allows at most ten seconds, so anything above that number is in milliseconds.
fn milliseconds(d: f64, known: Option<f64>) -> f64 {
    let ms = if known.is_some_and(|k| (k - d).abs() < 0.5) || d > 10.0 { d } else { d * 1000.0 };
    (ms * 100.0).round() / 100.0
}

fn action(a: &Value, known: &Option<(String, f64)>, w: &mut Vec<Warning>) -> Action {
    let kind = a.get("type").and_then(Value::as_str).unwrap_or("");
    let named = |k: &str| Action { kind: k.into(), ..Default::default() };
    let kept = |k: &str| Action { kind: k.into(), detail: Some(a.clone()), ..Default::default() };
    match kind {
        "BACK" => named("back"),
        "CLOSE" => named("close"),
        "URL" => Action { url: text(a, "url"), new_tab: a.get("openInNewTab").and_then(Value::as_bool).unwrap_or(false), ..named("url") },
        "NODE" => {
            let destination_id = text(a, "destinationId");
            let navigation = a.get("navigation").and_then(Value::as_str).unwrap_or("NAVIGATE");
            let kind = match navigation {
                "NAVIGATE" => "navigate",
                "OVERLAY" => "overlay",
                "SWAP" => "swap_overlay",
                "SCROLL_TO" => "scroll_to",
                "CHANGE_TO" => "change_to",
                other => {
                    warn(w, "unknown_value", Some("interactions"), format!("unknown navigation {other}"));
                    return kept("unknown");
                }
            };
            let legacy = known.as_ref().filter(|(id, _)| Some(id) == destination_id.as_ref()).map(|(_, d)| *d);
            Action {
                transition: a.get("transition").filter(|t| t.is_object()).map(|t| transition(t, legacy, w)),
                overlay_offset: a.get("overlayRelativePosition").and_then(|p| serde_json::from_value(p.clone()).ok()),
                destination_id,
                ..named(kind)
            }
        }
        "SET_VARIABLE" => kept("set_variable"),
        "SET_VARIABLE_MODE" => kept("set_variable_mode"),
        "CONDITIONAL" => kept("conditional"),
        "UPDATE_MEDIA_RUNTIME" => kept("media"),
        other => {
            warn(w, "unknown_value", Some("interactions"), format!("unknown action {other}"));
            kept("unknown")
        }
    }
}

fn transition(t: &Value, legacy: Option<f64>, w: &mut Vec<Warning>) -> Transition {
    let duration_ms = milliseconds(number(t, "duration").unwrap_or(0.0), legacy);
    Transition {
        kind: t.get("type").and_then(Value::as_str).unwrap_or("unknown").to_lowercase(),
        direction: text(t, "direction").map(|d| d.to_lowercase()),
        easing: easing(t.get("easing").unwrap_or(&Value::Null), duration_ms, w),
        duration_ms,
    }
}
