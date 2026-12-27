import { readFileSync } from 'node:fs';
import type { CoreClient, GraphClient } from '@pixelforge/core-client';
import type { FigmaDesktopProvider } from '@pixelforge/figma-desktop';
import { asNodesResponse, asVariablesResponse, findSnapshot, mergeSnapshot, type Conflict, type FoundSnapshot } from '@pixelforge/figma-plugin-bridge';
import { FigmaApiError, normalizeNodeId, parseFigmaUrl, type FigmaClient } from '@pixelforge/figma-rest';
import { PixelForgeError, type GraphSummary, type ImageInfo } from '@pixelforge/shared-types';
import type { Artifact, Store } from '@pixelforge/storage';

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

export class DesignSource {
  readonly #core: CoreClient;
  readonly #store: Store;
  readonly #rest: () => FigmaClient | undefined;
  readonly #desktop: () => FigmaDesktopProvider | undefined;
  readonly #loaded = new Map<string, Loaded>();
  readonly #heads = new Map<string, { at: number; head: Promise<{ name: string; version: string; lastModified: string | null }> }>();

  constructor(o: { core: CoreClient; store: Store; rest?: FigmaClient | (() => FigmaClient | undefined) | undefined; desktop?: FigmaDesktopProvider | (() => FigmaDesktopProvider | undefined) | undefined }) {
    this.#core = o.core;
    this.#store = o.store;
    const { rest, desktop } = o;
    // Credentials can change while running, so providers may be looked up each time.
    this.#rest = typeof rest === 'function' ? rest : () => rest;
    this.#desktop = typeof desktop === 'function' ? desktop : () => desktop;
  }

  #requireRest(): FigmaClient {
    const rest = this.#rest();
    if (!rest) {
      throw new PixelForgeError('figma_token_missing', 'No Figma token is configured',
        'Set FIGMA_TOKEN to a personal access token with file_content:read, or use provider "desktop" with the file open in Figma.');
    }
    return rest;
  }

  head(fileKey: string) {
    const rest = this.#requireRest();
    const known = this.#heads.get(fileKey);
    if (known && Date.now() - known.at < VERSION_TTL_MS) return known.head;
    const head = rest.getFileHead(fileKey);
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
    const version = pinned ?? (await this.head(fileKey)).version;
    const id = `${fileKey}@${version}/${nodeId ?? 'file'}`;
    const ready = this.#loaded.get(id);
    const snapshot = nodeId ? this.#snapshot(fileKey, (await this.head(fileKey).catch(() => null))?.name ?? null, nodeId) : null;
    if (ready && ready.generation === this.#core.generation && ready.snapshot === (snapshot?.artifactId ?? null)) return ready.design;

    const depthLimit = nodeId ? null : 2;
    const [nodes, variables] = await Promise.all([
      this.#cached(`rest:${id}`, 'application/json', () =>
        nodeId ? rest.getNodes(fileKey, [nodeId], { version }) : rest.getFile(fileKey, { depth: 2, version })),
      this.#variables(rest, fileKey, version),
    ]);
    const sources: SourceRecord[] = [
      { source: nodeId ? 'rest:nodes' : 'rest:file', status: 'ok', detail: `version ${version}`, retrievedAt: nodes.at, cached: nodes.cached },
      variables.record,
    ];
    if (!snapshot) return this.#load({ id, fileKey, version, nodeId, sources, depthLimit, conflicts: [] }, nodes.path, variables.path);

    const m = mergeSnapshot(JSON.parse(readFileSync(nodes.path, 'utf8')) as Record<string, unknown>, snapshot.snapshot);
    const useVariables = !variables.path && snapshot.snapshot.variables.length > 0;
    const parts = [`${m.filled.length} properties REST did not report`, ...(useVariables ? [`${snapshot.snapshot.variables.length} variables`] : []), `${m.conflicts.length} disagreements, where the REST value was used`];
    if (m.onlyInPlugin.length) parts.push(`${m.onlyInPlugin.length} nodes that are not in this file version were ignored`);
    if (snapshot.fileUnconfirmed) parts.push('matched by file name only, because the plugin cannot see the file key');
    sources.push({ source: 'plugin', status: 'ok', detail: parts.join('; '), retrievedAt: snapshot.takenAt, cached: false });
    const json = (v: unknown) => this.#store.putBlob(Buffer.from(JSON.stringify(v)), 'application/json').path;
    return this.#load({ id, fileKey, version, nodeId, sources, depthLimit, conflicts: m.conflicts }, json(m.response), useVariables ? json(asVariablesResponse(snapshot.snapshot)) : variables.path, snapshot.artifactId);
  }

  #snapshot(fileKey: string, fileName: string | null, nodeId: string): FoundSnapshot | null { return findSnapshot(this.#store, { fileKey, fileName, nodeId: normalizeNodeId(nodeId) }); }

  /** Only what the plugin sent. Used when there is no token, or on request. */
  async #openPlugin(fileKey: string, nodeId: string | null): Promise<Design> {
    const s = nodeId ? this.#snapshot(fileKey, null, nodeId) : null;
    if (!s || !nodeId) throw new PixelForgeError('snapshot_missing', 'The PixelForge plugin has not sent this node', 'Select it in Figma and press Send in the plugin.');
    const json = (v: unknown) => this.#store.putBlob(Buffer.from(JSON.stringify(v)), 'application/json').path;
    return this.#load({
      id: `${fileKey}@plugin-${s.artifactId.slice(-12)}/${nodeId}`, fileKey, version: null, nodeId, depthLimit: null, conflicts: [],
      sources: [{ source: 'plugin', status: 'ok', detail: `read from the open file; its version is unknown${s.fileUnconfirmed ? ', and so is the file itself' : ''}`, retrievedAt: s.takenAt, cached: false }],
    }, json(asNodesResponse(s.snapshot)), json(asVariablesResponse(s.snapshot)), s.artifactId);
  }

  /** Variables need an Enterprise plan. Their absence is recorded, not treated as an error. */
  async #variables(rest: FigmaClient, fileKey: string, version: string): Promise<{ path: string | undefined; record: SourceRecord }> {
    const source = 'rest:variables';
    try {
      const r = await this.#cached(`rest:${fileKey}@${version}/variables`, 'application/json', () => rest.getLocalVariables(fileKey));
      return { path: r.path, record: { source, status: 'ok', detail: 'local variables', retrievedAt: r.at, cached: r.cached } };
    } catch (e) {
      if (!(e instanceof PixelForgeError)) throw e;
      const denied = e instanceof FigmaApiError && [401, 403, 404].includes(e.status);
      const detail = denied ? `Variables are not readable: they need an Enterprise plan and the file_variables:read scope (${e.message})` : e.message;
      return { path: undefined, record: { source, status: denied ? 'unavailable' : 'failed', detail, retrievedAt: new Date().toISOString(), cached: false } };
    }
  }

  async #openDesktop(fileKey: string, nodeId: string | null): Promise<Design> {
    const desktop = this.#desktop();
    if (!desktop) throw new PixelForgeError('provider_missing', 'The Figma desktop provider is not configured');
    if (!nodeId) throw new PixelForgeError('node_required', 'The desktop provider needs a link to a specific node');
    const body = Buffer.from(JSON.stringify(await desktop.getNodeResponse(nodeId)));
    const { sha256, path } = this.#store.putBlob(body, 'application/json');
    const now = new Date().toISOString();
    return this.#load({
      id: `${fileKey}@desktop-${sha256.slice(0, 12)}/${nodeId}`, fileKey, version: null, nodeId, depthLimit: null, conflicts: [],
      sources: [
        { source: desktop.source, status: 'ok', detail: 'names, types and boxes only; the app cannot confirm which file or version is open', retrievedAt: now, cached: false },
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

  /**
   * Figma's own render of a node, cropped to its bounds so that it lines up with the
   * node's box (a plain export would grow to include shadows).
   */
  async reference(designId: string, nodeIdRaw: string, o: { scale?: number; sessionId?: string | undefined; provider?: ProviderName } = {}): Promise<Reference> {
    const design = this.get(designId);
    const nodeId = normalizeNodeId(nodeIdRaw);
    const node = await (await this.graph(designId)).node(nodeId);
    const bounds = node.geometry.absoluteBounds;
    if (!bounds) throw new PixelForgeError('no_bounds', `Node ${nodeId} has no size, so it cannot be rendered`);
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
        const url = (await rest.renderImages(design.fileKey, { ids: [nodeId], scale: wanted, useAbsoluteBounds: true, ...(version ? { version } : {}) }))[nodeId];
        if (!url) throw new PixelForgeError('figma_render_failed', `Figma could not render ${nodeId}`, 'The node may be hidden, empty or fully transparent.');
        return rest.download(url);
      };
      path = version ? (await this.#cached(`render:${design.fileKey}@${version}/${nodeId}?scale=${wanted}&bounds=absolute`, 'image/png', load)).path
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
    const scale = info.width / bounds.width;
    if (Math.abs(info.width - bounds.width * wanted) > 1 || Math.abs(info.height - bounds.height * wanted) > 1) {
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
