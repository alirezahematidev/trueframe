import type { ElementInfo } from '@pixelforge/browser-runner';
import { compareComponent, fitOf, type ComponentCheck } from './component.ts';
import type { MappedNode } from './mapping.ts';

/** One state of a design that is looked for on a page. */
export interface Wanted {
  nodeId: string; label: string; nodes: MappedNode[];
  /** States of the same component stand for each other when a page is searched. */
  group?: string | null | undefined;
  /** Names of the components that stand inside of it, as the design says. */
  holds?: string[] | undefined;
}
/** An element that may show it, and how much of it. */
export interface Place { e: ElementInfo; check: ComponentCheck; fit: number }
export interface Found {
  nodeId: string;
  /** Every place that was considered for it, as they stand on the page. */
  seen: Place[];
  /** The one to compare with, as a number in `seen` from 1. `null`: the page shows it in no such state. */
  nth: number | null;
  /** What the page shows instead, by the labels of other states. */
  rather: string[];
  /** Why it was not compared, where that is neither of the two. */
  why?: string;
}

/** More of a kind teach nothing new, and each costs a comparison. */
const MOST = 24;
/** How many elements of about the right size are tried. */
const TRIED = 160;
/** From here on, an element shows most of a state. */
const LEAST = 0.5;
/** How much worse than the best an element may fit and still be one of them. */
const BEHIND = 0.35;
/** How far a page may stretch or squeeze a component and it stays the same one. Heights follow the content. */
const WIDE = [0.6, 1.7] as const;
const HIGH = [0.45, 2.4] as const;
/** Of a component with many states, this many are looked for by themselves. The others are tried where those were found. */
const SEARCHED = 4;

const sizeOf = (w: Wanted) => w.nodes.find((n) => n.node.id === w.nodeId)!.region.bounds;
const place = (w: Wanted, elements: ElementInfo[], e: ElementInfo): Place => { const check = compareComponent({ nodes: w.nodes, rootId: w.nodeId, elements, top: e.index }); return { e, check, fit: fitOf(check) }; };
/** How many parts of a state there are to recognise it by. */
const partsOf = (p: Place) => p.check.pairs.length + p.check.onlyInDesign.length;
/**
 * Whether an element can be taken for a state at all. What somebody wants compared is often what is not finished:
 * a card that lacks a third of its design is still that card. So for something large, many parts in the same
 * arrangement are evidence enough, as long as the element does not hold much else.
 */
const isIt = (p: Place) => {
  const n = p.check.pairs.length;
  return p.fit >= LEAST || (n >= 5 && n >= 0.3 * partsOf(p) && n >= 0.4 * (n + p.check.onlyOnPage.length));
};
/** A piece that is looked for by its looks alone has to be all there: half of a price row is any row of text. */
const isAll = (p: Place) => p.fit >= LEAST;
/**
 * Where the component already says that its piece is there and where, what stands there may lack more of it. It may
 * not hold much else, though: a block with a title, a rating and a price in it is no price.
 */
const isThere = (p: Place) => p.fit >= LEAST / 2 && p.check.onlyOnPage.length <= 0.5 * p.check.pairs.length;
/** From here on, two parts were not taken for the same by mistake. */
const SURE = 0.7;
/** What a state shows takes this much room. A frame can be far larger than the badge it holds. */
const shownOf = (w: Wanted, of: MappedNode, below: (id: string, top: string) => boolean) => {
  const root = of.region.bounds;
  const leaves = w.nodes.filter((m) => m !== of && below(m.node.id, of.node.id) && !w.nodes.some((o) => o.node.parentId === m.node.id)).map((m) => m.region.bounds);
  if (!leaves.length) return root;
  const [x0, y0] = [Math.max(root.x, Math.min(...leaves.map((r) => r.x))), Math.max(root.y, Math.min(...leaves.map((r) => r.y)))];
  const [x1, y1] = [Math.min(root.x + root.width, Math.max(...leaves.map((r) => r.x + r.width))), Math.min(root.y + root.height, Math.max(...leaves.map((r) => r.y + r.height)))];
  return x1 - x0 >= 4 && y1 - y0 >= 4 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : root;
};

/** A component as it was found on the page: the element, the state it shows, and which part is which. */
interface Home { e: ElementInfo; w: Wanted; check: ComponentCheck }
const namesOf = (m: MappedNode) => [m.node.component?.componentSetName, m.node.component?.componentName, m.node.name];
/**
 * Where a piece stands on the page, read from the component it is a piece of: the design holds the piece by name,
 * and the comparison of the component already says which elements its parts are. That is far better evidence than
 * looks. Where that comparison found few of its parts, the component on the page does not show the piece: a card
 * without colours to choose from has no row of them, whatever stands in its place.
 * `null`: the design does not hold it by that name, so nothing is known about its place.
 */
function spotsOf(key: string, homes: Home[], elements: ElementInfo[]): ElementInfo[] | null {
  const at = new Map(elements.map((e) => [e.selector, e]));
  const out = new Map<number, ElementInfo>();
  let named = false;
  for (const h of homes) {
    const anchors = h.w.nodes.filter((m) => m.node.id !== h.w.nodeId && namesOf(m).includes(key));
    if (!anchors.length) continue;
    named = true;
    const up = new Map(h.w.nodes.map((m) => [m.node.id, m.node.parentId]));
    const below = (id: string, top: string) => { for (let x: string | null | undefined = id; x; x = up.get(x)) if (x === top) return true; return false; };
    const inner = elements.filter((e) => { for (let x = e.parent; x !== null; x = elements[x]!.parent) if (x === h.e.index) return true; return false; });
    for (const a of anchors.slice(0, 4)) {
      const mine = h.check.pairs.filter((x) => below(x.nodeId, a.node.id));
      const sure = mine.filter((x) => x.confidence >= SURE);
      if (!sure.length || sure.length * 3 < mine.length + h.check.onlyInDesign.filter((x) => below(x.id, a.node.id)).length) continue;
      const rects = sure.flatMap((x) => { const e = at.get(x.selector); return e ? [e.rect] : []; });
      if (!rects.length) continue;
      const [x0, y0, x1, y1] = [Math.min(...rects.map((r) => r.x)), Math.min(...rects.map((r) => r.y)), Math.max(...rects.map((r) => r.x + r.width)), Math.max(...rects.map((r) => r.y + r.height))];
      const [width, height] = [x1 - x0, y1 - y0];
      const share = (r: ElementInfo['rect']) => { const i = Math.max(0, Math.min(r.x + r.width, x1) - Math.max(r.x, x0)) * Math.max(0, Math.min(r.y + r.height, y1) - Math.max(r.y, y0)); return i / Math.max(1, r.width * r.height + width * height - i); };
      // As large as the piece is in the component: an example on a sheet can be drawn at any width.
      const room = shownOf(h.w, a, below);
      const sized = (e: ElementInfo) => e.rect.width >= WIDE[0] * room.width && e.rect.width <= WIDE[1] * room.width && e.rect.height >= HIGH[0] * room.height && e.rect.height <= HIGH[1] * room.height;
      const close = inner.filter((e) => sized(e) && share(e.rect) >= 0.5).toSorted((p, q) => share(q.rect) - share(p.rect));
      // Nothing of that size: the smallest element that holds all of it.
      const holding = inner.filter((e) => sized(e) && e.rect.x <= x0 + 1 && e.rect.y <= y0 + 1 && e.rect.x + e.rect.width >= x1 - 1 && e.rect.y + e.rect.height >= y1 - 1).toSorted((p, q) => p.rect.width * p.rect.height - q.rect.width * q.rect.height);
      // One place for each: what takes the room of its parts. A larger block around it would pair more by chance.
      const e = close[0] ?? holding[0];
      if (e) out.set(e.index, e);
    }
  }
  return named ? [...out.values()].toSorted((p, q) => p.index - q.index) : null;
}

/**
 * Where on a page a component stands, found by what it is made of: nobody has to name it. Elements of about its
 * size are tried, and those that show most of its parts in the same arrangement are taken. Of a wrapper and what it
 * wraps, only one is taken. With `inside`, only those elements are tried.
 */
export function placesOf(w: Wanted, elements: ElementInfo[], inside: ReadonlySet<number> | null = null, ok: (p: Place) => boolean = isIt): Place[] {
  const { width, height } = sizeOf(w);
  const off = (e: ElementInfo) => Math.abs(Math.log(e.rect.width / width)) + Math.abs(Math.log(e.rect.height / height));
  const near = elements
    .filter((e) => (!inside || inside.has(e.index)) && e.rect.width >= 4 && e.rect.height >= 4 && e.rect.width >= WIDE[0] * width && e.rect.width <= WIDE[1] * width && e.rect.height >= HIGH[0] * height && e.rect.height <= HIGH[1] * height)
    .toSorted((a, b) => off(a) - off(b)).slice(0, TRIED);
  const tried = near.map((e) => place(w, elements, e)).filter(ok);
  if (!tried.length) return [];
  const best = Math.max(...tried.map((p) => p.fit));
  // The best first. A wrapper has none of its looks, so it fits less; where nothing tells them apart, the outer one is the component.
  const order = tried.filter((p) => p.fit >= best - BEHIND).toSorted((a, b) => (Math.abs(b.fit - a.fit) > 1e-6 ? b.fit - a.fit : a.e.index - b.e.index));
  const taken: Place[] = [];
  const above = (e: ElementInfo) => { const out = new Set<number>(); for (let p = e.parent; p !== null; p = elements[p]!.parent) out.add(p); return out; };
  for (const p of order) {
    const up = above(p.e);
    if (taken.some((t) => up.has(t.e.index) || above(t.e).has(p.e.index))) continue;
    taken.push(p);
  }
  return taken.toSorted((a, b) => b.fit - a.fit).slice(0, MOST).toSorted((a, b) => a.e.index - b.e.index);
}

/**
 * Which element stands for which state. A page shows real things, each in one state: every element is given to the
 * state it shows most of, and a state is compared with the best of its elements. A sheet also explains the pieces of
 * its component one by one. Those are looked for inside of the component only, where it was found: by itself, a
 * price or a title looks like many things on a page. Where the design holds the piece by name, the comparison of the
 * component says where it stands, and it is compared with what stands there. With `pool`, somebody said which
 * elements are meant, and only those are considered.
 */
export function assign(wanted: Wanted[], elements: ElementInfo[], pool: ElementInfo[] | null): Found[] {
  // One search for all states of a component that are about as large.
  const groups: Wanted[][] = [];
  for (const w of wanted) {
    const [a, key] = [sizeOf(w), w.group ?? null];
    const alike = (o: Wanted) => { const b = sizeOf(o); return (o.group ?? null) === key && key !== null && Math.max(a.width, b.width) <= 1.3 * Math.min(a.width, b.width) && Math.max(a.height, b.height) <= 1.6 * Math.min(a.height, b.height); };
    const g = pool ? groups[0] : groups.find((x) => alike(x[0]!));
    if (g) g.push(w); else groups.push([w]);
  }
  // What is a piece of what: the design says so by name, or it is much less and fits inside.
  const [area, most] = [(g: Wanted[]) => { const s = sizeOf(g[0]!); return s.width * s.height; }, (g: Wanted[]) => Math.max(...g.map((w) => w.nodes.length))];
  const holds = (a: Wanted[], b: Wanted[]) => {
    const [x, y] = [sizeOf(a[0]!), sizeOf(b[0]!)];
    return a.some((w) => b[0]!.group != null && w.holds?.includes(b[0]!.group)) || (most(b) <= 0.6 * most(a) && y.width <= 1.05 * x.width && y.height <= 0.85 * x.height);
  };
  const around = groups.map((b, i) => (pool ? [] : groups.flatMap((a, j) => (j !== i && a[0]!.group !== b[0]!.group && area(a) > area(b) && holds(a, b) ? [j] : []))));
  const whole = (i: number) => !around[i]!.length;
  const order = [...groups.keys()].toSorted((a, b) => Number(whole(b)) - Number(whole(a)));
  /** Where each whole component was found. */
  const found = new Map<number, Home[]>();
  const out = new Map<string, Found>();
  const none = (g: Wanted[], why: string) => { for (const w of g) out.set(w.nodeId, { nodeId: w.nodeId, seen: [], nth: null, rather: [], why }); };
  for (const at of order) {
    const g = groups[at]!;
    let inside: Set<number> | null = null;
    let spots: ElementInfo[] | null = null;
    if (!whole(at)) {
      const outer = around[at]!.filter(whole);
      const homes = outer.flatMap((j) => found.get(j) ?? []);
      const roots = new Set(homes.map((h) => h.e.index));
      const of = groups[outer[0] ?? around[at]![0]!]![0]!;
      if (!roots.size) { none(g, `It is a piece of "${of.group ?? of.label}", which was not found on this page`); continue; }
      inside = new Set(elements.filter((e) => { for (let p = e.parent; p !== null; p = elements[p]!.parent) if (roots.has(p)) return true; return false; }).map((e) => e.index));
      spots = g[0]!.group != null ? spotsOf(g[0]!.group, homes, elements) : null;
      if (spots && !spots.length) { none(g, `It is compared as a part of "${of.group ?? of.label}". Most of its own parts are not on this page, and are listed there`); continue; }
    }
    const ok = pool ? () => true : spots ? isThere : inside ? isAll : isIt;
    const first = pool ? pool.slice(0, MOST).map((e) => place(g[0]!, elements, e)) : spots ? spots.slice(0, MOST).map((e) => place(g[0]!, elements, e)) : placesOf(g[0]!, elements, inside, ok);
    // An element that shows another state than the first may fit that one too badly to be found by it.
    const more = pool || spots ? [] : g.slice(1, SEARCHED).flatMap((w) => placesOf(w, elements, inside, ok)).filter((p) => !first.some((f) => f.e.index === p.e.index));
    const where = [...new Map([...first, ...more].map((p) => [p.e.index, p.e])).values()].toSorted((a, b) => a.index - b.index).slice(0, MOST);
    const table = g.map((w, i) => where.map((e) => (i === 0 ? first.find((f) => f.e.index === e.index) : undefined) ?? place(w, elements, e)));
    // One thing among several kinds, with two or three parts, looks like much else on a page.
    if (!pool && whole(at) && groups.length > 1 && where.length && Math.max(...table.flatMap((row) => row.map(partsOf))) < 3) { none(g, 'It is too plain to be told from other things on a page by its looks'); continue; }
    /** Whether the element can be taken for the state. */
    const can = (i: number, n: number) => ok(table[i]![n]!);
    const likes = where.map((_, n) => table.reduce((b, row, i) => (row[n]!.fit > table[b]![n]!.fit + 1e-6 ? i : b), 0));
    if (whole(at)) found.set(at, where.flatMap((e, n) => (g.some((_, i) => can(i, n)) ? [{ e, w: g[likes[n]!]!, check: table[likes[n]!]![n]!.check }] : [])));
    // What stands where the component has its piece can be something else altogether.
    if (spots && !g.some((_, i) => where.some((_, n) => can(i, n)))) { none(g, `It is compared as a part of "${groups[around[at]!.filter(whole)[0]!]![0]!.group}". No element of this page holds just this piece`); continue; }
    for (const [i, w] of g.entries()) {
      const seen = table[i]!;
      const mine = seen.map((p, n) => ({ p, n })).filter(({ p, n }) => (g.length === 1 || likes[n] === i) && can(i, n));
      const top = mine.length ? mine.reduce((a, b) => (b.p.fit > a.p.fit + 1e-6 ? b : a)) : null;
      // Two examples on a sheet can show the very same.
      const twin = top || !seen.length ? undefined : g.slice(0, i).find((_, j) => table[j]!.every((p, n) => Math.abs(p.fit - seen[n]!.fit) < 1e-6));
      out.set(w.nodeId, {
        nodeId: w.nodeId, seen, nth: top ? top.n + 1 : null, rather: top ? [] : [...new Set(likes.map((l) => g[l]!.label))].filter(Boolean).slice(0, 4),
        ...(twin ? { why: `Nothing that is compared tells it from "${twin.label}" in the design` } : inside && !seen.length ? { why: 'Nothing inside of the component on this page looks like it' } : {}),
      });
    }
  }
  return wanted.map((w) => out.get(w.nodeId)!);
}
