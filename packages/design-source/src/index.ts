import { readFileSync } from 'node:fs';
import type { CoreClient, GraphClient } from '@pixelforge/core-client';
import type { FigmaDesktopProvider } from '@pixelforge/figma-desktop';
import { asNodesResponse, asVariablesResponse, findSnapshot, mergeSnapshot, type Conflict, type FoundSnapshot } from '@pixelforge/figma-plugin-bridge';
import { FigmaApiError, normalizeNodeId, parseFigmaUrl, type FigmaClient } from '@pixelforge/figma-rest';
import { PixelForgeError, type DesignNode, type Device, type GraphSummary, type ImageInfo, type Row } from '@pixelforge/shared-types';
import type { Artifact, Store } from '@pixelforge/storage';
import { createHash } from 'node:crypto';
import { asVariables, each, nameByLists, nameVariables, readCode, sameFile, variablesIn, worthAsking, type Json, type Naming } from './desktop.ts';
import { LinkedLayers, type Linked } from './linked.ts';
import { readMotion } from './motion.ts';

export type { Linked } from './linked.ts';

/** One place data came from, and how that went. */
export interface SourceRecord { source: string; status: 'ok' | 'unavailable' | 'failed'; detail: string; retrievedAt: string; cached: boolean }

export interface Design {
  /** Stable for the same file version and node. */
  id: string;
  fileKey: string;
  /** `null` when the provider cannot tell which version it read. */
  version: string | null;
  nodeId: string | null;
  summary: GraphSummary;
  sources: SourceRecord[];
  /** Set when only the top levels were fetched; deeper nodes exist but are not here. */
  depthLimit: number | null;
  /** Where the plugin and the REST API disagree. The REST value was used. */
  conflicts: Conflict[];
}

export interface Reference {
  artifact: Artifact;
  info: ImageInfo;
  /** Image pixels per design pixel, measured from the image rather than assumed. */
  scale: number;
  source: string;
  warnings: string[];
}

export type ProviderName = 'rest' | 'desktop' | 'plugin';

interface Loaded { design: Design; responsePath: string; variablesPath: string | undefined; generation: number; snapshot: string | null }

const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
const VERSION_TTL_MS = 30_000;
/** A plan that does not offer variables will not do so a minute later, and asking counts against the limit. */
const DENIED_TTL_MS = 3_600_000;
/** The desktop app is asked again after this long, once it could not help. */
const APP_AWAY_MS = 60_000;
/** Calls to the desktop app beyond the first ones for a design, to name more of its variables. They count against the plan of the person. */
const MORE_LISTS = 2;
/** Pixels for each unit of a layer that is played, so that it is sharp on dense screens. */
const PART_SCALE = 2;
/** Figma draws them all before it answers. */
const PARTS_AT_ONCE = 60;
/** What the desktop app said about one node in one version of its file. */
interface AppAnswer { code: string | null; lists: [string, Record<string, unknown>][]; /** Null until it was answered. */ motion: unknown }
interface Head { name: string; version: string; lastModified: string | null; /** Set when Figma could not be asked now: when this was last true. */ seenAt?: string }

export class DesignSource {
  readonly #core: CoreClient;
  readonly #store: Store;
  readonly #rest: () => FigmaClient | undefined;
  readonly #desktop: () => FigmaDesktopProvider | undefined;
  readonly #loaded = new Map<string, Loaded>();
  readonly #linked: LinkedLayers;
  readonly #heads = new Map<string, { at: number; head: Promise<Head> }>();
  readonly #denied = new Map<string, { until: number; rest: FigmaClient; record: SourceRecord }>();

  constructor(o: { core: CoreClient; store: Store; rest?: FigmaClient | (() => FigmaClient | undefined) | undefined; desktop?: FigmaDesktopProvider | (() => FigmaDesktopProvider | undefined) | undefined }) {
    this.#core = o.core;
    this.#store = o.store;
    const { rest, desktop } = o;
    // Credentials can change while running, so providers may be looked up each time.
    this.#rest = typeof rest === 'function' ? rest : () => rest;
    this.#desktop = typeof desktop === 'function' ? desktop : () => desktop;
    this.#linked = new LinkedLayers({ core: o.core, rest: this.#rest, cached: async (key, load) => (await this.#cached(key, 'application/json', load)).path });
  }

  #requireRest(): FigmaClient {
    const rest = this.#rest();
    if (!rest) {
      throw new PixelForgeError('figma_token_missing', 'No Figma token is configured',
        'Set FIGMA_TOKEN to a personal access token with file_content:read, or use provider "desktop" with the file open in Figma.');
    }
    return rest;
  }

  /** Name and newest version. While Figma's rate limit forbids asking, what it last said, marked as such. */
  head(fileKey: string): Promise<Head> {
    const rest = this.#requireRest();
    const known = this.#heads.get(fileKey);
    if (known && Date.now() - known.at < VERSION_TTL_MS) return known.head;
    const key = `rest:head:${fileKey}`;
    const head = rest.getFileHead(fileKey).then((h): Head => { this.#store.cachePut(key, Buffer.from('{}'), 'application/json', h); return h; }, (e: unknown): Head => {
      const last = e instanceof FigmaApiError && e.code === 'figma_rate_limited' ? this.#store.cacheGet(key) : undefined;
      if (!last) throw e;
      return { ...(last.meta as unknown as Head), seenAt: last.createdAt };
    });
    this.#heads.set(fileKey, { at: Date.now(), head });
    head.catch(() => this.#heads.delete(fileKey));
    return head;
  }

  /** Content for a fixed file version never changes, so it is cached for good. */
  async #cached(key: string, mime: string, load: () => Promise<Uint8Array>): Promise<{ path: string; cached: boolean; at: string }> {
    const hit = this.#store.cacheGet(key);
    if (hit) return { path: hit.path, cached: true, at: hit.createdAt };
    return { path: this.#store.cachePut(key, await load(), mime), cached: false, at: new Date().toISOString() };
  }

  /** Loads a design from a Figma URL. Without a node, only pages and top frames are read. */
  async open(url: string, o: { provider?: ProviderName } = {}): Promise<Design> {
    const t = parseFigmaUrl(url);
    return this.openNode(t.fileKey, t.nodeId, { ...o, ...(t.versionId ? { version: t.versionId } : {}) });
  }

  async openNode(fileKey: string, nodeId: string | null, o: { provider?: ProviderName; version?: string } = {}): Promise<Design> {
    const provider = o.provider ?? (this.#rest() ? 'rest' : nodeId && this.#snapshot(fileKey, null, nodeId) ? 'plugin' : this.#desktop() ? 'desktop' : 'rest');
    if (provider === 'plugin') return this.#openPlugin(fileKey, nodeId);
    return provider === 'desktop' ? this.#openDesktop(fileKey, nodeId) : this.#openRest(fileKey, nodeId, o.version);
  }

  async #openRest(fileKey: string, nodeId: string | null, pinned?: string): Promise<Design> {
    const rest = this.#requireRest();
    const head = pinned ? undefined : await this.head(fileKey);
    const version = pinned ?? head!.version;
    const id = `${fileKey}@${version}/${nodeId ?? 'file'}`;
    const ready = this.#loaded.get(id);
    const snapshot = nodeId ? this.#snapshot(fileKey, (await this.head(fileKey).catch(() => null))?.name ?? null, nodeId) : null;
    // Variables that could not be read for a passing reason are asked for again after a while.
    const lacking = ready?.design.sources.some((s) => s.source === 'rest:variables' && s.status === 'failed' && Date.now() - Date.parse(s.retrievedAt) > 60_000);
    if (ready && !lacking && ready.generation === this.#core.generation && ready.snapshot === (snapshot?.artifactId ?? null) && !(await this.#appIsBack(ready.design))) return ready.design;

    const depthLimit = nodeId ? null : 2;
    const [nodes, variables] = await Promise.all([
      this.#cached(`rest:${id}`, 'application/json', () =>
        nodeId ? rest.getNodes(fileKey, [nodeId], { version }) : rest.getFile(fileKey, { depth: 2, version })),
      this.#variables(rest, fileKey, version),
    ]);
    const sources: SourceRecord[] = [
      { source: nodeId ? 'rest:nodes' : 'rest:file', status: 'ok', detail: `version ${version}${head?.seenAt ? `, the newest one on ${head.seenAt}. Figma's rate limit does not allow asking for a newer one now` : ''}`, retrievedAt: nodes.at, cached: nodes.cached },
      variables.record,
    ];
    if (!snapshot) {
      const app = nodeId ? await this.#fromApp(id, nodeId, nodes.path, !variables.path) : null;
      sources.push(...(app?.sources ?? []));
      return this.#load({ id, fileKey, version, nodeId, sources, depthLimit, conflicts: [] }, app?.path ?? nodes.path, variables.path ?? app?.variablesPath);
    }

    const m = mergeSnapshot(JSON.parse(readFileSync(nodes.path, 'utf8')) as Record<string, unknown>, snapshot.snapshot);
    const useVariables = !variables.path && snapshot.snapshot.variables.length > 0;
    const parts = [`${m.filled.length} properties REST did not report`, ...(useVariables ? [`${snapshot.snapshot.variables.length} variables`] : []), `${m.conflicts.length} disagreements, where the REST value was used`];
    if (m.onlyInPlugin.length) parts.push(`${m.onlyInPlugin.length} nodes that are not in this file version were ignored`);
    if (snapshot.fileUnconfirmed) parts.push('matched by file name only, because the plugin cannot see the file key');
    sources.push({ source: 'plugin', status: 'ok', detail: parts.join('; '), retrievedAt: snapshot.takenAt, cached: false });
    return this.#load({ id, fileKey, version, nodeId, sources, depthLimit, conflicts: m.conflicts }, this.#keep(`merged:${id}`, m.response), useVariables ? this.#keep(`merged:${id}#variables`, asVariablesResponse(snapshot.snapshot)) : variables.path, snapshot.artifactId);
  }

  /** Something PixelForge put together, kept under a key that belongs to its design. */
  #keep(key: string, value: unknown): string { return this.#store.cachePut(key, Buffer.from(JSON.stringify(value)), 'application/json'); }

  /** True when the desktop app could not help before, and might now. */
  async #appIsBack(d: Design): Promise<boolean> {
    const missed = d.sources.find((s) => s.source.startsWith('figma-desktop') && s.status !== 'ok');
    if (!missed || Date.now() - Date.parse(missed.retrievedAt) < APP_AWAY_MS) return false;
    missed.retrievedAt = new Date().toISOString();
    return await this.#desktop()?.isAvailable() ?? false;
  }

  /**
   * What REST does not tell, from the Figma desktop app if it runs: the names of variables, when the
   * plan does not offer them, and animations. The app only knows the file that is open in it, so its
   * layers must be the ones of this file.
   */
  async #fromApp(id: string, nodeId: string, responsePath: string, wantNames: boolean): Promise<{ path?: string; variablesPath?: string; sources: SourceRecord[] } | null> {
    const app = this.#desktop();
    if (!app || !/^\d+:\d+$/.test(nodeId)) return null;
    const response = JSON.parse(readFileSync(responsePath, 'utf8')) as { nodes?: Record<string, { document?: Json } | null> };
    const root = response.nodes?.[nodeId]?.document;
    if (!root || ['CANVAS', 'DOCUMENT', 'SECTION'].includes(String(root['type']))) return null;
    const names = wantNames && variablesIn(root).size > 0;
    const key = `figma-desktop:${id}#answer`;
    const known = this.#store.cacheGet(key);
    const stored = known ? JSON.parse(readFileSync(known.path, 'utf8')) as AppAnswer : null;
    const at = known?.createdAt ?? new Date().toISOString();
    const say = (part: string, status: SourceRecord['status'], detail: string): SourceRecord => ({ source: `figma-desktop:${part}`, status, detail, retrievedAt: at, cached: !!stored });

    let answer = stored && stored.motion !== null && (stored.code !== null || !names) ? stored : null;
    let still: string | null = null;
    if (!answer) {
      const named = !names || !!stored?.code;
      try {
        const [motion, code, list] = await Promise.all([
          stored?.motion ?? app.getMotion(nodeId).catch((e: unknown) => { if ((e as PixelForgeError).code === 'figma_desktop_unavailable') throw e; still = (e as Error).message; return null; }),
          named ? stored?.code ?? null : app.getCode(nodeId), named ? null : app.getVariables(nodeId),
        ]);
        answer = { code, lists: list ? [[nodeId, list]] : stored?.lists ?? [], motion };
        // Only the layers tell which file is open.
        if (code === null && readMotion(motion).size) answer.code = await app.getCode(nodeId);
        if (answer.code !== null && !sameFile(root, readCode(answer.code))) throw new PixelForgeError('another_file', 'another file is open in the Figma desktop app, or an older state of this one. Open this file there, and open the design again');
      } catch (e) {
        if (!(e instanceof PixelForgeError)) throw e;
        const missing = names ? 'names of variables and animations' : 'animations';
        return { sources: [say('all', 'unavailable', `${missing} are not known: ${e.code === 'figma_desktop_unavailable' ? 'the Figma desktop app does not run, or its MCP server is off' : e.message}`)] };
      }
    }

    const sources: SourceRecord[] = [];
    let variablesPath: string | undefined;
    if (names) {
      const lists = new Map(answer.lists);
      const naming: Naming = nameVariables(root, readCode(answer.code!), lists.get(nodeId) ?? {});
      nameByLists(root, naming, lists);
      for (let left = answer.lists.length > 1 ? 0 : MORE_LISTS; left > 0; left--) {
        const next = worthAsking(root, naming, new Set(lists.keys()));
        if (!next) break;
        // What is known is kept when the app does not go on.
        lists.set(next, await app.getVariables(next).catch(() => ({})));
        nameByLists(root, naming, lists);
      }
      answer.lists = [...lists];
      const hidden = [...naming.unnamed.values()].filter((r) => r.includes('only on hidden layers')).length;
      const unsure = naming.unnamed.size - hidden;
      sources.push(say('variables', naming.named.size ? 'ok' : 'failed', `${naming.named.size} variables named by the code and lists of the Figma desktop app${unsure ? `; ${unsure} could not be told apart` : ''}${hidden ? `; ${hidden} are only on hidden layers` : ''}. Collections and modes are not known`));
      if (naming.named.size) variablesPath = this.#keep(`merged:${id}#variables`, asVariables(naming));
    }
    if (stored !== answer) this.#keep(key, answer);

    const motion = readMotion(answer.motion);
    const notes = new Map(readCode(answer.code ?? '').flatMap((e) => (e.annotation ? [[e.id, e.annotation] as const] : [])));
    let added = 0;
    each(root, (n) => {
      const nid = String(n['id']);
      const m = motion.get(nid);
      if (m) { n['pixelforgeMotion'] = m; added++; }
      // REST has notes itself. This is for one that it leaves out.
      const note = notes.get(nid);
      if (note && !(n['annotations'] as unknown[] | undefined)?.length) { n['annotations'] = [{ label: note }]; added++; }
    });
    sources.push(answer.motion === null ? say('motion', 'failed', `animations are not known: ${still ?? 'the Figma desktop app did not answer'}`) : say('motion', 'ok', motion.size ? `${motion.size} animated layers` : 'no animated layers'));
    return { ...(added ? { path: this.#keep(`merged:${id}`, response) } : {}), ...(variablesPath ? { variablesPath } : {}), sources };
  }

  #snapshot(fileKey: string, fileName: string | null, nodeId: string): FoundSnapshot | null { return findSnapshot(this.#store, { fileKey, fileName, nodeId: normalizeNodeId(nodeId) }); }

  /** Only what the plugin sent. Used when there is no token, or on request. */
  async #openPlugin(fileKey: string, nodeId: string | null): Promise<Design> {
    const s = nodeId ? this.#snapshot(fileKey, null, nodeId) : null;
    if (!s || !nodeId) throw new PixelForgeError('snapshot_missing', 'The PixelForge plugin has not sent this node', 'Select it in Figma and press Send in the plugin.');
    const id = `${fileKey}@plugin-${s.artifactId.slice(-12)}/${nodeId}`;
    return this.#load({
      id, fileKey, version: null, nodeId, depthLimit: null, conflicts: [],
      sources: [{ source: 'plugin', status: 'ok', detail: `read from the open file; its version is unknown${s.fileUnconfirmed ? ', and so is the file itself' : ''}`, retrievedAt: s.takenAt, cached: false }],
    }, this.#keep(`merged:${id}`, asNodesResponse(s.snapshot)), this.#keep(`merged:${id}#variables`, asVariablesResponse(s.snapshot)), s.artifactId);
  }

  /** Variables need an Enterprise plan. Their absence is recorded, not treated as an error. */
  async #variables(rest: FigmaClient, fileKey: string, version: string): Promise<{ path: string | undefined; record: SourceRecord }> {
    const source = 'rest:variables';
    const known = this.#denied.get(fileKey);
    // Another token may be allowed what this one was not.
    if (known && known.rest === rest && known.until > Date.now()) return { path: undefined, record: { ...known.record, cached: true } };
    try {
      const r = await this.#cached(`rest:${fileKey}@${version}/variables`, 'application/json', () => rest.getLocalVariables(fileKey));
      return { path: r.path, record: { source, status: 'ok', detail: 'local variables', retrievedAt: r.at, cached: r.cached } };
    } catch (e) {
      if (!(e instanceof PixelForgeError)) throw e;
      const denied = e instanceof FigmaApiError && [401, 403, 404].includes(e.status);
      const detail = denied ? `Variables are not readable: they need an Enterprise plan and the file_variables:read scope (${e.message})` : e.message;
      const record: SourceRecord = { source, status: denied ? 'unavailable' : 'failed', detail, retrievedAt: new Date().toISOString(), cached: false };
      if (denied) this.#denied.set(fileKey, { until: Date.now() + DENIED_TTL_MS, rest, record });
      return { path: undefined, record };
    }
  }

  async #openDesktop(fileKey: string, nodeId: string | null): Promise<Design> {
    const desktop = this.#desktop();
    if (!desktop) throw new PixelForgeError('provider_missing', 'The Figma desktop provider is not configured');
    if (!nodeId) throw new PixelForgeError('node_required', 'The desktop provider needs a link to a specific node');
    const response = await desktop.getNodeResponse(nodeId);
    // Notes and animations come from the same app. Without them, the boxes are still of use.
    const [code, motion] = await Promise.all([desktop.getCode(nodeId).catch(() => ''), desktop.getMotion(nodeId).catch(() => null)]);
    const root = (response['nodes'] as Record<string, { document: Json }>)[nodeId]!.document;
    const [notes, moves] = [new Map(readCode(code).flatMap((e) => (e.annotation ? [[e.id, e.annotation] as const] : []))), readMotion(motion)];
    each(root, (n) => {
      const nid = String(n['id']);
      if (notes.has(nid)) n['annotations'] = [{ label: notes.get(nid) }];
      if (moves.has(nid)) n['pixelforgeMotion'] = moves.get(nid);
    });
    const id = `${fileKey}@desktop-${createHash('sha256').update(JSON.stringify(response)).digest('hex').slice(0, 12)}/${nodeId}`;
    const path = this.#keep(`merged:${id}`, response);
    const now = new Date().toISOString();
    return this.#load({
      id, fileKey, version: null, nodeId, depthLimit: null, conflicts: [],
      sources: [
        { source: desktop.source, status: 'ok', detail: 'names, types, boxes, notes and animations only; the app cannot confirm which file or version is open', retrievedAt: now, cached: false },
        { source: 'rest:nodes', status: 'unavailable', detail: 'not used: styles, typography, layout and components are unknown', retrievedAt: now, cached: false },
      ],
    }, path, undefined);
  }

  async #load(d: Omit<Design, 'summary'>, responsePath: string, variablesPath: string | undefined, snapshot: string | null = null): Promise<Design> {
    const summary = await this.#core.buildGraph({ graphId: d.id, responsePath, ...(variablesPath ? { variablesPath } : {}) });
    const design: Design = { ...d, summary };
    this.#loaded.set(d.id, { design, responsePath, variablesPath, generation: this.#core.generation, snapshot });
    this.#store.rememberDesign({ id: d.id, fileKey: d.fileKey, nodeId: d.nodeId, version: d.version, name: `${summary.name || d.fileKey}${d.nodeId && summary.roots[0] ? ` / ${summary.roots[0].name}` : ''}` });
    return design;
  }

  /** Lets go of a design that was deleted. Opened again, it is read anew. */
  async forget(fileKey: string, nodeId: string | null): Promise<void> {
    for (const [id, l] of this.#loaded) if (l.design.fileKey === fileKey && l.design.nodeId === nodeId) {
      this.#loaded.delete(id);
      await this.#linked.forget(id);
      if (l.generation === this.#core.generation) await this.#core.call('graph.drop', { graphId: id });
    }
  }

  get(designId: string): Design {
    const l = this.#loaded.get(designId);
    if (!l) throw new PixelForgeError('design_not_loaded', `Design ${designId} is not loaded`, 'Open it first with its Figma URL.');
    return l.design;
  }

  /** The graph of an opened design, reloaded if the core process restarted. */
  async graph(designId: string): Promise<GraphClient> {
    const l = this.#loaded.get(designId);
    if (!l) this.get(designId);
    else if (l.generation !== this.#core.generation) {
      await this.#load(l.design, l.responsePath, l.variablesPath, l.snapshot);
    }
    return this.#core.graph(designId);
  }

  /** The layer to build for the one that was asked for: itself, or the screen in it if all else only shows the device that it is on. */
  async screen(designId: string, nodeId: string): Promise<{ id: string; mockup: Device['mockup']; name: string | null }> {
    const g = await this.graph(designId);
    const { screenId, mockup } = await g.device(normalizeNodeId(nodeId));
    return { id: screenId, mockup, name: mockup ? (await g.node(screenId)).name : null };
  }

  /** Layers a prototype leads to, by ID, wherever they are. One that cannot be read is left out. */
  async linked(designId: string, ids: string[]): Promise<Map<string, Linked>> {
    const design = this.get(designId);
    const own = await this.graph(designId);
    const l = this.#loaded.get(designId)!;
    const sent = l.snapshot ? findSnapshot(this.#store, { fileKey: design.fileKey, fileName: null, nodeId: design.nodeId! })?.snapshot.linked ?? null : null;
    return this.#linked.find({ id: designId, fileKey: design.fileKey, version: design.version, variablesPath: l.variablesPath }, own, ids, sent);
  }

  /** What can be drawn and built: the frames on a page, also those inside its sections. */
  async frames(designId: string, within: string, limit = 200): Promise<Row[]> {
    const { items } = await (await this.graph(designId)).tree(within, { depth: 3, limit: 1000 });
    const out: Row[] = [];
    // A row belongs to the nearest one above it that is less deep.
    const up: Row[] = [];
    for (const r of items) {
      while (up.length && up.at(-1)!.depth >= r.depth) up.pop();
      const parent = up.at(-1);
      up.push(r);
      if (parent && ['DOCUMENT', 'CANVAS', 'SECTION'].includes(parent.type) && !['CANVAS', 'SECTION'].includes(r.type) && r.bounds && !r.hidden) out.push(r);
    }
    return out.slice(0, limit);
  }

  /** A node that has a picture. A page or a whole file only holds such nodes, so the error names them. */
  async drawable(designId: string, nodeId: string): Promise<DesignNode> {
    const node = await (await this.graph(designId)).node(nodeId);
    if (node.nodeType === 'CANVAS' || node.nodeType === 'DOCUMENT') {
      const frames = await this.frames(designId, nodeId);
      const names = frames.slice(0, 5).map((f) => `${f.name} (${f.id})`).join(', ');
      throw new PixelForgeError('not_a_frame', `"${node.name}" is a whole ${node.nodeType === 'CANVAS' ? 'page' : 'file'}, not a frame`,
        frames.length ? `Choose a frame on it: ${names}${frames.length > 5 ? ` and ${frames.length - 5} more` : ''}.` : 'It holds no frames. Select a frame in Figma and use "Copy link to selection".');
    }
    if (!node.geometry.absoluteBounds) throw new PixelForgeError('no_bounds', `"${node.name}" (${nodeId}) is ${node.effectiveVisible ? 'empty' : 'hidden'}, so Figma has no picture of it`, 'Choose the layer it is in.');
    return node;
  }

  /**
   * Figma's own render of a node, cropped to its bounds so that it lines up with the
   * node's box (a plain export would grow to include shadows).
   */
  async reference(designId: string, nodeIdRaw: string, o: { scale?: number; sessionId?: string | undefined; provider?: ProviderName } = {}): Promise<Reference> {
    const design = this.get(designId);
    const nodeId = normalizeNodeId(nodeIdRaw);
    const { geometry } = await this.drawable(designId, nodeId);
    const bounds = geometry.absoluteBounds!;
    // A line has no height of its own. Its picture is as large as its stroke.
    const flat = !bounds.width || !bounds.height;
    const wanted = o.scale ?? 1;
    const provider = o.provider ?? (design.version !== null ? 'rest' : design.id.includes('@plugin-') ? 'plugin' : 'desktop');
    const warnings: string[] = [];
    let path: string;
    let source: string;
    if (provider === 'rest') {
      const rest = this.#requireRest();
      source = 'rest:images';
      const version = design.version ?? undefined;
      const load = async () => {
        const url = (await rest.renderImages(design.fileKey, { ids: [nodeId], scale: wanted, useAbsoluteBounds: !flat, ...(version ? { version } : {}) }))[nodeId];
        if (!url) throw new PixelForgeError('figma_render_failed', `Figma could not render ${nodeId}`, 'The node may be hidden, empty or fully transparent.');
        return rest.download(url);
      };
      path = version ? (await this.#cached(`render:${design.fileKey}@${version}/${nodeId}?scale=${wanted}&bounds=${flat ? 'drawn' : 'absolute'}`, 'image/png', load)).path
        : this.#store.putBlob(await load(), 'image/png').path;
    } else if (provider === 'plugin') {
      const s = this.#snapshot(design.fileKey, null, nodeId);
      if (!s?.renderArtifact) throw new PixelForgeError('snapshot_missing', 'The PixelForge plugin has not sent a picture of this node', 'Select it in Figma and press Send in the plugin.');
      source = 'plugin';
      path = this.#store.getArtifact(s.renderArtifact).path;
      warnings.push('Rendered by the plugin from the open file; its version is not verified.');
    } else {
      const desktop = this.#desktop();
      if (!desktop) throw new PixelForgeError('provider_missing', 'The Figma desktop provider is not configured');
      source = desktop.source;
      const shot = await desktop.getScreenshot(nodeId);
      path = this.#store.putBlob(shot.data, shot.mime).path;
      warnings.push('Rendered by the desktop app from whatever is open now; file and version are not verified.');
    }
    const info = await this.#core.imageInfo(path);
    const scale = flat ? wanted : info.width / bounds.width;
    if (flat) warnings.push('This is a line without a width or height of its own, so the picture shows it with its stroke.');
    else if (Math.abs(info.width - bounds.width * wanted) > 1 || Math.abs(info.height - bounds.height * wanted) > 1) {
      warnings.push(`Expected ${Math.round(bounds.width * wanted)}×${Math.round(bounds.height * wanted)}px but the render is ${info.width}×${info.height}px (scale ${scale.toFixed(3)}).`);
    }
    if (bounds.x % 1 !== 0 || bounds.y % 1 !== 0) {
      warnings.push(`The node sits at a fractional position (${bounds.x}, ${bounds.y}), so Figma anti-aliases its edges.`);
    }
    if (info.iccProfileBytes) warnings.push('The render embeds a colour profile, which is not applied.');
    const artifact = this.#store.addArtifact({
      data: readFileSync(path), mime: 'image/png', kind: 'reference', sessionId: o.sessionId,
      meta: { designId, fileKey: design.fileKey, figmaVersion: design.version, nodeId, requestedScale: wanted, scale, source, width: info.width, height: info.height },
    });
    return { artifact, info, scale, source, warnings };
  }

  /** Where a picture of one layer is kept. The browser may only ask for what is there. */
  partFile(designId: string, nodeId: string): string | null { return this.#store.cacheGet(this.#partKey(designId, nodeId))?.path ?? null; }
  #partKey(designId: string, nodeId: string) { return `render:${designId}#part-${nodeId}?scale=${PART_SCALE}`; }
  /**
   * Figma's pictures of many layers, asked for together: each request counts against a limit. With
   * `drawn`, a picture holds all that is painted, also outside of the box; otherwise it is the box.
   * One that Figma does not draw is left out.
   */
  async pictures(designId: string, layers: { id: string; drawn: boolean }[]): Promise<Map<string, { width: number; height: number }>> {
    const { fileKey, version } = this.get(designId);
    const missing = layers.filter((l) => !this.partFile(designId, l.id));
    if (missing.length) {
      const rest = this.#rest();
      if (!rest || version === null) throw new PixelForgeError('pictures_missing', 'Playing a design needs a picture of each layer that changes, which only comes with a Figma token', 'Add a token in the settings, then open the design again.');
      for (const drawn of [false, true]) {
        const ids = missing.filter((l) => l.drawn === drawn).map((l) => l.id);
        for (let i = 0; i < ids.length; i += PARTS_AT_ONCE) {
          const urls = await rest.renderImages(fileKey, { ids: ids.slice(i, i + PARTS_AT_ONCE), scale: PART_SCALE, useAbsoluteBounds: !drawn, version });
          await Promise.all(Object.entries(urls).map(async ([id, url]) => { if (url) this.#store.cachePut(this.#partKey(designId, id), await rest.download(url), 'image/png'); }));
        }
      }
    }
    const out = new Map<string, { width: number; height: number }>();
    await Promise.all(layers.map(async ({ id }) => {
      const path = this.partFile(designId, id);
      const size = path && await this.#core.imageInfo(path).catch(() => null);
      if (size) out.set(id, { width: size.width / PART_SCALE, height: size.height / PART_SCALE });
    }));
    return out;
  }

  /** Whether two layers whose pictures were fetched look the same. Null when one of them has none. */
  async lookAlike(designId: string, a: string, b: string): Promise<boolean | null> {
    const [reference, actual] = [this.partFile(designId, a), this.partFile(designId, b)];
    if (!reference || !actual) return null;
    // Before grey, both white and black letters without a background can be seen.
    const { report } = await this.#core.compareImages({ reference, actual, options: { background: [128, 128, 128] } });
    return report.dimensionsMatch && report.color.overThresholdPercent < 0.5;
  }

  extension(a: Artifact): string | null { return EXTENSIONS[a.mime] ?? null; }
  /** Pixel size of an exported picture, or nulls for formats that have none or cannot be read. */
  async imageSize(a: Artifact): Promise<{ width: number | null; height: number | null }> {
    if (a.mime === 'image/svg+xml') return { width: null, height: null };
    return this.#core.imageInfo(a.path).then(({ width, height }) => ({ width, height }), () => ({ width: null, height: null }));
  }

  /** Original bytes of image fills, or a render of vector nodes, one artifact per distinct asset. */
  async exportAssets(designId: string, items: { kind: 'image' | 'vector' | 'icon'; reference: string }[], sessionId?: string): Promise<{ reference: string; artifact?: Artifact; error?: string }[]> {
    const rest = this.#requireRest();
    const { fileKey, version } = this.get(designId);
    const images = items.filter((i) => i.kind === 'image');
    const vectors = items.filter((i) => i.kind !== 'image');
    const [fills, renders]: [Record<string, string>, Record<string, string | null>] = await Promise.all([
      images.length ? rest.getImageFills(fileKey) : {},
      vectors.length ? rest.renderImages(fileKey, { ids: vectors.map((v) => v.reference), format: 'svg', useAbsoluteBounds: true, ...(version ? { version } : {}) }) : {},
    ]);
    return Promise.all(items.map(async (i) => {
      const url = (i.kind === 'image' ? fills : renders)[i.reference];
      if (!url) return { reference: i.reference, error: 'Figma returned no file for this asset' };
      const data = await rest.download(url);
      const artifact = this.#store.addArtifact({ data, mime: i.kind === 'image' ? sniff(data) : 'image/svg+xml', kind: 'asset', sessionId, meta: { designId, ...i } });
      return { reference: i.reference, artifact };
    }));
  }
}

function sniff(d: Uint8Array): string {
  const head = Buffer.from(d.subarray(0, 12)).toString('latin1');
  if (head.startsWith('\x89PNG')) return 'image/png';
  if (head.startsWith('\xff\xd8')) return 'image/jpeg';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'image/webp';
  return 'application/octet-stream';
}
