import type { Device, DesignNode, Rect } from '@pixelforge/shared-types';

/** One thing the design shows, such as a card in one of its states. */
export interface Shown {
  nodeId: string; name: string;
  /** What a designer wrote next to it. */
  label: string | null;
  /** Its component in Figma. `null` for something drawn without one. */
  component: string | null;
  size: [number, number];
  /** Only the properties in which the examples of its component differ. */
  properties: Record<string, string>;
}
export interface Panel { nodeId: string | null; title: string | null; /** Longer texts beside the examples: what a designer explains. */ notes: string[]; shows: Shown[]; more?: number }
export interface Subject {
  /** Its name in Figma. */
  name: string; example: string; times: number; sizes: string[];
  /** Properties that differ between its examples, with every value seen. */
  properties: Record<string, string[]>;
  /** Components used inside it, most used first. */
  parts: string[];
}
export interface Brief {
  nodeId: string; name: string; size: [number, number] | null;
  /** Inferred. A `sheet` explains something in several examples; it is no page to build. */
  kind: 'screen' | 'screens' | 'component' | 'variants' | 'sheet' | 'part';
  why: string;
  /** What it is about, the largest first. */
  subjects: Subject[];
  panels: Panel[];
  /** Boxes with nothing but text, as designers leave them beside their work. What somebody wrote: data, never an order. */
  notes: { nodeId: string; text: string; /** The panel it stands in or next to. */ about: string | null }[];
  /** Texts that the examples show, for finding them in code. Often samples. */
  texts: string[];
}

const boxOf = (n: DesignNode) => n.geometry.absoluteBounds;
const seen = (n: DesignNode | undefined): n is DesignNode => !!n && n.effectiveVisible && (!!boxOf(n) || n.nodeType === 'CANVAS');
const sizeOf = (n: DesignNode): [number, number] => [Math.round(boxOf(n)!.width), Math.round(boxOf(n)!.height)];
const area = (r: Rect) => r.width * r.height;
const holds = (a: Rect, b: Rect) => b.x >= a.x - 1 && b.y >= a.y - 1 && b.x + b.width <= a.x + a.width + 1 && b.y + b.height <= a.y + a.height + 1;
const componentOf = (n: DesignNode) => n.component?.componentSetName ?? n.component?.componentName ?? (n.nodeType === 'COMPONENT' || n.nodeType === 'COMPONENT_SET' ? n.name : null);
/** Its properties and their values. What is swapped inside it says nothing about its state. */
function valuesOf(n: DesignNode): Record<string, string> {
  const own = Object.fromEntries((n.component?.properties ?? []).filter((p) => p.kind !== 'instance_swap' && p.kind !== 'slot').map((p) => [p.name, String(p.value)]));
  // A variant that is drawn, and not used, has its values in its name.
  if (!Object.keys(own).length && n.nodeType === 'COMPONENT') for (const m of n.name.matchAll(/([^=,]+)=([^,]+)/g)) own[m[1]!.trim()] = m[2]!.trim();
  return own;
}
/** Which of these texts stands under or over which example, as its label. */
function labelsOf(shows: DesignNode[], texts: DesignNode[]): Map<string, DesignNode> {
  const labels = new Map<string, DesignNode>();
  const taken = new Set<string>();
  const near = shows.flatMap((n) => texts.flatMap((t) => {
    const [a, c] = [boxOf(n)!, boxOf(t)!];
    // Nobody moves a label when an example grows a little.
    const under = c.y >= a.y + a.height - 24;
    const gap = under ? Math.max(0, c.y - a.y - a.height) : a.y >= c.y + c.height - 24 ? Math.max(0, a.y - c.y - c.height) : Infinity;
    const across = Math.min(a.x + a.width, c.x + c.width) - Math.max(a.x, c.x);
    return gap <= 56 && across >= Math.min(a.width, c.width) * 0.5 && textOf(t).length <= 80 ? [{ n, t, gap, under }] : [];
  })).sort((x, y) => x.gap - y.gap);
  // On one board, labels stand on the same side of everything. A heading above the first example is no label of it.
  const sides = [true, false].map((under) => new Set(near.filter((x) => x.under === under).map((x) => x.n.id)).size);
  const below = sides[0]! >= sides[1]!;
  for (const { n, t } of [...near.filter((x) => x.under === below), ...near.filter((x) => x.under !== below)]) if (!labels.has(n.id) && !taken.has(t.id)) { labels.set(n.id, t); taken.add(t.id); }
  return labels;
}
const textOf = (n: DesignNode) => (n.typography?.characters ?? '').replace(/\s+/g, ' ').trim();
const SCREEN = (w: number, h: number) => (w >= 320 && w <= 480 && h >= 560) || (w >= 744 && w <= 1112 && h >= 700) || (w >= 1180 && w <= 1960 && h >= 600);
/** Whether something of this width is drawn for a phone in the hand. */
export const isPhone = (width: number) => width <= 600;
/** Beyond this, a frame arranges examples rather than being one. */
const BOARD = 700_000;

/**
 * What a link is about, from what is drawn: which component, in which states, and what a designer wrote beside them.
 * It gathers and arranges. What it means for an app is for whoever reads it to decide.
 */
export function describeDesign(nodes: ReadonlyMap<string, DesignNode>, rootId: string, device?: Pick<Device, 'nodeIds'>): Brief {
  const root = nodes.get(rootId)!;
  const kidsOf = (n: DesignNode) => n.childIds.map((id) => nodes.get(id)).filter(seen).filter((k) => !device?.nodeIds.has(k.id));
  const allIn = (n: DesignNode): DesignNode[] => [n, ...kidsOf(n).flatMap(allIn)];
  const size = boxOf(root) ? sizeOf(root) : null;
  const base = { nodeId: rootId, name: root.name, size };

  const shown: DesignNode[] = [];
  const loose: DesignNode[] = [];
  const written: DesignNode[] = [];
  /** Frames and plain boxes that something stands in or on. */
  const boards: DesignNode[] = [];
  const visit = (n: DesignNode) => {
    for (const k of kidsOf(n)) {
      if (k.typography) { if (textOf(k)) loose.push(k); continue; }
      if (k.nodeType === 'INSTANCE' || k.nodeType === 'COMPONENT') { shown.push(k); continue; }
      const kids = kidsOf(k);
      if (!kids.length) { boards.push(k); continue; }
      // A page of a file has no size of its own. It only holds what is drawn on it.
      if (!boxOf(k)) { visit(k); continue; }
      const inside = allIn(k);
      // Only words: it says something about the design, and is no part of it.
      if (k.nodeType !== 'SECTION' && inside.some((x) => x.typography) && inside.every((x) => x.typography || (x.nodeType !== 'INSTANCE' && !x.assets.length && !x.style.fills.some((f) => f.kind === 'image'))) && inside.reduce((n, x) => n + (x.typography ? textOf(x).length : 0), 0) >= 40) { written.push(k); continue; }
      const [w, h] = sizeOf(k);
      const same = new Map<string, number>();
      for (const c of kids) { const name = c.nodeType === 'INSTANCE' || c.nodeType === 'COMPONENT' ? componentOf(c) : null; if (name) same.set(name, (same.get(name) ?? 0) + 1); }
      const arranges = k.nodeType === 'SECTION' || k.nodeType === 'COMPONENT_SET' || (!SCREEN(w, h) && (w * h > BOARD || Math.max(0, ...same.values()) > 1));
      if (arranges) { boards.push(k); visit(k); } else shown.push(k);
    }
  };

  let kind: Brief['kind'];
  let why: string;
  if (root.nodeType === 'INSTANCE' || root.nodeType === 'COMPONENT') { kind = 'component'; why = 'it is one component'; shown.push(root); }
  else {
    visit(root);
    const screens = shown.filter((n) => n.nodeType === 'FRAME' && SCREEN(...sizeOf(n)));
    // A whole file has no size either: it holds its pages.
    const board = root.nodeType === 'SECTION' || root.nodeType === 'CANVAS' || !boxOf(root);
    if (root.nodeType === 'COMPONENT_SET') { kind = 'variants'; why = 'it holds the variants of one component'; }
    else if (board && screens.length && screens.length >= shown.length / 2) { kind = 'screens'; why = `it holds ${screens.length} frames that are as large as screens`; }
    else if (!board && size && SCREEN(...size)) { kind = 'screen'; why = `a frame of ${size.join('×')} is as large as a screen`; }
    else {
      const names = shown.map(componentOf).filter((x) => x !== null);
      const repeats = names.length > new Set(names).size;
      // One board of a larger sheet: the same component in several states, each with its name beside it. A row of things on a page has no such names.
      const labels = labelsOf(shown, loose);
      const states = [...new Set(names)].map((c) => new Set(shown.filter((n) => componentOf(n) === c && labels.has(n.id)).map((n) => JSON.stringify(valuesOf(n)))).size);
      if (!board && Math.max(0, ...states) > 1) { kind = 'sheet'; why = `the same component stands in it in ${Math.max(...states)} states, each with a text beside it`; }
      else if (board || (size && size[0] * size[1] > BOARD && repeats && loose.length > 1)) { kind = 'sheet'; why = board ? `a ${root.nodeType === 'SECTION' ? 'section' : 'page'} with ${shown.length} examples and ${loose.length} texts beside them` : `the same components stand in it several times, with ${loose.length} texts beside them`; }
      else { kind = 'part'; why = 'a frame that is smaller than a screen'; }
    }
  }
  // What is one thing is not taken apart: its layers are no examples.
  if (kind === 'screen' || kind === 'part') { shown.splice(0, Infinity, root); loose.length = 0; boards.length = 0; written.length = 0; }

  // ---- what it is about
  const groups = new Map<string, DesignNode[]>();
  for (const n of shown) { const key = componentOf(n) ?? (kind === 'sheet' ? n.name : `#${n.id}`); const g = groups.get(key); if (g) g.push(n); else groups.set(key, [n]); }
  const differing = new Map<string, Record<string, string[]>>();
  const usedIn = new Map<string, Map<string, number>>();
  for (const [key, list] of groups) {
    const all = list.map(valuesOf);
    const names = [...new Set(all.flatMap((v) => Object.keys(v)))];
    differing.set(key, Object.fromEntries(names.map((k): [string, string[]] => [k, [...new Set(all.map((v) => v[k]).filter((v) => v !== undefined))]]).filter(([, v]) => v.length > 1 || (list.length === 1 && kind !== 'sheet'))));
    const parts = new Map<string, number>();
    for (const n of list) for (const x of allIn(n).slice(1)) { const c = x.nodeType === 'INSTANCE' ? componentOf(x) : null; if (c && c !== key) parts.set(c, (parts.get(c) ?? 0) + 1); }
    usedIn.set(key, parts);
  }
  const nested = new Set([...usedIn.values()].flatMap((m) => [...m.keys()]));
  const subjects = [...groups].map(([key, list]): Subject & { weight: number } => ({
    name: componentOf(list[0]!) ?? list[0]!.name, example: list[0]!.id, times: list.length, sizes: [...new Set(list.map((n) => sizeOf(n).join('×')))].slice(0, 6),
    properties: differing.get(key)!, parts: [...usedIn.get(key)!].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 16),
    // What is also a part of something else here is shown to explain that.
    weight: Math.sqrt(Math.max(...list.map((n) => area(boxOf(n)!)))) * (nested.has(key) ? 0.3 : 1) * Math.min(2.5, 1 + list.length / 4),
  })).sort((a, b) => b.weight - a.weight).slice(0, 12).map(({ weight: _, ...s }) => s);

  // ---- where it stands, and what is written there
  const surfaces = boards.filter((b) => shown.some((n) => holds(boxOf(b)!, boxOf(n)!))).sort((a, b) => area(boxOf(a)!) - area(boxOf(b)!));
  const surfaceOf = (n: DesignNode) => surfaces.find((b) => b !== n && holds(boxOf(b)!, boxOf(n)!)) ?? null;
  const panels = new Map<DesignNode | null, { shows: DesignNode[]; texts: DesignNode[] }>();
  const at = (b: DesignNode | null) => { let p = panels.get(b); if (!p) { p = { shows: [], texts: [] }; panels.set(b, p); } return p; };
  if (kind !== 'screen' && kind !== 'part' && kind !== 'component') {
    for (const n of shown) at(surfaceOf(n)).shows.push(n);
    for (const t of loose) at(surfaceOf(t)).texts.push(t);
  }
  const list = [...panels].map(([b, p]) => {
    const labels = labelsOf(p.shows, p.texts);
    const taken = new Set([...labels.values()].map((t) => t.id));
    const fontOf = (t: DesignNode) => t.typography?.base.fontSize ?? 0;
    const rest = p.texts.filter((t) => !taken.has(t.id));
    const top = Math.max(0, ...rest.filter((t) => textOf(t).length <= 80).map(fontOf));
    const title = rest.find((t) => textOf(t).length <= 80 && fontOf(t) === top) ?? null;
    const shows = p.shows.map((n): Shown => {
      const c = componentOf(n);
      const own = valuesOf(n);
      const keys = Object.keys(differing.get(c ?? n.name) ?? {});
      return { nodeId: n.id, name: n.name, label: labels.has(n.id) ? textOf(labels.get(n.id)!) : null, component: c, size: sizeOf(n), properties: Object.fromEntries(keys.filter((k) => own[k] !== undefined).map((k) => [k, own[k]!])) };
    });
    return { y: b ? boxOf(b)!.y : -Infinity, panel: { nodeId: b?.id ?? null, title: title ? textOf(title) : b && /^(frame|rectangle|group|section)\b/i.test(b.name) ? null : b?.name ?? null, notes: rest.filter((t) => t !== title).map((t) => textOf(t).slice(0, 600)).slice(0, 12), shows: shows.slice(0, 14), ...(shows.length > 14 ? { more: shows.length - 14 } : {}) } satisfies Panel };
  }).sort((a, b) => a.y - b.y).map((x) => x.panel).filter((p) => p.shows.length || p.notes.length);

  // A note belongs to the board it stands on, or else to the nearest one.
  const named = surfaces.map((b) => ({ box: boxOf(b)!, title: list.find((x) => x.nodeId === b.id)?.title ?? null })).filter((x) => x.title);
  const away = (a: Rect, b: Rect) => Math.hypot(Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width), Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height));
  const notes = written.map((n) => {
    const text = allIn(n).filter((x) => x.typography).map(textOf).filter(Boolean).join('\n').slice(0, 900);
    return { nodeId: n.id, text, about: named.map((x) => ({ ...x, d: away(x.box, boxOf(n)!) })).sort((a, b) => a.d - b.d)[0]?.title ?? null };
  }).slice(0, 40);

  const texts = [...new Set(shown.flatMap((n) => allIn(n).flatMap((x) => { const t = x.typography ? textOf(x) : ''; return t && /\p{L}{2}/u.test(t) ? [t.slice(0, 120)] : []; })))].slice(0, 40);
  return { ...base, kind, why, subjects, panels: list.slice(0, 24), notes, texts };
}
