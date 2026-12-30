import type { ElementInfo } from '@pixelforge/browser-runner';
import type { ImageReport, IgnoredArea, Rect, RegionScore, Shape } from '@pixelforge/shared-types';
import { px } from './classify.ts';
import type { PartPair } from './component.ts';
import { type MappedNode, type MappingResult } from './mapping.ts';

/**
 * `exact`: the page must show the design's own pictures. `placeholder`: what a picture shows is not judged. It is
 * covered with the same gray in both, so only whether there is one, its place, size and shape count.
 */
export const IMAGE_RULES = ['placeholder', 'exact'] as const;
export type ImageRule = (typeof IMAGE_RULES)[number];

export interface Picture {
  nodeId: string;
  name: string;
  /** Element that shows it, if there is one. */
  selector: string | null;
  /**
   * `same`: looks like the design's. `different`: shows something else.
   * `missing`: the page has no picture there. `broken`: it did not load. The last two are faults.
   */
  status: 'same' | 'different' | 'missing' | 'broken';
  /** Covered in both, so its pixels were not judged. Reports made before that was done do not say. */
  covered?: boolean;
  /** The design has only a plain shape here, not a picture. */
  drawn: boolean;
  /** Shown out of its proportions. */
  stretched: boolean;
  /** How much of its area visibly differs, whether that was judged or not. */
  visibleDifferencePercent: number | null;
  /** In the design's picture, in image pixels. */
  box: Rect;
}
export interface PictureReport {
  rule: ImageRule;
  /** Share of the frame whose pixels were not judged. */
  ignoredPercent: number;
  /** The same measures with nothing left out. `null` when nothing was. */
  whole: { visibleDifferencePercent: number; differentPercent: number; ssim: number } | null;
  items: Picture[];
}

interface Found { node: MappedNode; at: number; element: ElementInfo | null; drawn: boolean }

const area = (r: Rect) => r.width * r.height;
const shared = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
/** Small enough to be an icon. */
const TINY = 24;
const ICON = 32;

/** Places where the design or the page shows a picture. `nodes` are in the order they are painted. */
export function findPictures(nodes: MappedNode[], mapping: MappingResult, elements: ElementInfo[]): Found[] {
  const shown = elements.filter((e) => e.picture && area(e.rect) > 0);
  const childOf = (e: ElementInfo, top: number) => { for (let p: number | null = e.index; p !== null; p = elements[p]!.parent) if (p === top) return true; return false; };
  const byId = new Map(nodes.map((n) => [n.node.id, n]));
  const texts = new Set<string>();
  for (const { node } of nodes) if (node.typography?.characters.trim()) for (let p = node.parentId; p; p = byId.get(p)?.node.parentId ?? null) texts.add(p);

  return nodes.flatMap((n, at): Found[] => {
    const { node, region } = n;
    if (node.typography || node.inferences.some((i) => i.property === 'role' && i.value === 'icon')) return [];
    const m = mapping.mappings.get(node.id);
    const own = m ? shown.filter((e) => m.elements.some((i) => childOf(e, i))) : [];
    const fits = (e: ElementInfo) => shared(e.rect, region.bounds) / (area(e.rect) + area(region.bounds) - shared(e.rect, region.bounds));
    const best = (list: ElementInfo[], least: number) => list.map((e) => ({ e, fit: fits(e) })).filter((x) => x.fit >= least).sort((a, b) => b.fit - a.fit)[0]?.e ?? null;
    if (node.style.fills.some((f) => f.visible && f.kind === 'image')) return [{ node: n, at, element: best(own, 0.3) ?? best(shown, 0.6), drawn: false }];
    // Many designs draw a plain box where a picture goes. Only where an element of the same box is one.
    const { width, height } = region.bounds;
    if (!m || texts.has(node.id) || width < TINY || height < TINY || at === 0) return [];
    const element = best(own.filter((e) => e.picture!.kind !== 'svg' && e.picture!.kind !== 'background'), 0.85);
    return element ? [{ node: n, at, element, drawn: true }] : [];
  });
}

const looksSame = (s: RegionScore | undefined) => !!s && (s.overThresholdPercent <= 10 || s.ssim >= 0.95);
function stretched(e: ElementInfo): boolean {
  const { width, height } = e.picture!;
  if (e.picture!.kind !== 'img' || !width || !height || e.styles['object-fit'] !== 'fill' || !e.rect.width || !e.rect.height) return false;
  return Math.abs((e.rect.width / e.rect.height) / (width / height) - 1) > 0.03;
}

/** `first` is the comparison with nothing left out. */
export function describePictures(found: Found[], first: ImageReport, scale: number): Picture[] {
  const scores = new Map(first.regions.map((r) => [r.id, r]));
  return found.map(({ node: { node, region }, element, drawn }) => {
    const s = scores.get(node.id);
    const same = looksSame(s);
    const status = !element ? (same ? 'same' as const : 'missing' as const) : element.picture!.loaded === false ? 'broken' as const : same ? 'same' as const : 'different' as const;
    const b = region.visibleBounds;
    return { nodeId: node.id, name: node.name, selector: element?.selector ?? null, status, drawn, stretched: status === 'different' && stretched(element!), visibleDifferencePercent: s ? Math.round(s.overThresholdPercent * 100) / 100 : null,
      box: { x: b.x * scale, y: b.y * scale, width: b.width * scale, height: b.height * scale } };
  });
}

/**
 * What the pictures cover: their own outline, cut by every parent that clips, without what is drawn over them and
 * hides them. Whatever is see-through on top cannot be told apart from the picture, so it is left out with it.
 * Where the design draws a picture itself, what is inside lies not on it but is it, unless the page shows it apart (`apart`).
 */
export function pictureAreas(found: Found[], nodes: MappedNode[], scale: number, apart: (nodeId: string, picture: ElementInfo) => boolean): IgnoredArea[] {
  const byId = new Map(nodes.map((n) => [n.node.id, n]));
  const shape = ({ node, region }: MappedNode): Shape => {
    const { x, y, width, height } = region.bounds;
    return { rect: { x: x * scale, y: y * scale, width: width * scale, height: height * scale }, radii: (node.style.cornerRadii ?? [0, 0, 0, 0]).map((r) => r * scale) as Shape['radii'], ellipse: node.nodeType === 'ELLIPSE' };
  };
  const upright = (n: MappedNode) => Math.abs(n.node.geometry.absoluteRotation ?? 0) < 0.01;
  const hides = (n: MappedNode) => {
    const { style } = n.node;
    return upright(n) && style.effectiveOpacity === 1 && !style.maskedBy && [null, 'NORMAL', 'PASS_THROUGH'].includes(style.blendMode) && n.node.nodeType !== 'TEXT'
      && ['RECTANGLE', 'FRAME', 'INSTANCE', 'COMPONENT', 'ELLIPSE'].includes(n.node.nodeType) && area(n.region.bounds) === area(n.region.visibleBounds)
      && style.fills.some((f) => f.visible && f.kind === 'solid' && f.opacity === 1 && (f.hex?.length === 7 || /^#.{6}ff$/i.test(f.hex ?? '')));
  };
  const inside = (n: MappedNode, top: MappedNode) => { for (let p = n.node.parentId; p; p = byId.get(p)?.node.parentId ?? null) if (p === top.node.id) return true; return false; };
  return found.map(({ node, at, element, drawn }) => {
    const partOf = (n: MappedNode) => drawn && !!element && inside(n, node) && !apart(n.node.id, element);
    const within = [shape(node)];
    for (let p = node.node.parentId ? byId.get(node.node.parentId) : undefined; p; p = p.node.parentId ? byId.get(p.node.parentId) : undefined) if (p.node.geometry.clipsContent && upright(p)) within.push(shape(p));
    return { within, except: nodes.slice(at + 1).filter((n) => shared(n.region.bounds, node.region.visibleBounds) > 0 && hides(n) && !partOf(n)).map(shape) };
  });
}

/** Whether what it shows is somebody's content. What is drawn in lines, and looks on the page as it was drawn, is a part of the design. */
export const toCover = (f: Found, status: Picture['status']): boolean => !!f.element && (status === 'different' || (status === 'same' && !(f.drawn && f.element.picture!.vector)));

const hasImage = (n: MappedNode) => !n.node.typography && n.node.style.fills.some((f) => f.visible && f.kind === 'image');
/** Shows a photograph or the like, and not a drawing in lines. Of a background, only its box says which. */
const isPhoto = (e: ElementInfo) => !!e.picture && e.picture.loaded !== false && e.picture.kind !== 'svg' && !e.picture.vector;
/**
 * The pictures of one component in either image. No pixel of these is counted, so every one is covered: what is shown
 * is for somebody to look at, and there a picture must not draw the eye. What did not load is a fault and stays.
 */
export function picturesIn(nodes: MappedNode[], elements: ElementInfo[], pairs: PartPair[]): { design: Found[]; page: ElementInfo[] } {
  const large = (r: Rect) => r.width > ICON || r.height > ICON;
  const texts = nodes.filter((n) => n.node.typography?.characters.trim());
  const paired = new Map(pairs.flatMap((p) => { const e = elements.find((x) => x.selector === p.selector && x.picture); return e ? [[p.nodeId, e] as const] : []; }));
  const design = nodes.flatMap((node, at): Found[] => {
    const element = paired.get(node.node.id) ?? null;
    const plain = !texts.some((t) => shared(t.region.bounds, node.region.bounds) > 0.5 * area(t.region.bounds));
    return hasImage(node) ? (element || large(node.region.bounds) ? [{ node, at, element, drawn: false }] : []) : element && isPhoto(element) && large(element.rect) && plain ? [{ node, at, element, drawn: true }] : [];
  });
  const theirs = new Set(design.flatMap((d) => (d.element && d.element.picture!.loaded !== false ? [d.element] : [])));
  return { design, page: elements.filter((e) => area(e.rect) > 0 && (theirs.has(e) || (isPhoto(e) && large(e.rect)))) };
}

/** Corners as computed styles have them, in px. */
function radiiOf(s: Record<string, string>, { width, height }: Rect): NonNullable<Shape['radii']> {
  return (['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const).map((c) => { const v = s[`border-${c}-radius`] ?? '0'; return v.includes('%') ? (parseFloat(v) / 100) * Math.min(width, height) : px(v) ?? 0; }) as NonNullable<Shape['radii']>;
}
/** The same for pictures on the page. `offset` and `scale` lead from the elements to the pixels of the screenshot. */
export function elementAreas(shown: ElementInfo[], elements: ElementInfo[], offset: { x: number; y: number }, scale: number): IgnoredArea[] {
  const shape = (e: ElementInfo, inner: 'border' | 'padding' | 'content'): Shape => {
    const s = e.styles;
    const side = (d: string) => (inner === 'border' ? 0 : (px(s[`border-${d}-width`]) ?? 0) + (inner === 'content' ? px(s[`padding-${d}`]) ?? 0 : 0));
    const [top, right, bottom, left] = ['top', 'right', 'bottom', 'left'].map(side) as [number, number, number, number];
    const { x, y, width, height } = e.rect;
    const cut = Math.min(top, right, bottom, left);
    const round = (['top-left', 'top-right', 'bottom-right', 'bottom-left']).every((c) => { const v = s[`border-${c}-radius`] ?? '0'; return v.includes('%') && parseFloat(v) >= 50; });
    return {
      rect: { x: (x + offset.x + left) * scale, y: (y + offset.y + top) * scale, width: Math.max(0, width - left - right) * scale, height: Math.max(0, height - top - bottom) * scale },
      radii: radiiOf(s, e.rect).map((r) => Math.max(0, r - cut) * scale) as NonNullable<Shape['radii']>, ellipse: round,
    };
  };
  return shown.map((e) => {
    const within = [shape(e, e.picture?.kind === 'background' ? 'padding' : 'content')];
    let place = e.styles['position'];
    for (let p = e.parent === null ? undefined : elements[e.parent]; p; p = p.parent === null ? undefined : elements[p.parent]) {
      const s = p.styles;
      const holds = (s['transform'] ?? 'none') !== 'none';
      // What is taken out of the flow is cut only by what it is placed in.
      if (!holds && (place === 'fixed' || (place === 'absolute' && s['position'] === 'static'))) continue;
      place = s['position'];
      // These cut at the edge of the window, whatever their own size is.
      if (p.tag === 'html' || p.tag === 'body') continue;
      const [x, y] = [s['overflow-x'], s['overflow-y']].map((v) => !!v && v !== 'visible');
      if (!x && !y) continue;
      const cut = shape(p, 'padding');
      const far = 1e6;
      if (!x) cut.rect = { ...cut.rect, x: -far, width: 2 * far };
      if (!y) cut.rect = { ...cut.rect, y: -far, height: 2 * far };
      within.push(x && y ? cut : { rect: cut.rect });
    }
    return { within, except: (e.picture?.over ?? []).flatMap((i) => (elements[i] ? [shape(elements[i], 'border')] : [])) };
  });
}

/** Everything inside a plain box that stands for a picture, such as the little mountain in it. */
export function insidePlaceholders(found: Found[], nodes: MappedNode[]): Set<string> {
  const out = new Set<string>(found.filter((f) => f.drawn && f.element).map((f) => f.node.node.id));
  const tops = new Set(out);
  for (const { node } of nodes) if (node.parentId && out.has(node.parentId)) out.add(node.id);
  return new Set([...out].filter((id) => !tops.has(id)));
}

