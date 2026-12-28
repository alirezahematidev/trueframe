import type { GraphClient } from '@pixelforge/core-client';
import type { DesignNode, Hotspot, Rect, Scene, SceneAction, ScenePart } from '@pixelforge/shared-types';
import { ownerOf, type FindLinked } from './behaviour.ts';
import { loadNodes } from './tree.ts';

/** `drawn`: the picture reaches as far as the layer paints, not only as far as its box. */
export interface SceneNeeds { scene: Scene; pictures: { id: string; drawn: boolean }[] }

/** Each part is a picture of its own. Beyond this, a design is shown in larger ones. */
const MOST_PARTS = 150;
/** What a box looks like, without where it stands. */
const LOOK = /^(background-(color|image|size|position|repeat)|border(-|$)|box-shadow|outline|opacity|filter|backdrop-filter|mix-blend-mode|overflow)/;
/** What can still be seen moving when a layer is a picture. */
const ON_PICTURES = new Set(['translate', 'rotate', 'scale', 'transform', 'opacity', 'filter', 'offset-distance', 'transform-origin']);
const BOXES = new Set(['FRAME', 'GROUP', 'INSTANCE', 'COMPONENT', 'SECTION']);
const same = (a: Rect, b: Rect) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;

/**
 * Takes a design apart as far as it moves: what has keyframes or changes to another variant becomes a
 * part of its own, and everything beside it a picture. So it can be played with Figma's own pictures.
 */
export async function buildScene(o: { graph: GraphClient; /** In that graph. */ id: string; /** In the file that is open, where Figma draws it. */ shownAs?: string; linked: FindLinked }): Promise<SceneNeeds> {
  const { graph } = o;
  const [nodes, behaviour] = await Promise.all([loadNodes(graph, o.id), graph.behaviour(o.id)]);
  const root = nodes.get(o.id)!;
  const at = root.geometry.absoluteBounds!;
  const here = (o.shownAs ?? o.id) === o.id;
  const place = (r: Rect): Rect => ({ x: r.x - at.x, y: r.y - at.y, width: r.width, height: r.height });
  const notes: string[] = [];

  const acting = behaviour.nodes.filter((b) => b.interactions.length && !b.hidden && b.bounds);
  const targets = await o.linked([...new Set(acting.flatMap((b) => b.interactions.flatMap((i) => i.actions.flatMap((a) => a.destinationId ?? []))))]);
  const target = new Map(await Promise.all([...targets].map(async ([id, l]) => [id, await l.graph.node(l.id)] as const)));
  const slots = new Map<string, DesignNode>();
  const hotspots: Hotspot[] = acting.map((b) => ({
    id: b.id, name: b.name, rect: place(b.bounds!), interactions: b.interactions.map((i) => ({ ...i, actions: i.actions.map((a): SceneAction => {
      if (a.kind !== 'change_to') return a;
      const owner = ownerOf(nodes.get(b.id)!, target.get(a.destinationId ?? '')?.component?.componentSetId ?? null, nodes, (x) => x.component?.componentSetId);
      // In a variant, what no instance in it answers for is about the variant itself.
      const inner = owner && owner.id !== root.id ? owner : null;
      if (inner) slots.set(inner.id, inner);
      return { ...a, owner: inner?.id ?? null };
    }) })),
  }));

  // ---- taking it apart ----
  const moving = [...nodes.values()].filter((n) => n.motion?.tracks.length && n.effectiveVisible && n.geometry.absoluteBounds);
  const children = (n: DesignNode) => n.childIds.map((c) => nodes.get(c)).filter((c): c is DesignNode => !!c?.effectiveVisible && !!c.geometry.absoluteBounds).sort((a, b) => a.zIndex - b.zIndex);
  const whole = (n: DesignNode): string | null => !BOXES.has(n.nodeType) ? 'is no box' : children(n).some((c) => c.style['isMask']) ? 'has a mask' : Math.abs(n.geometry.absoluteRotation ?? 0) > 0.01 ? 'is turned' : n.style.fills.some((f) => f.visible && f.image) ? 'has a picture as its background' : null;
  const open = (wanted: DesignNode[]) => {
    const out = new Set<string>();
    for (const n of wanted) {
      const up: DesignNode[] = [];
      for (let p = nodes.get(n.id === root.id ? '' : n.parentId ?? ''); p; p = p.id === root.id ? undefined : nodes.get(p.parentId ?? '')) up.push(p);
      if (up.every((p) => !whole(p))) for (const p of up) out.add(p.id);
    }
    return out;
  };
  const count = (n: DesignNode, opened: Set<string>): number => (opened.has(n.id) ? children(n).reduce((s, c) => s + count(c, opened), 0) : 1);
  let opened = here ? open([...moving, ...slots.values()]) : new Set<string>();
  if (count(root, opened) > MOST_PARTS) { opened = open(moving); if (count(root, opened) > MOST_PARTS) opened = new Set(); notes.push('It has too many layers to take all of it apart. What changes is laid over what was there.'); }
  const pictures: SceneNeeds['pictures'] = [];
  const shown = new Set<string>();
  const part = async (n: DesignNode): Promise<ScenePart> => {
    shown.add(n.id);
    const id = n === root ? o.shownAs ?? n.id : n.id;
    const box = n.geometry.absoluteBounds!;
    const base = { id, name: n.name, rect: place(box), motion: n.motion?.tracks.length ? n.motion : null };
    if (opened.has(n.id)) {
      const { declarations } = await graph.css(n.id);
      return { ...base, css: Object.fromEntries(Object.entries(declarations).filter(([k]) => LOOK.test(k))), picture: null, parts: await Promise.all(children(n).map(part)) };
    }
    const paints = n.geometry.renderBounds;
    // Letters end before their box does, and a line has no box at all.
    const outside = !!paints && !same(paints, box) && (paints.x < box.x - 0.5 || paints.y < box.y - 0.5 || paints.x + paints.width > box.x + box.width + 0.5 || paints.y + paints.height > box.y + box.height + 0.5);
    // A screen ends at its edge, whatever hangs over it.
    const drawn = (n !== root || !here) && outside;
    pictures.push({ id, drawn });
    const unseen = [...new Set(n.motion?.tracks.map((t) => t.property).filter((p) => !ON_PICTURES.has(p)))];
    if (unseen.length) notes.push(`"${n.name}" is shown as a picture, so this part of its animation is not seen: ${unseen.join(', ')}.`);
    return { ...base, css: null, picture: place(drawn ? paints! : box), parts: [] };
  };
  const tree = await part(root);
  for (const n of moving) if (!shown.has(n.id)) { const p = nodes.get(n.parentId ?? ''); notes.push(`"${n.name}" stands still here: ${p && whole(p) ? `"${p.name}" ${whole(p)}, so it cannot be taken apart` : 'it could not be taken apart'}.`); }
  for (const b of behaviour.nodes) if (b.motion?.notRead.length && !b.hidden) notes.push(`Of the animation of "${b.name}", this is not shown: ${b.motion.notRead.join(', ')}.`);
  /** Whether the file says so. That it does not is no proof: the component around it may have set it. */
  const own = (n: DesignNode): true | null => {
    const c = n.component as { overrides?: { fields: string[] }[] } & NonNullable<DesignNode['component']>;
    return c.overrides?.some((v) => v.fields.includes('characters')) || c.properties.some((p) => p.kind === 'TEXT' || p.kind === 'INSTANCE_SWAP') ? true : null;
  };
  const inside = acting.flatMap((b) => b.interactions.flatMap((i) => i.actions.flatMap((a) => (a.kind === 'scroll_to' && nodes.get(a.destinationId ?? '')?.geometry.absoluteBounds ? [a.destinationId!] : []))));
  const readable = (id: string) => target.has(id) || nodes.has(id);
  return {
    pictures,
    scene: {
      id: o.shownAs ?? o.id, name: root.name, type: root.nodeType, width: at.width, height: at.height, root: tree, hotspots, notes,
      slots: [...slots.values()].map((n) => ({ id: n.id, name: n.name, own: own(n), rect: place(n.geometry.absoluteBounds!), apart: shown.has(n.id), shows: n.component?.componentId ?? null })),
      places: Object.fromEntries(inside.map((id) => [id, place(nodes.get(id)!.geometry.absoluteBounds!)])),
      destinations: Object.fromEntries(acting.flatMap((b) => b.interactions.flatMap((i) => i.actions.flatMap((a) => (a.destinationId ? [[a.destinationId, readable(a.destinationId) ? target.get(a.destinationId)?.name ?? nodes.get(a.destinationId)!.name : null] as const] : []))))),
    },
  };
}
