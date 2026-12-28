import type { ElementInfo, UsedComponent } from '@pixelforge/browser-runner';
import type { DesignNode, Rect } from '@pixelforge/shared-types';
import { parseColor } from './classify.ts';

/** What someone notices about a component before reading it. */
export interface Look {
  width: number;
  height: number;
  /** Colour of what covers it, `picture`, `gradient`, or nothing. */
  fill: string | null;
  border: { width: number; color: string } | null;
  radius: number;
  shadow: boolean;
  /** Its largest text, and how many there are. */
  text: { size: number; weight: number; color: string | null; count: number } | null;
  icon: boolean;
  picture: boolean;
}

export const hex = (s: string | null | undefined): string | null => { const c = parseColor(s ?? ''); return c && c[3] > 0.05 ? `#${c.slice(0, 3).map((v) => Math.round(v!).toString(16).padStart(2, '0')).join('')}`.toUpperCase() : null; };
/** A colour that fills something, with how much of what lies behind shows through. A see-through black is no black. */
export const paint = (s: string | null | undefined): string | null => {
  const c = parseColor(s ?? '');
  const solid = hex(s);
  return !c || !solid ? null : c[3] >= 0.98 ? solid : `${solid}${Math.round(c[3] * 255).toString(16).padStart(2, '0').toUpperCase()}`;
};
/** As good as all of it, so its colour is the colour of the whole. */
const covers = (a: Rect, whole: Rect) => {
  const w = Math.min(a.x + a.width, whole.x + whole.width) - Math.max(a.x, whole.x);
  const h = Math.min(a.y + a.height, whole.y + whole.height) - Math.max(a.y, whole.y);
  return w > 0 && h > 0 && w * h >= 0.9 * whole.width * whole.height;
};
const ICON = 32;
const small = (r: Rect) => r.width <= ICON && r.height <= ICON;

export function lookOfNode(root: DesignNode, inside: DesignNode[]): Look {
  const box = root.geometry.absoluteBounds!;
  const look: Look = { width: box.width, height: box.height, fill: null, border: null, radius: 0, shadow: false, text: null, icon: false, picture: false };
  let count = 0;
  for (const n of [root, ...inside]) {
    const b = n.geometry.absoluteBounds;
    if (!n.effectiveVisible || !b) continue;
    const t = n.typography;
    if (t) {
      if (!t.characters.trim()) continue;
      count++;
      const size = t.base.fontSize ?? 0;
      if (!look.text || size > look.text.size) look.text = { size, weight: t.base.fontWeight ?? 400, color: hex(t.base.hex), count };
      continue;
    }
    const fills = n.style.fills.filter((f) => f.visible);
    const pictured = fills.some((f) => f.kind === 'image');
    const drawn = n.assets.length > 0 || /^(VECTOR|BOOLEAN_OPERATION|STAR|POLYGON)$/.test(n.nodeType);
    if (pictured && !small(b)) look.picture = true;
    else if (drawn || pictured || n.inferences.some((i) => i.property === 'role' && i.value === 'icon')) look.icon = true;
    if (drawn || !covers(b, box)) continue;
    const top = fills.at(-1);
    if (top) look.fill = top.kind === 'image' ? 'picture' : top.kind === 'solid' ? paint(top.hex) ?? look.fill : 'gradient';
    const stroke = n.style.strokes.find((s) => s.visible && s.hex);
    const width = Math.max(0, ...(n.style.strokeWeights ?? []));
    if (stroke && width) look.border = { width, color: hex(stroke.hex) ?? '#000000' };
    if (top || stroke || n === root) look.radius = Math.max(look.radius, ...(n.style.cornerRadii ?? [0]));
    if (n.style.effects.some((e) => e.visible && /drop/i.test(e.kind))) look.shadow = true;
  }
  if (look.text) look.text.count = count;
  look.radius = Math.min(look.radius, box.height / 2, box.width / 2);
  return look;
}

const number = (s: string | undefined) => { const n = parseFloat(s ?? ''); return Number.isFinite(n) ? n : 0; };
export function lookOfElement(root: ElementInfo, inside: ElementInfo[]): Look {
  const box = root.rect;
  const look: Look = { width: box.width, height: box.height, fill: null, border: null, radius: 0, shadow: false, text: null, icon: false, picture: false };
  let count = 0;
  for (const e of [root, ...inside]) {
    const s = e.styles;
    if (e.text) {
      count++;
      const size = number(s['font-size']);
      if (!look.text || size > look.text.size) look.text = { size, weight: number(s['font-weight']) || 400, color: hex(s['color']), count };
    }
    if (e.picture) { if (e.picture.kind === 'svg' || small(e.rect)) look.icon = true; else look.picture = true; }
    if (!covers(e.rect, box) || e.picture?.kind === 'svg') continue;
    const image = s['background-image'] ?? 'none';
    const fill = e.picture ? 'picture' : image !== 'none' ? 'gradient' : paint(s['background-color']);
    if (fill) look.fill = fill;
    const color = hex(s['border-top-color']);
    const width = Math.max(...['top', 'right', 'bottom', 'left'].map((d) => number(s[`border-${d}-width`])));
    if (width && color && s['border-top-style'] !== 'none') look.border = { width, color };
    const radius = s['border-top-left-radius'] ?? '';
    if (fill || width || e === root) look.radius = Math.max(look.radius, radius.includes('%') ? (number(radius) / 100) * box.height : number(radius));
    // Utility classes leave shadows of no size and no colour behind.
    if ((s['box-shadow'] ?? 'none').split(/,(?![^(]*\))/).some((x) => x.trim() !== 'none' && hex(/rgba?\([^)]*\)/.exec(x)?.[0]) && /[1-9]/.test(x.replace(/rgba?\([^)]*\)/, '')))) look.shadow = true;
  }
  if (look.text) look.text.count = count;
  look.radius = Math.min(look.radius, box.height / 2, box.width / 2);
  return look;
}

/** Distance in OKLab. 0 is the same, about 0.02 is just visible, 1 is black to white. */
export function apart(a: string, b: string): number {
  const lab = (s: string) => {
    const [r, g, bl] = parseColor(s)!.slice(0, 3).map((v) => { const x = v! / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
    const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s_, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s_, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s_];
  };
  const [x, y] = [lab(a), lab(b)];
  return Math.hypot(...x.map((v, i) => v - y[i]!));
}
/** How alike two shapes are, whatever their colours: 1 the same, 0 nothing in common. `null` where one of them has no shape. */
export function shapeLikeness(a: number[] | null | undefined, b: number[] | null | undefined): number | null {
  if (!a || !b || a.length !== b.length) return null;
  const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const [ma, mb] = [mean(a), mean(b)];
  let [ab, aa, bb] = [0, 0, 0];
  for (let i = 0; i < a.length; i++) { const [x, y] = [a[i]! - ma, b[i]! - mb]; ab += x * y; aa += x * x; bb += y * y; }
  // Below this it is one flat colour with a little noise.
  if (aa / a.length < 9 || bb / b.length < 9) return null;
  // Light on dark and dark on light can be the same icon.
  return Math.abs(ab) / Math.sqrt(aa * bb);
}

export interface Likeness { /** 0 to 1. For ranking; no measure of a correct implementation. */ score: number; same: string[]; differs: string[] }
const n = (v: number) => String(Math.round(v * 10) / 10);
export function compareLooks(design: Look, page: Look, shape: number | null): Likeness {
  const same: string[] = [];
  const differs: string[] = [];
  let [sum, all] = [0, 0];
  const add = (weight: number, like: number, what?: string, a?: string, b?: string) => {
    sum += weight * like;
    all += weight;
    if (what) (like >= 0.9 ? same : differs).push(like >= 0.9 || a === undefined ? what : `${what} ${a} in the design, ${b} here`);
  };
  const ratio = (a: number, b: number) => Math.min(a, b) / Math.max(a, b, 0.01);
  const near = (a: string, b: string) => Math.max(0, 1 - apart(a, b) / 0.3);
  const solid = (v: string | null): v is string => !!v?.startsWith('#');

  add(3, ratio(design.height, page.height) ** 2, 'height', n(design.height), n(page.height));
  // Most components are as wide as they are allowed to be.
  add(1, ratio(design.width, page.width));
  if (!design.fill && !page.fill) add(1, 1);
  else if (solid(design.fill) && solid(page.fill)) add(3, near(design.fill, page.fill), 'background', design.fill, page.fill);
  else add(3, design.fill === page.fill ? 1 : 0, 'background', design.fill ?? 'none', page.fill ?? 'none');
  if (!design.border && !page.border) add(0.5, 1);
  else if (design.border && page.border) add(1.5, 0.7 * near(design.border.color, page.border.color) + 0.3 * ratio(design.border.width, page.border.width), 'border', `${n(design.border.width)} px ${design.border.color}`, `${n(page.border.width)} px ${page.border.color}`);
  else add(1.5, 0, 'border', design.border ? 'yes' : 'none', page.border ? 'yes' : 'none');
  // Nobody sees the corners of something without an edge.
  if ((design.fill || design.border) && (page.fill || page.border)) add(2, Math.max(0, 1 - Math.max(0, Math.abs(design.radius - page.radius) - 0.5) / 12), 'corners', n(design.radius), n(page.radius));
  add(0.5, design.shadow === page.shadow ? 1 : 0, design.shadow || page.shadow ? 'shadow' : undefined, design.shadow ? 'yes' : 'none', page.shadow ? 'yes' : 'none');
  const [t, u] = [design.text, page.text];
  if (t && u) {
    add(1.5, ratio(t.size, u.size) ** 3, 'text size', n(t.size), n(u.size));
    add(0.5, 1 - Math.min(1, Math.abs(t.weight - u.weight) / 400), 'text weight', n(t.weight), n(u.weight));
    if (t.color && u.color) add(1, near(t.color, u.color), 'text colour', t.color, u.color);
    add(1.5, ratio(t.count, u.count), 'number of texts', n(t.count), n(u.count));
  } else if (t || u) add(4, 0, 'text', t ? 'yes' : 'none', u ? 'yes' : 'none');
  add(design.icon || page.icon ? 1 : 0.3, design.icon === page.icon ? 1 : 0, design.icon || page.icon ? 'icon' : undefined, design.icon ? 'yes' : 'none', page.icon ? 'yes' : 'none');
  if (design.picture || page.picture) add(2, design.picture === page.picture ? 1 : 0, 'picture', design.picture ? 'yes' : 'none', page.picture ? 'yes' : 'none');
  // Without text, the drawing is what tells one icon from another. With it, the words differ anyway.
  if (shape !== null) add(t || u ? 1 : 6, shape, t || u ? undefined : 'drawing', 'another', 'other');
  return { score: Math.round((sum / all) * 100) / 100, same, differs: differs.map((d) => d.replace('drawing another in the design, other here', 'the drawing')) };
}

/** One look a component has on a page. */
export interface Use extends UsedComponent { look: Look; /** In the page, in CSS px. */ box: Rect; selector: string; count: number }
/** Every known component on a page, once for each look it has there. */
export function usesOf(elements: ElementInfo[], known: ReadonlySet<string>): Use[] {
  const inside = new Map<number, ElementInfo[]>();
  for (const e of elements) for (let p = e.parent; p !== null; p = elements[p]!.parent) { const l = inside.get(p); if (l) l.push(e); else inside.set(p, [e]); }
  const out = new Map<string, Use>();
  for (const e of elements) {
    const mine = e.components?.filter((c) => known.has(c.name));
    if (!mine?.length || e.rect.width < 4 || e.rect.height < 4) continue;
    const look = lookOfElement(e, inside.get(e.index) ?? []);
    for (const c of mine) {
      const key = JSON.stringify([c.name, c.file, { ...look, width: 0, height: Math.round(look.height) }, look.text || look.picture ? '' : e.selector]);
      const seen = out.get(key);
      if (seen) seen.count++;
      else out.set(key, { ...c, look, box: e.rect, selector: e.selector, count: 1 });
    }
  }
  return [...out.values()];
}
