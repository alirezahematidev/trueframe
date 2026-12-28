import { buildScene, type SceneNeeds } from '@pixelforge/code-generator';
import { normalizeNodeId } from '@pixelforge/figma-rest';
import { PixelForgeError, type Scene, type ScenePart } from '@pixelforge/shared-types';
import type { Platform } from './tools.ts';

/** Scenes that can be played, and why others cannot. */
export interface Played { designId: string; scenes: Scene[]; missing: { id: string; reason: string }[] }

/**
 * Screens, overlays and variants of a design with everything needed to play them. All of their
 * pictures are asked for at once, because a request for one counts as much as one for many.
 */
export async function play({ designs }: Pick<Platform, 'designs'>, designId: string, ids: string[]): Promise<Played> {
  const wanted = [...new Set(ids.map(normalizeNodeId))];
  const linked = (x: string[]) => designs.linked(designId, x);
  const found = await linked(wanted);
  const missing: Played['missing'] = wanted.filter((id) => !found.has(id)).map((id) => ({ id, reason: 'Figma did not give this layer' }));
  const needs: SceneNeeds[] = [];
  for (const [id, l] of found) {
    const n = await l.graph.node(l.id);
    if (!n.geometry.absoluteBounds) { missing.push({ id, reason: `"${n.name}" has no size` }); continue; }
    const s = await buildScene({ graph: l.graph, id: l.id, shownAs: id, linked });
    // It can still be shown: Figma draws a variant from a library whole.
    if (l.shell) s.scene.notes.push(`What "${n.name}" does itself is not known, because ${l.shell}.`);
    needs.push(s);
  }
  // What an instance is made from is drawn as well, to see whether the instance looks like it.
  const origins = needs.flatMap((n) => n.scene.slots.flatMap((s) => { const own = n.pictures.find((x) => x.id === s.id); return own && s.shows ? [{ id: s.shows, drawn: own.drawn }] : []; }));
  const all = new Map([...origins, ...needs.flatMap((n) => n.pictures)].map((x) => [x.id, x]));
  const drawn = await designs.pictures(designId, [...all.values()]);
  await Promise.all(needs.flatMap(({ scene }) => scene.slots.map(async (s) => {
    const alike = s.apart && s.shows ? await designs.lookAlike(designId, s.id, s.shows) : null;
    if (alike !== null) s.own = !alike;
    if (s.own) scene.notes.push(`"${s.name}" looks different from its component, by a text or a theme of its own. Figma only draws the component’s other variants as they are, so its own look is gone while it is changed.`);
  })));
  const settle = (p: ScenePart): void => {
    if (p.picture) {
      const size = drawn.get(p.id);
      // Figma's word on the size is the picture itself. It stays centred on where it belongs.
      if (!size) p.picture = null;
      else if (Math.abs(size.width - p.picture.width) > 1 || Math.abs(size.height - p.picture.height) > 1) p.picture = { x: p.picture.x + (p.picture.width - size.width) / 2, y: p.picture.y + (p.picture.height - size.height) / 2, ...size };
    }
    p.parts.forEach(settle);
  };
  for (const { scene } of needs) settle(scene.root);
  if (!needs.length && missing.length) throw new PixelForgeError('nothing_to_play', missing[0]!.reason);
  return { designId, scenes: needs.map((n) => n.scene), missing };
}
