import { createHash } from 'node:crypto';
import type { CoreClient, GraphClient } from '@pixelforge/core-client';
import { FigmaApiError, normalizeNodeId, type FigmaClient } from '@pixelforge/figma-rest';
import type { PixelForgeError, Row } from '@pixelforge/shared-types';

/** A layer from elsewhere: another place in the file, or the library a component comes from. */
export interface Linked {
  graph: GraphClient;
  /** Its ID in that graph. In its library, a component has another one than here. */
  id: string;
  /** Why the layers inside it are not known. A file only holds the outside of a component from a library. */
  shell: string | null;
}
interface Entry { graphId: string; path: string; generation: number; id: string; shell: string | null }
type Cached = (key: string, load: () => Promise<Uint8Array>) => Promise<string>;
export interface LinkedIn { id: string; fileKey: string; version: string | null; variablesPath: string | undefined }

const REFUSED_MS = 3_600_000;
/** A URL has a limit, and so has an answer. */
const AT_ONCE = 40;
const mark = (ids: string[]) => createHash('sha256').update(ids.join()).digest('hex').slice(0, 12);

/**
 * What a prototype leads to: screens and variants that are outside the design that was opened. They
 * are read once per version, and are no designs of their own.
 */
export class LinkedLayers {
  readonly #core: CoreClient;
  readonly #cached: Cached;
  readonly #rest: () => FigmaClient | undefined;
  readonly #known = new Map<string, Map<string, Entry | null>>();
  #refused: { rest: FigmaClient; until: number; why: string } | null = null;
  #asking: Promise<void> | null = null;
  constructor(o: { core: CoreClient; cached: Cached; rest: () => FigmaClient | undefined }) { this.#core = o.core; this.#cached = o.cached; this.#rest = o.rest; }

  /** One that Figma does not have, or that cannot be asked for, is left out. */
  async find(d: LinkedIn, own: GraphClient, ids: string[], sent: Record<string, unknown> | null): Promise<Map<string, Linked>> {
    const out = new Map<string, Linked>();
    const known = this.#known.get(d.id) ?? this.#known.set(d.id, new Map()).get(d.id)!;
    const build = async (graphId: string, path: string) => (await this.#core.buildGraph({ graphId, responsePath: path, ...(d.variablesPath ? { variablesPath: d.variablesPath } : {}) })
      .catch((e: unknown) => { if ((e as PixelForgeError).code === 'graph_error') return { roots: [] as Row[] }; throw e; })).roots;
    const keep = (id: string, e: Entry | null) => { known.set(id, e); if (e) out.set(id, { graph: this.#core.graph(e.graphId), id: e.id, shell: e.shell }); };

    let ask: string[] = [];
    for (const id of new Set(ids.map(normalizeNodeId))) {
      const e = known.get(id);
      if (e) { if (e.generation !== this.#core.generation) { await build(e.graphId, e.path); e.generation = this.#core.generation; } keep(id, e); }
      else if (e === undefined) { if (await own.node(id).then(() => true, () => false)) out.set(id, { graph: own, id, shell: null }); else ask.push(id); }
    }
    const generation = this.#core.generation;
    const there = ask.filter((id) => sent?.[id]);
    if (there.length) {
      const graphId = `${d.id}#sent-${mark(there)}`;
      const path = await this.#cached(`merged:${graphId}`, async () => Buffer.from(JSON.stringify({ name: '', nodes: Object.fromEntries(there.map((id) => [id, sent![id]])) })));
      const roots = await build(graphId, path);
      for (const id of there) if (roots.some((r) => r.id === id)) keep(id, { graphId, path, generation, id, shell: null });
      ask = ask.filter((id) => !out.has(id));
    }
    const rest = this.#rest();
    if (!ask.length || d.version === null || !rest) return out;

    const shells: { id: string; key: string; entry: Entry }[] = [];
    for (let i = 0; i < ask.length; i += AT_ONCE) {
      const part = ask.slice(i, i + AT_ONCE).sort();
      const graphId = `${d.id}#linked-${mark(part)}`;
      const path = await this.#cached(`rest:${graphId}`, () => rest.getNodes(d.fileKey, part, { version: d.version! }));
      const roots = await build(graphId, path);
      for (const id of part) {
        const root = roots.find((r) => r.id === id);
        const entry: Entry | null = root ? { graphId, path, generation, id, shell: null } : null;
        if (root?.type === 'COMPONENT' && !root.children) {
          const { component } = await this.#core.graph(graphId).node(id);
          if (component?.['remote'] && component.componentKey) { shells.push({ id, key: component.componentKey, entry: entry! }); continue; }
        }
        keep(id, entry);
      }
    }
    if (shells.length) await this.#fromLibraries(d, rest, shells, build, keep);
    return out;
  }

  /** The layers inside a component are in the file of its library, if the token may look there. */
  async #fromLibraries(d: LinkedIn, rest: FigmaClient, shells: { id: string; key: string; entry: Entry }[], build: (graphId: string, path: string) => Promise<Row[]>, keep: (id: string, e: Entry) => void): Promise<void> {
    const outside = (why: string) => { for (const s of shells) if (!done.has(s.id)) keep(s.id, { ...s.entry, shell: why }); };
    const done = new Set<string>();
    // One answer tells whether the token may look there. Nobody else asks before it has come, because each question counts.
    while (this.#asking) await this.#asking;
    if (this.#refused?.rest === rest && this.#refused.until > Date.now()) { outside(this.#refused.why); return; }
    let told = () => {};
    const mine = new Promise<void>((r) => { told = () => { if (this.#asking === mine) this.#asking = null; r(); }; });
    this.#asking = mine;
    try {
      const [first, ...others] = shells;
      const place = async (s: (typeof shells)[number]) => ({ ...s, ...(await rest.getComponent(s.key)) });
      const known = await place(first!);
      told();
      const places = [known, ...(await Promise.all(others.map(place)))];
      for (const file of new Set(places.map((p) => p.fileKey))) {
        const here = places.filter((p) => p.fileKey === file);
        const ids = [...new Set(here.map((p) => p.nodeId))].sort();
        const graphId = `${d.id}#library-${mark([file, ...ids])}`;
        const path = await this.#cached(`rest:${graphId}`, () => rest.getNodes(file, ids));
        const roots = await build(graphId, path);
        for (const p of here) if (roots.some((r) => r.id === p.nodeId)) { done.add(p.id); keep(p.id, { graphId, path, generation: this.#core.generation, id: p.nodeId, shell: null }); }
      }
      outside('its library did not give its layers');
    } catch (e) {
      if (!(e instanceof FigmaApiError)) throw e;
      const scope = [401, 403].includes(e.status);
      const why = scope ? 'they are in a library, which this Figma token may not read. A token with library_assets:read, or the PixelForge plugin, can' : `they are in a library: ${e.message}`;
      if (scope) this.#refused = { rest, until: Date.now() + REFUSED_MS, why };
      outside(why);
    } finally { told(); }
  }

  async forget(designId: string): Promise<void> {
    const graphs = new Set([...(this.#known.get(designId)?.values() ?? [])].flatMap((e) => (e && e.generation === this.#core.generation ? [e.graphId] : [])));
    this.#known.delete(designId);
    for (const graphId of graphs) await this.#core.call('graph.drop', { graphId });
  }
}
