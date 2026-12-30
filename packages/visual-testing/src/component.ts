import type { ElementInfo } from '@pixelforge/browser-runner';
import type { Rect } from '@pixelforge/shared-types';
import { colorGap, families, parseColor, px, round, sameBorder, sameColor, visibleShadows } from './classify.ts';
import { apart, hex, lookOfElement, lookOfNode, type Look } from './lookalike.ts';
import { looseText, type MappedNode } from './mapping.ts';

/** What can be seen of a component: its texts, icons, pictures, and the boxes behind them. */
type Kind = 'text' | 'icon' | 'picture' | 'box';
interface Mark {
  /** Node ID or index of the element. */
  id: string; kind: Kind; box: Rect;
  /** Of a text, from its first line to its last by the size of its letters. Line heights only move it. */
  tight: Rect; name: string; text: string | null; size: number; weight: number; color: string | null; opacity: number;
  /** Text as wide as its letters, and not as its column. */
  hugs: boolean; /** Where its lines begin. */ side: 'left' | 'right' | 'center'; lines: number; struck: boolean;
}
export interface PartPair {
  nodeId: string; name: string; kind: Kind; selector: string;
  /** `given`: named by whoever asked. `text`: shows the same words. `place`: stands where the design has it and looks closest, which can be wrong. */
  by: 'given' | 'text' | 'place'; confidence: number;
  /** What each of them says, for texts. */
  design?: string; page?: string;
}
export interface PartDifference {
  /** `null` for the component itself. */
  nodeId: string | null; name: string; selector: string; property: string; design: unknown; page: unknown; difference: string;
  confidence: number;
}
export interface LoosePart { id: string; name: string; kind: Kind; text?: string; box: Rect }
export interface ComponentCheck {
  size: { design: [number, number]; page: [number, number] };
  checked: number; passed: number;
  differences: PartDifference[];
  onlyInDesign: LoosePart[]; onlyOnPage: LoosePart[];
  /** Things that repeat, such as dots of colours, of which the page shows another number. */
  counts: { name: string; design: number; page: number }[];
  pairs: PartPair[];
}

const ICON = 32;
/** Written as in the design, so that both can be read side by side. What shows through keeps its own way to say so. */
const asHex = (s: string | null | undefined) => (parseColor(s ?? '')?.[3] === 1 ? hex(s) : s);
const union = (a: Rect, b: Rect): Rect => { const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)]; return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }; };
const cut = (a: Rect, b: Rect): Rect => { const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)]; return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) }; };
const area = (r: Rect) => r.width * r.height;
const same = (a: Rect, b: Rect, by = 1.5) => Math.abs(a.x - b.x) <= by && Math.abs(a.y - b.y) <= by && Math.abs(a.width - b.width) <= by && Math.abs(a.height - b.height) <= by;
const holds = (a: Rect, b: Rect) => b.x >= a.x - 1 && b.y >= a.y - 1 && b.x + b.width <= a.x + a.width + 1 && b.y + b.height <= a.y + a.height + 1;
/** `lines` of a text in the middle of a box, each as high as its letters. */
const tightOf = (box: Rect, lines: number, line: number, size: number): Rect => { const height = (lines - 1) * line + size; return { ...box, y: box.y + (box.height - height) / 2, height }; };
/** A straight line, which has no height of its own in Figma. */
const isLine = (n: MappedNode) => n.node.nodeType === 'LINE' && Math.min(n.region.bounds.width, n.region.bounds.height) <= 4;
const neat = (r: Rect): Rect => ({ x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height) });
const clear = (c: string | undefined) => (parseColor(c ?? '')?.[3] ?? 0) < 0.02;
const STRUCK = /line-?through|strikethrough/i;
const isNumber = (s: string | null) => !!s && /\p{N}/u.test(s) && !/\p{L}{3}/u.test(s);

function designMarks(nodes: MappedNode[], root: MappedNode): Mark[] {
  const whole = root.region.bounds;
  const out: Mark[] = [];
  for (const n of nodes) {
    const { node, region } = n;
    if (n === root || !area(region.visibleBounds)) continue;
    const seen = region.visibleBounds;
    const base = { id: node.id, name: node.name, text: null, size: 0, weight: 0, color: null, opacity: node.style.effectiveOpacity / (root.node.style.effectiveOpacity || 1), hugs: false, side: 'left' as const, lines: 0, struck: false };
    const t = node.typography;
    if (t) {
      if (!t.characters.trim()) continue;
      const line = t.base.lineHeightPx ?? (t.base.fontSize ?? 0) * 1.2;
      const align = (t.alignHorizontal ?? 'left').toLowerCase();
      const lines = line ? Math.max(1, Math.round(region.bounds.height / line)) : 1;
      out.push({ ...base, kind: 'text', box: region.bounds, tight: tightOf(region.bounds, lines, line, t.base.fontSize ?? 0), text: t.characters.replace(/\s+/g, ' ').trim(), size: t.base.fontSize ?? 0, weight: t.base.fontWeight ?? 400, color: t.base.hex ?? null, hugs: t.autoResize === 'width_and_height', side: align === 'right' || align === 'center' ? align : 'left', struck: STRUCK.test(t.base.decoration ?? ''), lines });
      continue;
    }
    if (isLine(n)) { out.push({ ...base, kind: 'box', box: seen, tight: seen, color: node.style.strokes.findLast((s) => s.visible)?.hex ?? null }); continue; }
    const fills = node.style.fills.filter((f) => f.visible);
    const small = region.bounds.width <= ICON && region.bounds.height <= ICON;
    const icon = node.inferences.some((i) => i.property === 'role' && i.value === 'icon') || node.assets.some((a) => a.kind === 'vector') || /^(VECTOR|BOOLEAN_OPERATION|STAR|POLYGON|LINE)$/.test(node.nodeType);
    if (fills.some((f) => f.kind === 'image')) out.push({ ...base, kind: small ? 'icon' : 'picture', box: seen, tight: seen });
    // A larger drawing is a picture on a page too.
    else if (icon) { if (!out.some((m) => m.kind !== 'text' && m.kind !== 'box' && same(m.box, region.bounds))) out.push({ ...base, kind: small ? 'icon' : 'picture', box: region.bounds, tight: region.bounds }); }
    else if ((fills.some((f) => f.opacity > 0.02) || node.style.strokes.some((s) => s.visible) || node.style.effects.some((e) => e.visible)) && !same(seen, whole)) out.push({ ...base, kind: 'box', box: seen, tight: seen, color: fills.at(-1)?.hex ?? null });
  }
  // Many draw the line through an old price themselves. In code it belongs to the text.
  return out.filter((m) => {
    const { x, y, width, height } = m.box;
    const over = m.kind !== 'text' && height <= 3 && width >= 8 && out.find((t) => t.kind === 'text' && t.lines === 1 && Math.abs(y + height / 2 - t.box.y - t.box.height / 2) <= t.box.height * 0.25 && Math.min(x + width, t.box.x + t.box.width) - Math.max(x, t.box.x) >= 0.7 * Math.min(width, t.box.width));
    if (over) over.struck = true;
    return !over;
  });
}

/** Only what somebody would see: not what is cut off, see-through, or there for a screen reader. */
function pageMarks(elements: ElementInfo[], top: number, inside: ElementInfo[]): Mark[] {
  const root = elements[top]!;
  const whole = root.rect;
  const out: Mark[] = [];
  const known = new Map<number, { cut: Rect | null; opacity: number }>();
  const around = (i: number): { cut: Rect | null; opacity: number } => {
    let k = known.get(i);
    if (k) return k;
    const e = elements[i]!;
    const up = i === top || e.parent === null ? { cut: null, opacity: 1 } : around(e.parent);
    const hides = [e.styles['overflow-x'], e.styles['overflow-y']].some((v) => v && v !== 'visible');
    // What is placed on its own is not cut by everything around it, but in a component that is rare.
    k = { cut: hides ? (up.cut ? cut(up.cut, e.rect) : e.rect) : up.cut, opacity: up.opacity * (px(e.styles['opacity']) ?? 1) };
    known.set(i, k);
    return k;
  };
  const isIn = (e: ElementInfo, up: ElementInfo) => { for (let p = e.parent; p !== null && p >= up.index; p = elements[p]!.parent) if (p === up.index) return true; return false; };
  const type = (e: ElementInfo) => ['font-size', 'font-weight', 'color', 'font-family'].map((k) => e.styles[k]).join('|');
  /** Pieces of one sentence that look like the rest of it. */
  const pieces = new Map<number, ElementInfo[]>();
  const piece = new Set<number>();
  for (const e of inside) {
    if (!e.text || !e.textRect || e.index === top) continue;
    for (let p = e.parent; p !== null && p !== top; p = elements[p]!.parent) {
      const up = elements[p]!;
      if (!up.fullText || type(up) !== type(e)) break;
      if (up.text && up.textRect) { pieces.set(p, [...(pieces.get(p) ?? []), e]); piece.add(e.index); break; }
    }
  }
  for (const e of inside) {
    const s = e.styles;
    const up = around(e.index);
    if (up.opacity < 0.05) continue;
    const seen = (r: Rect) => (up.cut ? cut(r, up.cut) : r);
    const base = { id: String(e.index), name: e.selector, text: null, size: 0, weight: 0, color: null, opacity: up.opacity, hugs: false, side: 'left' as const, lines: 0, struck: false };
    if (e.text && e.textRect && !piece.has(e.index)) {
      const more = pieces.get(e.index) ?? [];
      const whole = more.reduce((r, x) => union(r, x.textRect!), e.textRect);
      const own = Math.max(1, e.lines, ...more.map((x) => x.lines));
      const ink = seen(whole);
      const line = px(s['line-height']) ?? whole.height / own;
      if (ink.width > 2 && ink.height > 2) {
        const letters = whole.height - (own - 1) * line;
        const lines = same(ink, whole) ? own : Math.max(1, Math.round(ink.height / line));
        const size = px(s['font-size']) ?? 0;
        const box = { ...ink, y: whole.y + (letters - line) / 2, height: lines * line };
        const pad = (d: string) => (px(s[`padding-${d}`]) ?? 0) + (px(s[`border-${d}-width`]) ?? 0);
        const column = { x: e.rect.x + pad('left'), width: e.rect.width - pad('left') - pad('right') };
        const align = s['text-align'] ?? 'start';
        const rtl = s['direction'] === 'rtl';
        out.push({ ...base, kind: 'text', text: !more.length ? e.text : inside.some((x) => x.text && !more.includes(x) && isIn(x, e)) ? [...more.map((x) => x.text), e.text].join(' ') : e.fullText!, size, weight: px(s['font-weight']) ?? 400, color: s['color'] ?? null, lines, struck: STRUCK.test(s['text-decoration-line'] ?? ''),
          // Lines are as high as the font is, which says nothing. What the layout goes by is the line height.
          box, tight: tightOf(box, lines, line, size), hugs: Math.abs(column.width - ink.width) < 1.5, side: align === 'center' ? 'center' : align === 'right' || (align === 'start' && rtl) || (align === 'end' && !rtl) ? 'right' : 'left' });
      }
    }
    const box = seen(e.rect);
    if (e.index === top || box.width < 1 || box.height < 1) continue;
    const small = e.rect.width <= ICON && e.rect.height <= ICON;
    if (e.picture) { const at = e.picture.kind === 'svg' ? e.rect : box; out.push({ ...base, kind: small ? 'icon' : 'picture', box: at, tight: at }); continue; }
    if (!['none', undefined, ''].includes(s['mask-image'])) { out.push({ ...base, kind: small ? 'icon' : 'picture', box, tight: box }); continue; }
    const bordered = ['top', 'right', 'bottom', 'left'].some((d) => (px(s[`border-${d}-width`]) ?? 0) > 0) && s['border-top-style'] !== 'none' && !clear(s['border-top-color']);
    const gradient = (s['background-image'] ?? 'none') !== 'none';
    if ((!clear(s['background-color']) || gradient || bordered || visibleShadows(s['box-shadow'] ?? 'none')) && !same(box, whole)) out.push({ ...base, kind: 'box', box, tight: box, color: gradient ? null : Math.min(box.width, box.height) <= 4 && clear(s['background-color']) && bordered ? s['border-top-color']! : s['background-color'] ?? null });
  }
  // Nobody sees a colour behind a picture that is just as large.
  return out.filter((m) => m.kind !== 'box' || !out.some((x) => x.kind === 'picture' && same(x.box, m.box)));
}

/** How far apart two parts are that may be the same one. */
function distance(a: Mark, b: Mark, from: Rect, to: Rect): number {
  const along = (a0: number, a1: number, A: number, b0: number, b1: number, B: number) => Math.min(Math.abs(a0 - b0), Math.abs(A - a1 - (B - b1)), Math.abs((a0 + a1) / 2 - A / 2 - (b0 + b1) / 2 + B / 2)) / Math.max(40, 0.15 * Math.max(A, B));
  const place = along(a.box.x - from.x, a.box.x + a.box.width - from.x, from.width, b.box.x - to.x, b.box.x + b.box.width - to.x, to.width) + along(a.box.y - from.y, a.box.y + a.box.height - from.y, from.height, b.box.y - to.y, b.box.y + b.box.height - to.y, to.height);
  const ratio = (x: number, y: number) => Math.abs(Math.log(Math.max(x, 1) / Math.max(y, 1)));
  const [c, d] = [parseColor(a.color ?? ''), parseColor(b.color ?? '')];
  const tint = c && d ? Math.min(1, apart(a.color!, b.color!) * 1.5) : a.color === b.color ? 0 : 0.4;
  if (a.kind === 'text') return place + ratio(a.size, b.size) * 1.5 + Math.abs(a.weight - b.weight) / 800 + tint * 0.6 + (isNumber(a.text) === isNumber(b.text) ? 0 : 0.7);
  return place + (ratio(a.box.width, b.box.width) + ratio(a.box.height, b.box.height)) * 0.9 + (a.kind === 'box' ? tint : 0);
}

/** Beyond this distance, two parts are not the same one. */
const FAR = 1.3;
interface Paired { a: Mark; b: Mark; by: PartPair['by']; confidence: number }
function pairUp(design: Mark[], page: Mark[], from: Rect, to: Rect, elements: ElementInfo[], given: ReadonlyMap<string, number>): { pairs: Paired[]; /** Of the design, what is still without a counterpart. */ left: Set<Mark> } {
  const pairs: Paired[] = [];
  const [left, right] = [new Set(design), new Set(page)];
  const take = (a: Mark, b: Mark, by: PartPair['by'], confidence: number) => { pairs.push({ a, b, by, confidence }); left.delete(a); right.delete(b); };
  const tagged = new Map(elements.flatMap((e) => e.figmaIds.map((id) => [id, e.index] as const)));
  for (const a of design) {
    const want = given.get(a.id) ?? tagged.get(a.id);
    const b = want === undefined ? undefined : page.find((x) => x.id === String(want) && x.kind === a.kind && right.has(x));
    if (b) take(a, b, 'given', 1);
  }
  const closest = (fits: (a: Mark, b: Mark) => boolean, use: (a: Mark, b: Mark, cost: number, next: number) => void, limit: number) => {
    const all = [...left].flatMap((a) => [...right].filter((b) => fits(a, b)).map((b) => ({ a, b, cost: distance(a, b, from, to) }))).filter((x) => x.cost <= limit).sort((x, y) => x.cost - y.cost);
    for (const { a, b, cost } of all) if (left.has(a) && right.has(b)) use(a, b, cost, Math.min(9, ...all.filter((x) => (x.a === a) !== (x.b === b) && left.has(x.a) && right.has(x.b)).map((x) => x.cost)));
  };
  closest((a, b) => a.kind === 'text' && b.kind === 'text' && looseText(a.text!) === looseText(b.text!), (a, b) => take(a, b, 'text', 0.95), Infinity);
  // With another one almost as close, it is a guess.
  closest((a, b) => a.kind === b.kind, (a, b, cost, next) => take(a, b, 'place', next - cost < 0.12 ? 0.5 : round(Math.max(0.5, 0.9 - 0.25 * cost))), FAR);
  // A badge that was exported as one picture stands for its box and all that is drawn in it.
  closest((a, b) => a.kind === 'box' && b.kind === 'picture' && Math.abs(a.box.width / b.box.width - 1) < 0.12 && Math.abs(a.box.height / b.box.height - 1) < 0.12, (a, b) => {
    take(a, b, 'place', 0.6);
    for (const m of [...left]) if (holds(a.box, m.box)) left.delete(m);
  }, FAR);
  return { pairs, left };
}

const LAYOUT = 'layout';
/**
 * Compares a component as it is designed with the same component on a page, where it shows other words and other
 * pictures. So it does not go by pixels: every part of the design is looked for on the page, and what the two have in
 * common whatever they show is compared — type, colours, corners, and the room between things.
 */
export function compareComponent(o: { nodes: MappedNode[]; rootId: string; elements: ElementInfo[]; /** Index of the component's element. */ top?: number; /** Elements for nodes, as someone named them. */ given?: ReadonlyMap<string, number>; /** Whether the words have to be the design's too. */ exactTexts?: boolean; /** Colour of what lies behind the component on the page. */ behind?: string | null }): ComponentCheck {
  const { nodes, elements } = o;
  const top = o.top ?? 0;
  const root = nodes.find((n) => n.node.id === o.rootId)!;
  const element = elements[top]!;
  const [from, to] = [root.region.bounds, element.rect];
  const within = new Set([top]);
  for (const e of elements) if (e.parent !== null && within.has(e.parent)) within.add(e.index);
  const inside = elements.filter((e) => within.has(e.index));
  const [design, page] = [designMarks(nodes, root), pageMarks(elements, top, inside)];
  const { pairs, left } = pairUp(design, page, from, to, elements, o.given ?? new Map());
  const nodeOf = new Map(nodes.map((n) => [n.node.id, n]));

  const differences: PartDifference[] = [];
  let [checked, passed] = [0, 0];
  const check = (ok: boolean, d: Omit<PartDifference, 'confidence'> & { confidence: number }) => { checked++; if (ok) passed++; else differences.push({ ...d, confidence: round(d.confidence) }); };

  // ---- the component itself
  const [want, got] = [lookOfNode(root.node, nodes.filter((n) => n !== root).map((n) => n.node)), lookOfElement(element, inside.filter((e) => e.index !== top))];
  // Without a background of its own, it shows the one it lies on.
  const seen = got.fill === null && /^#[0-9A-F]{6}$/.test(want.fill ?? '') && o.behind ? { ...got, fill: hex(o.behind) } : got;
  compareBox({ nodeId: null, name: root.node.name, selector: element.selector, confidence: 0.9 }, want, seen, check);

  // ---- part by part
  for (const { a, b, confidence } of pairs) {
    const { node } = nodeOf.get(a.id)!;
    const e = elements[Number(b.id)]!;
    const s = e.styles;
    const base = { nodeId: a.id, name: a.text ? a.text.slice(0, 60) : a.name, selector: e.selector, confidence };
    const number = (property: string, x: number | null | undefined, y: number | null, tolerance: number, unit = 'px', sure = confidence) => { if (x !== null && x !== undefined && y !== null) check(Math.abs(x - y) <= tolerance, { ...base, confidence: sure, property, design: round(x), page: round(y), difference: `${y > x ? '+' : ''}${round(y - x)}${unit}` }); };
    number('opacity', a.opacity, b.opacity, 0.02, '');
    if (a.kind === 'text') {
      const t = node.typography!.base;
      if (o.exactTexts) check(looseText(a.text!) === looseText(b.text!), { ...base, property: 'text', design: a.text, page: b.text, difference: 'other words' });
      if (t.fontFamily) {
        const real = e.renderedFonts[0] ?? families(s['font-family'] ?? '')[0] ?? '';
        check(real.toLowerCase().startsWith(t.fontFamily.toLowerCase()) || t.fontFamily.toLowerCase().startsWith(real.toLowerCase()), { ...base, property: 'font-family', design: t.fontFamily, page: real, difference: 'another font' });
      }
      number('font-size', t.fontSize, px(s['font-size']), 0.1);
      number('font-weight', t.fontWeight, px(s['font-weight']), 0.5, '');
      // On one line it only moves things, and where they are is compared by itself.
      if (t.lineHeightUnit !== 'intrinsic_%' && Math.max(a.lines, b.lines) > 1) number('line-height', t.lineHeightPx, px(s['line-height']), 0.5);
      number('letter-spacing', t.letterSpacing, s['letter-spacing'] === 'normal' ? 0 : px(s['letter-spacing']), 0.05);
      const [c, d] = [parseColor(t.hex ?? ''), parseColor(s['color'] ?? '')];
      if (c && d) check(sameColor(c, d, 2), { ...base, property: 'color', design: t.hex, page: asHex(s['color']), difference: colorGap(c, d) });
      check(a.struck === b.struck, { ...base, property: 'text-decoration', design: a.struck ? 'line-through' : 'none', page: b.struck ? 'line-through' : 'none', difference: 'struck through in one of them' });
    } else if (a.kind === 'icon') {
      // A lone path has no box of its own as large as the icon's.
      const sure = /^(FRAME|INSTANCE|COMPONENT|GROUP)$/.test(node.nodeType) ? confidence : Math.min(confidence, 0.5);
      number('width', a.box.width, b.box.width, 1, 'px', sure);
      number('height', a.box.height, b.box.height, 1, 'px', sure);
    } else if (a.kind === 'picture') {
      const [r, q] = [a.box.width / a.box.height, b.box.width / b.box.height];
      check(Math.abs(r / q - 1) <= 0.03, { ...base, property: 'proportions', design: `${round(r)} (${Math.round(a.box.width)}×${Math.round(a.box.height)})`, page: `${round(q)} (${Math.round(b.box.width)}×${Math.round(b.box.height)})`, difference: q > r ? 'wider for its height' : 'higher for its width' });
      const shown = e.picture;
      check(shown?.loaded !== false, { ...base, confidence: 0.95, property: 'picture', design: 'a picture', page: 'did not load', difference: 'no picture' });
      if (shown?.kind === 'img' && shown.width && shown.height && s['object-fit'] === 'fill') check(Math.abs(e.rect.width / e.rect.height / (shown.width / shown.height) - 1) <= 0.03, { ...base, confidence: 0.9, property: 'object-fit', design: 'its own proportions', page: 'fill', difference: 'stretched' });
      const [p, w] = [cornersOf(a, nodeOf), cornersOn(e, elements, top)];
      check(Math.abs(p - w) <= 0.5, { ...base, property: 'border-radius', design: round(p), page: round(w), difference: `${round(w - p)}px` });
    } else if (isLine(nodeOf.get(a.id)!)) {
      const [c, d] = [parseColor(a.color ?? ''), parseColor(b.color ?? '')];
      if (c && d) check(sameColor(c, d, 2), { ...base, property: 'color', design: a.color, page: asHex(b.color), difference: colorGap(c, d) });
      number('thickness', Math.min(a.box.width, a.box.height), Math.min(b.box.width, b.box.height), 0.5);
    } else if (b.kind === 'box') {
      compareBox(base, lookOfNode(node, []), lookOfElement({ ...e, text: '' }, []), check);
      // With words in it, it is as wide as they are.
      const filled = pairs.some((x) => x.a.kind === 'text' && holds(a.box, x.a.box)) || design.some((x) => x.kind === 'text' && holds(a.box, x.box));
      if (!filled && Math.abs(a.box.width - from.width) > 2) number('width', a.box.width, b.box.width, 1);
      const line = [design.find((x) => x.kind === 'text' && holds(a.box, x.box)), page.find((x) => x.kind === 'text' && holds(b.box, x.box))];
      if (!line[0] || !line[1] || (line[0].lines === line[1].lines && !pairs.some((x) => x.a.kind === 'picture' && holds(a.box, x.a.box)))) number('height', a.box.height, b.box.height, 1);
    }
  }

  // ---- the room between them, which does not depend on what they show
  const partner = new Map(pairs.map((p) => [p.a, p]));
  const back = new Map(pairs.map((p) => [p.b, p]));
  const on = (m: Mark, all: Mark[]) => all.filter((x) => x !== m && x.kind !== 'text' && x.kind !== 'icon' && area(x.box) > area(m.box) && holds(x.box, m.box)).map((x) => partner.get(x)?.a.id ?? back.get(x)?.a.id ?? '').filter(Boolean).sort().join();
  for (const axis of ['y', 'x'] as const) {
    const [len, other, wide] = axis === 'y' ? (['height', 'x', 'width'] as const) : (['width', 'y', 'height'] as const);
    const end = (r: Rect) => r[axis] + r[len];
    /** What comes right after something, with nothing in between. What lies on a picture is no neighbour of what stands below that. */
    const next = (m: Mark, all: Mark[]) => all.filter((x) => x !== m && x.tight[axis] >= end(m.tight) - 1 && on(x, all) === on(m, all) && Math.min(x.box[other] + x.box[wide], m.box[other] + m.box[wide]) - Math.max(x.box[other], m.box[other]) >= 0.3 * Math.min(x.box[wide], m.box[wide])).sort((x, y) => x.tight[axis] - y.tight[axis] || area(y.box) - area(x.box))[0];
    for (const p of pairs) {
      const n = next(p.a, design);
      const q = n && partner.get(n);
      const after = next(p.b, page);
      if (!n || !q || !after || back.get(after)?.a !== n) continue;
      const [x, y] = [n.tight[axis] - end(p.a.tight), after.tight[axis] - end(p.b.tight)];
      // Things that are pushed apart keep no distance.
      if (axis === 'x' && x > 16) continue;
      const loose = p.a.kind === 'text' || n.kind === 'text';
      const label = (m: Mark) => (m.text ? `"${m.text.slice(0, 30)}"` : m.name);
      check(Math.abs(x - y) <= (loose ? 2 : 1), { nodeId: n.id, name: `${label(p.a)} to ${label(n)}`, selector: elements[Number(after.id)]!.selector, property: axis === 'y' ? 'space between, downwards' : 'space between, sideways', design: round(x), page: round(y), difference: `${y > x ? '+' : ''}${round(y - x)}px`, confidence: Math.min(p.confidence, q.confidence) * (axis === 'x' && loose ? 0.8 : 1) });
    }
  }
  // Its edges, from the part that is closest to each.
  const edges = (m: Rect, w: Rect) => ({ top: m.y - w.y, left: m.x - w.x, right: w.x + w.width - m.x - m.width, bottom: w.y + w.height - m.y - m.height });
  const content = pairs.filter((p) => p.a.kind !== 'box');
  for (const side of ['top', 'left', 'right', 'bottom'] as const) {
    // On one side only, words end where they end.
    const fair = (p: Paired) => side === 'top' || side === 'bottom' || p.a.kind !== 'text' || (p.a.side === side || (p.a.side === 'left' && p.a.hugs && edges(p.a.box, from)[side] < edges(p.a.box, from)[side === 'left' ? 'right' : 'left']));
    const nearest = design.filter((m) => m.kind !== 'box').sort((x, y) => edges(x.tight, from)[side] - edges(y.tight, from)[side])[0];
    const p = content.find((x) => x.a === nearest);
    if (!p || !fair(p)) continue;
    const [x, y] = [edges(p.a.tight, from)[side], edges(p.b.tight, to)[side]];
    check(Math.abs(x - y) <= (p.a.kind === 'text' ? 2 : 1), { nodeId: p.a.id, name: `${LAYOUT}: ${side} edge to ${p.a.text ? `"${p.a.text.slice(0, 30)}"` : p.a.name}`, selector: elements[Number(p.b.id)]!.selector, property: `space at the ${side}`, design: round(x), page: round(y), difference: `${y > x ? '+' : ''}${round(y - x)}px`, confidence: p.confidence * 0.9 });
  }

  // ---- what only one of them has
  const alike = (x: Mark, y: Mark) => x.kind === y.kind && x.kind !== 'text' && Math.abs(x.box.width - y.box.width) <= 1.5 && Math.abs(x.box.height - y.box.height) <= 1.5;
  const counts: ComponentCheck['counts'] = [];
  const rest = (lone: Mark[], mine: (p: Paired) => Mark) => {
    return lone.filter((m) => {
      const example = pairs.find((p) => alike(mine(p), m));
      if (!example) return true;
      const [x, y] = [design.filter((d) => alike(d, example.a)).length, page.filter((d) => alike(d, example.b)).length];
      const name = nodeOf.get(example.a.id)!.node.name;
      if (x !== y && !counts.some((c) => c.name === name)) counts.push({ name, design: x, page: y });
      return x === y;
    });
  };
  const loose = (m: Mark): LoosePart => ({ id: m.id, name: m.name, kind: m.kind, ...(m.text ? { text: m.text.slice(0, 120) } : {}), box: neat(m.box) });
  const [onlyInDesign, onlyOnPage] = [rest([...left], (p) => p.a), rest(page.filter((m) => !back.has(m)), (p) => p.b)];
  return {
    size: { design: [round(from.width), round(from.height)], page: [round(to.width), round(to.height)] }, checked, passed,
    differences: differences.sort((a, b) => b.confidence - a.confidence), counts,
    onlyInDesign: onlyInDesign.map(loose), onlyOnPage: onlyOnPage.map((m) => ({ ...loose(m), id: elements[Number(m.id)]!.selector })),
    pairs: pairs.map(({ a, b, by, confidence }) => ({ nodeId: a.id, name: a.name, kind: a.kind, selector: elements[Number(b.id)]!.selector, by, confidence, ...(a.kind === 'text' ? { design: a.text!.slice(0, 80), page: b.text!.slice(0, 80) } : {}) })),
  };
}

/** How well an element fits a state of the design, to tell which of several on a page is in that state. */
export const fitOf = (c: ComponentCheck) => (c.pairs.length - c.onlyInDesign.length - 0.5 * c.onlyOnPage.length) / Math.max(1, c.pairs.length + c.onlyInDesign.length) + 0.2 * (c.checked ? c.passed / c.checked : 0);

type Check = (ok: boolean, d: PartDifference) => void;
function compareBox(base: Pick<PartDifference, 'nodeId' | 'name' | 'selector' | 'confidence'>, want: Look, got: Look, check: Check): void {
  const [c, d] = [parseColor(want.fill ?? ''), parseColor(got.fill ?? '')];
  if (c && d) check(sameColor(c, d, 2), { ...base, property: 'background', design: want.fill, page: got.fill, difference: colorGap(c, d) });
  // The picture of a card can lie on a white one, or be all there is.
  else if (want.fill !== 'picture' && got.fill !== 'picture') check(want.fill === got.fill, { ...base, confidence: base.confidence * 0.8, property: 'background', design: want.fill ?? 'none', page: got.fill ?? 'none', difference: 'only in one of them' });
  if ((want.fill || want.border) && (got.fill || got.border)) check(Math.abs(want.radius - got.radius) <= 0.5 || (want.radius >= want.height / 2 - 0.5 && got.radius >= got.height / 2 - 0.5), { ...base, property: 'border-radius', design: round(want.radius), page: round(got.radius), difference: `${round(got.radius - want.radius)}px` });
  if (want.border && got.border) {
    check(sameBorder(want.border.width, got.border.width), { ...base, property: 'border-width', design: want.border.width, page: got.border.width, difference: `${round(got.border.width - want.border.width)}px` });
    const [e, f] = [parseColor(want.border.color)!, parseColor(got.border.color)!];
    check(sameColor(e, f, 2), { ...base, property: 'border-color', design: want.border.color, page: got.border.color, difference: colorGap(e, f) });
  } else check(!want.border && !got.border, { ...base, confidence: base.confidence * 0.8, property: 'border', design: want.border ? `${round(want.border.width)}px ${want.border.color}` : 'none', page: got.border ? `${round(got.border.width)}px ${got.border.color}` : 'none', difference: 'only in one of them' });
  check(want.shadow === got.shadow, { ...base, confidence: base.confidence * 0.8, property: 'shadow', design: want.shadow ? 'yes' : 'none', page: got.shadow ? 'yes' : 'none', difference: 'only in one of them' });
}

/** Corners can be cut by what is around a picture. */
function cornersOf(m: Mark, nodes: Map<string, MappedNode>): number {
  let most = 0;
  for (let n = nodes.get(m.id); n; n = n.node.parentId ? nodes.get(n.node.parentId) : undefined) {
    if (n.node.id !== m.id && (!n.node.geometry.clipsContent || !same(n.region.visibleBounds, m.box))) { if (area(n.region.visibleBounds) > area(m.box) * 1.1) break; continue; }
    most = Math.max(most, ...(n.node.style.cornerRadii ?? [0]));
  }
  return Math.min(most, m.box.width / 2, m.box.height / 2);
}
function cornersOn(e: ElementInfo, elements: ElementInfo[], top: number): number {
  let most = 0;
  for (let x: ElementInfo | undefined = e; x; x = x.index === top || x.parent === null ? undefined : elements[x.parent]) {
    const cuts = x === e || [x.styles['overflow-x'], x.styles['overflow-y']].some((v) => v && v !== 'visible');
    if (area(x.rect) > area(e.rect) * 1.1) break;
    if (cuts && same(union(x.rect, e.rect), x.rect)) { const v = x.styles['border-top-left-radius'] ?? '0'; most = Math.max(most, v.includes('%') ? (parseFloat(v) / 100) * x.rect.height : px(v) ?? 0); }
  }
  return Math.min(most, e.rect.width / 2, e.rect.height / 2);
}
