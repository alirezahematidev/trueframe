import { readFileSync } from 'node:fs';
import { PixelForgeError } from '@pixelforge/shared-types';
import type { Artifact, Store } from '@pixelforge/storage';
import { z } from 'zod';

type Json = Record<string, unknown>;
const NodeShape = z.looseObject({ id: z.string().regex(/^[I\d][\d:;-]*$/), name: z.string(), type: z.string(), children: z.array(z.unknown()).optional() });
const Color = z.object({ r: z.number(), g: z.number(), b: z.number(), a: z.number().optional() });
const Value = z.union([Color, z.object({ type: z.literal('VARIABLE_ALIAS'), id: z.string() }), z.string(), z.number(), z.boolean()]);

/** What the plugin sends. It runs inside Figma, but its data is no more trusted than any other. */
export const Snapshot = z.object({
  protocol: z.literal(1),
  fileName: z.string().max(500),
  /** Figma only tells this to private plugins. */
  fileKey: z.string().regex(/^[0-9A-Za-z]{10,40}$/).nullable(),
  node: z.object({ document: NodeShape, components: z.record(z.string(), z.unknown()).default({}), componentSets: z.record(z.string(), z.unknown()).default({}), styles: z.record(z.string(), z.unknown()).default({}) }),
  /** Variants that its prototype changes to, and those they change from. They are outside the node. */
  linked: z.record(z.string(), z.object({ document: NodeShape, components: z.record(z.string(), z.unknown()).default({}), componentSets: z.record(z.string(), z.unknown()).default({}), styles: z.record(z.string(), z.unknown()).default({}) })).default({}),
  variables: z.array(z.object({ id: z.string(), name: z.string(), key: z.string(), variableCollectionId: z.string(), resolvedType: z.string(), valuesByMode: z.record(z.string(), Value), remote: z.boolean() })).max(20_000),
  collections: z.array(z.object({ id: z.string(), name: z.string(), defaultModeId: z.string(), modes: z.array(z.object({ modeId: z.string(), name: z.string() })) })).max(1000),
  /** The node drawn by Figma, cropped to its own box. */
  render: z.object({ scale: z.number().min(0.1).max(4), png: z.base64().max(40_000_000) }).nullable().default(null),
});
export type Snapshot = z.infer<typeof Snapshot>;

const KIND = 'plugin-snapshot';
export function saveSnapshot(store: Store, raw: unknown): { artifact: Artifact; snapshot: Snapshot } {
  const r = Snapshot.safeParse(raw);
  if (!r.success) throw new PixelForgeError('bad_snapshot', `The plugin sent something unexpected: ${z.prettifyError(r.error).slice(0, 500)}`);
  const s = r.data;
  const png = s.render && Buffer.from(s.render.png, 'base64');
  if (png && !png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new PixelForgeError('bad_snapshot', 'The picture the plugin sent is not a PNG');
  const render = png ? store.addArtifact({ data: png, mime: 'image/png', kind: 'plugin-render', meta: { nodeId: s.node.document.id, scale: s.render!.scale } }) : null;
  const artifact = store.addArtifact({ data: Buffer.from(JSON.stringify({ ...s, render: null })), mime: 'application/json', kind: KIND, meta: { render: render?.id ?? null,  nodeId: s.node.document.id, nodeName: s.node.document.name, fileKey: s.fileKey, fileName: s.fileName, variables: s.variables.length } });
  return { artifact, snapshot: s };
}

export interface FoundSnapshot { snapshot: Snapshot; artifactId: string; renderArtifact: string | null; takenAt: string; /** The plugin could not say which file it read. */ fileUnconfirmed: boolean }
/**
 * The newest snapshot of a node. Node IDs repeat across files, so one that names another file
 * is never used, and one that names none must at least have the same file name.
 */
export function findSnapshot(store: Store, want: { fileKey: string; fileName: string | null; nodeId: string }): FoundSnapshot | null {
  for (const a of store.recentArtifacts(KIND, 200)) {
    if (a.meta['nodeId'] !== want.nodeId) continue;
    const key = a.meta['fileKey'];
    if (key ? key !== want.fileKey : want.fileName !== null && a.meta['fileName'] !== want.fileName) continue;
    return { snapshot: Snapshot.parse(JSON.parse(readFileSync(a.path, 'utf8'))), artifactId: a.id, renderArtifact: a.meta['render'] as string | null, takenAt: a.createdAt, fileUnconfirmed: !key };
  }
  return null;
}

/** Everything the plugin sent of a node, with its pictures. A snapshot without a file key counts only if a design was made from it. */
export function snapshotsOf(store: Store, want: { fileKey: string; nodeId: string }, designIds: string[]): string[] {
  return store.recentArtifacts(KIND, 100_000).filter((a) => a.meta['nodeId'] === want.nodeId && (a.meta['fileKey'] === want.fileKey || designIds.some((d) => d.includes(`@plugin-${a.id.slice(-12)}/`))))
    .flatMap((a) => [a.id, ...(typeof a.meta['render'] === 'string' ? [a.meta['render']] : [])]);
}

/** The same shapes that the REST API answers with, so that one parser reads both. */
export const asNodesResponse = (s: Snapshot): Json => ({ name: s.fileName, nodes: { [s.node.document.id]: { ...s.node, schemaVersion: 0 } } });
export const asVariablesResponse = (s: Snapshot): Json => ({
  status: 200, error: false, meta: { variables: Object.fromEntries(s.variables.map((v) => [v.id, v])), variableCollections: Object.fromEntries(s.collections.map((c) => [c.id, c])) },
});

export interface Conflict { nodeId: string; property: string; rest: unknown; plugin: unknown }
export interface Merged { response: Json; filled: { nodeId: string; property: string }[]; conflicts: Conflict[]; onlyInPlugin: string[] }
/** Differ between the two by nature, and say nothing about the design. */
const IGNORED = new Set(['children', 'id', 'absoluteRenderBounds', 'pluginData', 'sharedPluginData', 'exportSettings', 'scrollBehavior', 'devStatus']);
/** Lists that REST gives as empty, or in fewer words. They are taken where REST has none, and never contradict it. */
const ADDED = new Set(['interactions', 'annotations', 'pixelforgeMotion']);

/**
 * Adds what the plugin knows to a REST answer. The REST answer is from a fixed file version, so
 * it always wins; the plugin only fills properties that are absent there, and every disagreement
 * is reported.
 */
export function mergeSnapshot(rest: Json, s: Snapshot): Merged {
  const response = structuredClone(rest);
  const root = (response['nodes'] as Record<string, { document?: Json } | null> | undefined)?.[s.node.document.id]?.document;
  const out: Merged = { response, filled: [], conflicts: [], onlyInPlugin: [] };
  if (!root) return out;
  const known = new Map<string, Json>();
  const index = (n: Json) => { known.set(String(n['id']), n); for (const c of (n['children'] as Json[] | undefined) ?? []) index(c); };
  index(root);
  const visit = (p: Json) => {
    const r = known.get(String(p['id']));
    if (!r) { out.onlyInPlugin.push(String(p['id'])); return; }
    for (const [k, v] of Object.entries(p)) {
      if (IGNORED.has(k) || v === undefined) continue;
      if (ADDED.has(k)) {
        const [mine, theirs] = [r[k], v].map((x) => (Array.isArray(x) ? x.length > 0 : !!x));
        if (theirs && !mine) { r[k] = v; out.filled.push({ nodeId: String(p['id']), property: k }); }
        continue;
      }
      if (!(k in r)) { r[k] = v; out.filled.push({ nodeId: String(p['id']), property: k }); } else if (!same(r[k], v)) out.conflicts.push({ nodeId: String(p['id']), property: k, rest: r[k], plugin: v });
    }
    for (const c of (p['children'] as Json[] | undefined) ?? []) visit(c);
  };
  visit(s.node.document as Json);
  return out;
}
function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 0.001;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const [x, y] = [a as Json, b as Json];
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => same(x[k], y[k]));
  }
  return a === b;
}
