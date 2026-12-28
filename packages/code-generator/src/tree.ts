import type { GraphClient } from '@pixelforge/core-client';
import { DEVICE_PARTS, type DesignNode, type Device, type Paint, type Rect, type TextStyle } from '@pixelforge/shared-types';
import { type Prop } from '@pixelforge/project-analyzer';
import type { Content, Fill } from './fill.ts';
import { textStyleValue } from './fill.ts';
import { cutsOff, dropIdle, elementsIn, fillParents, keepToTheBars, overlaps, paintsNothing, readFromRight, roomFor, sameFont, takesNoRoom, withoutPaint, type SafeArea } from './natural.ts';
import { kebab, nameWords } from './names.ts';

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
  component?: Reuse;
  /** What a click on it does. */
  acts?: Act[];
  /** Layers whose element is inside this one, which was only put around it to be clicked. */
  wraps?: string[];
  /** How it looks in another state: its own, or that of an element around it. */
  states?: State[];
  /** Name of the state that a click switches, on the element whose state it is. */
  switches?: string;
  keyframes?: Keyframes[];
}
export type Act =
  | { kind: 'toggle'; /** The layer whose state it is. */ owner: string; state: string; /** It never goes back. */ once: boolean }
  | { kind: 'link'; href: string; newTab: boolean }
  | { kind: 'scroll'; nodeId: string }
  | { kind: 'call'; event: 'navigate' | 'open' | 'close'; value: string | null }
  | { kind: 'back' };
export interface State { when: 'hover' | 'active' | 'on'; of: ElementNode | null; css: Css }
export interface Keyframes { name: string; durationMs: number; loop: 'once' | 'loop' | 'boomerang'; steps: { percent: number; css: Css; easing: string }[] }
export interface Reuse {
  name: string; file: string; isDefault: boolean; props: Record<string, string>;
  /** Props that are numbers, not text. */
  numbers: string[];
  content: string | null;
  /** It passes on a class it is given. */
  takesClass?: boolean;
  /** It passes on a click. */
  takesClick?: boolean;
  /** Set for a custom element of a design system: what goes inside, and the CSS variables it is given. */
  element?: { contents: Content[]; wrap: Fill['wrap']; styles: Record<string, string>; /** It draws one icon. */ glyph: boolean; /** Its attribute for a name that is not shown. */ label: string | null };
}
/** Values of an attribute, and what each stands for: `4xs` is 16px, `content/1` is #1F1F1F. */
export interface AttributeValues { prop: string; values: ReadonlyMap<string, string> }
/** How the project's design system sizes and colours its icons and texts. */
export interface ElementStyles {
  icon?: { size: AttributeValues | null; color: AttributeValues | null; /** CSS variable for a size that has no name. */ sizeHook: string | null };
  text?: { name: string; file: string; variant: Pick<Prop, 'name' | 'values' | 'takes'>; color: AttributeValues | null };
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
  reuse: Map<string, Reuse>;
  elements?: ElementStyles | undefined;
  /** CSS variable for a Figma variable, by variable ID. Only confirmed matches belong here. */
  tokens: Map<string, { variable: string; value: string }>;
  /** Direction of the page the element will be placed in. */
  documentDirection?: 'rtl' | 'ltr' | undefined;
  /** The font every text of a page has unless told otherwise. */
  pageFont?: string | null | undefined;
  /** What clicks do, by layer. */
  acts?: ReadonlyMap<string, Act[]> | undefined;
}
export interface Tree { root: ElementNode; decisions: Decision[]; notes: string[]; /** Room for what a phone draws over the page, where the design shows it. */ safeArea: SafeArea | null }

const near = (a: number, b: number, t = 0.5) => Math.abs(a - b) <= t;
const px = (v: number) => (Math.abs(v) < 0.0005 ? '0' : `${Math.round(v * 1000) / 1000}px`);
const num = (s: string | undefined) => parseFloat(s ?? '0') || 0;
const isVector = (n: DesignNode) => n.assets.some((a) => a.kind === 'vector');
const isIcon = (n: DesignNode) => n.inferences.some((i) => i.property === 'role' && i.value === 'icon');
const shown = (n: DesignNode) => n.effectiveVisible && n.geometry.absoluteBounds !== null;
const flat = (n: DesignNode) => n.nodeType === 'LINE' && Math.abs(n.geometry.rotation ?? 0) < 0.01;

/** A layer and everything in it, in order. */
export const loadNodes = (graph: GraphClient, rootId: string): Promise<Map<string, DesignNode>> => graph.nodes(rootId);
const childrenOf = (n: DesignNode, nodes: Map<string, DesignNode>) => n.childIds.map((c) => nodes.get(c)).filter((c): c is DesignNode => !!c && shown(c));

type Reused = { has(id: string): boolean };
const holds = (n: DesignNode, nodes: Map<string, DesignNode>, reused: Reused): boolean => childrenOf(n, nodes).some((c) => reused.has(c.id) || holds(c, nodes, reused));
/** Drawn as one exported picture, because HTML boxes cannot reproduce it. */
function pictureReason(n: DesignNode, nodes: Map<string, DesignNode>, reused: Reused): string | null {
  if (flat(n)) return null;
  // Icons that the project has itself are not to be drawn into a picture.
  if (isIcon(n) && !holds(n, nodes, reused)) return 'icon';
  if (isVector(n)) return 'vector shape';
  if (childrenOf(n, nodes).some((c) => c.style['isMask'])) return 'contains a mask';
  return null;
}
export const isPicture = (n: DesignNode, nodes: Map<string, DesignNode>, reused: Reused): boolean => pictureReason(n, nodes, reused) !== null;

/** Files that must be exported before {@link buildTree} can refer to them. */
export function assetsNeeded(nodes: Map<string, DesignNode>, rootId: string, reused: ReadonlyMap<string, Pick<Reuse, 'element'>>, device: Pick<Device, 'nodeIds'>): AssetNeed[] {
  const out = new Map<string, AssetNeed>();
  const root = nodes.get(rootId)!;
  const visit = (n: DesignNode) => {
    if (!shown(n) || device.nodeIds.has(n.id)) return;
    const reuse = reused.get(n.id);
    if (reuse) { for (const c of reuse.element?.contents ?? []) if (c.kind !== 'text') visit(nodes.get(c.nodeId)!); return; }
    if (pictureReason(n, nodes, reused)) { out.set(n.id, { kind: 'vector', reference: n.id, name: n.name }); return; }
    for (const f of n.style.fills) if (f.visible && f.image?.imageRef) out.set(f.image.imageRef, { kind: 'image', reference: f.image.imageRef, name: n.name });
    for (const c of childrenOf(n, nodes)) visit(c);
  };
  visit(root);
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
export const find = (e: ElementNode, id: string): ElementNode | null => {
  if (e.ids.includes(id)) return e;
  for (const c of e.children) { const f = typeof c === 'object' ? find(c, id) : null; if (f) return f; }
  return null;
};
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

export const PLACEMENT = ['position', 'left', 'top', 'right', 'bottom', 'flex', 'flex-shrink', 'align-self', 'min-width', 'min-height', 'width', 'height', 'margin', 'z-index'];
const BUTTON_RESET: Css = { margin: '0', padding: '0', border: '0', font: 'inherit', color: 'inherit', 'background-color': 'transparent', 'text-align': 'inherit', cursor: 'pointer' };

const LINK_RESET: Css = { color: 'inherit', 'text-decoration-line': 'none' };
const CONTROL = /button|btn|link|input|field|select|checkbox|radio|switch|toggle|slider/i;
/** The `id` of an element that a link on the page leads to. */
export const anchorOf = (n: Pick<DesignNode, 'name' | 'id'>) => kebab(n.name, `section-${n.id.replace(/\W+/g, '-')}`);

export async function buildTree(input: TreeInput, nodes?: Map<string, DesignNode>): Promise<Tree> {
  const { graph, assets, reuse, tokens } = input;
  const all = new Map(nodes ?? await loadNodes(graph, input.rootId));
  const device = await graph.device(input.rootId);
  let root = all.get(input.rootId)!;
  const decisions: Decision[] = [];
  if (device.corners) {
    // The glass is round and throws a shadow, not the page behind it.
    root = { ...root, style: { ...root.style, cornerRadii: null, effects: root.style.effects.filter((e) => e.kind !== 'drop_shadow') } };
    all.set(root.id, root);
    decisions.push({ nodeId: root.id, choice: 'square corners', reason: `the frame has the size of a phone's screen, whose corners are rounded by ${px(device.corners[0])}; a page has none of its own`, confidence: 0.7 });
  }
  const notes: string[] = [];
  const cssOf = new Map(await Promise.all([...all.values()].filter(shown).map(async (n) => [n.id, await graph.css(n.id)] as const)));
  if (device.corners) {
    const css = cssOf.get(root.id)!.declarations;
    delete css['border-radius'];
    const inner = splitLayers(css['box-shadow'] ?? '').filter((l) => /\binset\b/.test(l));
    if (inner.length) css['box-shadow'] = inner.join(', '); else delete css['box-shadow'];
  }
  const room = roomFor(device, all, root.geometry.absoluteBounds!);
  for (const p of device.parts) decisions.push({ nodeId: p.nodeIds[0]!, choice: `left out: ${DEVICE_PARTS[p.kind]}`, reason: `recognised by ${p.why}. ${p.kind === 'browser-bar' ? 'The browser' : 'The device'} draws it, not the page${p.edge ? `, which keeps clear of it with env(safe-area-inset-${p.edge})` : ''}`, confidence: p.confidence });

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
      anchor(n, parent, css, w ?? [0, 0, 0, 0]);
    }
    if (parent.layout.itemSpacing < 0 && css['position'] !== 'absolute' && childrenOf(parent, all).find((c) => !c.layout.absoluteInAutoLayout) !== n) {
      css['margin'] = parent.layout.mode === 'horizontal' ? `0 0 0 ${px(parent.layout.itemSpacing)}` : `${px(parent.layout.itemSpacing)} 0 0`;
    }
  };

  /** Holds on to the side it is fixed to in the design. */
  const anchor = (n: DesignNode, parent: DesignNode, css: Css, border: [number, number, number, number]) => {
    const [b, p] = [n.geometry.absoluteBounds!, parent.geometry.absoluteBounds!];
    if (css['transform'] || css['transform-origin'] || Math.abs(n.geometry.rotation ?? 0) > 0.01) return;
    const [across, down] = (n.geometry['constraints'] as [string, string] | null) ?? ['left', 'top'];
    const [left, right, bottom] = [b.x - p.x, p.x + p.width - b.x - b.width, p.y + p.height - b.y - b.height];
    // "Left" is also what a layer has when nobody chose. One that sits at the other edge of a screen belongs there.
    const guessed = across === 'left' && p.width >= 300 && right >= 0 && right <= 32 && left > right * 2 + 32;
    if (across === 'right' || guessed) {
      delete css['left'];
      css['right'] = px(right - border[1]);
      if (guessed) decisions.push({ nodeId: n.id, choice: `right: ${css['right']}`, reason: `it stands ${px(right)} from the right edge and ${px(left)} from the left one; the design does not fix it to either`, confidence: 0.6 });
    }
    if (down === 'bottom') { delete css['top']; css['bottom'] = px(bottom - border[2]); }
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
    // Figma has a character of its own for Shift+Enter, which no browser breaks a line at.
    const broken = (s: string) => s.replace(/[\u2028\u2029]/g, '\n');
    const multiline = broken(t.characters).includes('\n');
    // Browsers and Figma round text widths differently; a hugging line must not wrap for it.
    if (t.autoResize === 'width_and_height') css['white-space'] = multiline ? 'pre' : 'nowrap';
    else if (multiline) css['white-space'] = 'pre-line';
    if (t.truncation && t.maxLines && t.maxLines > 1) Object.assign(css, { display: '-webkit-box', '-webkit-box-orient': 'vertical', '-webkit-line-clamp': String(t.maxLines) });
    else if (t.truncation) css['white-space'] = 'nowrap';
    const vertical = t['alignVertical'];
    if (t.autoResize === 'none' && (vertical === 'center' || vertical === 'bottom')) Object.assign(css, { display: 'flex', 'flex-direction': 'column', 'justify-content': vertical === 'center' ? 'center' : 'flex-end' });
    if (multiline && Number(t['paragraphSpacing']) > 0) notes.push(`${n.id}: paragraph spacing of ${String(t['paragraphSpacing'])}px is not reproduced.`);
    if ((t['lines'] as { list: string }[]).some((l) => l.list !== 'none')) notes.push(`${n.id}: it is a list in Figma; its markers are not reproduced.`);
    if (css['font-family'] && input.pageFont) {
      const family = t.base.fontFamily ?? '';
      if (sameFont(family, input.pageFont)) delete css['font-family'];
    }
    const children = t.runs.length <= 1 ? [broken(t.characters)] : t.runs.map((r): ElementNode | string => {
      const c = runCss(r.style, t.base);
      const link = (r.style as { hyperlink?: { url?: string } | null }).hyperlink?.url;
      // The address comes from the design, so only ordinary web links are kept.
      const href = link && /^https?:\/\//i.test(link) ? link : null;
      return Object.keys(c).length || href ? { ids: [], tag: href ? 'a' : 'span', name: 'run', css: c, attrs: href ? { href } : {}, children: [broken(r.text)] } : broken(r.text);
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

  /** Where a component stands is the page's business; how it looks and how tall it is are its own. */
  const placement = (n: DesignNode, parent: DesignNode | null, css: Css, component: Reuse): Css => {
    const out: Css = Object.fromEntries(Object.entries(css).filter(([k]) => PLACEMENT.includes(k) && k !== 'height' && k !== 'min-height'));
    const b = n.geometry.absoluteBounds!;
    // A square of a named size, such as an icon or a badge, says how wide it is by that name.
    if (Math.abs(b.width - b.height) < 1 && Object.keys(component.props).some((p) => /size/i.test(p))) delete out['width'];
    if (out['position'] === 'relative') delete out['position'];
    if (parent && out['position'] === 'absolute') place(n, parent, out);
    if (!component.element) for (const k of ['min-width', 'flex-shrink']) delete out[k];
    return out;
  };
  /** The one colour of a picture, if it has only one. */
  const inkOf = (n: DesignNode): string | null => {
    const inks = new Set<string>();
    const visit = (x: DesignNode) => { if (!shown(x)) return; for (const p of [...x.style.fills, ...x.style.strokes]) if (p.visible && p.opacity > 0) inks.add(p.hex ?? 'other'); for (const c of childrenOf(x, all)) visit(c); };
    visit(n);
    const [ink] = inks;
    return inks.size === 1 && ink?.startsWith('#') ? ink : null;
  };
  /** The value of an attribute that means this colour exactly. Where several do, the one whose name is about such a thing. */
  const colorName = (n: DesignNode, from: AttributeValues | null | undefined, hex: string | null | undefined, about: RegExp): Record<string, string> | null => {
    if (!from || !hex) return null;
    const same = [...from.values].filter(([, v]) => v.toUpperCase() === hex.toUpperCase()).map(([k]) => k);
    const best = same.find((v) => about.test(v)) ?? same[0];
    if (!best) return null;
    if (same.length > 1) decisions.push({ nodeId: n.id, choice: `${from.prop}="${best}"`, reason: `the design only says ${hex}, which ${same.filter((v) => v !== best).slice(0, 4).join(', ')} ${same.length > 2 ? 'are' : 'is'} too`, confidence: about.test(best) ? 0.7 : 0.5 });
    return { [from.prop]: best };
  };
  const INK = /content|text|foreground|\bfg\b|ink|icon/i;

  /** A custom element of the project's design system, with what the design has inside it in the places made for that. */
  const custom = (n: DesignNode, parent: DesignNode | null, component: Reuse, api: NonNullable<Reuse['element']>, css: Css, inElement: boolean): ElementNode => {
    const own = inElement ? {} : placement(n, parent, css, component);
    const attrs = { ...component.props };
    if (api.glyph && !inElement) {
      const { size, color, sizeHook } = input.elements?.icon ?? { size: null, color: null, sizeHook: null };
      const b = n.geometry.absoluteBounds!;
      const named = size && [...size.values].find(([, v]) => near(parseFloat(v), b.width, 0.25))?.[0];
      if (named) attrs[size.prop] = named; else if (sizeHook) own[sizeHook] = px(b.width); else Object.assign(own, { width: px(b.width), height: px(b.height) });
      if (named || sizeHook) delete own['width'];
      const ink = inkOf(n);
      const c = colorName(n, color, ink, INK);
      if (c) Object.assign(attrs, c); else if (ink) own['color'] = ink;
    }
    Object.assign(own, api.styles);
    const only = api.contents.length === 1 && !api.wrap;
    const children = api.contents.flatMap((c): (ElementNode | string)[] => {
      const at: Record<string, string> = c.slot ? { slot: c.slot } : {};
      const child = all.get(c.nodeId)!;
      if (c.kind === 'text') return only && !c.slot ? [c.text!] : [{ ids: [], tag: 'span', name: 'text', css: {}, attrs: at, children: [c.text!] }];
      const e = c.kind === 'image' ? pictureOf(child) : build(child, n, true, true);
      if (!e) return [];
      // The element decides where its parts stand.
      for (const k of ['position', 'left', 'top', 'right', 'bottom', 'flex', 'flex-shrink', 'align-self', 'margin', 'min-width']) delete e.css[k];
      e.attrs = { ...at, ...e.attrs };
      return [e];
    });
    const hasText = (e: ElementNode | string): boolean => (typeof e === 'string' ? !!e.trim() : e.children.some(hasText));
    const inner: (ElementNode | string)[] = api.wrap ? [{ ids: [], tag: api.wrap, name: 'control', css: {}, attrs: api.wrap === 'a' ? { href: '#' } : { type: 'button' }, children }] : children;
    if (api.wrap === 'a') notes.push(`${n.id} "${n.name}": the design does not say where its link leads; it is written as "#".`);
    if (api.label && !children.some(hasText)) {
      const icon = api.contents[0] && all.get(api.contents[0].nodeId);
      attrs[api.label] ??= nameWords(icon?.name ?? n.name).join(' ') || 'button';
      decisions.push({ nodeId: n.id, choice: `${api.label}="${attrs[api.label]}"`, reason: 'it shows no text; the label was taken from its icon\'s layer name', confidence: 0.4 });
    }
    return { ids: [n.id], name: n.name, tag: component.name, css: own, attrs, children: inner, component };
  };
  /** The picture itself, for an element that brings the frame. */
  const pictureOf = (n: DesignNode): ElementNode | null => {
    const image = n.style.fills.find((f) => f.visible && f.image)?.image;
    const file = image?.imageRef ? assets.get(image.imageRef) : undefined;
    if (!file) { notes.push(`${n.id} "${n.name}": its image could not be exported, so it is missing.`); }
    decisions.push({ nodeId: n.id, choice: 'alt=""', reason: 'the design does not describe the picture; write alternative text if it carries meaning', confidence: 0.5 });
    return { ids: [], tag: 'img', name: n.name, css: {}, attrs: { src: file?.url ?? '', alt: '' }, children: [] };
  };

  /** A text in one of the design system's own styles is written with its element. */
  const styledText = (n: DesignNode, css: Css): ElementNode | null => {
    const kit = input.elements?.text;
    const t = n.typography!;
    if (!kit || t.runs.length > 1 || /[\n\u2028\u2029]/.test(t.characters)) return null;
    const known = textStyleValue(n, kit.variant);
    if (!known) return null;
    const { value: variant, style } = known;
    const attrs: Record<string, string> = { [kit.variant.name]: variant };
    const own: Css = Object.fromEntries(Object.entries(css).filter(([k]) => PLACEMENT.includes(k) || ['text-align', 'overflow', 'text-overflow', 'white-space', 'direction', 'display', '-webkit-line-clamp', '-webkit-box-orient'].includes(k)));
    const c = colorName(n, kit.color, t.base.hex, INK);
    if (c) Object.assign(attrs, c); else if (t.base.hex) own['color'] = t.base.hex;
    decisions.push({ nodeId: n.id, choice: `<${kit.name} ${kit.variant.name}="${variant}">`, reason: `its text style in Figma is "${style}"`, confidence: 0.9 });
    delete own['margin'];
    if (own['position'] === 'absolute') place(n, all.get(n.parentId ?? '') ?? null, own);
    return { ids: [n.id], name: n.name, tag: kit.name, css: own, attrs, children: [t.characters], component: { name: kit.name, file: kit.file, isDefault: false, props: attrs, numbers: [], content: null, element: { contents: [], wrap: null, styles: {}, glyph: false, label: null } } };
  };

  const namesButton = (n: DesignNode) => nameWords(`${n.component?.componentSetName ?? n.component?.componentName ?? ''} ${n.name}`).some((w) => w === 'button' || w === 'btn');
  /** Something inside it can be clicked too. A control must not be inside another. */
  const holdsControl = (n: DesignNode): boolean => childrenOf(n, all).some((c) => (reuse.has(c.id) ? CONTROL.test(reuse.get(c.id)!.name) : input.acts?.has(c.id) || namesButton(c) || holdsControl(c)));
  const label = (n: DesignNode, attrs: Record<string, string>, icon: DesignNode | undefined) => {
    attrs['aria-label'] = nameWords(icon?.name ?? n.name).join(' ') || 'button';
    decisions.push({ nodeId: n.id, choice: `aria-label="${attrs['aria-label']}"`, reason: 'the button shows no text; the label was taken from its icon\'s layer name', confidence: 0.4 });
  };
  const hasText = (e: ElementNode | string): boolean => (typeof e === 'string' ? !!e.trim() : e.children.some(hasText) || (!!e.component && !e.component.element?.glyph));
  const reset = (css: Css, link: boolean) => {
    for (const [k, v] of Object.entries(link ? LINK_RESET : BUTTON_RESET)) if (!(k === 'border' && css['border-width'])) css[k] ??= v;
  };

  const build = (n: DesignNode, parent: DesignNode | null, inButton: boolean, inElement = false): ElementNode => {
    const acts = input.acts?.get(n.id);
    if (!acts || inButton) return draw(n, parent, inButton, inElement);
    const b = n.geometry.absoluteBounds!;
    // A click anywhere on a screen is how prototypes go on, not something a page does.
    if (!parent && b.width >= 320 && b.height >= 560) return draw(n, parent, inButton, inElement);
    const link = acts.find((a) => a.kind === 'link' || a.kind === 'scroll');
    const href = link?.kind === 'link' ? link.href : link ? `#${anchorOf(all.get((link as { nodeId: string }).nodeId)!)}` : null;
    const outside: Record<string, string> = link?.kind === 'link' && link.newTab ? { target: '_blank', rel: 'noreferrer' } : {};
    if (!reuse.has(n.id) && holdsControl(n)) {
      const el = draw(n, parent, inButton, inElement);
      const left = acts.filter((a) => a !== link);
      if (left.length) { el.acts = left; notes.push(`${n.id} "${n.name}": a click on it does something, and it holds other controls, so it cannot be a button itself. Keyboards do not reach it.`); }
      return el;
    }
    const el = draw(n, parent, !reuse.has(n.id), inElement);
    const given: Record<string, string> = href === null ? { type: 'button' } : { href, ...outside };
    const control = { tag: href === null ? 'button' : 'a', acts };
    if (el.component || el.children.some((c) => typeof c === 'object' && c.component && !c.ids.length)) {
      const inner = el.component ? el : el.children.find((c): c is ElementNode => typeof c === 'object' && !!c.component)!;
      const own = acts.filter((a) => a !== link);
      if (href !== null && 'href' in inner.component!.props) { inner.component!.props['href'] = href; inner.attrs['href'] = href; inner.acts = [link!]; }
      if (own.length && inner.component!.takesClick) inner.acts = [...(inner.acts ?? []), ...own];
      return el;
    }
    if (el.tag === 'img') {
      const css: Css = { ...Object.fromEntries(Object.entries(el.css).filter(([k]) => PLACEMENT.includes(k) && k !== 'width' && k !== 'height')) };
      reset(css, href !== null);
      if (href !== null) css['display'] ??= 'block';
      for (const k of Object.keys(el.css)) if (PLACEMENT.includes(k) && k !== 'width' && k !== 'height') delete el.css[k];
      const attrs = { ...given };
      label(n, attrs, n);
      return { ids: [], name: n.name, css, children: [el], ...control, attrs, wraps: [n.id] };
    }
    reset(el.css, href !== null);
    if (href !== null) el.css['display'] ??= 'block';
    const attrs = { ...el.attrs, ...given };
    if (!n.typography && !el.children.some(hasText)) label(n, attrs, childrenOf(n, all)[0]);
    if (href === null) decisions.push({ nodeId: n.id, choice: '<button>', reason: 'the prototype does something when it is clicked', confidence: 0.9 });
    return { ...el, ...control, attrs };
  };

  const draw = (n: DesignNode, parent: DesignNode | null, inButton: boolean, inElement = false): ElementNode => {
    const css: Css = { ...cssOf.get(n.id)!.declarations };
    withoutPaint(css);
    for (const l of pictureReason(n, all, reuse) || reuse.has(n.id) ? [] : cssOf.get(n.id)!.lost) notes.push(`${n.id} "${n.name}": ${l}.`);
    const base = { ids: [n.id], name: n.name, attrs: {} as Record<string, string> };
    const component = reuse.get(n.id);
    if (component?.element) return custom(n, parent, component, component.element, css, inElement);
    if (component) {
      const own = placement(n, parent, css, component);
      if (!Object.keys(own).length || component.takesClass) return { ...base, tag: component.name, css: own, children: [], component };
      // It cannot be told where to stand, so something around it is.
      return { ...base, tag: 'div', css: own, children: [{ ids: [], name: n.name, tag: component.name, css: {}, attrs: {}, children: [], component }] };
    }
    const height = room.get(n.id);
    if (height) return { ...base, name: 'safe-area', tag: 'div', css: { 'flex-shrink': '0', height }, attrs: { 'aria-hidden': 'true' }, children: [] };

    const picture = pictureReason(n, all, reuse);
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

    if (css['overflow'] === 'hidden' && !n.typography && !cutsOff(n, all)) delete css['overflow'];
    stroke(n, css);
    place(n, parent, css);
    if (n.typography) {
      const plain = { ...css };
      const el = { ...base, css, ...textElement(n, css, inButton) };
      if (el.children.length === 1 && !/^h\d$/.test(el.tag)) { const styled = styledText(n, { ...plain, ...Object.fromEntries(Object.entries(css).filter(([k]) => k === 'white-space')) }); if (styled) return styled; }
      bindTokens(n, css);
      return el;
    }
    const kids = childrenOf(n, all).filter((c) => {
      if (device.nodeIds.has(c.id)) return room.has(c.id);
      if (!paintsNothing(c, all, reuse) || !takesNoRoom(c, n)) return true;
      if (c.style.fills.some((f) => f.visible) || c.childIds.length) decisions.push({ nodeId: c.id, choice: 'left out', reason: `"${c.name}" shows nothing and takes no room`, confidence: 0.9 });
      return false;
    });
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

    const button = !inButton && parent !== null && namesButton(n);
    const children = kids.map((c) => build(c, n, inButton || button));
    if (button) {
      reset(css, false);
      const attrs: Record<string, string> = { type: 'button' };
      if (!children.some(hasText)) label(n, attrs, kids[0]);
      decisions.push({ nodeId: n.id, choice: '<button>', reason: `it is named "${[...new Set([n.name, n.component?.componentSetName ?? n.name])].join('" and "').trim()}"`, confidence: 0.8 });
      return { ...base, tag: 'button', css, attrs, children };
    }
    const el: ElementNode = { ...base, tag: inButton ? 'span' : 'div', css, children };
    return collapse(n, kids, el, css);
  };

  /** A layer that paints nothing and only holds one layer of the same size adds nothing to a page. */
  const collapse = (n: DesignNode, kids: DesignNode[], el: ElementNode, css: Css): ElementNode => {
    const inner = el.children[0];
    if (kids.length !== 1 || typeof inner !== 'object' || (inner.component && !inner.component.element) || inner.tag === 'button' || inner.acts) return el;
    const [a, b] = [n.geometry.absoluteBounds!, kids[0]!.geometry.absoluteBounds!];
    const plain = !n.style.fills.some((f) => f.visible) && !n.style.strokes.some((f) => f.visible) && !n.style.effects.some((e) => e.visible) && n.style.opacity === 1 && !n.style.blendMode
      && !n.style.cornerRadii?.some((r) => r > 0) && Math.abs(n.geometry.rotation ?? 0) < 0.01 && Math.abs(kids[0]!.geometry.rotation ?? 0) < 0.01;
    if (!plain || !(['x', 'y', 'width', 'height'] as const).every((k) => near(a[k], b[k], 0.01))) return el;
    if (inner.component) {
      // It has its own size; only where it stands is taken over.
      const stands = Object.fromEntries(['position', 'left', 'top', 'right', 'bottom', 'flex', 'flex-shrink', 'align-self', 'margin', 'z-index'].flatMap((k) => (css[k] ? [[k, css[k]]] : [])));
      return { ...inner, ids: [...el.ids, ...inner.ids], css: { ...inner.css, ...stands } };
    }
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

  const sizeOf = (e: ElementNode) => all.get(e.ids[0] ?? '')?.geometry.absoluteBounds ?? null;
  /** Sizes and positions that hold on any screen, where the design leaves no doubt about them. */
  const settle = (tree: ElementNode) => {
    const b = root.geometry.absoluteBounds!;
    // A frame as large as a screen stands for one.
    if ((root.nodeType === 'FRAME' || device.parts.length) && b.width >= 320 && b.height >= 560 && tree.css['width'] === px(b.width)) {
      tree.css['width'] = '100%';
      const flows = root.layout.mode !== 'none';
      if (tree.css['height'] === px(b.height)) { delete tree.css['height']; tree.css['min-height'] = flows && b.height <= 1200 ? '100dvh' : px(b.height); }
      decisions.push({ nodeId: root.id, choice: `as wide as the page${flows ? ' and at least as tall as the screen' : ''}`, reason: `the frame is ${Math.round(b.width)} × ${Math.round(b.height)}, the size of a screen; how it behaves at other sizes is inferred`, confidence: 0.7 });
    }
    fillParents(tree, b, true, sizeOf);
    const unpin = (e: ElementNode) => {
      const kids = elementsIn(e);
      kids.forEach((k, i) => {
        if (k.css['position'] === 'relative' && !elementsIn(k).some((c) => c.css['position'] === 'absolute')) {
          const mine = sizeOf(k);
          // It only had to be lifted above what lies under it.
          if (!kids.slice(0, i).some((o) => { const other = sizeOf(o); return o.css['position'] === 'absolute' && other && mine && overlaps(other, mine); })) delete k.css['position'];
        }
        unpin(k);
      });
    };
    unpin(tree);
    dropIdle(tree);
  };
  const tree = build(root, null, false);
  for (const a of [...(input.acts?.values() ?? [])].flat()) if (a.kind === 'scroll') { const to = find(tree, a.nodeId); if (to) to.attrs['id'] = anchorOf(all.get(a.nodeId)!); }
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
  // A page that reads from right to left is written in that order. Elsewhere, such rows are the exception and say so.
  if (input.documentDirection === 'rtl' && hasRtl(tree)) readFromRight(tree, (e) => setDirections(e, 'rtl'));
  else if (input.documentDirection === 'rtl' || hasRtl(tree)) setDirections(tree, null);
  settle(tree);
  keepToTheBars(tree, device, all, sizeOf);
  const tidyUp = (e: ElementNode) => {
    for (const [k, v] of [['flex-direction', 'row'], ['justify-content', 'flex-start']] as const) if (e.css[k] === v) delete e.css[k];
    // One line that is as wide as its text looks the same on either side.
    if (input.documentDirection !== 'rtl' && !e.component && e.css['text-align'] === 'left' && e.css['white-space'] === 'nowrap' && !e.css['width'] && !e.css['flex'] && e.css['align-self'] !== 'stretch') delete e.css['text-align'];
    for (const id of e.ids) for (const [k, v] of Object.entries(literals.get(id) ?? {})) if (e.css[k]?.includes('var(')) (e.plain ??= {})[k] ??= v;
    elementsIn(e).forEach(tidyUp);
  };
  tidyUp(tree);
  return { root: tree, decisions, notes: [...new Set(notes)], safeArea: device.top || device.bottom ? { top: device.top, bottom: device.bottom, nodeIds: device.parts.flatMap((p) => (p.edge ? p.nodeIds : [])) } : null };
}
