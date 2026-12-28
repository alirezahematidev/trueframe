import { chosen, figmaKey, matchComponent, type ComponentCandidate, type ComponentInfo, type ComponentLink, type FigmaInstance } from '@pixelforge/project-analyzer';
import type { DesignNode, Device } from '@pixelforge/shared-types';
import { fillElement, type Fill, type Scale } from './fill.ts';
import { isPicture } from './tree.ts';

export interface InstanceUse {
  nodeId: string;
  figma: FigmaInstance;
  /** Lies inside another instance. */
  nested: boolean;
  /** Lies inside an instance that a project component stands for, so nothing is written for it. */
  covered: boolean;
  /** What stands for it, unless its `problem` says why it cannot. */
  use: ComponentCandidate | null;
  /** What goes inside, for a custom element of a design system. */
  fill?: Fill;
}
/** One Figma component as it is used in a frame, and what stands for it in the project. */
export interface FrameComponent {
  figmaKey: string;
  name: string;
  instances: InstanceUse[];
  link: ComponentLink | null;
  /** The link names a component that is not in the project any more. */
  broken: boolean;
  /** For the first instance; the others differ only in their properties. */
  candidates: ComponentCandidate[];
}

function above(n: DesignNode, nodes: Map<string, DesignNode>, rootId: string): DesignNode[] {
  const up: DesignNode[] = [];
  for (let at = n; at.id !== rootId && at.parentId;) {
    const p = nodes.get(at.parentId);
    if (!p) break;
    up.push(p);
    at = p;
  }
  return up;
}
/** A text no property stands for is given its layer's name, so that a link can still say where it goes. */
function describe(n: DesignNode, inside: DesignNode[]): FigmaInstance {
  const texts = inside.filter((t) => t.typography && t.effectiveVisible);
  const own = n.component?.properties ?? [];
  const said = new Set(own.filter((p) => p.kind === 'text').map((p) => String(p.value)));
  const seen = new Map<string, number>();
  const layers = texts.filter((t) => !said.has(t.typography!.characters)).map((t) => {
    const nth = (seen.get(t.name) ?? 0) + 1;
    seen.set(t.name, nth);
    return { name: nth > 1 ? `${t.name} ${nth}` : t.name, kind: 'layer', value: t.typography!.characters };
  });
  return {
    name: n.name,
    component: { componentName: n.component?.componentName ?? null, componentSetName: n.component?.componentSetName ?? null, properties: [...own.map(({ name, kind, value }) => ({ name, kind, value })), ...layers] },
    texts: texts.map((t) => t.typography!.characters),
    ...(typeof n.component?.['remote'] === 'boolean' ? { library: n.component['remote'] } : {}),
  };
}
/** One instance, from the nodes inside it. */
export const describeInstance = (nodes: Map<string, DesignNode>, id: string): FigmaInstance => describe(nodes.get(id)!, [...nodes.values()].filter((n) => n.id !== id));

export function frameComponents(o: { nodes: Map<string, DesignNode>; rootId: string; device: Device; fileKey: string; components: ComponentInfo[]; links: Map<string, ComponentLink>; /** The page reads from right to left. */ rtl?: boolean; scale?: Scale | undefined }): FrameComponent[] {
  const { nodes, rootId } = o;
  const inside = new Map<string, DesignNode[]>();
  const parents = new Map<string, string[]>();
  for (const n of nodes.values()) {
    const around = above(n, nodes, rootId).filter((a) => a.nodeType === 'INSTANCE' && a.id !== rootId).map((a) => a.id);
    parents.set(n.id, around);
    for (const a of around) { const list = inside.get(a); if (list) list.push(n); else inside.set(a, [n]); }
  }
  const out = new Map<string, FrameComponent>();
  for (const n of nodes.values()) {
    if (n.nodeType !== 'INSTANCE' || !n.effectiveVisible || n.id === rootId || o.device.nodeIds.has(n.id)) continue;
    const key = figmaKey(n, o.fileKey);
    const link = o.links.get(key);
    const figma = describe(n, inside.get(n.id) ?? []);
    const candidates = matchComponent(figma, o.components, link);
    let g = out.get(key);
    if (!g) out.set(key, g = { figmaKey: key, name: n.component?.componentSetName ?? n.component?.componentName ?? n.name, instances: [], link: link ?? null, broken: !!link?.component && candidates[0]?.source !== 'manual', candidates });
    g.instances.push({ nodeId: n.id, figma, nested: parents.get(n.id)!.length > 0, covered: false, use: chosen(candidates, link) });
  }
  const all = [...out.values()];
  // The innermost first, because what holds them must know whether they stand on their own.
  const uses = new Map(all.flatMap((g) => g.instances.map((x) => [x.nodeId, x] as const)));
  for (const [id, x] of [...uses].sort((a, b) => nodes.get(b[0])!.depth - nodes.get(a[0])!.depth)) {
    const info = x.use?.element && !x.use.problem ? o.components.find((c) => c.name === x.use!.component && c.file === x.use!.file) : undefined;
    if (!info) continue;
    const c = nodes.get(id)!.component;
    x.fill = fillElement({
      id, nodes, info, props: x.use!.mappedProps, figmaName: c?.componentSetName ?? c?.componentName ?? '', rtl: o.rtl ?? false, scale: o.scale, isPicture: (n) => isPicture(n, nodes, { has: (inner) => { const u = uses.get(inner)?.use; return !!u && !u.problem; } }),
      stands: (inner) => { const u = uses.get(inner)?.use; return u && !u.problem ? { tag: u.component } : null; },
    });
    x.use = { ...x.use!, mappedProps: x.fill.props, problem: x.fill.problem };
  }
  // What stands inside something that is reused comes with it, unless it was put there on purpose.
  const written = new Set<string>();
  const visit = (id: string) => {
    written.add(id);
    const x = uses.get(id);
    if (x?.use && !x.use.problem) { for (const c of x.fill?.contents ?? []) if (c.kind === 'node') visit(c.nodeId); return; }
    for (const c of nodes.get(id)?.childIds ?? []) if (nodes.has(c)) visit(c);
  };
  visit(rootId);
  for (const [id, x] of uses) x.covered = !written.has(id);
  return all;
}
