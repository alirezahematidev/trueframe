use crate::{parse_paint, unsupported, warn};
use figma_core::raw::{self, TypeStyle};
use figma_core::schema::{TextLine, TextRun, TextStyle, Typography, Warning};

/// Applies the set fields of `s` on top of `base`.
fn merge(base: &TextStyle, s: &TypeStyle) -> TextStyle {
    let mut t = base.clone();
    macro_rules! take {
        ($($field:ident),*) => { $( if s.$field.is_some() { t.$field = s.$field.clone(); } )* };
    }
    take!(font_family, font_post_script_name, font_style, font_weight, font_size, line_height_px, line_height_percent_font_size, hyperlink);
    if let Some(v) = s.italic {
        t.italic = v;
    }
    if let Some(v) = s.letter_spacing {
        t.letter_spacing = v;
    }
    if let Some(v) = &s.line_height_unit {
        t.line_height_unit = Some(v.to_lowercase());
    }
    if let Some(v) = &s.text_case {
        t.text_case = (v != "ORIGINAL").then(|| v.to_lowercase());
    }
    if let Some(v) = &s.text_decoration {
        t.decoration = (v != "NONE").then(|| v.to_lowercase());
    }
    if let Some(v) = &s.opentype_flags {
        t.opentype.extend(v.clone());
    }
    if let Some(fills) = &s.fills {
        t.hex = top_color(fills);
    }
    t
}

fn top_color(fills: &[raw::Paint]) -> Option<String> {
    fills.iter().rev().find(|p| p.visible && p.color.is_some())
        .and_then(|p| p.color.as_ref().map(|c| figma_core::schema::hex(c, p.opacity)))
}

pub fn parse(n: &raw::Node, w: &mut Vec<Warning>) -> Typography {
    let s = n.style.clone().unwrap_or_default();
    if n.style.is_none() {
        warn(w, "missing_typography", Some("style"), "text node has no style".into());
    }
    unsupported(&s.extra, "style.", w);
    let mut base = merge(&TextStyle::default(), &s);
    // A text node's colour is on the node, not in its type style.
    base.hex = n.fills.as_deref().and_then(top_color);

    let characters = n.characters.clone().unwrap_or_default();
    let units: Vec<u16> = characters.encode_utf16().collect();
    let table = n.style_override_table.clone().unwrap_or_default();
    for (k, o) in &table {
        unsupported(&o.extra, &format!("styleOverrideTable.{k}."), w);
        for (i, p) in o.fills.iter().flatten().enumerate() {
            parse_paint(p, &format!("styleOverrideTable.{k}.fills[{i}]"), w);
        }
    }
    // Figma omits trailing zeros, so a short list means "base style from here on".
    let mut ids = n.character_style_overrides.clone().unwrap_or_default();
    if ids.len() > units.len() {
        warn(w, "style_range_mismatch", Some("characterStyleOverrides"),
            format!("{} style entries for {} UTF-16 units; extra entries ignored", ids.len(), units.len()));
    }
    ids.resize(units.len(), 0);

    let mut runs: Vec<TextRun> = Vec::new();
    let mut start = 0;
    while start < ids.len() {
        let id = ids[start];
        let end = ids[start..].iter().position(|i| *i != id).map_or(ids.len(), |p| start + p);
        let style = if id == 0 { base.clone() } else {
            match table.get(&id.to_string()) {
                Some(o) => merge(&base, o),
                None => {
                    warn(w, "missing_style_override", Some("styleOverrideTable"),
                        format!("characters {start}..{end} use override {id}, which is not in the table"));
                    base.clone()
                }
            }
        };
        let text = String::from_utf16_lossy(&units[start..end]);
        // Overrides can differ only in ways that do not change the style (e.g. a reset).
        match runs.last_mut() {
            Some(last) if last.style == style => {
                last.end = end;
                last.text.push_str(&text);
            }
            _ => runs.push(TextRun { start, end, text, style }),
        }
        start = end;
    }

    let indents = n.line_indentations.clone().unwrap_or_default();
    Typography {
        characters,
        base,
        runs,
        align_horizontal: s.text_align_horizontal.map(|v| v.to_lowercase()),
        align_vertical: s.text_align_vertical.map(|v| v.to_lowercase()),
        auto_resize: s.text_auto_resize.map_or("none".into(), |v| v.to_lowercase()),
        truncation: s.text_truncation.as_deref() == Some("ENDING"),
        max_lines: s.max_lines,
        paragraph_spacing: s.paragraph_spacing.unwrap_or(0.0),
        paragraph_indent: s.paragraph_indent.unwrap_or(0.0),
        list_spacing: s.list_spacing.unwrap_or(0.0),
        lines: n.line_types.iter().flatten().enumerate()
            .map(|(i, t)| TextLine { list: t.to_lowercase(), indent: indents.get(i).copied().unwrap_or(0) })
            .collect(),
    }
}
