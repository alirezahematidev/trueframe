import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startApi, type Api } from '../apps/api/src/server.ts';
import { page as card } from '../fixtures/product-card/page.ts';
import { applyChanges } from '../packages/agent-workflows/src/index.ts';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { AgentSeat, createPlatform, knownProjects, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { Store } from '../packages/storage/src/index.ts';
import { htmlProject } from './support/project.ts';
import { mockApp, mockFigma, tempDir } from './support/servers.ts';

const LINK = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1';
let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
let home: string;
beforeAll(async () => {
  dir = tempDir();
  home = join(dir.path, 'person');
  figma = await mockFigma();
  const [app, runner] = [await mockApp({ '/truth': card() }), new BrowserRunner()];
  figma.state.render = Buffer.from((await runner.capture({ url: `${app.url}/truth`, width: 360, height: 352 })).png);
  await Promise.all([runner.close(), app.close()]);
});
afterAll(async () => { await figma.close(); dir.remove(); });

/** A dashboard of its own, signed in. */
async function start(root: string, permissions = 'write,run') {
  const p = createPlatform(loadConfig({ PIXELFORGE_HOME: home, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_FIGMA_BASE_URL: figma.url, FIGMA_TOKEN: 'secret', PIXELFORGE_PERMISSIONS: permissions }, root, { root }));
  const api: Api = await startApi(p, { port: 0, dist: join(dir.path, 'none') });
  const login = await fetch(`${api.url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: new URL(api.loginUrl).hash.replace('#key=', '') }) });
  const headers = { 'content-type': 'application/json', cookie: login.headers.get('set-cookie')!.split(';')[0]! };
  const call = async (path: string, body?: unknown, more: Record<string, string> = {}) => { const r = await fetch(api.url + path, { headers: { ...headers, ...more }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json() as any }; };
  const tool = (name: string, args: object) => call(`/api/tool/${name}`, args);
  return { p, call, tool, close: async () => { await api.close(); await p.close(); } };
}
const blobs = (data: string) => readdirSync(join(data, 'blobs'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length;
/** Files no record points at. */
const orphans = (p: Platform) => {
  const known = new Set(p.store.recentArtifacts('%', 0).map((a) => a.path));
  for (const { kind } of p.store.usage()) for (const a of p.store.recentArtifacts(kind, 10_000)) known.add(a.path);
  return readdirSync(join(p.config.dataDir, 'blobs'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).filter((f) => !known.has(f) && !f.endsWith('.json'));
};
const project = (name: string) => { const root = join(realpathSync(dir.path), name); mkdirSync(root); htmlProject(root); return root; };

test('a deleted workflow takes what only it used, and nothing that something else needs', () => {
  const store = new Store(join(dir.path, 'plain'));
  const run = (n: string) => { const s = store.createSession({}); return { s: s.id, r: store.createRun(s.id, { n }).id }; };
  const [a, b] = [run('a'), run('b')];
  const add = (sessionId: string, text: string, kind = 'screenshot') => store.addArtifact({ data: Buffer.from(text), mime: 'image/png', kind, sessionId });
  const [own, shared, , approved] = [add(a.s, 'only a'), add(a.s, 'both'), add(b.s, 'both'), add(a.s, 'baseline')];
  store.cachePut('k', Buffer.from('cached'), 'image/png');
  const cached = add(a.s, 'cached');
  store.approveBaseline(store.proposeBaseline({ name: 'home', environment: 'e', artifactId: approved.id }).id);
  store.addIteration(a.s, {}, own.id);
  store.addEvent({ runId: a.r, stage: 's', kind: 'info', message: 'x' });
  store.requestApproval(a.r, 'x', {});
  const before = store.marks();

  expect(store.deleteRun(a.r)).toEqual({ records: 8, files: 1, freedBytes: 6 });
  expect([own, shared, cached, approved].map((x) => existsSync(x.path))).toEqual([false, true, true, true]);
  // A picture a person approved outlives the workflow it came from.
  expect(store.getArtifact(approved.id).sessionId).toBe(null);
  expect(store.approvedBaseline('home', 'e')?.artifactId).toBe(approved.id);
  expect(() => store.getRun(a.r)).toThrow('No run');
  expect(() => store.getSession(a.s)).toThrow('No session');
  expect([store.listEvents({ runId: a.r }), store.listApprovals({ runId: a.r }), store.listIterations(a.s)]).toEqual([[], [], []]);
  expect(store.listRuns().map((r) => r.id)).toEqual([b.r]);
  // Those who look are told.
  expect([store.marks().runs, store.marks().stored].map((n, i) => n > [before.runs, before.stored][i]!)).toEqual([true, true]);
  expect(() => store.deleteRun(a.r)).toThrow('No run');
  store.close();
});

test('one design is listed once, and deleted in every version it was opened in', () => {
  const store = new Store(join(dir.path, 'versions'));
  const d = (version: string, nodeId: string | null, fileKey = 'FILE') => { const id = `${fileKey}@${version}/${nodeId ?? 'file'}`; store.rememberDesign({ id, fileKey, nodeId, version, name: `${nodeId} at ${version}` }); store.cachePut(`rest:${id}`, Buffer.from(id), 'application/json'); return id; };
  d('1', '1:2'); d('2', '1:2'); d('2', '1:20'); d('2', null); d('9', '1:2', 'OTHER');
  store.cachePut('rest:FILE@2/variables', Buffer.from('v'), 'application/json');
  store.cachePut('render:FILE@2/1:2?scale=1&bounds=absolute', Buffer.from('p'), 'image/png');
  const names = () => store.recentDesigns().map((x) => x.name).sort();
  expect(names()).toEqual(['1:2 at 2', '1:2 at 9', '1:20 at 2', 'null at 2']);
  expect(store.recentDesigns(50, { versions: true })).toHaveLength(5);
  store.deleteDesign('FILE', '1:2');
  expect(names()).toEqual(['1:2 at 9', '1:20 at 2', 'null at 2']);
  const has = (k: string) => !!store.cacheGet(k);
  expect(['rest:FILE@1/1:2', 'rest:FILE@2/1:2', 'render:FILE@2/1:2?scale=1&bounds=absolute'].map(has)).toEqual([false, false, false]);
  expect(['rest:FILE@2/1:20', 'rest:FILE@2/file', 'rest:FILE@2/variables', 'rest:OTHER@9/1:2'].map(has)).toEqual([true, true, true, true]);
  // What the whole file shares goes with its last design.
  store.deleteDesign('FILE', '1:20');
  store.deleteDesign('FILE', null);
  expect([has('rest:FILE@2/variables'), has('rest:OTHER@9/1:2')]).toEqual([false, true]);
  store.close();
});

test('workflows and designs are deleted from the dashboard; the code they wrote stays', async () => {
  const root = project('site');
  const { p, call, tool, close } = await start(root);
  const run = async (name: string) => (await tool('implementation_run_workflow', { project: root, design: LINK, name, waitSeconds: 50 })).body;
  const [one, two] = [await run('One'), await run('Two')];
  expect([one.status, two.status]).toEqual(['completed', 'completed']);

  expect((await call(`/api/removal?run=${one.runId}`)).body).toEqual({ agent: null, comparisons: 1, files: ['one.html', 'one.css'], undoable: true, baselines: 0 });
  // Only a person who is signed in, on this page.
  expect((await call('/api/remove', { run: one.runId }, { cookie: '' })).status).toBe(401);
  expect((await call('/api/remove', { run: one.runId }, { origin: 'https://evil.example' })).status).toBe(403);
  expect((await call('/api/remove', { run: one.runId, more: 1 })).status).toBe(400);
  const before = blobs(p.config.dataDir);
  expect((await call('/api/remove', { run: one.runId })).body.files).toBeGreaterThan(3);
  expect(blobs(p.config.dataDir)).toBeLessThan(before);
  expect((await call(`/api/run/${one.runId}`)).body.error.code).toBe('run_not_found');
  expect((await call('/api/overview')).body.runs.map((r: { runId: string }) => r.runId)).toEqual([two.runId]);
  expect(existsSync(join(root, 'one.html'))).toBe(true);

  // A design goes alone, and what was made from it keeps its pictures.
  expect((await call(`/api/removal?design=${encodeURIComponent(two.designId)}`)).body).toEqual({ name: 'Shop / Product card', workflows: 1, running: 0, comparisons: 0 });
  expect((await call('/api/remove', { design: two.designId, work: false })).status).toBe(200);
  expect((await call('/api/overview')).body).toMatchObject({ designs: [], runs: [{ runId: two.runId }] });
  const report = (await call(`/api/report/${two.reportId}`)).body;
  for (const id of Object.values(report.artifacts as Record<string, string>)) expect(existsSync(p.store.getArtifact(id).path)).toBe(true);
  expect((await call('/api/remove', { design: 'abcDEF1234567890@42/99:9', work: false })).body.error.code).toBe('design_not_found');

  // Opened again, it is read from Figma again.
  const asked = figma.count('/nodes');
  expect((await tool('figma_get_node_tree', { design: LINK })).status).toBe(200);
  expect(figma.count('/nodes')).toBe(asked + 1);
  // With everything made from it.
  expect((await call('/api/remove', { design: LINK, work: true })).status).toBe(200);
  expect((await call('/api/overview')).body).toMatchObject({ designs: [], runs: [], tests: [] });
  expect(orphans(p)).toEqual([]);
  expect(existsSync(join(root, 'two.html'))).toBe(true);
  await close();
}, 60_000);

test('one that works is stopped first, and what it put in the project for the comparison is taken out', async () => {
  const root = project('busy');
  const { p, call, tool, close } = await start(root);
  const { runId } = (await tool('implementation_run_workflow', { project: root, design: LINK, waitSeconds: 0 })).body;
  // Its design cannot be taken from under it.
  await expect.poll(() => p.store.recentDesigns().length, { timeout: 10_000 }).toBe(1);
  const busy = await call('/api/remove', { design: LINK, work: false });
  if (p.store.getRun(runId).status === 'running') expect(busy.body.error.code).toBe('design_in_use');
  expect((await call('/api/remove', { run: runId })).status).toBe(200);
  expect(p.workflows.active).toBe(0);
  expect(p.store.listRuns()).toEqual([]);

  // One that waits has its temporary page and the names of the design in the project.
  const { store } = p;
  const s = store.createSession({});
  const dead = store.createRun(s.id, { project: root, design: LINK });
  const preview = applyChanges(store, root, [{ path: 'pixelforge-preview/index.html', content: 'x' }], s.id);
  writeFileSync(join(root, 'card.html'), '<p data-pixelforge-node="1:1">Hi</p>');
  store.updateRun(dead.id, { status: 'waiting', state: { previewCheckpoint: preview.checkpoint, generated: { files: ['card.html'], assets: [] } } });
  expect((await call('/api/remove', { run: dead.id })).status).toBe(200);
  expect([existsSync(join(root, 'pixelforge-preview')), readFileSync(join(root, 'card.html'), 'utf8')]).toEqual([false, '<p>Hi</p>']);
  await close();
}, 60_000);

test('an agent deletes nothing unless that was allowed, and never a project', async () => {
  const root = project('agents');
  const off = await start(root);
  const { id } = off.p.store.createRun(off.p.store.createSession({}).id, { project: root, design: LINK });
  off.p.store.updateRun(id, { status: 'failed' });
  for (const [name, args] of [['implementation_delete_workflow', { runId: id }], ['design_delete', { design: LINK }]] as const) expect((await off.tool(name, args)).body.error.code).toBe('permission_required');
  expect(off.p.store.listRuns()).toHaveLength(1);
  expect([...off.p.tools.values()].filter((t) => t.destroys).map((t) => t.name)).toEqual(['design_delete', 'implementation_delete_workflow']);
  await off.close();
  const on = await start(root, 'delete');
  expect((await on.tool('implementation_delete_workflow', { runId: id })).body).toMatchObject({ deleted: id });
  expect(on.p.store.listRuns()).toEqual([]);
  await on.close();
});

test('a project leaves the list, or goes with its data; its own files are never touched', async () => {
  const [a, b] = [project('alpha'), project('beta')];
  writeFileSync(join(a, 'pixelforge.config.json'), '{}');
  const { p, call, close } = await start(a);
  expect((await call('/api/project', { path: b })).status).toBe(200);
  expect((await call('/api/project', { path: a })).status).toBe(200);
  const data = join(a, '.pixelforge');
  p.store.setMapping(a, 'k', { component: 'X' });
  p.store.approveBaseline(p.store.proposeBaseline({ name: 'home', environment: 'e', artifactId: p.store.addArtifact({ data: Buffer.from('x'), mime: 'image/png', kind: 'screenshot' }).id }).id);
  writeFileSync(join(data, 'notes.txt'), 'mine');
  const list = async () => (await call('/api/overview')).body.projects.map((x: { root: string }) => x.root).filter((r: string) => r === a || r === b);
  expect(await list()).toEqual([a, b]);
  expect((await call(`/api/removal?project=${encodeURIComponent(a)}`)).body).toMatchObject({ open: true, dataDir: data, baselines: 1, links: 1, workflows: 0, keys: false });

  // The other one only leaves the list. Its data stays.
  expect((await call('/api/remove', { project: b, data: false })).body).toMatchObject({ project: { root: a } });
  expect(await list()).toEqual([a]);
  expect(existsSync(join(b, '.pixelforge/pixelforge.db'))).toBe(true);
  expect((await call('/api/project', { path: b })).status).toBe(200);
  expect((await call('/api/project', { path: a })).status).toBe(200);

  // Not while something works in it.
  const s = p.store.createSession({});
  const run = p.store.createRun(s.id, { project: a, design: LINK });
  p.store.updateRun(run.id, { state: { owner: process.pid } });
  expect((await call('/api/remove', { project: a, data: true })).body.error.code).toBe('project_busy');
  p.store.updateRun(run.id, { status: 'cancelled' });

  const seat = new AgentSeat(home, { cwd: a, root: a, dataDir: data, version: '1' });
  expect(JSON.parse(readFileSync(join(home, 'trust.json'), 'utf8'))).toMatchObject(Object.fromEntries([[readFileSync(join(data, 'id'), 'utf8'), { root: a }]]));
  expect((await call('/api/remove', { project: a, data: true })).body).toEqual({ project: null, kept: ['notes.txt'], agents: 1 });
  expect(seat.asked()).toBe(true);
  seat.close();
  expect(readdirSync(data)).toEqual(['notes.txt']);
  expect(readdirSync(a).sort()).toEqual(['.pixelforge', 'fonts', 'index.html', 'pixelforge.config.json', 'site.css']);
  expect(Object.values(JSON.parse(readFileSync(join(home, 'trust.json'), 'utf8')) as Record<string, { root: string }>).some((t) => t.root === a)).toBe(false);
  expect(knownProjects(home).map((x) => x.root)).not.toContain(a);
  expect((await call('/api/overview')).body).toMatchObject({ project: null });
  // Nothing else can be named here.
  for (const path of [dir.path, home, '/']) expect((await call('/api/remove', { project: path, data: true })).body.error.code).toBe('project_not_found');

  // Chosen again, it starts anew.
  expect((await call('/api/project', { path: a })).body.project.root).toBe(a);
  expect((await call('/api/baselines')).body).toEqual([]);
  await close();
});
