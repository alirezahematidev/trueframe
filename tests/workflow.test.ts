import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { describeRun, DevServers, rollback, Workflows, type WorkflowInput } from '../packages/agent-workflows/src/index.ts';
import { visualHarness } from './support/harness.ts';
import { htmlProject } from './support/project.ts';
import { tempDir } from './support/servers.ts';

const design = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1';
let h: Awaited<ReturnType<typeof visualHarness>>;
let dir: ReturnType<typeof tempDir>;
let w: Workflows;
const make = () => new Workflows({ store: h.store, designs: h.designs, tester: h.tester, devServers: new DevServers(), open: (d) => (/^https/.test(d) ? h.designs.open(d) : Promise.resolve(h.designs.get(d))), authorize: (p) => p, allowedHosts: [] });
const run = async (o: Partial<WorkflowInput> = {}) => { const r = w.start({ design, project: dir.path, ...o }); await w.wait(r.id, 50_000); return describeRun(h.store, r.id); };
const messages = (id: string) => h.store.listEvents({ runId: id }).map((e) => e.message);
beforeAll(async () => { h = await visualHarness(); });
afterAll(() => h.close());
beforeEach(() => { dir = tempDir(); htmlProject(dir.path); w = make(); });
afterEach(async () => { await w.close(); dir.remove(); });

test('from a link to verified code, with a trail of what happened', async () => {
  const r = await run();
  expect(r).toMatchObject({ status: 'completed', stage: 'report', verdict: 'pass', stopped: 'passed', component: { file: 'product-card.html' }, corrections: [], unfixed: [] });
  expect(existsSync(join(dir.path, 'product-card.css'))).toBe(true);
  expect(messages(r.runId).filter((m) => m.startsWith('Stage'))).toEqual(['understand', 'extract', 'analyze', 'plan', 'implement', 'execute', 'validate', 'correct', 'report'].map((s) => `Stage: ${s}`));
  expect(new Set(h.store.listArtifacts(r.sessionId).map((a) => a.kind))).toEqual(new Set(['reference', 'plan', 'checkpoint', 'screenshot', 'heatmap', 'overlay', 'difference', 'report']));
  // The names that tie elements to the design were only for the comparison.
  const html = () => readFileSync(join(dir.path, 'product-card.html'), 'utf8');
  expect(html()).not.toContain('data-pixelforge');
  expect(r.undo).toHaveLength(2);
  for (const c of r.undo) rollback(h.store, c, () => {});
  expect(existsSync(join(dir.path, 'product-card.html'))).toBe(false);
  await run();
  // The same files again are no conflict; different ones are never overwritten.
  expect(await run()).toMatchObject({ status: 'completed' });
  writeFileSync(join(dir.path, 'product-card.css'), 'mine');
  expect(await run()).toMatchObject({ status: 'failed', stage: 'implement', error: expect.stringContaining('already exists') });
  expect(readFileSync(join(dir.path, 'product-card.css'), 'utf8')).toBe('mine');
}, 60_000);

test('an uncertain change waits for a person, and the run continues afterwards', async () => {
  await run({ keepMarkers: true });
  const file = join(dir.path, 'product-card.html');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Running shoe', 'Walking boot'));
  const { serveFolder } = await import('../packages/agent-workflows/src/index.ts');
  const site = await serveFolder(dir.path);
  const r = await run({ mode: 'existing', url: `${site.url}/product-card.html` });
  expect(r).toMatchObject({ status: 'waiting', stage: 'correct', approvals: [{ status: 'pending', detail: { key: '10:3|text-content|text' } }] });
  h.store.decideApproval(r.approvals[0]!.id, 'approved', 'test');
  // Another process may pick it up.
  const w2 = make();
  w2.resume(r.runId);
  await w2.wait(r.runId, 50_000);
  expect(describeRun(h.store, r.runId)).toMatchObject({ status: 'completed', verdict: 'pass', approvals: [{ status: 'applied', decidedBy: 'test' }], corrections: [{ outcome: 'kept' }] });
  expect(() => h.store.decideApproval(r.approvals[0]!.id, 'rejected', 'test')).toThrow('already decided');
  await site.close();
}, 60_000);

test('a cancelled run stops between steps, and can be resumed', async () => {
  const r = w.start({ design, project: dir.path });
  expect(() => w.start({ design, project: dir.path })).toThrow('already working on this project');
  w.cancel(r.id);
  await w.wait(r.id, 30_000);
  expect(describeRun(h.store, r.id)).toMatchObject({ status: 'cancelled', error: 'cancelled' });
  expect(existsSync(join(dir.path, 'product-card.html'))).toBe(false);
  w.resume(r.id);
  await w.wait(r.id, 50_000);
  expect(describeRun(h.store, r.id)).toMatchObject({ status: 'completed', verdict: 'pass' });
  expect(() => w.resume(r.id)).toThrow('already complete');
}, 60_000);

test('a run whose process died is recognised, and its unjudged edit undone', async () => {
  const { applyChanges } = await import('../packages/agent-workflows/src/index.ts');
  const done = await run();
  const css = readFileSync(join(dir.path, 'product-card.css'), 'utf8');
  const session = h.store.createSession({});
  const dead = h.store.createRun(session.id, { design, project: dir.path });
  const c = applyChanges(h.store, dir.path, [{ path: 'product-card.css', edits: [{ oldText: '#111827', newText: '#ff0000' }] }], session.id);
  h.store.updateRun(dead.id, { stage: 'correct', state: { ...h.store.getRun(done.runId).state, steps: [], owner: 2 ** 30, inFlight: c.checkpoint } });
  expect(describeRun(h.store, dead.id).interrupted).toBe(true);
  w.resume(dead.id);
  await w.wait(dead.id, 50_000);
  expect(describeRun(h.store, dead.id)).toMatchObject({ status: 'completed', verdict: 'pass', corrections: [] });
  expect(readFileSync(join(dir.path, 'product-card.css'), 'utf8')).toBe(css);
}, 60_000);

test('a design or project that cannot be used fails with a reason', async () => {
  expect(await run({ design: 'https://www.figma.com/design/abcDEF1234567890/Shop' })).toMatchObject({ status: 'failed', stage: 'extract', error: expect.stringContaining('does not name a frame') });
  writeFileSync(join(dir.path, 'package.json'), '{"dependencies":{"react":"19","vite":"8"},"scripts":{"dev":"vite"}}');
  writeFileSync(join(dir.path, 'index.html'), '<div id="root"></div>');
  const r = await run();
  expect(r).toMatchObject({ status: 'failed', stage: 'execute', error: expect.stringContaining('no node_modules') });
  // The component stays, the temporary page does not, and resuming brings it back for as long as it is needed.
  const preview = messages(r.runId).filter((m) => /temporary/.test(m));
  expect(preview).toEqual(['Added a temporary page that shows only this component', 'Removed the temporary preview page']);
  w.resume(r.runId);
  await w.wait(r.runId, 30_000);
  expect(messages(r.runId).filter((m) => /temporary/.test(m))).toEqual([...preview, ...preview]);
  const left = () => readdirSync(dir.path, { recursive: true }).filter((f) => String(f).includes('pixelforge-preview'));
  expect(left()).toEqual([]);
  // A killed run cannot tidy up; the next one does it.
  const { applyChanges } = await import('../packages/agent-workflows/src/index.ts');
  const page = h.store.getRun(r.runId).state['previewSource'] as { path: string; content: string }[];
  const dead = h.store.createRun(h.store.createSession({}).id, h.store.getRun(r.runId).input);
  const { checkpoint } = applyChanges(h.store, dir.path, page.map((f) => ({ ...f, content: '// old' })));
  h.store.updateRun(dead.id, { status: 'failed', state: { previewCheckpoint: checkpoint } });
  expect(left().length).toBeGreaterThan(0);
  expect((await run({ name: 'Second' })).error).toContain('no node_modules');
  expect(left()).toEqual([]);
}, 60_000);
