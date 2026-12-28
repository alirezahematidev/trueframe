use figma_core::raw::{Color, VariablesMeta};
use figma_core::schema::{hex, TokenBinding, TokenDefinition, TokenModeValue};
use serde_json::Value;
use std::collections::BTreeMap;

pub struct Variables(pub VariablesMeta);

#[derive(Default)]
struct Resolution {
    chain: Vec<String>,
    value: Option<Value>,
    mode: Option<String>,
    reason: Option<String>,
}

fn alias_id(v: &Value) -> Option<&str> {
    (v.get("type")?.as_str()? == "VARIABLE_ALIAS").then(|| v.get("id")?.as_str()).flatten()
}

/// A source that cannot tell a collection or mode leaves its name empty. That is not a name.
fn named(s: &str) -> Option<String> {
    (!s.is_empty()).then(|| s.to_string())
}

impl Variables {
    /// True for a variable whose source said it could not name it.
    pub fn is_unnamed(&self, id: &str) -> bool {
        self.0.pixelforge_unnamed.contains_key(id)
    }

    /// Follows aliases to a literal. `modes` maps collection ID to the active mode;
    /// a collection not listed uses its default mode, as Figma does.
    fn resolve(&self, id: &str, modes: &BTreeMap<String, String>) -> Resolution {
        let mut r = Resolution::default();
        let mut current = id.to_string();
        loop {
            if r.chain.contains(&current) {
                r.chain.push(current);
                r.reason = Some("alias cycle".into());
                return r;
            }
            r.chain.push(current.clone());
            let Some(var) = self.0.variables.get(&current) else {
                r.reason = Some(self.0.pixelforge_unnamed.get(&current).cloned()
                    .unwrap_or_else(|| format!("variable {current} is not in the file's variables")));
                return r;
            };
            let collection = self.0.variable_collections.get(&var.variable_collection_id);
            let mode = modes.get(&var.variable_collection_id).cloned()
                .or_else(|| collection.map(|c| c.default_mode_id.clone()));
            let Some(mode) = mode else {
                r.reason = Some(format!("collection {} is unknown", var.variable_collection_id));
                return r;
            };
            // The mode that matters to the reader is that of the variable they bound.
            if r.mode.is_none() {
                let name = collection.and_then(|c| c.modes.iter().find(|m| m.mode_id == mode));
                r.mode = name.map_or(Some(mode.clone()), |m| named(&m.name));
            }
            let Some(v) = var.values_by_mode.get(&mode) else {
                r.reason = Some(if collection.is_some_and(|c| c.name.is_empty()) {
                    format!("{} has different values here, and its modes are not known", var.name)
                } else {
                    format!("{} has no value for mode {mode}", var.name)
                });
                return r;
            };
            match alias_id(v) {
                Some(next) => current = next.to_string(),
                None => {
                    r.value = Some(match serde_json::from_value::<Color>(v.clone()) {
                        Ok(c) if var.resolved_type == "COLOR" => Value::String(hex(&c, 1.0)),
                        _ => v.clone(),
                    });
                    return r;
                }
            }
        }
    }

    pub fn definitions(&self) -> Vec<TokenDefinition> {
        self.0.variables.values().map(|v| {
            let collection = self.0.variable_collections.get(&v.variable_collection_id);
            let modes = collection.iter().flat_map(|c| &c.modes).map(|m| {
                let active = BTreeMap::from([(v.variable_collection_id.clone(), m.mode_id.clone())]);
                let r = self.resolve(&v.id, &active);
                TokenModeValue { mode: m.clone(), value: r.value, alias_chain: r.chain, unresolved_reason: r.reason }
            }).collect();
            TokenDefinition {
                id: v.id.clone(),
                name: v.name.clone(),
                collection: collection.map_or_else(|| v.variable_collection_id.clone(), |c| c.name.clone()),
                resolved_type: v.resolved_type.to_lowercase(),
                remote: v.remote,
                code_syntax: v.code_syntax.clone(),
                modes,
            }
        }).collect()
    }
}

/// Finds every `boundVariables` in a node, at any depth (paints, effects, text overrides).
pub fn bindings(node: &Value, modes: &BTreeMap<String, String>, vars: Option<&Variables>) -> Vec<TokenBinding> {
    let mut found = Vec::new();
    walk(node, String::new(), false, &mut found);
    // Figma repeats a paint's binding on the node (`fills[0]`) and in the paint
    // (`fills[0].color`), and copies `fills` to the older `background`.
    let paints: Vec<_> = found.iter().filter_map(|(p, id)| Some((p.strip_suffix(".color")?.to_string(), id.clone()))).collect();
    let has_fills = node.get("fills").is_some();
    found.retain(|f| !(paints.contains(f) || has_fills && f.0.starts_with("background")));
    found.into_iter().map(|(property, id)| {
        let Some(vars) = vars else {
            return TokenBinding {
                property, alias_chain: vec![id.clone()], variable_id: id,
                name: None, collection: None, mode: None, value: None,
                unresolved_reason: Some("the file's variables were not available".into()),
            };
        };
        let r = vars.resolve(&id, modes);
        let var = vars.0.variables.get(&id);
        TokenBinding {
            property,
            name: var.map(|v| v.name.clone()),
            collection: var.and_then(|v| vars.0.variable_collections.get(&v.variable_collection_id)).and_then(|c| named(&c.name)),
            mode: r.mode,
            alias_chain: r.chain,
            value: r.value,
            unresolved_reason: r.reason,
            variable_id: id,
        }
    }).collect()
}

fn walk(v: &Value, path: String, inside: bool, out: &mut Vec<(String, String)>) {
    match v {
        Value::Object(o) => {
            if inside {
                if let Some(id) = alias_id(v) {
                    out.push((path, id.to_string()));
                    return;
                }
            }
            for (k, child) in o {
                let bound = k == "boundVariables";
                let next = match (bound, path.is_empty()) {
                    (true, _) => path.clone(),
                    (false, true) => k.clone(),
                    (false, false) => format!("{path}.{k}"),
                };
                walk(child, next, inside || bound, out);
            }
        }
        Value::Array(a) => {
            for (i, child) in a.iter().enumerate() {
                walk(child, format!("{path}[{i}]"), inside, out);
            }
        }
        _ => {}
    }
}
