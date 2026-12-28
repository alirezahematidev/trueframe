//! An in-memory, queryable design graph.
//!
//! Queries return compact rows, so an agent can walk a large document without ever
//! loading it whole.

pub mod css;
mod infer;
mod query;

pub use query::{Filter, Page, Region, Row};

use design_parser::{parse_tree, Context, Variables};
use figma_core::raw::VariablesMeta;
use figma_core::schema::{Node, TokenDefinition, SCHEMA_VERSION};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, thiserror::Error)]
pub enum GraphError {
    #[error("the Figma response has neither `document` nor `nodes`")]
    NoDocument,
    #[error("the Figma response contains no nodes; requested but missing: {0}")]
    Empty(String),
    #[error("{0} metadata is malformed: {1}")]
    BadMetadata(&'static str, serde_json::Error),
    #[error("node {0} is not in this graph")]
    NodeNotFound(String),
    #[error("node {0} has no bounds")]
    NoBounds(String),
}

pub struct Graph {
    pub name: String,
    pub version: Option<String>,
    pub nodes: Vec<Node>,
    pub roots: Vec<String>,
    /// Requested IDs for which Figma returned null.
    pub missing: Vec<String>,
    pub token_definitions: Vec<TokenDefinition>,
    pub variables_available: bool,
    index: HashMap<String, usize>,
}

fn take_map<T: serde::de::DeserializeOwned>(
    v: &mut Value, key: &'static str, into: &mut BTreeMap<String, T>,
) -> Result<(), GraphError> {
    if let Some(m) = v.get_mut(key).map(Value::take).filter(|m| !m.is_null()) {
        into.extend(serde_json::from_value::<BTreeMap<String, T>>(m).map_err(|e| GraphError::BadMetadata(key, e))?);
    }
    Ok(())
}

impl Graph {
    /// Accepts the body of `GET /v1/files/:key` or `GET /v1/files/:key/nodes`, and
    /// optionally that of `/variables/local`.
    pub fn build(mut response: Value, variables: Option<Value>) -> Result<Graph, GraphError> {
        let mut ctx = Context::default();
        if let Some(mut v) = variables {
            let meta = v.get_mut("meta").map(Value::take).unwrap_or(v);
            let meta: VariablesMeta = serde_json::from_value(meta).map_err(|e| GraphError::BadMetadata("variables", e))?;
            ctx.variables = Some(Variables(meta));
        }
        let mut documents = Vec::new();
        let mut missing = Vec::new();
        let mut absorb = |v: &mut Value| -> Result<Option<Value>, GraphError> {
            take_map(v, "components", &mut ctx.components)?;
            take_map(v, "componentSets", &mut ctx.component_sets)?;
            take_map(v, "styles", &mut ctx.styles)?;
            Ok(v.get_mut("document").map(Value::take).filter(|d| !d.is_null()))
        };
        if let Some(d) = absorb(&mut response)? {
            documents.push(d);
        } else if let Some(Value::Object(entries)) = response.get_mut("nodes").map(Value::take) {
            for (id, mut entry) in entries {
                match absorb(&mut entry)? {
                    Some(d) => documents.push(d),
                    None => missing.push(id),
                }
            }
        } else {
            return Err(GraphError::NoDocument);
        }

        let mut g = Graph {
            name: response.get("name").and_then(Value::as_str).unwrap_or("").into(),
            version: response.get("version").and_then(Value::as_str).map(Into::into),
            nodes: Vec::new(),
            roots: Vec::new(),
            missing,
            variables_available: ctx.variables.is_some(),
            token_definitions: ctx.variables.as_ref().map(Variables::definitions).unwrap_or_default(),
            index: HashMap::new(),
        };
        for d in documents {
            // Requesting both a node and its ancestor would otherwise duplicate it.
            let tree = parse_tree(d, &ctx);
            if let Some(root) = tree.first() {
                if g.index.contains_key(&root.id) {
                    continue;
                }
                g.roots.push(root.id.clone());
            }
            for n in tree {
                if !g.index.contains_key(&n.id) {
                    g.index.insert(n.id.clone(), g.nodes.len());
                    g.nodes.push(n);
                }
            }
        }
        if g.nodes.is_empty() {
            return Err(GraphError::Empty(g.missing.join(", ")));
        }
        infer::run(&mut g);
        Ok(g)
    }

    pub fn get(&self, id: &str) -> Result<&Node, GraphError> {
        self.index.get(id).map(|i| &self.nodes[*i]).ok_or_else(|| GraphError::NodeNotFound(id.into()))
    }
    pub fn parent(&self, n: &Node) -> Option<&Node> {
        n.parent_id.as_ref().and_then(|p| self.get(p).ok())
    }
    pub fn children<'a>(&'a self, n: &'a Node) -> impl DoubleEndedIterator<Item = &'a Node> {
        n.child_ids.iter().filter_map(|c| self.get(c).ok())
    }
    pub fn ancestors<'a>(&'a self, n: &'a Node) -> impl Iterator<Item = &'a Node> {
        std::iter::successors(self.parent(n), |p| self.parent(p))
    }
    /// The node and everything below it, in paint order.
    pub fn subtree(&self, id: &str) -> Result<Vec<&Node>, GraphError> {
        let mut out = Vec::new();
        let mut stack = vec![self.get(id)?];
        while let Some(n) = stack.pop() {
            out.push(n);
            stack.extend(self.children(n).rev());
        }
        Ok(out)
    }

    pub fn nearest_common_ancestor(&self, ids: &[String]) -> Result<Option<&Node>, GraphError> {
        let mut paths = Vec::new();
        for id in ids {
            let n = self.get(id)?;
            let mut p: Vec<&str> = std::iter::once(n).chain(self.ancestors(n)).map(|n| n.id.as_str()).collect();
            p.reverse();
            paths.push(p);
        }
        let Some(first) = paths.first() else { return Ok(None) };
        let shared = (0..first.len()).take_while(|&i| paths.iter().all(|p| p.get(i) == Some(&first[i]))).count();
        shared.checked_sub(1).map(|i| self.get(first[i])).transpose()
    }

    pub fn summary(&self) -> Value {
        let mut types = BTreeMap::<&str, usize>::new();
        let mut warnings = BTreeMap::<&str, usize>::new();
        let mut unsupported = BTreeMap::<&str, usize>::new();
        let mut fonts = BTreeMap::<String, usize>::new();
        let (mut hidden, mut incomplete, mut bound, mut unresolved) = (0, 0, 0, 0);
        let (mut annotations, mut interactions, mut animations) = (0, 0, 0);
        for n in &self.nodes {
            annotations += n.annotations.len();
            interactions += n.interactions.len();
            animations += n.motion.is_some() as usize;
            *types.entry(&n.node_type).or_default() += 1;
            hidden += !n.effective_visible as usize;
            incomplete += !n.warnings.is_empty() as usize;
            bound += n.tokens.len();
            unresolved += n.tokens.iter().filter(|t| t.value.is_none()).count();
            for w in &n.warnings {
                *warnings.entry(&w.code).or_default() += 1;
                if w.code == "unsupported_property" {
                    *unsupported.entry(w.property.as_deref().unwrap_or("")).or_default() += 1;
                }
            }
            for r in n.typography.iter().flat_map(|t| &t.runs) {
                let s = &r.style;
                let key = format!("{} {}", s.font_family.as_deref().unwrap_or("?"), s.font_weight.unwrap_or(0.0));
                *fonts.entry(key).or_default() += 1;
            }
        }
        json!({
            "schemaVersion": SCHEMA_VERSION,
            "name": self.name,
            "figmaVersion": self.version,
            "nodeCount": self.nodes.len(),
            "hiddenNodes": hidden,
            "roots": self.roots.iter().filter_map(|r| self.get(r).ok()).map(|n| self.row(n)).collect::<Vec<_>>(),
            "missingNodes": self.missing,
            "nodeTypes": types,
            "fonts": fonts,
            "annotations": annotations,
            "interactions": interactions,
            "animations": animations,
            "completeness": {
                "nodesWithWarnings": incomplete,
                "warningsByCode": warnings,
                "unsupportedProperties": unsupported,
                "variablesAvailable": self.variables_available,
                "variableBindings": bound,
                "unresolvedBindings": unresolved,
            },
        })
    }

    /// Hash of a subtree's shape: node types and layout, not text, colour or exact size.
    pub fn structural_fingerprint(&self, n: &Node) -> String {
        let mut h = Sha256::new();
        self.hash_structure(n, &mut h);
        h.finalize()[..8].iter().map(|b| format!("{b:02x}")).collect()
    }
    fn hash_structure(&self, n: &Node, h: &mut Sha256) {
        h.update(n.node_type.as_bytes());
        h.update(n.layout.mode.as_bytes());
        if let Some(c) = n.component.as_ref().and_then(|c| c.component_set_id.as_ref().or(c.component_id.as_ref())) {
            h.update(c.as_bytes());
        }
        h.update(b"(");
        self.children(n).filter(|c| c.visible).for_each(|c| self.hash_structure(c, h));
        h.update(b")");
    }

    /// Subtrees of at least `min_nodes` nodes that occur `min_count` times or more.
    /// Repeats that exist only because their parents repeat are left out.
    pub fn repeated_structures(&self, root: &str, min_count: usize, min_nodes: usize) -> Result<Value, GraphError> {
        let mut groups: BTreeMap<String, Vec<&Node>> = BTreeMap::new();
        let mut print_of: HashMap<&str, String> = HashMap::new();
        for n in self.subtree(root)? {
            if n.effective_visible && self.subtree(&n.id)?.len() >= min_nodes {
                let f = self.structural_fingerprint(n);
                print_of.insert(&n.id, f.clone());
                groups.entry(f).or_default().push(n);
            }
        }
        let repeats = |f: Option<&String>| f.is_some_and(|f| groups[f].len() >= min_count);
        let mut found: Vec<_> = groups.iter().filter(|(_, ns)| {
            ns.len() >= min_count
                && !ns.iter().all(|n| n.parent_id.as_deref().is_some_and(|p| repeats(print_of.get(p))))
        }).map(|(f, ns)| {
            let instances = ns.iter().filter(|n| n.node_type == "INSTANCE").count();
            (ns.len(), json!({
                "fingerprint": f, "count": ns.len(),
                "nodesEach": self.subtree(&ns[0].id).map(|s| s.len()).unwrap_or(0),
                "alreadyComponent": instances == ns.len(),
                "nodes": ns.iter().take(20).map(|n| self.row(n)).collect::<Vec<_>>(),
            }))
        }).collect();
        found.sort_by_key(|a| std::cmp::Reverse(a.0));
        Ok(found.into_iter().map(|(_, v)| v).collect())
    }

    /// Every note, interaction and animation in a subtree, in paint order.
    pub fn behaviour(&self, root: &str) -> Result<Value, GraphError> {
        let nodes = self.subtree(root)?.into_iter()
            .filter(|n| !n.annotations.is_empty() || !n.interactions.is_empty() || n.motion.is_some())
            .map(|n| json!({
                "id": n.id, "name": n.name, "type": n.node_type, "bounds": n.geometry.absolute_bounds, "hidden": !n.effective_visible,
                "annotations": n.annotations, "interactions": n.interactions, "motion": n.motion,
            })).collect::<Vec<_>>();
        Ok(json!({ "nodes": nodes }))
    }

    /// Defined tokens, plus literal values used without one, which are candidates to
    /// flag rather than tokens in their own right.
    pub fn tokens_report(&self, root: &str) -> Result<Value, GraphError> {
        #[derive(Default, Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Usage { count: usize, example_node: String }
        let mut unbound: BTreeMap<&str, BTreeMap<String, Usage>> = BTreeMap::new();
        let mut used: BTreeMap<String, Value> = BTreeMap::new();
        let mut styles: BTreeMap<String, Value> = BTreeMap::new();
        for n in self.subtree(root)?.into_iter().filter(|n| n.effective_visible) {
            for t in &n.tokens {
                let e = used.entry(t.variable_id.clone()).or_insert_with(|| json!({
                    "id": t.variable_id, "name": t.name, "collection": t.collection, "mode": t.mode,
                    "value": t.value, "unresolvedReason": t.unresolved_reason, "uses": 0, "properties": [],
                }));
                e["uses"] = json!(e["uses"].as_u64().unwrap_or(0) + 1);
                let prop = json!(t.property.split(['[', '.']).next().unwrap_or(""));
                if let Some(a) = e["properties"].as_array_mut() {
                    if !a.contains(&prop) { a.push(prop); }
                }
            }
            for s in &n.style.shared_styles {
                let e = styles.entry(s.id.clone()).or_insert_with(|| json!({"id": s.id, "name": s.name, "slot": s.slot, "uses": 0}));
                e["uses"] = json!(e["uses"].as_u64().unwrap_or(0) + 1);
            }
            let bound = |p: &str| n.tokens.iter().any(|t| t.property.starts_with(p));
            let styled = |slot: &str| n.style.shared_styles.iter().any(|s| s.slot.starts_with(slot));
            let mut note = |kind: &'static str, v: String| {
                let u = unbound.entry(kind).or_default().entry(v).or_default();
                u.count += 1;
                if u.count == 1 { u.example_node = n.id.clone(); }
            };
            for (i, p) in n.style.fills.iter().enumerate().filter(|(_, p)| p.visible) {
                if let Some(h) = p.hex.as_ref().filter(|_| !bound(&format!("fills[{i}]")) && !styled("fill")) {
                    note("colors", h.clone());
                }
            }
            for (i, p) in n.style.strokes.iter().enumerate().filter(|(_, p)| p.visible) {
                if let Some(h) = p.hex.as_ref().filter(|_| !bound(&format!("strokes[{i}]")) && !styled("stroke")) {
                    note("colors", h.clone());
                }
            }
            if let Some(r) = n.style.corner_radii.filter(|r| r.iter().any(|v| *v > 0.0) && !bound("rectangleCornerRadii") && !bound("cornerRadius")) {
                note("radii", format!("{r:?}"));
            }
            if n.layout.mode != "none" {
                if n.layout.item_spacing != 0.0 && !bound("itemSpacing") {
                    note("spacing", format!("{}", n.layout.item_spacing));
                }
                for (side, v) in ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"].iter().zip(n.layout.padding) {
                    if v != 0.0 && !bound(side) { note("spacing", format!("{v}")); }
                }
            }
            if let Some(t) = n.typography.as_ref().filter(|_| !styled("text")) {
                for r in &t.runs {
                    let s = &r.style;
                    note("typography", format!("{} {}/{} w{}", s.font_family.as_deref().unwrap_or("?"),
                        s.font_size.unwrap_or(0.0), s.line_height_px.unwrap_or(0.0), s.font_weight.unwrap_or(0.0)));
                }
            }
        }
        Ok(json!({
            "variablesAvailable": self.variables_available,
            "definitions": self.token_definitions,
            "usedVariables": used.into_values().collect::<Vec<_>>(),
            "usedStyles": styles.into_values().collect::<Vec<_>>(),
            "valuesWithoutToken": unbound,
        }))
    }

    pub fn assets(&self, root: &str) -> Result<Value, GraphError> {
        let mut m: BTreeMap<(String, String), Value> = BTreeMap::new();
        for n in self.subtree(root)?.into_iter().filter(|n| n.effective_visible) {
            for a in &n.assets {
                let e = m.entry((a.kind.clone(), a.reference.clone()))
                    .or_insert_with(|| json!({"kind": a.kind, "reference": a.reference, "usedBy": []}));
                if let Some(u) = e["usedBy"].as_array_mut() {
                    u.push(json!({"nodeId": n.id, "name": n.name, "scaleMode": a.scale_mode,
                        "width": n.geometry.absolute_bounds.map(|b| b.width), "height": n.geometry.absolute_bounds.map(|b| b.height)}));
                }
            }
            if let Some(i) = n.inferences.iter().find(|i| i.property == "role" && i.value == "icon") {
                m.insert(("icon".into(), n.id.clone()), json!({"kind": "icon", "reference": n.id, "name": n.name,
                    "inferred": true, "confidence": i.confidence, "usedBy": [{"nodeId": n.id, "name": n.name}]}));
            }
        }
        Ok(m.into_values().collect())
    }

    /// Differences between two frames, pairing children by name and type, then by order.
    pub fn compare(&self, a: &str, b: &str) -> Result<Value, GraphError> {
        let mut out = Vec::new();
        self.compare_nodes(self.get(a)?, self.get(b)?, true, &mut out);
        // No difference in something that was never read is not a finding.
        let mut not_compared: Vec<&str> = Vec::new();
        for n in self.subtree(a)?.into_iter().chain(self.subtree(b)?) {
            for w in n.warnings.iter().filter(|w| w.code == "partial_source" || w.code == "parse_failed") {
                if !not_compared.contains(&w.message.as_str()) { not_compared.push(&w.message); }
            }
        }
        Ok(json!({"a": self.row(self.get(a)?), "b": self.row(self.get(b)?), "differences": out, "notCompared": not_compared}))
    }
    fn compare_nodes(&self, a: &Node, b: &Node, is_root: bool, out: &mut Vec<Value>) {
        let mut diff = |property: &str, x: Value, y: Value| {
            if x != y {
                out.push(json!({"kind": "changed", "a": a.id, "b": b.id, "name": a.name, "property": property, "from": x, "to": y}));
            }
        };
        let size = |n: &Node| n.geometry.absolute_bounds.map(|r| [r.width.round(), r.height.round()]);
        diff("size", json!(size(a)), json!(size(b)));
        // Where the two frames themselves sit on the canvas is irrelevant.
        if !is_root {
            let pos = |n: &Node| n.geometry.parent_relative.map(|r| [r.x.round(), r.y.round()]);
            diff("position", json!(pos(a)), json!(pos(b)));
        }
        diff("visible", json!(a.visible), json!(b.visible));
        diff("layout", to_json(&a.layout), to_json(&b.layout));
        diff("fills", to_json(&a.style.fills), to_json(&b.style.fills));
        diff("strokes", to_json(&a.style.strokes), to_json(&b.style.strokes));
        diff("effects", to_json(&a.style.effects), to_json(&b.style.effects));
        diff("cornerRadii", json!(a.style.corner_radii), json!(b.style.corner_radii));
        let text = |n: &Node| n.typography.as_ref().map(|t| t.characters.clone());
        let base = |n: &Node| n.typography.as_ref().map(|t| to_json(&t.base));
        diff("characters", json!(text(a)), json!(text(b)));
        diff("textStyle", json!(base(a)), json!(base(b)));

        let mut rest: Vec<&Node> = self.children(b).collect();
        for c in self.children(a) {
            match rest.iter().position(|d| d.name == c.name && d.node_type == c.node_type) {
                Some(i) => {
                    let d = rest.remove(i);
                    self.compare_nodes(c, d, false, out);
                }
                None => out.push(json!({"kind": "only_in_a", "node": self.row(c)})),
            }
        }
        out.extend(rest.into_iter().map(|d| json!({"kind": "only_in_b", "node": self.row(d)})));
    }
}

fn to_json<T: Serialize>(v: &T) -> Value {
    serde_json::to_value(v).unwrap_or_default()
}

#[cfg(test)]
mod tests;
