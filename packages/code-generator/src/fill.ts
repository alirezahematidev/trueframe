import { fitValue, placeAttributes, words, type ComponentInfo, type Prop } from '@pixelforge/project-analyzer';
import type { DesignNode } from '@pixelforge/shared-types';

/** One thing that goes inside a custom element. */
export interface Content {
  nodeId: string;
  /** `node`: whatever stands for that node elsewhere on a page: an element, a component, or markup. */
  kind: 'text' | 'image' | 'node';
  /** Empty for what simply stands between the tags. */
  slot: string;
  text?: string;
}
export interface Fill {
  props: Record<string, string>;
  contents: Content[];
  /** What the element must have around or as its content, such as `button` for a control that brings its own. */
  wrap: 'button' | 'a' | null;
  /** Why it cannot be filled without losing something of the design. */
  problem: string | null;
}

/** What the values of a component's prop stand for, such as `space-3` for `12px`. Nothing where that is not known. */
export type Scale = (info: ComponentInfo, prop: string, kind: 'color' | 'length', prefer: string) => ReadonlyMap<string, string> | null;

/** The value of a prop that the text style of a layer means: "typography/responsive/body-2 (12,14)" is `body-2`. */
export function textStyleValue(n: DesignNode, prop: Pick<Prop, 'values' | 'takes'>): { value: string; style: string } | null {
  const style = n.style.sharedStyles.find((s) => s.slot === 'text')?.name;
  const last = style?.replace(/\s*\([^()]*\)\s*$/, '').split('/').at(-1)!.trim();
  const value = last && prop.values.length ? fitValue(prop, last) : undefined;
  return value === undefined ? null : { value, style: style! };
}

const shown = (n: DesignNode) => n.effectiveVisible && n.geometry.absoluteBounds !== null;
/** Words that say a layer holds something, not what. */
const HOLDS = new Set(['slot', 'wrapper', 'container', 'icon', 'instance', 'content', 'holder', 'group', 'frame', 'area', 'box']);
const plain = (s: string) => words(s).filter((w) => !HOLDS.has(w)).join('-');
const SIDES: Record<'left' | 'right', { ltr: string[]; rtl: string[] }> = {
  left: { ltr: ['left', 'start', 'prefix', 'leading', 'before'], rtl: ['left', 'end', 'suffix', 'trailing', 'after'] },
  right: { ltr: ['right', 'end', 'suffix', 'trailing', 'after'], rtl: ['right', 'start', 'prefix', 'leading', 'before'] },
};

/**
 * Reads what a design system's component holds in the design, and finds the place for each part of it in the
 * custom element that stands for it. `stands` says which nodes inside are elements or components themselves.
 */
export function fillElement(o: {
  id: string; nodes: Map<string, DesignNode>; info: ComponentInfo; props: Record<string, string>; figmaName: string; rtl: boolean;
  stands: (id: string) => { tag: string } | null; isPicture: (n: DesignNode) => boolean; scale?: Scale | undefined;
}): Fill {
  const { nodes, info } = o;
  const api = info.element!;
  const props = { ...o.props };
  const contents: (Content & { x: number; y: number; bottom: number })[] = [];
  const lost: string[] = [];
  const own = (words(o.figmaName).join('-') || api.base);
  const names = new Map(api.slots.filter((s) => s.name).map((s) => [plain(s.name) || s.name, s.name]));
  const byName = (layer: string): string | undefined => {
    const w = plain(layer);
    if (!w) return undefined;
    const direct = names.get(w);
    if (direct !== undefined) return direct;
    const side = w === 'left' || w === 'l' ? 'left' : w === 'right' || w === 'r' ? 'right' : null;
    return side ? SIDES[side][o.rtl ? 'rtl' : 'ltr'].map((a) => names.get(a)).find((s) => s !== undefined) : undefined;
  };
  /** The nearest layer that is called like a place; else the place that says it takes this tag; else between the tags. */
  const slotFor = (path: string[], tag: string | null): string | null => {
    for (const layer of path.toReversed()) { const s = byName(layer); if (s !== undefined) return s; }
    const takes = tag ? api.slots.find((s) => s.name && new RegExp(`<${tag}[\\s>/]`).test(s.description)) : undefined;
    if (takes) return takes.name;
    return api.slots.some((s) => !s.name) ? '' : null;
  };
  const put = (n: DesignNode, kind: Content['kind'], path: string[], tag: string | null) => {
    const b = n.geometry.absoluteBounds!;
    const slot = slotFor([...path, n.name], tag);
    if (slot !== null) { contents.push({ nodeId: n.id, kind, slot, x: b.x, y: b.y, bottom: b.y + b.height, ...(n.typography ? { text: n.typography.characters } : {}) }); return; }
    if (kind === 'text') {
      // An element without a place for text may take it as an attribute.
      const said = nodes.get(o.id)!.component?.properties.find((p) => p.kind === 'text' && String(p.value) === n.typography!.characters);
      const prop = info.props.find((p) => !(p.name in props) && [said?.name, n.name].some((x) => x && words(x).join('-') === words(p.name).join('-')) && fitValue(p, n.typography!.characters) !== undefined);
      if (prop) props[prop.name] = n.typography!.characters; else lost.push(JSON.stringify(n.typography!.characters.slice(0, 40)));
    } else if (kind === 'image' || (tag && !/icon/.test(tag))) lost.push(`"${n.name}"`);
    // An icon that has no place is one the element draws by itself.
  };

  /** Parts of a component are components too, and say things the whole does not: `Title Row/Left Slot`, a `title` with its text style. */
  const readPart = (n: DesignNode, path: string[]) => {
    const c = n.component;
    if (!c) return;
    const variants = c.properties.filter((p) => p.kind === 'variant');
    const called = info.props.find((p) => words(p.name).join('-') === words(n.name).join('-') && !(p.name in props));
    if (called && variants.length === 1) { const v = fitValue(called, String(variants[0]!.value)); if (v !== undefined) { props[called.name] = v; return; } }
    const name = c.componentSetName ?? c.componentName ?? '';
    if (name.includes('/') && words(name.split('/')[0]!).join('-') === own) {
      const { props: more } = placeAttributes(c.properties, { ...info, props: info.props.filter((p) => !(p.name in props)) });
      Object.assign(props, more);
    }
    const place = slotFor([...path, n.name], null);
    if (place) for (const p of variants) {
      const about = words(p.name).filter((w) => w !== 'text' && w !== place).join('-');
      const prop = info.props.find((x) => !(x.name in props) && x.name.startsWith(`${place}-`) && words(x.name.slice(place.length + 1)).join('-') === about);
      const v = prop && fitValue(prop, String(p.value));
      if (prop && v !== undefined) props[prop.name] = v;
    }
  };
  const visit = (n: DesignNode, path: string[]) => {
    for (const c of n.childIds.map((id) => nodes.get(id))) {
      if (!c || !shown(c)) continue;
      const here = [...path, n.id === o.id ? '' : n.name];
      const standsFor = o.stands(c.id);
      if (standsFor) { put(c, 'node', here, standsFor.tag); continue; }
      if (c.typography) { if (c.typography.characters.trim()) put(c, 'text', here, null); continue; }
      // What someone put into a slot is theirs, whatever it is. Everything else around it is the element's own look.
      if (n.nodeType === 'SLOT') { put(c, 'node', here, null); continue; }
      if (c.style.fills.some((f) => f.visible && f.image) && !c.childIds.length) { put(c, 'image', here, 'img'); continue; }
      if (c.nodeType === 'INSTANCE' && o.isPicture(c)) { put(c, 'node', here, 'icon'); continue; }
      readPart(c, here);
      visit(c, here);
    }
  };
  visit(nodes.get(o.id)!, []);

  // A part's variant says how it was set up. What a designer changed on it afterwards is only in what it measures, and that is what is drawn.
  const equal = (prop: string, kind: 'color' | 'length', want: string, prefer: string) => {
    const scale = info.props.some((p) => p.name === prop) ? o.scale?.(info, prop, kind, prefer) : null;
    if (!scale?.size || (prop in props && scale.get(props[prop]!)?.toLowerCase() === want.toLowerCase())) return;
    const fits = [...scale].filter(([, v]) => v.toLowerCase() === want.toLowerCase()).map(([k]) => k);
    const best = fits.find((v) => v.startsWith((props[prop] ?? 'content').split('/')[0]!)) ?? fits[0];
    if (best !== undefined) props[prop] = best;
  };
  for (const c of contents) {
    if (c.kind !== 'text' || !c.slot) continue;
    const n = nodes.get(c.nodeId)!;
    const variant = info.props.find((p) => p.name === `${c.slot}-variant` || p.name === `${c.slot}-text-style`);
    const real = variant && textStyleValue(n, variant);
    if (real) props[variant.name] = real.value;
    if (n.typography!.base.hex) equal(`${c.slot}-color`, 'color', n.typography!.base.hex, 'color mode ui');
  }
  const [top, right, bottom, left] = nodes.get(o.id)!.layout.padding;
  if (top + right + bottom + left > 0) {
    for (const [name, v] of [['padding-top', top], ['padding-bottom', bottom], ...(left === right ? [['padding-x', left]] as const : []), ...(top === bottom ? [['padding-y', top]] as const : [])] as const) if (v > 0) equal(name, 'length', `${v}px`, 'style ui spacing');
  }

  // In reading order, as the page will be read: line by line, from the side where lines begin.
  contents.sort((a, b) => (a.bottom <= b.y ? -1 : b.bottom <= a.y ? 1 : o.rtl ? b.x - a.x : a.x - b.x));
  const wrap = api.needs.includes('button') ? 'button' as const : api.needs.includes('a') ? 'a' as const : null;
  const needsImage = api.needs.includes('img');
  let problem = lost.length ? `it has no place for ${lost.slice(0, 3).join(', ')}` : null;
  if (needsImage && contents.filter((c) => c.kind === 'image').length !== 1) problem ??= 'it needs one image, and the design shows none in it';
  return { props: Object.fromEntries(info.props.flatMap((p) => (p.name in props ? [[p.name, props[p.name]!]] : []))), contents: contents.map(({ x: _x, y: _y, bottom: _b, ...c }) => c), wrap, problem };
}
