import type { ElementInfo } from '@pixelforge/browser-runner';
import type { DesignNode, ImageReport, Rect, RegionScore } from '@pixelforge/shared-types';
import type { Picture } from './pictures.ts';
import { looseText, union, type MappedNode, type MappingResult } from './mapping.ts';

export type Category =
  | 'position' | 'width' | 'height' | 'padding' | 'gap' | 'font' | 'typography' | 'text-content' | 'color' | 'background' | 'border'
  | 'shadow' | 'radius' | 'opacity' | 'asset' | 'missing-element' | 'extra-element' | 'overflow' | 'unexplained';
export type Severity = 'high' | 'medium' | 'low';

export interface Finding {
  id: string;
  category: Category;
  severity: Severity;
  confidence: number;
  nodeId: string | null;
  nodeName: string | null;
  property: string;
  expected: unknown;
  actual: unknown;
  /** Size of the difference, in the property's own unit where it has one. */
  difference: string;
  /** Where to look in the screenshots, in image pixels. */
  region: Rect;
  selector: string | null;
  suggestion: string;
  /** Percent of the region's pixels that visibly differ, from the image comparison. */
  visiblePercent: number | null;
}

export interface Accuracy {
  /** Checks that passed, out of those that could be made. `null` when none could. */
  value: number | null;
  passed: number;
  checked: number;
  /** The design has nothing of this kind, so nothing can be wrong with it. */
  none?: true;
}

export interface Tolerances {
  /** CSS px. Browsers and Figma round text widths differently, so text gets more. */
  geometry: number;
  textGeometry: number;
  /** CIE-independent: per-channel, out of 255. */
  colorChannel: number;
}
export const DEFAULT_TOLERANCES: Tolerances = { geometry: 1, textGeometry: 2, colorChannel: 2 };

export type Rgba = [number, number, number, number];
export function parseColor(s: string): Rgba | null {
  const h = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
  if (h?.[1]) {
    const n = parseInt(h[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255, h[2] ? parseInt(h[2], 16) / 255 : 1];
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(s);
  if (m?.[1]) {
    const v = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (v.length >= 3 && v.every(Number.isFinite)) return [v[0]!, v[1]!, v[2]!, v[3] ?? 1];
  }
  // Wide-gamut syntax used by recent CSS; only sRGB converts without a colour library.
  const c = /^color\(srgb ([^)]+)\)$/.exec(s);
  if (c?.[1]) {
    const v = c[1].split(/[\s/]+/).filter(Boolean).map(Number);
    if (v.length >= 3 && v.every(Number.isFinite)) return [v[0]! * 255, v[1]! * 255, v[2]! * 255, v[3] ?? 1];
  }
  return s === 'transparent' ? [0, 0, 0, 0] : null;
}
export function sameColor(a: Rgba, b: Rgba, tol: number): boolean {
  if (a[3] < 0.004 && b[3] < 0.004) return true;
  return [0, 1, 2].every((i) => Math.abs(a[i]! - b[i]!) <= tol) && Math.abs(a[3] - b[3]) <= 0.01;
}
export const px = (s: string | undefined) => { const n = parseFloat(s ?? ''); return Number.isFinite(n) ? n : null; };
export const round = (n: number) => Math.round(n * 100) / 100;
const roundRect = (r: Rect): Rect => ({ x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height) });
export const families = (s: string) => s.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '').toLowerCase());
const mult = (r: Rect, k: number): Rect => ({ x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k });
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

export interface ClassifyInput {
  nodes: MappedNode[];
  mapping: MappingResult;
  elements: ElementInfo[];
  image: ImageReport;
  /** Image pixels per design px. */
  scale: number;
  frame: { width: number; height: number };
  documentSize: { width: number; height: number };
  capturesViewport: boolean;
  /** Pictures that need not be the design's own. Without this, every picture must be. */
  pictures?: Picture[];
  /** Nodes drawn inside a plain box that stands for a picture. The page shows the picture instead. */
  stands?: ReadonlySet<string>;
  tolerances?: Partial<Tolerances>;
}

export interface Classification { findings: Finding[]; geometry: Accuracy; typography: Accuracy; styling: Accuracy; assets: Accuracy; notes: string[] }

/**
 * Explains differences by comparing each node with its element. Values come from Figma
 * and from the browser's computed styles; the screenshots say how visible each one is.
 */
export function classify(input: ClassifyInput): Classification {
  const { nodes, mapping, elements, image, scale } = input;
  const tol = { ...DEFAULT_TOLERANCES, ...input.tolerances };
  const scores = new Map<string, RegionScore>(image.regions.map((r) => [r.id, r]));
  const byId = new Map(nodes.map((n) => [n.node.id, n]));
  const findings: Finding[] = [];
  const notes: string[] = [];
  const tally = { geometry: [0, 0], typography: [0, 0], styling: [0, 0], assets: [0, 0] } as Record<'geometry' | 'typography' | 'styling' | 'assets', [number, number]>;
  const check = (group: keyof typeof tally, ok: boolean) => { tally[group][1]++; if (ok) tally[group][0]++; return ok; };
  const frameArea = input.frame.width * input.frame.height;

  const add = (f: Omit<Finding, 'id' | 'severity' | 'visiblePercent' | 'region'> & { region: Rect; severity?: Severity }) => {
    const score = f.nodeId ? scores.get(f.nodeId) : undefined;
    const visible = score ? round(score.overThresholdPercent) : null;
    let severity = f.severity;
    if (!severity) {
      const share = (f.region.width * f.region.height * ((visible ?? 100) / 100)) / frameArea;
      severity = share > 0.01 ? 'high' : share > 0.0005 ? 'medium' : 'low';
    }
    // The values differ but the pixels do not: worth knowing, not worth fixing first.
    if (visible === 0) severity = 'low';
    findings.push({ ...f, id: '', severity, region: roundRect(mult(f.region, scale)), visiblePercent: visible });
  };

  const elementBox = (id: string): Rect | null => {
    const m = mapping.mappings.get(id);
    return m ? union(m.elements.map((i) => elements[i]!.rect)) : null;
  };
  // A box that moved takes its contents along. Only the outermost move is a finding.
  const offsetOf = new Map<string, { dx: number; dy: number }>();
  const inherited = (id: string | null): { dx: number; dy: number } => {
    for (let n = id ? byId.get(id) : undefined; n; n = n.node.parentId ? byId.get(n.node.parentId) : undefined) {
      const o = offsetOf.get(n.node.id);
      if (o) return o;
    }
    return { dx: 0, dy: 0 };
  };
  let carried = 0;
  const ownDrawing = new Set<string>();
  /** Whether what is around a node is drawn by a custom element. */
  const insideOwn = (id: string | null): boolean => {
    for (let n = id ? byId.get(id) : undefined; n; n = n.node.parentId ? byId.get(n.node.parentId) : undefined) {
      const at = mapping.mappings.get(n.node.id);
      if (at) return at.elements.some((i) => elements[i]!.tag.includes('-'));
    }
    return false;
  };

  for (const { node, region } of nodes) {
    const m = mapping.mappings.get(node.id);
    if (!m) continue;
    const first = elements[m.elements[0]!]!;
    const base = { nodeId: node.id, nodeName: node.name, selector: first.selector, confidence: m.confidence };
    const want = region.bounds;
    const text = node.typography;
    const s = first.styles;
    const single = m.elements.length === 1;
    const partial = node.warnings.some((w) => w.code === 'partial_source');
    const rotated = Math.abs(node.geometry.absoluteRotation ?? 0) > 0.01;

    // ---- geometry ----
    // Text that hugs its content is compared by its ink box: the element may be wider.
    const hugging = text && text.autoResize === 'width_and_height' && single && first.textRect;
    // An element found by its text only is known to hold that text. Its box may be a whole list
    // item, so the drawn lines are compared with where the design draws them.
    const inkOnly = !hugging && text && m.method === 'text' && single && first.textRect;
    const got = hugging ? first.textRect! : inkOnly ? textBlock(first.textRect!, first.lines, want, text) : elementBox(node.id)!;
    const t = text ? tol.textGeometry : tol.geometry;
    const up = inherited(node.parentId);
    // Range boxes use the font's own height, not the line height, so compare centres.
    const dx = got.x - want.x;
    const dy = hugging ? got.y + got.height / 2 - (want.y + want.height / 2) : got.y - want.y;
    offsetOf.set(node.id, { dx, dy });
    const moved = [dx - up.dx, dy - up.dy] as const;
    const placed = Math.abs(dx) <= t && Math.abs(dy) <= t;
    if (!check('geometry', placed)) {
      if (Math.abs(moved[0]) > t || Math.abs(moved[1]) > t) {
        const dir = [Math.abs(moved[0]) > t ? `${round(Math.abs(moved[0]))}px ${moved[0] > 0 ? 'left' : 'right'}` : '', Math.abs(moved[1]) > t ? `${round(Math.abs(moved[1]))}px ${moved[1] > 0 ? 'up' : 'down'}` : ''].filter(Boolean);
        add({ ...base, category: 'position', property: 'position', expected: { x: round(want.x), y: round(want.y) }, actual: { x: round(want.x + dx), y: round(want.y + dy) },
          difference: `${round(moved[0])}px, ${round(moved[1])}px`, region: union([want, got]), suggestion: `Move it ${dir.join(' and ')}` });
      } else carried++;
    }
    for (const [cat, w, g] of [['width', want.width, got.width], ['height', want.height, got.height]] as const) {
      if (inkOnly || (hugging && cat === 'height')) continue;
      if (check('geometry', Math.abs(w - g) <= t)) continue;
      add({ ...base, category: cat, property: cat, expected: round(w), actual: round(g), difference: `${round(g - w)}px`, region: union([want, got]),
        suggestion: text ? `Check the text's font, size and wrapping first; its ${cat} follows from them` : `Set the ${cat} to ${round(w)}px` });
    }
    if (rotated) { notes.push(`${node.id} is rotated; only its bounding box was compared.`); }
    // A provider that did not report styles gives nothing to compare below.
    if (partial) continue;

    // ---- text ----
    if (text) {
      if (single) {
        const clean = (v: string) => v.replace(/[\n\u2028\u2029]+/g, ' ').replace(/ +/g, ' ').trim();
        const written = first.fullText ?? first.text;
        if (!check('typography', [first.text, written].includes(clean(text.characters)))) {
          const invisible = looseText(text.characters) === looseText(written);
          add({ ...base, category: 'text-content', property: 'text', expected: text.characters, actual: written,
            difference: invisible ? 'only case, spacing or invisible characters' : 'different text', region: want, ...(invisible ? { severity: 'low' as const } : {}),
            suggestion: 'Use the text from the design, unless this content is dynamic' });
        }
      }
      const st = text.base;
      if (text.runs.length > 1) notes.push(`${node.id} mixes ${text.runs.length} text styles; only its base style was compared.`);
      const typo = (property: string, category: Category, ok: boolean, expected: unknown, actual: unknown, difference: string, value = String(expected)) => {
        if (!check('typography', ok)) add({ ...base, category, property, expected, actual, difference, region: want, suggestion: `Set ${property}: ${value}` });
      };
      if (st.fontFamily) {
        const asked = families(s['font-family'] ?? '')[0] === st.fontFamily.toLowerCase();
        const drawn = first.renderedFonts;
        // Variable fonts report names such as "Inter Variable".
        const real = drawn.length === 0 || drawn.some((f) => f.toLowerCase().startsWith(st.fontFamily!.toLowerCase()));
        if (asked && !real) {
          check('typography', false);
          add({ ...base, category: 'font', property: 'font-family', expected: st.fontFamily, actual: `${drawn[0]} (fallback)`, difference: 'font not available', region: want,
            suggestion: `"${st.fontFamily}" is requested but not loaded; add its font files` });
        } else typo('font-family', 'font', asked || (drawn.length > 0 && real), st.fontFamily, drawn[0] ?? s['font-family'], 'different font', `"${st.fontFamily}"`);
      }
      const num = (property: string, category: Category, expected: number | null, tolerance: number) => {
        const actual = s[property] === 'normal' && property === 'letter-spacing' ? 0 : px(s[property]);
        if (expected === null || actual === null) return;
        const unit = property === 'font-weight' ? '' : 'px';
        typo(property, category, Math.abs(expected - actual) <= tolerance, round(expected), round(actual), `${round(actual - expected)}${unit}`, `${round(expected)}${unit}`);
      };
      num('font-size', 'typography', st.fontSize, 0.1);
      num('font-weight', 'typography', st.fontWeight, 0.5);
      num('letter-spacing', 'typography', st.letterSpacing, 0.05);
      // An Auto line height comes from the font; the position check covers it.
      if (st.lineHeightUnit !== 'intrinsic_%') num('line-height', 'typography', st.lineHeightPx, 0.5);
      const c = st.hex && parseColor(st.hex);
      const a = parseColor(s['color'] ?? '');
      if (c && a && node.style.fills.filter((f) => f.visible).length === 1 && !check('styling', sameColor(c, a, tol.colorChannel))) {
        add({ ...base, category: 'color', property: 'color', expected: st.hex, actual: s['color'], difference: colorGap(c, a), region: want, suggestion: `Set color: ${st.hex}` });
      }
    }
    if (!single) continue;
    // Its own layers stand for the ones in Figma, and which of them carries the padding or the paint is its business.
    if (first.tag.includes('-')) { ownDrawing.add(first.tag); continue; }
    if (m.method !== 'attribute' && insideOwn(node.parentId)) continue;

    // ---- box styles ----
    const fills = node.style.fills.filter((f) => f.visible);
    const isPicture = node.assets.length > 0 || ['img', 'svg', 'canvas', 'video'].includes(first.tag);
    if (!text && !isPicture) {
      const bg = parseColor(s['background-color'] ?? '');
      const only = fills[0];
      // Behind a mask, the background is the colour of a shape.
      if (bg && s['background-image'] === 'none' && ['none', undefined].includes(s['mask-image']) && fills.length <= 1 && (!only || only.kind === 'solid')) {
        const c = only?.hex ? parseColor(only.hex) : ([0, 0, 0, 0] as Rgba);
        if (c && !check('styling', sameColor(c, bg, tol.colorChannel))) {
          add({ ...base, category: 'background', property: 'background-color', expected: only?.hex ?? 'none', actual: s['background-color'], difference: colorGap(c, bg), region: want,
            suggestion: only ? `Set background-color: ${only.hex}` : 'Remove the background' });
        }
      }
    }
    if (!text) {
      const corners = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'];
      const limit = Math.min(want.width, want.height) / 2;
      const wantR = (node.style.cornerRadii ?? [0, 0, 0, 0]).map((r) => Math.min(r, limit));
      const gotR = corners.map((c) => { const v = s[c] ?? '0'; return Math.min(v.endsWith('%') ? (parseFloat(v) / 100) * Math.min(got.width, got.height) : px(v) ?? 0, limit); });
      // A square corner on something that paints nothing is invisible either way.
      const matters = fills.length > 0 || node.style.strokes.some((p) => p.visible) || node.geometry.clipsContent;
      if (matters && node.nodeType !== 'ELLIPSE' && !check('styling', wantR.every((r, i) => Math.abs(r - gotR[i]!) <= 0.5))) {
        const css = wantR.every((r) => r === wantR[0]) ? `${wantR[0]}px` : wantR.map((r) => `${r}px`).join(' ');
        add({ ...base, category: 'radius', property: 'border-radius', expected: wantR, actual: gotR, difference: `up to ${round(Math.max(...wantR.map((r, i) => Math.abs(r - gotR[i]!))))}px`,
          region: want, suggestion: `Set border-radius: ${css}` });
      }
      const stroke = node.style.strokes.filter((p) => p.visible).at(-1);
      const wantB = stroke ? node.style.strokeWeights ?? [0, 0, 0, 0] : [0, 0, 0, 0];
      const gotB = ['top', 'right', 'bottom', 'left'].map((side) => px(s[`border-${side}-width`]) ?? 0);
      // Strokes are often built with a shadow or outline, which cannot be told apart here.
      const viaShadow = wantB.some(Boolean) && !gotB.some(Boolean) && (s['box-shadow'] !== 'none' || (s['outline-style'] !== 'none' && px(s['outline-width']) !== 0));
      if (viaShadow) notes.push(`${node.id} has a stroke, and its element a box-shadow or outline instead of a border; judged by pixels only.`);
      else if (!isPicture && !check('styling', wantB.every((b, i) => sameBorder(b, gotB[i]!)))) {
        add({ ...base, category: 'border', property: 'border-width', expected: wantB, actual: gotB, difference: `up to ${round(Math.max(...wantB.map((b, i) => Math.abs(b - gotB[i]!))))}px`,
          region: want, suggestion: wantB.some(Boolean) ? `Set border-width: ${wantB.map((b) => `${b}px`).join(' ')} (${stroke?.hex ?? stroke?.kind})` : 'Remove the border' });
      } else if (!isPicture && stroke?.hex && wantB[0] && gotB[0]) {
        const [c, a] = [parseColor(stroke.hex), parseColor(s['border-top-color'] ?? '')];
        if (c && a && !check('styling', sameColor(c, a, tol.colorChannel))) {
          add({ ...base, category: 'border', property: 'border-color', expected: stroke.hex, actual: s['border-top-color'], difference: colorGap(c, a), region: want, suggestion: `Set border-color: ${stroke.hex}` });
        }
      }
      const shadows = node.style.effects.filter((e) => e.visible && e.kind.endsWith('_shadow')).length;
      const cssShadows = visibleShadows(s['box-shadow'] ?? 'none');
      const filterShadow = (s['filter'] ?? '').includes('drop-shadow');
      if (!viaShadow && !filterShadow && !check('styling', shadows === cssShadows)) {
        add({ ...base, category: 'shadow', property: 'box-shadow', expected: `${shadows} shadow(s)`, actual: s['box-shadow'], difference: `${cssShadows - shadows} shadow(s)`, region: want,
          suggestion: shadows ? 'Add the shadow from design_get_node_styles' : 'Remove the shadow' });
      }
      if (node.layout.mode === 'horizontal' || node.layout.mode === 'vertical') {
        const gotP = ['top', 'right', 'bottom', 'left'].map((side) => px(s[`padding-${side}`]) ?? 0);
        // Borders take space in CSS but usually not in Figma.
        const wantP = node.layout.padding;
        const same = wantP.every((p, i) => Math.abs(p - gotP[i]!) <= 0.5 || Math.abs(p - gotP[i]! - gotB[i]!) <= 0.5);
        // Padding is one way to place children. If they are in place, another was used.
        const childrenPlaced = node.childIds.every((c) => {
          const box = elementBox(c);
          const r = byId.get(c)?.region.bounds;
          return !r || (box !== null && Math.abs(box.x - r.x - dx) <= tol.textGeometry && Math.abs(box.y - r.y - dy) <= tol.textGeometry);
        });
        if (!same && !childrenPlaced && !check('styling', false)) {
          add({ ...base, category: 'padding', property: 'padding', expected: wantP, actual: gotP, difference: wantP.map((p, i) => `${round(gotP[i]! - p)}px`).join(' '), region: want,
            suggestion: `Set padding: ${wantP.map((p) => `${p}px`).join(' ')}` });
        }
        const gap = px(s[node.layout.mode === 'horizontal' ? 'column-gap' : 'row-gap']) ?? 0;
        if (node.childIds.length > 1 && node.layout.mainAxisAlign !== 'space_between' && Math.abs(gap - node.layout.itemSpacing) > 0.5 && !childrenPlaced && (s['display'] ?? '').includes('flex')) {
          check('styling', false);
          add({ ...base, category: 'gap', property: 'gap', expected: node.layout.itemSpacing, actual: gap, difference: `${round(gap - node.layout.itemSpacing)}px`, region: want, suggestion: `Set gap: ${node.layout.itemSpacing}px` });
        }
      }
    }
    const opacity = px(s['opacity']) ?? 1;
    if (!check('styling', Math.abs(opacity - node.style.opacity) <= 0.01)) {
      add({ ...base, category: 'opacity', property: 'opacity', expected: round(node.style.opacity), actual: opacity, difference: `${round(opacity - node.style.opacity)}`, region: want, suggestion: `Set opacity: ${round(node.style.opacity)}` });
    }
  }
  if (ownDrawing.size) notes.push(`${[...ownDrawing].sort().slice(0, 8).join(', ')}${ownDrawing.size > 8 ? ', …' : ''} ${ownDrawing.size === 1 ? 'draws itself' : 'draw themselves'}: place, size and text were checked, and what is inside was judged by its pixels.`);
  if (carried) notes.push(`${carried} more nodes are out of place only because their container is.`);

  // ---- pictures that may differ from the design's: judged by whether they are there and in proportion ----
  const pictures = new Map(input.pictures?.map((p) => [p.nodeId, p]));
  for (const p of pictures.values()) {
    const { region, node } = byId.get(p.nodeId)!;
    if (p.status === 'missing' || p.status === 'same') continue;
    const base = { nodeId: p.nodeId, nodeName: p.name, selector: p.selector, category: 'asset' as const, region: region.visibleBounds };
    if (!check('assets', p.status !== 'broken' && !p.stretched)) {
      if (p.status === 'broken') add({ ...base, confidence: 0.95, property: 'image', expected: node.assets[0]?.reference ?? 'a picture', actual: 'did not load', difference: 'no picture', suggestion: "Check the address of the picture and the page's failed requests" });
      else add({ ...base, confidence: 0.9, property: 'object-fit', expected: 'its own proportions', actual: 'fill', difference: 'stretched', suggestion: 'Set object-fit: cover, or give the picture the proportions of its box' });
    }
  }

  // ---- assets: judged by pixels, once the box itself is in place ----
  for (const { node, region } of nodes) {
    const isIcon = node.inferences.some((i) => i.property === 'role' && i.value === 'icon');
    const score = scores.get(node.id);
    if ((!node.assets.length && !isIcon) || !score || input.stands?.has(node.id) || !['same', 'missing', undefined].includes(pictures.get(node.id)?.status)) continue;
    const box = elementBox(node.id);
    if (box && (Math.abs(box.x - region.bounds.x) > 1 || Math.abs(box.y - region.bounds.y) > 1)) continue;
    // Anti-aliasing alone can touch a tenth of a small icon.
    if (check('assets', score.overThresholdPercent <= 10 || score.ssim >= 0.95)) continue;
    const m = mapping.mappings.get(node.id);
    add({ nodeId: node.id, nodeName: node.name, selector: m ? elements[m.elements[0]!]!.selector : null, confidence: m?.confidence ?? 0.6, category: 'asset', property: isIcon ? 'icon' : 'image',
      expected: node.assets[0]?.reference ?? node.id, actual: `SSIM ${round(score.ssim)}`, difference: `${round(score.overThresholdPercent)}% of its pixels`, region: region.visibleBounds,
      suggestion: pictures.get(node.id)?.status === 'missing' ? 'The page shows no picture here; add one' : 'Check that the right file is used, with the right crop and colour' });
  }

  // ---- missing and extra ----
  for (const { node, region } of nodes) {
    if (!node.typography?.characters.trim() || mapping.mappings.has(node.id)) continue;
    check('typography', false);
    add({ nodeId: node.id, nodeName: node.name, selector: null, confidence: 0.85, category: 'missing-element', property: 'text', expected: node.typography.characters, actual: null, difference: 'not on the page',
      region: region.visibleBounds, suggestion: 'Add this text, or tag its element with data-pixelforge-node if the content is dynamic' });
  }
  const graphHasText = nodes.some((n) => n.node.typography);
  const mapped = new Set([...mapping.mappings.values()].flatMap((m) => m.elements));
  if (graphHasText) {
    const frame = { x: 0, y: 0, ...input.frame };
    // Text inside a mapped text element (a styled span, say) belongs to that node.
    const insideMappedText = (e: ElementInfo) => {
      for (let p = e.parent; p !== null; p = elements[p]!.parent) {
        if (mapped.has(p) && [...mapping.mappings.values()].some((m) => m.elements.includes(p!) && byId.get(m.nodeId)?.node.typography)) return true;
      }
      return false;
    };
    for (const e of elements) {
      if (!e.text || mapped.has(e.index) || overlap(e.rect, frame) === 0 || insideMappedText(e)) continue;
      add({ nodeId: null, nodeName: null, selector: e.selector, confidence: 0.6, category: 'extra-element', property: 'text', expected: null, actual: e.text.slice(0, 200), difference: 'not in the design',
        region: e.textRect ?? e.rect, severity: 'medium', suggestion: 'Remove it, or tag it if it stands for a node with other content' });
    }
  }
  if (input.capturesViewport) {
    const { width, height } = input.documentSize;
    for (const [axis, doc, frame] of [['width', width, Math.ceil(input.frame.width)], ['height', height, Math.ceil(input.frame.height)]] as const) {
      if (doc > frame + 1) {
        add({ nodeId: null, nodeName: null, selector: 'html', confidence: 0.9, category: 'overflow', property: axis, expected: frame, actual: doc, difference: `${doc - frame}px`, region: { x: 0, y: 0, ...input.frame },
          severity: axis === 'width' ? 'high' : 'medium', suggestion: axis === 'width' ? 'The page scrolls sideways; find the element wider than the viewport' : 'The page is taller than the frame; the part below was not compared' });
      }
    }
  }

  // ---- whatever the checks above did not explain ----
  const explained = findings.filter((f) => f.visiblePercent !== 0 && f.category !== 'overflow').map((f) => f.region);
  const byDepth = [...nodes].sort((a, b) => b.region.depth - a.region.depth);
  for (const r of image.mismatchRegions) {
    const area = r.rect.width * r.rect.height;
    if (explained.some((e) => overlap(e, r.rect) >= area * 0.6)) continue;
    const at = byDepth.find((n) => overlap(mult(n.region.visibleBounds, scale), r.rect) >= area * 0.8) ?? null;
    const m = at && mapping.mappings.get(at.node.id);
    const share = r.pixels / (image.exact.totalPixels || 1);
    findings.push({ id: '', category: 'unexplained', severity: share > 0.01 ? 'high' : share > 0.0005 ? 'medium' : 'low', confidence: 0.5,
      nodeId: at?.node.id ?? null, nodeName: at?.node.name ?? null, property: 'pixels', expected: null, actual: null, difference: `${r.pixels} pixels, mean Delta E ${round(r.meanDeltaE)}`,
      region: r.rect, selector: m ? elements[m.elements[0]!]!.selector : null, suggestion: 'Compare both screenshots here; no measured property accounts for it', visiblePercent: round((100 * r.pixels) / area) });
  }

  const rank = { high: 0, medium: 1, low: 2 };
  const weight = (f: Finding) => f.region.width * f.region.height * ((f.visiblePercent ?? 50) / 100) * f.confidence;
  findings.sort((a, b) => rank[a.severity] - rank[b.severity] || weight(b) - weight(a));
  findings.forEach((f, i) => { f.id = `F${i + 1}`; });
  const acc = ([passed, checked]: [number, number]): Accuracy => ({ value: checked ? passed / checked : null, passed, checked });
  return { findings, geometry: acc(tally.geometry), typography: { ...acc(tally.typography), ...(nodes.some((n) => n.node.nodeType === 'TEXT') ? {} : { none: true as const }) }, styling: acc(tally.styling), assets: acc(tally.assets), notes: [...new Set(notes)] };
}

/** The design's text box, moved to where the page draws the text. */
function textBlock(ink: Rect, lines: number, want: Rect, t: NonNullable<DesignNode['typography']>): Rect {
  const at = (align: string | null | undefined, start: number, size: number, whole: number) => (align === 'center' ? start + (size - whole) / 2 : align === 'right' || align === 'bottom' ? start + size - whole : start);
  const height = t.base.lineHeightPx ? lines * t.base.lineHeightPx : ink.height;
  // Ink boxes use the font's own height, so the middle of the lines is what both sides share.
  const top = ink.y + ink.height / 2 - height / 2;
  return { ...want, x: at(t.alignHorizontal, ink.x, ink.width, want.width), y: at(t['alignVertical'] as string | null, top, height, want.height) };
}

/** Utility classes leave empty shadows such as `0 0 #0000` behind. */
/** The browser draws borders in whole pixels, rounded down. Of a pretended phone these are CSS px, where a real one has two or three to each: 1.5px is read as 1px here. */
export const sameBorder = (want: number, got: number): boolean => Math.abs(want - got) <= 0.25 || (want > 1 && got === Math.floor(want));

export function visibleShadows(css: string): number {
  if (css === 'none') return 0;
  return css.split(/,(?![^(]*\))/).filter((x) => {
    const lengths = x.replace(/[a-z-]*\([^)]*\)/gi, '').match(/-?[\d.]+px/g) ?? [];
    const color = parseColor(/[a-z-]+\([^)]*\)/i.exec(x)?.[0] ?? '');
    return (!color || color[3] > 0) && lengths.some((l) => parseFloat(l) !== 0);
  }).length;
}

export function colorGap(a: Rgba, b: Rgba): string {
  const d = [0, 1, 2].map((i) => Math.round(b[i]! - a[i]!));
  const alpha = round(b[3] - a[3]);
  return `rgb ${d.map((v) => (v > 0 ? `+${v}` : v)).join(', ')}${alpha ? `, alpha ${alpha > 0 ? '+' : ''}${alpha}` : ''}`;
}
