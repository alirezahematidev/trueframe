import type { GraphClient } from '@pixelforge/core-client';
import type { DesignNode, Paint, Rect, TextStyle } from '@pixelforge/shared-types';
import { nameWords } from './names.ts';

export type Css = Record<string, string>;
export interface ElementNode {
  /** Figma nodes this element stands for, outermost first. */
  ids: string[];
  tag: string;
  /** Layer name, used to name the class. */
  name: string;
  css: Css;
  /** What `css` says without the project's variables, where it uses any. */
  plain?: Css;
  attrs: Record<string, string>;
  children: (ElementNode | string)[];
  /** Set when an existing component of the project is used instead. */
  component?: { name: string; file: string; props: Record<string, string>; content: string | null };
}
/** A choice the generator made that the design does not state. */
export interface Decision { nodeId: string; choice: string; reason: string; confidence: number }
export interface AssetNeed { kind: 'image' | 'vector'; reference: string; name: string }
export interface AssetFile { url: string; width: number | null; height: number | null }

export interface TreeInput {
  graph: GraphClient;
  rootId: string;
  assets: Map<string, AssetFile>;
  /** Project components to use, by instance ID. */
  reuse: Map<string, NonNullable<ElementNode['component']>>;
  /** CSS variable for a Figma variable, by variable ID. Only confirmed matches belong here. */
  tokens: Map<string, { variable: string; value: string }>;
  /** Direction of the page the element will be placed in. */
  documentDirection?: 'rtl' | 'ltr' | undefined;
}

const near = (a: number, b: number, t = 0.5) => Math.abs(a - b) <= t;
const px = (v: number) => (Math.abs(v) < 0.0005 ? '0' : `${Math.round(v * 1000) / 1000}px`);
const num = (s: string | undefined) => parseFloat(s ?? '0') || 0;
const isVector = (n: DesignNode) => n.assets.some((a) => a.kind === 'vector');
const isIcon = (n: DesignNode) => n.inferences.some((i) => i.property === 'role' && i.value === 'icon');
const shown = (n: DesignNode) => n.effectiveVisible && n.geometry.absoluteBounds !== null;
const flat = (n: DesignNode) => n.nodeType === 'LINE' && Math.abs(n.geometry.rotation ?? 0) < 0.01;

export async function loadNodes(graph: GraphClient, rootId: string): Promise<Map<string, DesignNode>> {
  const ids: string[] = [];
  for (let offset: number | null = 0; offset !== null;) {
    const page: { items: { id: string }[]; nextOffset: number | null } = await graph.tree(rootId, { depth: 1000, offset, limit: 1000 });
    ids.push(...page.items.map((r) => r.id));
    offset = page.nextOffset;
  }
  return new Map((await Promise.all(ids.map((id) => graph.node(id)))).map((n) => [n.id, n]));
}
const childrenOf = (n: DesignNode, nodes: Map<string, DesignNode>) => n.childIds.map((c) => nodes.get(c)).filter((c): c is DesignNode => !!c && shown(c));

/** Drawn as one exported picture, because HTML boxes cannot reproduce it. */
function pictureReason(n: DesignNode, nodes: Map<string, DesignNode>): string | null {
  if (flat(n)) return null;
  if (isIcon(n)) return 'icon';
  if (isVector(n)) return 'vector shape';
  if (childrenOf(n, nodes).some((c) => c.style['isMask'])) return 'contains a mask';
  return null;
}

/** Files that must be exported before {@link buildTree} can refer to them. */
export function assetsNeeded(nodes: Map<string, DesignNode>, rootId: string, reused: ReadonlySet<string>): AssetNeed[] {
  const out = new Map<string, AssetNeed>();
  const visit = (n: DesignNode) => {
    if (!shown(n) || reused.has(n.id)) return;
    if (pictureReason(n, nodes)) { out.set(n.id, { kind: 'vector', reference: n.id, name: n.name }); return; }
    for (const f of n.style.fills) if (f.visible && f.image?.imageRef) out.set(f.image.imageRef, { kind: 'image', reference: f.image.imageRef, name: n.name });
    for (const c of childrenOf(n, nodes)) visit(c);
  };
  visit(nodes.get(rootId)!);
  return [...out.values()];
}

/** Splits a CSS list at its top-level commas. */
export function splitLayers(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  return cur.trim() ? [...out, cur.trim()] : out;
}

function runCss(s: TextStyle, base: TextStyle): Css {
  const c: Css = {};
  if (s.fontFamily !== base.fontFamily && s.fontFamily) c['font-family'] = `"${s.fontFamily}", sans-serif`;
  if (s.fontSize !== base.fontSize && s.fontSize) c['font-size'] = px(s.fontSize);
  if (s.fontWeight !== base.fontWeight && s.fontWeight) c['font-weight'] = String(s.fontWeight);
  if (s.italic !== base.italic) c['font-style'] = s.italic ? 'italic' : 'normal';
  if (s.hex !== base.hex && s.hex) c['color'] = s.hex;
  if (s.letterSpacing !== base.letterSpacing) c['letter-spacing'] = px(s.letterSpacing);
  if (s.lineHeightPx !== base.lineHeightPx && s.lineHeightPx) c['line-height'] = px(s.lineHeightPx);
  if (s.decoration !== base.decoration) c['text-decoration-line'] = s.decoration === 'strikethrough' ? 'line-through' : s.decoration ?? 'none';
  if (s.textCase !== base.textCase) c['text-transform'] = { upper: 'uppercase', lower: 'lowercase', title: 'capitalize' }[s.textCase ?? ''] ?? 'none';
  return c;
}

/** Which declarations a bound Figma property can appear in. */
const TOKEN_TARGETS: [RegExp, string[]][] = [
  [/^fills/, ['background-color', 'color', 'background-image']], [/^strokes/, ['border-color', 'outline-color', 'box-shadow']], [/^effects/, ['box-shadow', 'text-shadow', 'filter', 'backdrop-filter']],
  [/^(itemSpacing|counterAxisSpacing)/, ['gap']], [/^padding/, ['padding']], [/radi/i, ['border-radius']], [/fontSize/, ['font-size']], [/lineHeight/, ['line-height']],
  [/letterSpacing/, ['letter-spacing']], [/^(size\.x|width)/, ['width']], [/^(size\.y|height)/, ['height']],
];
const elementsIn = (e: ElementNode) => e.children.filter((c): c is ElementNode => typeof c === 'object');
const hasRtl = (e: ElementNode): boolean => e.css['direction'] === 'rtl' || elementsIn(e).some(hasRtl);
/**
 * Figma rows always run left to right, while CSS rows follow the page's direction. A row of
 * right-to-left text is written in reading order with `direction: rtl`, which draws it where
 * Figma does; everything else is pinned to left-to-right.
 */
function setDirections(e: ElementNode, inherited: string | null): void {
  if (e.tag === 'img' || e.component) return;
  const kids = elementsIn(e);
  const texts = (x: ElementNode): ElementNode[] => (x.children.some((c) => typeof c === 'string') ? [x] : elementsIn(x).flatMap(texts));
  const own = texts(e);
  let want = e.css['direction'] ?? 'ltr';
  if (own[0] !== e && e.css['flex-direction'] === 'row' && own.length > 0 && own.every((t) => t.css['direction'] === 'rtl') && !kids.some((k) => k.css['margin']?.includes('-'))) {
    want = 'rtl';
    // Layers behind the row stay first; only what flows is put in reading order.
    const flows = (c: ElementNode | string) => typeof c === 'string' || c.css['position'] !== 'absolute';
    const firstFlow = e.children.findIndex(flows);
    e.children = [...e.children.slice(0, firstFlow), ...e.children.filter(flows).reverse(), ...e.children.slice(firstFlow).filter((c) => !flows(c))];
    const flip: Record<string, string> = { 'flex-start': 'flex-end', 'flex-end': 'flex-start' };
    const j = e.css['justify-content'];
    if (j) e.css['justify-content'] = flip[j] ?? j;
  }
  if (want === inherited) delete e.css['direction']; else e.css['direction'] = want;
  if (own[0] !== e) for (const k of kids) setDirections(k, want);
}

const PLACEMENT = ['position', 'left', 'top', 'flex', 'flex-shrink', 'align-self', 'min-width', 'min-height', 'width', 'height', 'margin', 'z-index'];
const BUTTON_RESET: Css = { margin: '0', padding: '0', border: '0', font: 'inherit', color: 'inherit', 'background-color': 'transparent', 'text-align': 'inherit', cursor: 'pointer' };

export async function buildTree(input: TreeInput, nodes?: Map<string, DesignNode>): Promise<{ root: ElementNode; decisions: Decision[]; notes: string[] }> {
  const { graph, assets, reuse, tokens } = input;
  const all = nodes ?? await loadNodes(graph, input.rootId);
  const root = all.get(input.rootId)!;
  const decisions: Decision[] = [];
  const notes: string[] = [];
  const cssOf = new Map(await Promise.all([...all.values()].filter(shown).map(async (n) => [n.id, await graph.css(n.id)] as const)));

  // Heading or paragraph is not in the design. Size against the rest of the text is the only clue.
  const texts = [...all.values()].filter((n) => shown(n) && n.typography);
  const sizes = texts.flatMap((n) => Array<number>(Math.min(500, n.typography!.characters.length)).fill(n.typography!.base.fontSize ?? 0)).sort((a, b) => a - b);
  const typical = sizes[Math.floor(sizes.length / 2)] ?? 0;
  const headingSizes = [...new Set(texts.map((n) => n.typography!.base).filter((b) => (b.fontSize ?? 0) >= typical * 1.25 && (b.fontWeight ?? 400) >= 600).map((b) => b.fontSize!))].sort((a, b) => b - a);

  const literals = new Map<string, Css>();
  const bindTokens = (n: DesignNode, css: Css) => {
    for (const t of n.tokens) {
      const token = tokens.get(t.variableId);
      const targets = token && TOKEN_TARGETS.find(([re]) => re.test(t.property))?.[1];
      for (const k of targets ?? []) if (css[k]) { const literal = css[k]; css[k] = literal.split(/(?<=[\s,(])|(?=[\s,)])/).map((part) => (part.toUpperCase() === token!.value.toUpperCase() ? `var(${token!.variable})` : part)).join(''); if (css[k] !== literal) { const known = literals.get(n.id) ?? {}; known[k] ??= literal; literals.set(n.id, known); } }
    }
  };

  /** `exported` pictures already contain the node's own rotation, so they simply fill its bounds. */
  const place = (n: DesignNode, parent: DesignNode | null, css: Css, exported = false) => {
    const b = n.geometry.absoluteBounds!;
    const own = (n.geometry.size as { x: number; y: number } | null) ?? { x: b.width, y: b.height };
    const turn = exported ? 0 : n.geometry.rotation ?? 0;
    const flipped = !exported && ((n.geometry['scale'] as [number, number] | null)?.[1] ?? 1) < 0;
    if (!parent) { delete css['transform']; delete css['transform-origin']; return; }
    const r = n.geometry.parentRelative;
    if (exported && css['position'] === 'absolute' && r) { css['left'] = px(r.x); css['top'] = px(r.y); }
    // With an origin, the design graph has already placed the turned box by its corner.
    if (!css['transform-origin'] && (Math.abs(turn) > 0.01 || flipped)) {
      const [dx, dy] = [(b.width - own.x) / 2, (b.height - own.y) / 2];
      if (css['position'] === 'absolute') { css['left'] = px(num(css['left']) + dx); css['top'] = px(num(css['top']) + dy); } else css['margin'] = `${px(dy)} ${px(dx)}`;
      if (flipped) css['transform'] = `${Math.abs(turn) > 0.01 ? `rotate(${Math.round(turn * 100) / 100}deg) ` : ''}scaleY(-1)`;
    }
    // CSS measures from inside the border, Figma from the outer edge.
    if (css['position'] === 'absolute') {
      const w = borderOf.get(parent.id);
      if (w) { css['left'] = px(num(css['left']) - w[3]); css['top'] = px(num(css['top']) - w[0]); }
    }
    if (parent.layout.itemSpacing < 0 && css['position'] !== 'absolute' && childrenOf(parent, all).find((c) => !c.layout.absoluteInAutoLayout) !== n) {
      css['margin'] = parent.layout.mode === 'horizontal' ? `0 0 0 ${px(parent.layout.itemSpacing)}` : `${px(parent.layout.itemSpacing)} 0 0`;
    }
  };

  const borderOf = new Map<string, [number, number, number, number]>();
  /** Figma strokes take no layout space unless told to; CSS borders always do. */
  const stroke = (n: DesignNode, css: Css) => {
    const color = css['border-color'];
    const w = n.style.strokeWeights;
    if (!color || !w) return;
    const [style, align] = [css['border-style'] ?? 'solid', n.style.strokeAlign ?? 'inside'];
    const drop = () => { delete css['border-color']; delete css['border-style']; delete css['border-width']; };
    if (align !== 'inside') {
      drop();
      if (w.some((x) => x !== w[0])) { notes.push(`${n.id}: a ${align} stroke with unequal sides was left out; CSS outlines have one width.`); return; }
      css['outline'] = `${px(w[0])} ${style} ${color}`;
      if (align === 'center') css['outline-offset'] = px(-w[0] / 2);
      return;
    }
    if (!n.layout['strokesIncluded'] && n.layout.mode !== 'none') {
      const p = n.layout.padding;
      if (p.some((v, i) => v < w[i]!)) {
        drop();
        const inset = w.every((x) => x === w[0]) ? [`inset 0 0 0 ${px(w[0])} ${color}`]
          : ([[0, w[0]], [-w[1], 0], [0, -w[2]], [w[3], 0]] as const).filter(([x, y]) => x || y).map(([x, y]) => `inset ${px(x)} ${px(y)} 0 0 ${color}`);
        css['box-shadow'] = [css['box-shadow'], ...inset].filter(Boolean).join(', ');
        return;
      }
      css['padding'] = p.map((v, i) => px(v - w[i]!)).join(' ');
    }
    borderOf.set(n.id, w);
  };

  /** Background layers, topmost first, with images in their place among gradients. */
  const backgrounds = (n: DesignNode, css: Css) => {
    const fills = n.style.fills.filter((f) => f.visible);
    if (!fills.some((f) => f.image)) return;
    const painted = splitLayers(css['background-image'] ?? '');
    const layers: { image: string; size: string; position: string; repeat: string }[] = [];
    const b = n.geometry.absoluteBounds!;
    fills.map((f, i) => ({ f, i })).reverse().forEach(({ f, i }) => {
      if (f.image) { const l = imageLayer(n, f, b); if (l) layers.push(l); return; }
      if (f.kind === 'solid' && i === 0) return;
      const image = painted.shift();
      if (image) layers.push({ image, size: '100% 100%', position: '0 0', repeat: 'no-repeat' });
    });
    if (!layers.length) return;
    css['background-image'] = layers.map((l) => l.image).join(', ');
    css['background-size'] = layers.map((l) => l.size).join(', ');
    css['background-position'] = layers.map((l) => l.position).join(', ');
    css['background-repeat'] = layers.map((l) => l.repeat).join(', ');
  };
  const imageLayer = (n: DesignNode, f: Paint, b: Rect) => {
    const image = f.image as { imageRef: string | null; scaleMode: string | null; transform?: [[number, number, number], [number, number, number]] | null; scalingFactor?: number | null; filters?: Record<string, number> };
    const file = image.imageRef ? assets.get(image.imageRef) : undefined;
    if (!file) { notes.push(`${n.id}: its image could not be exported, so it is missing.`); return null; }
    if (Object.values(image.filters ?? {}).some((v) => v !== 0)) notes.push(`${n.id}: Figma adjusts the colours of its image; that is not reproduced.`);
    if (f.opacity < 1) notes.push(`${n.id}: its image is ${Math.round(f.opacity * 100)}% opaque in Figma; the background is drawn opaque.`);
    const out = { image: `url("${file.url}")`, size: 'cover', position: 'center', repeat: 'no-repeat' };
    const t = image.transform;
    if (image.scaleMode === 'fit') out.size = 'contain';
    if (image.scaleMode === 'tile' && file.width && file.height) {
      const k = image.scalingFactor ?? 1;
      Object.assign(out, { size: `${px(file.width * k)} ${px(file.height * k)}`, position: '0 0', repeat: 'repeat' });
    }
    if (image.scaleMode === 'stretch' && t) {
      if (Math.abs(t[0][1]) > 1e-4 || Math.abs(t[1][0]) > 1e-4) notes.push(`${n.id}: its image is rotated inside its crop; the rotation is not reproduced.`);
      const [w, h] = [b.width / t[0][0], b.height / t[1][1]];
      Object.assign(out, { size: `${px(w)} ${px(h)}`, position: `${px(-t[0][2] * w)} ${px(-t[1][2] * h)}` });
    }
    return out;
  };

  const textElement = (n: DesignNode, css: Css, inButton: boolean): Pick<ElementNode, 'tag' | 'children'> => {
    const t = n.typography!;
    if (css['font-family']) css['font-family'] += ', sans-serif';
    css['margin'] ??= '0';
    const multiline = /[\n\u2028]/.test(t.characters);
    // Browsers and Figma round text widths differently; a hugging line must not wrap for it.
    if (t.autoResize === 'width_and_height') css['white-space'] = multiline ? 'pre' : 'nowrap';
    else if (multiline) css['white-space'] = 'pre-line';
    if (t.truncation && t.maxLines && t.maxLines > 1) Object.assign(css, { display: '-webkit-box', '-webkit-box-orient': 'vertical', '-webkit-line-clamp': String(t.maxLines) });
    else if (t.truncation) css['white-space'] = 'nowrap';
    const vertical = t['alignVertical'];
    if (t.autoResize === 'none' && (vertical === 'center' || vertical === 'bottom')) Object.assign(css, { display: 'flex', 'flex-direction': 'column', 'justify-content': vertical === 'center' ? 'center' : 'flex-end' });
    if (multiline && Number(t['paragraphSpacing']) > 0) notes.push(`${n.id}: paragraph spacing of ${String(t['paragraphSpacing'])}px is not reproduced.`);
    if ((t['lines'] as { list: string }[]).some((l) => l.list !== 'none')) notes.push(`${n.id}: it is a list in Figma; its markers are not reproduced.`);
    const children = t.runs.length <= 1 ? [t.characters.replaceAll('\u2028', '\n')] : t.runs.map((r): ElementNode | string => {
      const c = runCss(r.style, t.base);
      const link = (r.style as { hyperlink?: { url?: string } | null }).hyperlink?.url;
      // The address comes from the design, so only ordinary web links are kept.
      const href = link && /^https?:\/\//i.test(link) ? link : null;
      return Object.keys(c).length || href ? { ids: [], tag: href ? 'a' : 'span', name: 'run', css: c, attrs: href ? { href } : {}, children: [r.text] } : r.text;
    });
    if (children.some((c) => typeof c !== 'string') && css['display'] === 'flex') { delete css['display']; delete css['flex-direction']; delete css['justify-content']; notes.push(`${n.id}: mixed formatting and vertical centring were not combined.`); }
    const level = headingSizes.indexOf(t.base.fontSize ?? 0);
    if (!inButton && level >= 0 && (t.base.fontWeight ?? 400) >= 600) {
      const tag = `h${Math.min(6, level + 2)}`;
      decisions.push({ nodeId: n.id, choice: `<${tag}>`, reason: `its ${t.base.fontSize}px bold text stands out from the usual ${typical}px`, confidence: 0.6 });
      return { tag, children };
    }
    return { tag: inButton ? 'span' : 'p', children };
  };

  const build = (n: DesignNode, parent: DesignNode | null, inButton: boolean): ElementNode => {
    const css: Css = { ...cssOf.get(n.id)!.declarations };
    for (const l of pictureReason(n, all) || reuse.has(n.id) ? [] : cssOf.get(n.id)!.lost) notes.push(`${n.id} "${n.name}": ${l}.`);
    const base = { ids: [n.id], name: n.name, attrs: {} as Record<string, string> };
    const component = reuse.get(n.id);
    if (component) return { ...base, tag: component.name, css: {}, children: [], component };

    const picture = pictureReason(n, all);
    if (picture) {
      for (const k of Object.keys(css)) if (!PLACEMENT.includes(k)) delete css[k];
      place(n, parent, css, true);
      const b = n.geometry.absoluteBounds!;
      Object.assign(css, { width: px(b.width), height: px(b.height) });
      const before = parent ? childrenOf(parent, all) : [];
      if (css['position'] === 'relative' && !before.slice(0, before.indexOf(n)).some((c) => cssOf.get(c.id)?.declarations['position'] === 'absolute')) delete css['position'];
      if (picture === 'contains a mask') decisions.push({ nodeId: n.id, choice: 'exported as one picture', reason: 'it contains a mask, which HTML boxes cannot reproduce; its text is not selectable', confidence: 0.6 });
      const file = assets.get(n.id);
      if (!file) notes.push(`${n.id} "${n.name}" could not be exported, so it is missing.`);
      return { ...base, name: picture === 'icon' ? 'icon' : n.name, tag: 'img', css, attrs: { src: file?.url ?? '', alt: '' }, children: [] };
    }
    if (flat(n)) {
      const [b, r] = [n.geometry.absoluteBounds!, n.geometry.renderBounds];
      const w = n.style.strokeWeights?.[0] ?? 1;
      const off = r ? r.y - b.y : -w;
      const color = css['stroke'] ?? 'transparent';
      delete css['stroke']; delete css['fill'];
      Object.assign(css, { height: px(w), 'background-color': color, margin: `${px(off)} 0 ${px(-off - w)}` });
      return { ...base, tag: 'div', css, children: [] };
    }

    stroke(n, css);
    place(n, parent, css);
    if (n.typography) {
      const el = { ...base, css, ...textElement(n, css, inButton) };
      bindTokens(n, css);
      return el;
    }
    const kids = childrenOf(n, all);
    const visible = n.style.fills.filter((f) => f.visible);
    const only = visible.length === 1 ? visible[0]! : null;
    if (!kids.length && only?.image && ['fill', 'fit', null].includes(only.image.scaleMode)) {
      const file = only.image.imageRef ? assets.get(only.image.imageRef) : undefined;
      if (!file) notes.push(`${n.id} "${n.name}": its image could not be exported, so it is missing.`);
      if (Object.values((only.image as { filters?: Record<string, number> }).filters ?? {}).some((v) => v !== 0)) notes.push(`${n.id}: Figma adjusts the colours of its image; that is not reproduced.`);
      css['object-fit'] = only.image.scaleMode === 'fit' ? 'contain' : 'cover';
      if (only.opacity < 1) css['opacity'] = String(Math.round(only.opacity * n.style.opacity * 1000) / 1000);
      decisions.push({ nodeId: n.id, choice: 'alt=""', reason: 'the design does not describe the picture; write alternative text if it carries meaning', confidence: 0.5 });
      return { ...base, tag: 'img', css, attrs: { src: file?.url ?? '', alt: '' }, children: [] };
    }
    backgrounds(n, css);
    bindTokens(n, css);

    const label = `${n.component?.componentSetName ?? n.component?.componentName ?? ''} ${n.name}`;
    const button = !inButton && parent !== null && nameWords(label).some((w) => w === 'button' || w === 'btn');
    const children = kids.map((c) => build(c, n, inButton || button));
    if (button) {
      for (const [k, v] of Object.entries(BUTTON_RESET)) if (!(k === 'border' && css['border-width'])) css[k] ??= v;
      const hasText = (e: ElementNode | string): boolean => (typeof e === 'string' ? !!e.trim() : e.children.some(hasText) || !!e.component);
      const attrs: Record<string, string> = { type: 'button' };
      if (!children.some(hasText)) {
        const icon = kids[0];
        attrs['aria-label'] = nameWords(icon?.name ?? n.name).join(' ') || 'button';
        decisions.push({ nodeId: n.id, choice: `aria-label="${attrs['aria-label']}"`, reason: 'the button shows no text; the label was taken from its icon\'s layer name', confidence: 0.4 });
      }
      decisions.push({ nodeId: n.id, choice: '<button>', reason: `it is named "${label.trim()}"`, confidence: 0.8 });
      return { ...base, tag: 'button', css, attrs, children };
    }
    const el: ElementNode = { ...base, tag: inButton ? 'span' : 'div', css, children };
    return collapse(n, kids, el, css);
  };

  /** A layer that paints nothing and only holds one layer of the same size adds nothing to a page. */
  const collapse = (n: DesignNode, kids: DesignNode[], el: ElementNode, css: Css): ElementNode => {
    const inner = el.children[0];
    if (kids.length !== 1 || typeof inner !== 'object' || inner.component || inner.tag === 'button') return el;
    const [a, b] = [n.geometry.absoluteBounds!, kids[0]!.geometry.absoluteBounds!];
    const plain = !n.style.fills.some((f) => f.visible) && !n.style.strokes.some((f) => f.visible) && !n.style.effects.some((e) => e.visible) && n.style.opacity === 1 && !n.style.blendMode
      && !n.style.cornerRadii?.some((r) => r > 0) && Math.abs(n.geometry.rotation ?? 0) < 0.01 && Math.abs(kids[0]!.geometry.rotation ?? 0) < 0.01;
    if (!plain || !(['x', 'y', 'width', 'height'] as const).every((k) => near(a[k], b[k], 0.01))) return el;
    const merged: Css = Object.fromEntries(Object.entries(inner.css).filter(([k]) => !PLACEMENT.includes(k)));
    for (const k of PLACEMENT) if (css[k]) merged[k] = css[k];
    const grows = (axis: 'horizontal' | 'vertical') => !!css['flex'] || (axis === 'horizontal' ? n.layout.sizingHorizontal : n.layout.sizingVertical) === 'fill';
    if (!merged['width'] && !grows('horizontal') && inner.css['width']) merged['width'] = inner.css['width'];
    if (!merged['height'] && !grows('vertical') && inner.css['height']) merged['height'] = inner.css['height'];
    if (!merged['position'] && inner.css['position'] === 'relative') merged['position'] = 'relative';
    if (merged['position'] === 'relative' && inner.css['position'] !== 'relative') delete merged['position'];
    if (css['overflow'] && inner.tag !== 'img') merged['overflow'] = css['overflow'];
    if (inner.css['margin'] && !merged['margin']) merged['margin'] = inner.css['margin'];
    return { ...inner, ids: [...el.ids, ...inner.ids], css: merged };
  };

  const tree = build(root, null, false);
  // The frame's place on the canvas means nothing on a page.
  for (const k of ['left', 'top', 'flex', 'flex-shrink', 'align-self']) delete tree.css[k];
  const positioned = (e: ElementNode) => e.children.some((c) => typeof c === 'object' && c.css['position'] === 'absolute');
  if (tree.css['position'] === 'absolute' || positioned(tree)) tree.css['position'] = 'relative';
  const finish = (e: ElementNode) => {
    if ((e.css['padding'] && e.css['padding'] !== '0') || e.css['border-width']) e.css['box-sizing'] = 'border-box';
    if (e.tag === 'img' && !e.css['display'] && e.css['position'] !== 'absolute') e.css['display'] = 'block';
    for (const c of e.children) if (typeof c === 'object') finish(c);
  };
  finish(tree);
  if (input.documentDirection === 'rtl' || hasRtl(tree)) setDirections(tree, null);
  const tidyUp = (e: ElementNode) => {
    for (const [k, v] of [['flex-direction', 'row'], ['justify-content', 'flex-start']] as const) if (e.css[k] === v) delete e.css[k];
    for (const id of e.ids) for (const [k, v] of Object.entries(literals.get(id) ?? {})) if (e.css[k]?.includes('var(')) (e.plain ??= {})[k] ??= v;
    elementsIn(e).forEach(tidyUp);
  };
  tidyUp(tree);
  return { root: tree, decisions, notes: [...new Set(notes)] };
}
