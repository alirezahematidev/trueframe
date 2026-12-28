import type { Device, DesignNode, DevicePart, Rect } from '@pixelforge/shared-types';
import type { Css, ElementNode, Reuse } from './tree.ts';

/** Room for what a phone or a browser draws at the edges of the page. */
export interface SafeArea { top: number; bottom: number; /** Layers that stand for them. */ nodeIds: string[] }

const box = (n: DesignNode) => n.geometry.absoluteBounds;
const shown = (n: DesignNode) => n.effectiveVisible && box(n) !== null;
const clear = (hex: string | null | undefined) => !!hex && /^#[0-9a-f]{6}00$/i.test(hex);
const px = (s: string | undefined) => (s && /^-?[\d.]+px$/.test(s) ? parseFloat(s) : s === '0' ? 0 : null);
const near = (a: number, b: number, t = 0.5) => Math.abs(a - b) <= t;
export const elementsIn = (e: ElementNode) => e.children.filter((c): c is ElementNode => typeof c === 'object');

/** Whether a layer and all in it leave no trace in a picture: a touch area, an empty wrapper, a paint of no opacity. */
export function paintsNothing(n: DesignNode, nodes: Map<string, DesignNode>, reused: ReadonlyMap<string, unknown>): boolean {
  if (!shown(n) || n.style.opacity === 0) return true;
  if (reused.has(n.id)) return false;
  if (n.typography) return !n.typography.characters.trim();
  const paint = (p: { visible: boolean; opacity: number; hex?: string | null }) => p.visible && p.opacity > 0 && !clear(p.hex);
  if (n.style.fills.some(paint) || n.style.effects.some((e) => e.visible)) return false;
  if (n.style.strokes.some(paint) && (n.style.strokeWeights?.some((w) => w > 0) ?? true)) return false;
  return n.childIds.every((id) => { const c = nodes.get(id); return !c || paintsNothing(c, nodes, reused); });
}
/** Whether something can be left out without anything else moving. */
export function takesNoRoom(n: DesignNode, parent: DesignNode | null): boolean {
  if (!parent || parent.layout.mode === 'none' || n.layout.absoluteInAutoLayout) return true;
  const b = box(n)!;
  return parent.layout.itemSpacing === 0 && (parent.layout.mode === 'horizontal' ? b.width : b.height) < 0.5;
}

const inFlow = (n: DesignNode, nodes: ReadonlyMap<string, DesignNode>) => (nodes.get(n.parentId ?? '')?.layout.mode ?? 'none') !== 'none' && !n.layout.absoluteInAutoLayout;
/**
 * The height that what a device draws has on the page, for each of its layers that stands in a row or column with others.
 * It is what the device says it needs, which is nothing where it draws nothing. The other layers leave no trace.
 */
export function roomFor(device: Device, nodes: ReadonlyMap<string, DesignNode>, screen: Rect): Map<string, string> {
  const out = new Map<string, string>();
  for (const edge of ['top', 'bottom'] as const) {
    const total = device[edge];
    const groups = new Map<string, { part: DevicePart; n: DesignNode }[]>();
    for (const part of device.parts) if (part.edge === edge) for (const id of part.nodeIds) {
      const n = nodes.get(id)!;
      if (inFlow(n, nodes)) groups.set(n.parentId!, [...(groups.get(n.parentId!) ?? []), { part, n }]);
    }
    for (const group of groups.values()) {
      const reach = Math.max(...group.map((g) => g.part.reach));
      // What the frame leaves free between them and the edge is there already.
      const free = Math.max(0, Math.min(...group.map(({ n }) => (edge === 'top' ? box(n)!.y - screen.y : screen.y + screen.height - box(n)!.y - box(n)!.height))));
      const inset = `env(safe-area-inset-${edge})`;
      const all = reach >= total - 1 ? inset : `min(${inset}, ${round(reach)}px)`;
      out.set(group[0]!.n.id, free > 0.5 ? `calc(${all} - ${round(free)}px)` : all);
    }
  }
  return out;
}
const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * What the design puts at a fixed distance below a status bar, or above a home indicator, is to keep that distance to the
 * bar, not to the edge: without a bar it would leave a gap. The numbers stay those of the design where the bar is as large.
 */
export function keepToTheBars(tree: ElementNode, device: Device, nodes: ReadonlyMap<string, DesignNode>, sizeOf: (e: ElementNode) => Rect | null): void {
  const screen = sizeOf(tree);
  if (!screen) return;
  const pathTo = (e: ElementNode, id: string): ElementNode[] | null => { if (e.ids.includes(id)) return [e]; for (const c of elementsIn(e)) { const p = pathTo(c, id); if (p) return [e, ...p]; } return null; };
  const done = new Set<string>();
  for (const part of device.parts) {
    const { edge } = part;
    const first = nodes.get(part.nodeIds[0]!)!;
    if (!edge || done.has(`${edge} ${first.parentId}`)) continue;
    done.add(`${edge} ${first.parentId}`);
    const path = pathTo(tree, first.parentId ?? '')?.reverse() ?? [];
    const inset = `env(safe-area-inset-${edge})`;
    /** The same length, of which `by` is up to the device. The other edge may have taken its part already. */
    const less = (v: string | undefined, by: number): string | null => {
      const m = /^calc\((env\([\w-]+\)) ([+-]) ([\d.]+)px\)$/.exec(v ?? '');
      const p = m ? Number(`${m[2]}${m[3]}`) : px(v);
      if (p === null || m?.[1] === inset) return null;
      const rest = round(p - by);
      const bars = `${m ? `${m[1]} + ` : ''}${inset}`;
      return rest ? `calc(${bars} ${rest < 0 ? '-' : '+'} ${Math.abs(rest)}px)` : m ? `calc(${bars})` : bars;
    };
    for (const [i, host] of path.entries()) {
      const b = sizeOf(host);
      if (!b) break;
      const away = edge === 'top' ? b.y - screen.y : screen.y + screen.height - b.y - b.height;
      const by = device[edge] - away;
      if (Math.abs(away) > 1 || by <= 1) break;
      const inside = path[i - 1];
      for (const k of elementsIn(host)) {
        if (k === inside || k.css['position'] !== 'absolute' || k.name === 'safe-area') continue;
        const at = px(k.css[edge]);
        if (at !== null && at >= by - 1) { k.css[edge] = less(k.css[edge], by)!; continue; }
        // What begins at the edge and goes on beyond the bar gets shorter with it. What covers all is as tall as all.
        const size = sizeOf(k);
        const start = size && (edge === 'top' ? size.y - b.y : b.y + b.height - size.y - size.height);
        if (size && Math.abs(start!) <= 1 && size.height > by + 1 && !k.css['transform']) k.css['height'] = less(k.css['height'], by) ?? k.css['height'] ?? '';
        if (!k.css['height']) delete k.css['height'];
      }
      if (b.height > by + 1) for (const p of ['height', 'min-height']) { const v = less(host.css[p], by); if (v) host.css[p] = v; }
      // Laid over the rest, it moves nothing outside itself.
      const outer = path[i + 1];
      const node = nodes.get(host.ids[0] ?? '');
      if (!outer || !node || (host.css['position'] === 'absolute' && inFlowOf(outer, nodes))) break;
    }
  }
}
/** Whether the layers in it follow each other by themselves. */
const inFlowOf = (e: ElementNode, nodes: ReadonlyMap<string, DesignNode>) => e.ids.some((id) => (nodes.get(id)?.layout.mode ?? 'none') !== 'none');

/** Whether something in it is cut off at its edge. */
export function cutsOff(n: DesignNode, nodes: Map<string, DesignNode>): boolean {
  if (n.style.cornerRadii?.some((r) => r > 0)) return true;
  const o = box(n)!;
  const outside = (id: string): boolean => {
    const c = nodes.get(id);
    if (!c || !shown(c)) return false;
    const b = (c.geometry.renderBounds ?? box(c))!;
    return b.x < o.x - 0.5 || b.y < o.y - 0.5 || b.x + b.width > o.x + o.width + 0.5 || b.y + b.height > o.y + o.height + 0.5 || c.childIds.some(outside);
  };
  return n.childIds.some(outside);
}
export const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const RTL_LETTER = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const textOf = (e: ElementNode | string): string => (typeof e === 'string' ? e : e.children.map(textOf).join(''));
/** Drawn the same in a right-to-left paragraph: a word or a number with nothing around it whose side depends on the direction. */
const sameEitherWay = (s: string) => /^[A-Za-z0-9]([\w\s'’-]*[A-Za-z][\w\s'’-]*)?[A-Za-z0-9]?$/.test(s) || /^[\d\u06f0-\u06f9\u0660-\u0669]([\d.,:٫٬\u06f0-\u06f9\u0660-\u0669]*[\d\u06f0-\u06f9\u0660-\u0669])?$/.test(s);
const FLIP: Record<string, string> = { 'flex-start': 'flex-end', 'flex-end': 'flex-start' };

/**
 * Writes a page that reads from right to left the way such pages are written: every row in reading order, with
 * nothing pinned to the other direction. It is drawn as in Figma, whose rows always run from left to right.
 * Returns false for what cannot be turned around without moving something; that part is to stay as it is.
 */
export function readFromRight(e: ElementNode, pin: (e: ElementNode) => void): void {
  if (e.tag === 'img') return;
  if (e.component && !e.component.element) return;
  const css = e.css;
  if (e.children.some((c) => typeof c === 'string')) {
    const text = textOf(e);
    if (RTL_LETTER.test(text) || sameEitherWay(text.trim())) delete css['direction']; else css['direction'] = 'ltr';
    const start = css['direction'] === 'ltr' ? 'left' : 'right';
    const hugs = !css['width'] && !css['flex'] && css['align-self'] !== 'stretch';
    if (css['text-align'] === start || (hugs && !textOf(e).includes('\n') && css['text-align'] !== 'justify')) delete css['text-align'];
    return;
  }
  if (e.component) { for (const c of elementsIn(e)) readFromRight(c, pin); return; }
  const kids = elementsIn(e);
  const flows = (c: ElementNode | string) => typeof c === 'string' || c.css['position'] !== 'absolute';
  const row = css['display'] === 'flex' && css['flex-direction'] !== 'column';
  // Lines fill from one side, and what overlaps is stacked in its order: neither survives being turned around.
  if (css['display'] === 'grid' || (row && kids.filter(flows).length > 1 && (css['flex-wrap'] === 'wrap' || kids.some((k) => flows(k) && k.css['margin']?.includes('-'))))) { pin(e); return; }
  delete css['direction'];
  if (row) {
    const first = e.children.findIndex(flows);
    // Layers behind the row stay first; only what flows is put in reading order.
    if (first >= 0) e.children = [...e.children.slice(0, first), ...e.children.slice(first).filter(flows).reverse(), ...e.children.slice(first).filter((c) => !flows(c))];
    const j = css['justify-content'];
    if (j) css['justify-content'] = FLIP[j] ?? j;
  } else if (css['display'] === 'flex') {
    const a = css['align-items'];
    if (a) css['align-items'] = FLIP[a] ?? a;
    for (const k of kids) { const s = k.css['align-self']; if (s) k.css['align-self'] = FLIP[s] ?? s; }
  }
  for (const k of kids) readFromRight(k, pin);
}

const sides = (v: string | undefined): [number, number, number, number] => { const p = (v ?? '0').split(/\s+/).map((x) => px(x) ?? 0); return [p[0]!, p[1] ?? p[0]!, p[2] ?? p[0]!, p[3] ?? p[1] ?? p[0]!]; };
/** What fills its parent in the design is told to fill it, so that it still does on another screen. */
export function fillParents(e: ElementNode, size: Rect | null, definite: boolean, sizeOf: (e: ElementNode) => Rect | null): void {
  const pad = sides(e.css['padding']);
  const edge = sides(e.css['border-width']);
  for (const k of elementsIn(e)) {
    const own = sizeOf(k);
    const css = k.css;
    const [w, h] = [px(css['width']), px(css['height'])];
    const absolute = css['position'] === 'absolute';
    const turned = !!css['transform'];
    if (size && (definite || absolute) && !turned && w !== null && !e.component) {
      const room = size.width - edge[1] - edge[3] - (absolute ? 0 : pad[1] + pad[3]);
      if (near(w, room) && (!absolute || px(css['left']) === 0)) css['width'] = '100%';
    }
    if (size && absolute && !turned && css['width'] === '100%' && h !== null && px(css['top']) === 0 && near(h, size.height - edge[0] - edge[2]) && !e.component) css['height'] = '100%';
    if (css['aspect-ratio'] && w !== null && h !== null) {
      const ratio = parseFloat(css['aspect-ratio']);
      // The height follows from the width, if the design keeps to its own ratio.
      if (css['width'] === '100%' && !absolute && near(w / ratio, h)) delete css['height']; else delete css['aspect-ratio'];
    }
    if (css['height'] === '100%' && css['width'] === '100%' && absolute) {
      for (const p of ['left', 'top']) delete css[p];
      css['inset'] = '0';
      if (k.tag !== 'img') { delete css['width']; delete css['height']; }
    } else if (absolute && css['width'] === '100%' && px(css['left']) === 0 && k.tag !== 'img') {
      css['right'] = '0';
      delete css['width'];
    }
    const wide = css['width'] === '100%' || css['inset'] === '0' || css['right'] === '0' || px(css['width']) !== null || (definite && (css['align-self'] === 'stretch' || !!css['flex']));
    fillParents(k, own, wide, sizeOf);
  }
}

/** Drops what has no effect where it stands: the order in a box as large as what is in it, or that something may not shrink where nothing is short of room. */
export function dropIdle(e: ElementNode, inside: 'row' | 'column' | null = null): void {
  const css = e.css;
  const flex = css['display'] === 'flex';
  const column = css['flex-direction'] === 'column';
  const kids = elementsIn(e);
  const absolute = css['position'] === 'absolute';
  const spans = (from: string, to: string) => css['inset'] !== undefined || (css[from] !== undefined && css[to] !== undefined);
  const wide = !!css['width'] || !!css['min-width'] || spans('left', 'right') || (!absolute && (inside === null || (inside === 'column' ? css['align-self'] === 'stretch' : !!css['flex'])));
  const tall = !!css['height'] || !!css['min-height'] || spans('top', 'bottom') || (!absolute && (inside === 'row' ? css['align-self'] === 'stretch' : inside === 'column' && !!css['flex']));
  if (flex && !(column ? tall : wide)) delete css['justify-content'];
  // Nothing in it and nothing on it: it only keeps other things apart.
  if (flex && !e.children.length && !css['background-color'] && !css['background-image']) for (const k of ['display', 'flex-direction', 'justify-content', 'align-items', 'gap']) delete css[k];
  if (flex) {
    const flowing = kids.filter((k) => k.css['position'] !== 'absolute');
    const fixed = (k: ElementNode) => px(k.css[column ? 'height' : 'width']) !== null || !!k.component?.element?.glyph;
    if (column ? !css['height'] : !wide || flowing.every(fixed)) for (const k of flowing) delete k.css['flex-shrink'];
  }
  // From the inside out: what holds nothing but room is empty itself by now.
  for (const k of elementsIn(e)) dropIdle(k, flex ? (column ? 'column' : 'row') : null);
  // Room at the end of a line, with nothing after it to keep away, is there without a box for it.
  if (flex && (column ? tall : wide) && [undefined, 'flex-start'].includes(css['justify-content']) && css['flex-wrap'] !== 'wrap') {
    const last = kids.filter((k) => k.css['position'] !== 'absolute').at(-1);
    const only = ['flex', 'flex-shrink', 'min-width', 'min-height', 'align-self'];
    const idle = (k: ElementNode | string): boolean => typeof k !== 'string' && k.tag === 'div' && !k.component && !Object.keys(k.attrs).length && Object.keys(k.css).every((p) => only.includes(p)) && k.children.every(idle);
    if (last && idle(last) && !kids.some((k) => k !== last && k.css['flex']) && e.children.filter((c) => c !== last).length) e.children = e.children.filter((c) => c !== last);
  }
}

/** Family names differ by an ending between a font's files and its designs: IRANYekan and IRANYekanX. */
export function sameFont(a: string, b: string): boolean {
  const [x, y] = [a, b].map((s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')) as [string, string];
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return short.length >= 4 && long.startsWith(short) && /^(x|vf|var|variable|web|fanum|pro|std)+$/.test(long.slice(short.length));
}
export const withoutPaint = (css: Css): void => {
  if (clear(css['background-color'])) delete css['background-color'];
  if (clear(css['border-color'])) for (const k of ['border-color', 'border-style', 'border-width']) delete css[k];
};
export type { Reuse };
