use crate::{Graph, GraphError};
use figma_core::schema::Node;
use geometry::Rect;
use serde::{Deserialize, Serialize};

/// One node, small enough to list hundreds of them.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: String,
    pub name: String,
    pub depth: usize,
    pub bounds: Option<Rect>,
    pub children: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    #[serde(skip_serializing_if = "is_zero")]
    pub warnings: usize,
    /// Notes of a designer on it.
    #[serde(skip_serializing_if = "is_zero")]
    pub notes: usize,
    #[serde(skip_serializing_if = "is_zero")]
    pub interactions: usize,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub animated: bool,
}
fn is_zero(n: &usize) -> bool {
    *n == 0
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub total: usize,
    pub next_offset: Option<usize>,
}

impl<T> Page<T> {
    pub fn of(all: Vec<T>, offset: usize, limit: usize) -> Page<T> {
        let total = all.len();
        let items: Vec<T> = all.into_iter().skip(offset).take(limit).collect();
        let end = offset + items.len();
        Page { items, total, next_offset: (end < total).then_some(end) }
    }
}

/// All set conditions must hold.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Filter {
    /// Limits the search to this subtree.
    pub within: Option<String>,
    pub types: Vec<String>,
    pub name: Option<String>,
    pub text: Option<String>,
    /// `#RRGGBB` or `#RRGGBBAA`; matches fills, strokes, effects, gradients and text runs.
    pub color: Option<String>,
    pub font_family: Option<String>,
    /// Component or component-set name or ID.
    pub component: Option<String>,
    /// Canvas coordinates.
    pub overlaps: Option<Rect>,
    pub absolute_positioned: Option<bool>,
    /// Nodes whose extraction produced warnings.
    pub incomplete: Option<bool>,
    pub include_hidden: bool,
}

/// A node's visible area inside a frame, in the frame's own coordinates.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub node_id: String,
    pub name: String,
    pub node_type: String,
    pub depth: usize,
    pub bounds: Rect,
    /// `bounds` after clipping by ancestors; what a screenshot can show.
    pub visible_bounds: Rect,
}

impl Graph {
    pub fn row(&self, n: &Node) -> Row {
        Row {
            id: n.id.clone(),
            node_type: n.node_type.clone(),
            name: n.name.clone(),
            depth: n.depth,
            bounds: n.geometry.absolute_bounds,
            children: n.child_ids.len(),
            text: n.typography.as_ref().map(|t| {
                let mut s: String = t.characters.chars().take(80).collect();
                if s.len() < t.characters.len() { s.push('…'); }
                s
            }),
            component: n.component.as_ref().and_then(|c| c.component_set_name.clone().or(c.component_name.clone())),
            hidden: !n.effective_visible,
            warnings: n.warnings.len(),
            notes: n.annotations.len(),
            interactions: n.interactions.len(),
            animated: n.motion.is_some(),
        }
    }

    pub fn tree(&self, root: &str, max_depth: usize, offset: usize, limit: usize) -> Result<Page<Row>, GraphError> {
        let base = self.get(root)?.depth;
        let rows = self.subtree(root)?.into_iter().filter(|n| n.depth - base <= max_depth).map(|n| self.row(n)).collect();
        Ok(Page::of(rows, offset, limit))
    }

    /// Positioned by coordinates rather than by a layout: taken out of an auto layout,
    /// or placed in a frame that has none.
    pub fn is_absolute_positioned(&self, n: &Node) -> bool {
        n.layout.absolute_in_auto_layout
            || self.parent(n).is_some_and(|p| {
                p.layout.mode == "none" && matches!(p.node_type.as_str(), "FRAME" | "COMPONENT" | "INSTANCE" | "GROUP" | "SECTION" | "COMPONENT_SET")
            })
    }

    pub fn query(&self, f: &Filter, offset: usize, limit: usize) -> Result<Page<Row>, GraphError> {
        let pool: Vec<&Node> = match &f.within {
            Some(id) => self.subtree(id)?,
            None => self.nodes.iter().collect(),
        };
        let has = |hay: &str, needle: &Option<String>| {
            needle.as_ref().is_none_or(|n| hay.to_lowercase().contains(&n.to_lowercase()))
        };
        let rows = pool.into_iter().filter(|n| {
            (f.include_hidden || n.effective_visible)
                && (f.types.is_empty() || f.types.iter().any(|t| t.eq_ignore_ascii_case(&n.node_type)))
                && has(&n.name, &f.name)
                && (f.text.is_none() || n.typography.as_ref().is_some_and(|t| has(&t.characters, &f.text)))
                && f.color.as_ref().is_none_or(|c| uses_color(n, c))
                && f.font_family.as_ref().is_none_or(|w| {
                    n.typography.iter().flat_map(|t| &t.runs)
                        .any(|r| r.style.font_family.as_ref().is_some_and(|x| x.eq_ignore_ascii_case(w)))
                })
                && f.component.as_ref().is_none_or(|w| {
                    n.component.as_ref().is_some_and(|c| {
                        [&c.component_id, &c.component_name, &c.component_set_id, &c.component_set_name]
                            .into_iter().flatten().any(|v| v.eq_ignore_ascii_case(w))
                    })
                })
                && f.overlaps.as_ref().is_none_or(|r| n.geometry.absolute_bounds.is_some_and(|b| b.intersection(r).is_some()))
                && f.absolute_positioned.is_none_or(|w| self.is_absolute_positioned(n) == w)
                && f.incomplete.is_none_or(|w| n.warnings.is_empty() != w)
        }).map(|n| self.row(n)).collect();
        Ok(Page::of(rows, offset, limit))
    }

    /// Visible nodes under `root` with the area they occupy in a render of it.
    /// Fully clipped and zero-area nodes are left out.
    pub fn regions(&self, root: &str) -> Result<Vec<Region>, GraphError> {
        let frame = self.get(root)?;
        let origin = frame.geometry.absolute_bounds.ok_or_else(|| GraphError::NoBounds(root.into()))?;
        let mut out = Vec::new();
        let mut stack = vec![(frame, origin)];
        while let Some((n, clip)) = stack.pop() {
            // The frame itself is what was exported, so its own visibility is moot.
            if n.id != frame.id && !n.visible {
                continue;
            }
            let mut inner = clip;
            if let Some(b) = n.geometry.absolute_bounds {
                let seen = b.intersection(&clip);
                if let Some(v) = seen {
                    out.push(Region {
                        node_id: n.id.clone(),
                        name: n.name.clone(),
                        node_type: n.node_type.clone(),
                        depth: n.depth - frame.depth,
                        bounds: b.translated(-origin.x, -origin.y),
                        visible_bounds: v.translated(-origin.x, -origin.y),
                    });
                }
                if n.geometry.clips_content {
                    match seen {
                        Some(v) => inner = v,
                        None => continue,
                    }
                }
            }
            stack.extend(self.children(n).rev().map(|c| (c, inner)));
        }
        Ok(out)
    }

    /// Deepest nodes covering a point given in `root`'s coordinates, topmost first.
    pub fn nodes_at(&self, root: &str, x: f64, y: f64) -> Result<Vec<Region>, GraphError> {
        let mut hit: Vec<Region> = self.regions(root)?.into_iter().filter(|r| {
            let b = &r.visible_bounds;
            x >= b.x && x < b.right() && y >= b.y && y < b.bottom()
        }).collect();
        hit.reverse();
        Ok(hit)
    }
}

fn uses_color(n: &Node, want: &str) -> bool {
    let norm = |s: &str| {
        let u = s.trim_start_matches('#').to_uppercase();
        if u.len() == 8 && u.ends_with("FF") { u[..6].to_string() } else { u }
    };
    let want = norm(want);
    let is = |h: &String| norm(h) == want;
    let s = &n.style;
    s.fills.iter().chain(&s.strokes).filter(|p| p.visible).any(|p| {
        p.hex.as_ref().is_some_and(is) || p.gradient.iter().flat_map(|g| &g.stops).any(|s| is(&s.hex))
    }) || s.effects.iter().filter(|e| e.visible).any(|e| e.hex.as_ref().is_some_and(is))
        || n.typography.iter().flat_map(|t| &t.runs).any(|r| r.style.hex.as_ref().is_some_and(is))
}
