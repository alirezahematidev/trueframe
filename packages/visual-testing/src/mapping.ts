import type { ElementInfo } from '@pixelforge/browser-runner';
import type { DesignNode, Rect, Region } from '@pixelforge/shared-types';

export interface MappedNode { node: DesignNode; region: Region }
export interface Mapping {
  nodeId: string;
  /** More than one when a node is built from several elements. */
  elements: number[];
  method: 'attribute' | 'text' | 'geometry';
  confidence: number;
}
export interface MappingResult { mappings: Map<string, Mapping>; unmapped: string[]; unknownIds: { id: string; selector: string }[] }

/** For matching only: invisible characters and spacing must not prevent a match. */
export const looseText = (s: string) => s.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

const centre = (r: Rect) => [r.x + r.width / 2, r.y + r.height / 2] as const;
const distance = (a: Rect, b: Rect) => { const [ax, ay] = centre(a); const [bx, by] = centre(b); return Math.hypot(ax - bx, ay - by); };
function iou(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.width * a.height + b.width * b.height - w * h);
}

/** Smallest box around several elements. */
export function union(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return { x, y, width: Math.max(...rects.map((r) => r.x + r.width)) - x, height: Math.max(...rects.map((r) => r.y + r.height)) - y };
}

const paintsSomething = (e: ElementInfo) => {
  const s = e.styles;
  return !/^rgba\(.*, 0\)$|^transparent$/.test(s['background-color'] ?? '') || s['background-image'] !== 'none' || s['box-shadow'] !== 'none'
    || ['img', 'svg', 'canvas', 'video', 'picture'].includes(e.tag) || (s['border-top-style'] !== 'none' && s['border-top-width'] !== '0px');
};

/**
 * Pairs Figma nodes with elements: `data-pixelforge-node` first, then text, then
 * position. Guesses carry a lower confidence and never override an attribute.
 */
export function mapNodes(nodes: MappedNode[], elements: ElementInfo[]): MappingResult {
  const mappings = new Map<string, Mapping>();
  const known = new Set(nodes.map((n) => n.node.id));
  const used = new Set<number>();
  const unknownIds: { id: string; selector: string }[] = [];
  for (const e of elements) {
    for (const id of e.figmaIds) {
      if (!known.has(id)) { unknownIds.push({ id, selector: e.selector }); continue; }
      const m = mappings.get(id);
      if (m) m.elements.push(e.index);
      else mappings.set(id, { nodeId: id, elements: [e.index], method: 'attribute', confidence: 1 });
      used.add(e.index);
    }
  }

  // Closest pairs first, so two nodes with the same text get their own elements.
  const byText = new Map<string, ElementInfo[]>();
  // A component often shows its text without an element of its own for it. What stands for the component then holds the text too.
  const parentOf = new Map(nodes.map((n) => [n.node.id, n.node.parentId]));
  const texts = new Set(nodes.filter((n) => n.node.typography).map((n) => n.node.id));
  const owners = new Map<number, string[]>();
  for (const m of mappings.values()) for (const i of m.elements) owners.set(i, [...(owners.get(i) ?? []), m.nodeId]);
  const within = (id: string, e: ElementInfo) => {
    const mine = owners.get(e.index);
    if (!mine) return !used.has(e.index);
    if (mine.some((o) => texts.has(o))) return false;
    for (let p = parentOf.get(id) ?? null; p; p = parentOf.get(p) ?? null) if (mine.includes(p)) return true;
    return false;
  };
  for (const e of elements) {
    if (!e.text) continue;
    const k = looseText(e.fullText ?? e.text);
    byText.set(k, [...(byText.get(k) ?? []), e]);
  }
  const pairs: { id: string; e: ElementInfo; d: number; choices: number }[] = [];
  for (const { node, region } of nodes) {
    if (mappings.has(node.id) || !node.typography) continue;
    const found = (byText.get(looseText(node.typography.characters)) ?? []).filter((e) => within(node.id, e));
    for (const e of found) pairs.push({ id: node.id, e, d: distance(e.textRect ?? e.rect, region.bounds), choices: found.length });
  }
  for (const p of pairs.sort((a, b) => a.d - b.d)) {
    if (mappings.has(p.id) || (used.has(p.e.index) && !owners.has(p.e.index))) continue;
    // One text of a component is told apart from another by the element, so it is given away once.
    owners.delete(p.e.index);
    mappings.set(p.id, { nodeId: p.id, elements: [p.e.index], method: 'text', confidence: p.choices === 1 ? 0.95 : 0.8 });
    used.add(p.e.index);
  }

  const boxes: { id: string; e: ElementInfo; score: number }[] = [];
  for (const { node, region } of nodes) {
    if (mappings.has(node.id) || node.typography) continue;
    for (const e of elements) {
      if (used.has(e.index) || e.tag === 'html' || (e.text && !paintsSomething(e))) continue;
      const score = iou(region.bounds, e.rect);
      if (score >= 0.85) boxes.push({ id: node.id, e, score: score + (paintsSomething(e) ? 0.01 : 0) });
    }
  }
  for (const b of boxes.sort((x, y) => y.score - x.score)) {
    if (mappings.has(b.id) || used.has(b.e.index)) continue;
    mappings.set(b.id, { nodeId: b.id, elements: [b.e.index], method: 'geometry', confidence: Math.min(0.75, b.score * 0.75) });
    used.add(b.e.index);
  }
  return { mappings, unmapped: nodes.map((n) => n.node.id).filter((id) => !mappings.has(id)), unknownIds };
}
