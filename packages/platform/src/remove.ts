import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DATA_FOLDER as DATA, forgetProject, knownProjects } from './home.ts';
import { designOf, type RunView } from '@pixelforge/agent-workflows';
import { snapshotsOf } from '@pixelforge/figma-plugin-bridge';
import { parseFigmaUrl } from '@pixelforge/figma-rest';
import { PixelForgeError } from '@pixelforge/shared-types';
import { Store, type Artifact, type Deleted, type Run } from '@pixelforge/storage';
import { forgetTrust } from './config.ts';
import type { Platform } from './tools.ts';

type Parts = Pick<Platform, 'store' | 'workflows' | 'designs'>;
export interface DesignKey { fileKey: string; nodeId: string | null }
/** Of a link or a designId, what stays the same from version to version. */
export function designKey(design: string): DesignKey {
  if (/^https?:/i.test(design.trim())) { const { fileKey, nodeId } = parseFigmaUrl(design); return { fileKey, nodeId }; }
  const m = /^([0-9A-Za-z]+)@[^/]+\/(.+)$/.exec(design);
  if (!m) throw new PixelForgeError('design_not_found', `${design} is neither a Figma link nor a designId`);
  return { fileKey: m[1]!, nodeId: m[2] === 'file' ? null : m[2]! };
}
const sum = (all: Deleted[]): Deleted => all.reduce((a, b) => ({ records: a.records + b.records, files: a.files + b.files, freedBytes: a.freedBytes + b.freedBytes }), { records: 0, files: 0, freedBytes: 0 });

/** What a person is told before a workflow is deleted. */
export function aboutRun({ store }: Pick<Parts, 'store'>, id: string, view: RunView): { comparisons: number; files: string[]; /** Whether its code could still be undone. */ undoable: boolean; baselines: number; /** An agent did it, and may still be there. */ agent: { connected: boolean } | null } {
  const made = store.listArtifacts(store.getRun(id).sessionId);
  const own = new Set(made.map((a) => a.id));
  return { comparisons: made.filter((a) => a.kind === 'report' || a.kind === 'component-check').length, files: view.component?.files ?? view.agent?.files.map((f) => f.path) ?? [], undoable: view.undo.length > 0, baselines: store.listBaselines().filter((b) => own.has(b.artifactId)).length, agent: view.agent && { connected: view.agent.connected && !view.agent.done } };
}

/** Everything that was made from a design. */
function workOn(store: Store, k: DesignKey) {
  const runs = store.listRuns(100_000).filter((r) => { const d = designOf(r); return d?.fileKey === k.fileKey && (d.nodeId === k.nodeId || d.designNodeId === k.nodeId); });
  const ofRuns = new Set(store.listRuns(100_000).map((r) => r.sessionId));
  const rest = store.designArtifacts(k.fileKey, k.nodeId).filter((a) => !a.sessionId || !ofRuns.has(a.sessionId));
  return { runs, reports: rest.filter((a) => a.kind === 'report'), rest };
}
/** The pictures a report shows. */
const shownBy = (report: Artifact): string[] => { try { return [...new Set([...readFileSync(report.path, 'utf8').matchAll(/"(art_[0-9a-f-]{36})"/g)].map((m) => m[1]!))]; } catch { return []; } };

export function aboutDesign({ store }: Pick<Parts, 'store'>, design: string): { name: string | null; workflows: number; running: number; comparisons: number } {
  const k = designKey(design);
  const { runs, reports } = workOn(store, k);
  return { name: store.recentDesigns(10_000).find((d) => d.fileKey === k.fileKey && d.nodeId === k.nodeId)?.name ?? null, workflows: runs.length, running: runs.filter((r) => r.status === 'running' && r.input['mode'] !== 'agent').length, comparisons: reports.length };
}
/** Deletes a design and what was downloaded of it. `work` also takes the workflows and comparisons made from it; otherwise they stay, with their pictures. */
export async function deleteDesign({ store, workflows, designs }: Parts, design: string, o: { work?: boolean | undefined } = {}): Promise<Deleted> {
  const k = designKey(design);
  const { runs, reports, rest } = workOn(store, k);
  if (!o.work && runs.some((r) => workflows.isActive(r))) throw new PixelForgeError('design_in_use', 'A workflow is working with this design', 'Wait for it or stop it, then delete the design.');
  const out: Deleted[] = [];
  if (o.work) for (const r of runs) out.push(await workflows.remove(r.id));
  const shown = new Set(reports.flatMap(shownBy));
  const versions = store.recentDesigns(10_000, { versions: true }).filter((d) => d.fileKey === k.fileKey && d.nodeId === k.nodeId).map((d) => d.id);
  const snapshots = k.nodeId ? snapshotsOf(store, { fileKey: k.fileKey, nodeId: k.nodeId }, versions) : [];
  const gone = o.work ? [...rest.map((a) => a.id), ...shown] : rest.filter((a) => a.kind !== 'report' && !a.sessionId && !shown.has(a.id)).map((a) => a.id);
  out.push(store.deleteArtifacts([...new Set([...gone, ...snapshots])]), store.deleteDesign(k.fileKey, k.nodeId));
  await designs.forget(k.fileKey, k.nodeId);
  if (!sum(out).records) throw new PixelForgeError('design_not_found', 'This design was not kept, so there is nothing to delete');
  return sum(out);
}

// ---- projects ----
/** What PixelForge itself puts in a project's data folder. Anything else there is not its own to delete. */
const OWN = ['pixelforge.db', 'pixelforge.db-wal', 'pixelforge.db-shm', 'blobs', 'settings.json', 'credentials.json', 'id', '.gitignore'];
/** The data folder of a project, if it has its own and that is a real folder. */
function ownData(root: string, home: string): string | null {
  const dir = join(root, DATA);
  if (!existsSync(dir) || !lstatSync(dir).isDirectory() || !existsSync(join(dir, 'pixelforge.db'))) return null;
  return realpathSync(dir) === (existsSync(home) ? realpathSync(home) : resolve(home)) ? null : dir;
}
const sizeOf = (path: string): number => { const s = lstatSync(path); return s.isDirectory() ? readdirSync(path).reduce((n, f) => n + sizeOf(join(path, f)), 0) : s.size; };

export interface ProjectData {
  root: string;
  /** Its own data folder, or null where nothing was stored or all projects share one. */
  dataDir: string | null;
  designs: number; workflows: number; running: number; comparisons: number;
  /** Those a person approved. */
  baselines: number; links: number; bytes: number;
  /** Whether keys were entered for this project alone. */
  keys: boolean;
}
/** What is stored about a project, for a person to decide whether it can go. Reading it changes nothing. */
export function aboutProject(root: string, home: string, open?: Store): ProjectData {
  const dataDir = ownData(root, home);
  const none = { root, dataDir, designs: 0, workflows: 0, running: 0, comparisons: 0, baselines: 0, links: 0, bytes: 0, keys: false };
  if (!dataDir) return none;
  const store = open ?? new Store(dataDir);
  try {
    const runs = store.listRuns(100_000);
    return {
      ...none, designs: store.recentDesigns(100_000).length, workflows: runs.length, running: runs.filter(isLive).length, comparisons: store.usage().find((u) => u.kind === 'report')?.count ?? 0,
      baselines: store.listBaselines().filter((b) => b.status === 'approved').length, links: store.listMappings(root).length, bytes: sizeOf(dataDir), keys: existsSync(join(dataDir, 'credentials.json')) && statSync(join(dataDir, 'credentials.json')).size > 4,
    };
  } finally { if (!open) store.close(); }
}
/** An agent only reads and measures here, and takes up a deleted project anew. */
const isLive = (r: Run): boolean => { const pid = Number(r.state['owner']); if (r.status !== 'running' || r.input['mode'] === 'agent' || !pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** Takes a project off the list. With `data`, also deletes its data folder. Its source code and its settings file are never touched. */
export function deleteProject(root: string, home: string, o: { data: boolean }): { /** What else was in the data folder, and stayed there. */ left: string[] } {
  if (!knownProjects(home).some((p) => p.root === root) && !ownData(root, home)) throw new PixelForgeError('project_not_found', `${root} is not a project PixelForge knows`);
  let left: string[] = [];
  const dir = o.data ? ownData(root, home) : null;
  if (dir) {
    for (const f of OWN) rmSync(join(dir, f), { recursive: true, force: true });
    left = readdirSync(dir);
    if (!left.length) rmdirSync(dir);
    forgetTrust(home, root);
  }
  forgetProject(home, root);
  return { left };
}
