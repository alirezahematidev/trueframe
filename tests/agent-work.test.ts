import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { describeRun, type AgentView } from '../packages/agent-workflows/src/index.ts';
import { createPlatform, deleteDesign, listAgents, loadConfig, reconnectAgents } from '../packages/platform/src/index.ts';
import { Store } from '../packages/storage/src/index.ts';
import { LINK, market } from './support/market.ts';

const main = fileURLToPath(new URL('../apps/mcp-server/src/main.ts', import.meta.url));
const TILE = 'src/features/search/tile/ListingTile.tsx';
const wait = { timeout: 15_000, interval: 50 };
let m: Awaited<ReturnType<typeof market>>;
beforeAll(async () => { m = await market(); }, 60_000);
afterAll(async () => { await m?.close(); });

/** An agent in the same process, with data of its own. */
function inside(name: string) {
  const p = createPlatform(loadConfig({ ...m.env, PIXELFORGE_DATA: join(m.dir, name) }, m.shop));
  onTestFinished(() => p.close());
  p.work.connect({ id: name, owner: process.pid, client: () => 'some-agent' });
  const call = async (tool: string, args: object) => { const r = await p.work.call(tool, args, () => p.tools.get(tool)!.run(args)); const t = r.content[0]!; return { failed: !!r.isError, body: JSON.parse(t.type === 'text' ? t.text : '{}') }; };
  const runs = () => p.store.listRuns().map((r) => describeRun(p.store, r.id));
  return { p, call, runs, agent: (i = 0) => runs()[i]!.agent! };
}
const states = (a: AgentView) => a.states.map((s) => [s.label, s.result, s.stale]);

test('from a link to a checked change, everything an agent does is one workflow that grows while it works', async () => {
  const data = join(m.dir, 'protocol');
  const before = readFileSync(join(m.shop, TILE), 'utf8');
  const c = new Client({ name: 'some-agent', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [main], cwd: m.shop, stderr: 'ignore', env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...m.env, PIXELFORGE_DATA: data } });
  await c.connect(transport);
  onTestFinished(async () => { await c.close(); store.close(); writeFileSync(join(m.shop, TILE), before); });
  // As the dashboard reads it: another process, with the same data.
  const store = new Store(data);
  const call = async (name: string, args: Record<string, unknown>) => { const r = await c.callTool({ name, arguments: args }); const body = JSON.parse((r.content as { text: string }[])[0]!.text); if (r.isError) throw new Error(JSON.stringify(body)); return body; };
  const run = () => describeRun(store, store.listRuns()[0]!.id);
  const now = () => run().agent!;
  await expect(call('implementation_report_progress', { step: 'done', says: 'x' })).rejects.toThrow('design_read_link');
  await call('project_get_conventions', {});
  expect(store.listRuns()).toEqual([]);

  // It is there while the first call still runs.
  const answer = m.hold();
  const reading = call('design_read_link', { design: LINK });
  await expect.poll(() => store.listRuns().length && now().now[0]?.does, wait).toBe('Reading the design');
  expect(now()).toMatchObject({ client: 'some-agent', stage: 'understand', about: null, done: false, connected: true });
  answer();
  const { designId } = await reading;
  expect(now()).toMatchObject({ title: 'Listing tile / handover', now: [], about: { kind: 'sheet', notes: [expect.stringContaining('three tags')] }, designs: [{ designId, nodeId: '40:1' }] });
  expect(states(now())).toEqual([['Default', null, false], ['Without a badge', null, false], ['Full price', null, false]]);
  expect(existsSync(store.getArtifact(now().about!.picture!).path)).toBe(true);

  await call('implementation_report_progress', { step: 'understood', title: 'Tile in the search results', says: 'The tile gets a heart and an old price.' });
  expect(now()).toMatchObject({ title: 'Tile in the search results', stage: 'locate', said: { understood: 'The tile gets a heart and an old price.' } });
  await call('project_locate_design', { design: designId, words: ['listing tile'] });
  expect(now().places[0]).toMatchObject({ file: TILE, component: 'ListingTile', evidence: expect.arrayContaining([expect.any(String)]) });
  await call('implementation_report_progress', { step: 'located', says: 'It is the listing tile.', files: [join(m.shop, TILE)] });
  expect(now()).toMatchObject({ stage: 'change', chosen: [TILE], files: [] });

  // The code is changed by the agent's own editor, which nobody tells about.
  writeFileSync(join(m.shop, TILE), before.replace('<Heart />', '<Heart />\n    <s>{item.old}</s>'));
  await expect.poll(() => now().files, wait).toEqual([{ path: TILE, change: 'changed', added: 2, removed: 1 }]);

  m.pages['/wrong'] = { css: 'b { color: #DC2626 !important; }' };
  m.pages['/right'] = {};
  const check = (page: string, nodeId = '41:1') => call('visual_check_component', { design: designId, nodeId, url: `${m.site.url}${page}`, component: 'ListingTile', pictures: false });
  await check('/wrong');
  expect(now()).toMatchObject({ stage: 'check', result: 'differs', checks: [{ label: 'Default', kind: 'component', result: 'differs', open: [expect.objectContaining({ property: 'color', design: expect.stringContaining('#111827') })] }] });
  const [first] = now().checks;
  expect([first!.pictures!.reference, first!.pictures!.actual].map((id) => store.getArtifact(id).sessionId)).toEqual([run().sessionId, run().sessionId]);

  // Its server starts anew, as when the project is opened in the dashboard. The work goes on.
  const where = { home: m.env.PIXELFORGE_HOME, root: null, dataDir: data };
  const since = listAgents(where)[0]!.connectedAt;
  reconnectAgents(where);
  await expect.poll(() => listAgents(where)[0]?.state === 'ready' && listAgents(where)[0]!.connectedAt !== since, wait).toBe(true);
  writeFileSync(join(m.shop, 'src/features/search/tile/price.ts'), 'export const old = 1;\n');
  onTestFinished(() => { m.git('clean', '-fdq'); });
  await expect.poll(() => now().files.map((f) => f.path), wait).toEqual([TILE, 'src/features/search/tile/price.ts']);
  expect(now()).toMatchObject({ stage: 'change', title: 'Tile in the search results' });
  expect(states(now())[0]).toEqual(['Default', 'differs', true]);

  await check('/right');
  expect(now().checks[0]).toMatchObject({ result: 'matches', open: [], history: [expect.any(Number), 0] });
  expect(states(now())).toEqual([['Default', 'matches', false], ['Without a badge', null, false], ['Full price', null, false]]);
  // The agent says it is done. What it did not check is said to it, and stays visible.
  expect(await call('implementation_report_progress', { step: 'done', says: 'The tile shows the old price.' })).toMatchObject({ measured: { matches: ['Default'], differs: [] }, notChecked: ['Without a badge', 'Full price'], next: expect.stringContaining('not checked') });
  expect(run()).toMatchObject({ status: 'completed', stage: 'done', interrupted: false, agent: { done: true, connected: true, said: { done: 'The tile shows the old price.' } } });

  // The person wants more: it is the same work, not another.
  await check('/right', '41:3');
  expect(store.listRuns()).toHaveLength(1);
  expect(now()).toMatchObject({ done: false, stage: 'check' });
  expect(now().said.done).toBeUndefined();
  const log = store.listEvents({ runId: run().runId, limit: 500 }).map((e) => e.message);
  expect(log).toEqual(expect.arrayContaining(['Started on a Figma link', 'Stage: understand', 'The tile gets a heart and an old price.', 'Stage: change', `Changed ${TILE} (+2 −1)`, 'New file src/features/search/tile/price.ts (+1)', 'Stage: done', 'Went on with it']));

  await c.close();
  await expect.poll(() => now().connected, wait).toBe(false);
  expect(run()).toMatchObject({ interrupted: false, error: null });
}, 90_000);

test('a new link begins new work, and what belongs together stays together', async () => {
  const { call, runs, agent, p } = inside('which');
  const link = (node: string, file = 'abcDEF1234567890') => `https://www.figma.com/design/${file}/Market?node-id=${node.replace(':', '-')}`;
  // Two links before anything was looked for are two parts of one task.
  await call('design_read_link', { design: LINK, picture: false });
  await call('design_read_link', { design: link('42:1'), picture: false });
  expect(runs()).toHaveLength(1);
  expect(agent()).toMatchObject({ title: 'Listing tile / handover', designs: [{ nodeId: '40:1' }, { nodeId: '42:1' }] });
  expect(agent().states.map((s) => s.label)).toEqual(['Default', 'Without a badge', 'Full price', 'Search']);
  const { designId } = agent().designs[0]!;
  await call('project_locate_design', { design: designId });
  // One of its states, by its own link, is no other work.
  await call('design_read_link', { design: link('41:2'), picture: false });
  await call('figma_get_node_screenshot', { design: designId, nodeId: '41:3' });
  expect(runs()).toHaveLength(1);
  // A mistake is shown until something works.
  expect(await call('visual_check_component', { design: designId, nodeId: '40:1', url: 'http://127.0.0.1:9/', component: 'X' })).toMatchObject({ failed: true });
  expect(agent().failed).toMatchObject({ message: expect.stringContaining('several states') });
  await call('project_get_conventions', {});
  expect(agent().failed).toBeNull();

  await call('design_read_link', { design: link('44:1'), picture: false });
  expect(runs().map((r) => r.agent!.title)).toEqual(['Categories', 'Listing tile / handover']);
  // Looking something up in another file is part of what is being done. No design at all is nothing to follow.
  await call('figma_get_node_screenshot', { design: link('44:1', 'otherFILE00000001') });
  await call('design_read_link', { design: 'nonsense' });
  expect(runs()).toHaveLength(2);

  // Deleted while the agent works: it is not held up, and what it does next is shown again.
  await p.workflows.remove(runs()[0]!.runId);
  expect(runs()).toHaveLength(1);
  expect((await call('project_get_conventions', {})).failed).toBe(false);
  expect(runs()).toHaveLength(1);
  await call('project_locate_design', { design: link('44:1') });
  expect(runs().map((r) => r.stage)).toEqual(['locate', 'locate']);
});

test('it does not stand in the way of anything else', async () => {
  const { call, runs, agent, p } = inside('apart');
  await call('design_read_link', { design: LINK });
  const { runId } = runs()[0]!;
  const tool = async (name: string, args: object): Promise<any> => { const r = await p.tools.get(name)!.run(args); const t = r.content[0]!; return JSON.parse(t.type === 'text' ? t.text : '{}'); };
  // Only the agent leads its work.
  for (const t of ['implementation_cancel_workflow', 'implementation_resume_workflow']) expect((await tool(t, { runId })).error?.code).toMatch(/agent_work|permission_required/);
  expect(() => p.workflows.cancel(runId)).toThrow('only the agent');
  expect(() => p.workflows.resume(runId)).toThrow('only the agent');
  expect(p.store.getRun(runId)).toMatchObject({ status: 'running', cancelRequested: false });
  expect(await tool('implementation_list_workflows', {})).toMatchObject([{ runId, by: 'agent' }]);
  // A workflow of PixelForge starts in the same project, although the agent is at work there.
  const own = p.workflows.start({ design: LINK, project: m.shop, mode: 'existing', url: 'http://127.0.0.1:9/' });
  await p.workflows.wait(own.id, 20_000);
  expect(p.store.getRun(own.id).status).toBe('failed');
  expect(agent(1).connected).toBe(true);

  // Tools that a person uses in the dashboard are no work of an agent.
  await p.tools.get('design_read_link')!.run({ design: LINK.replace('40-1', '42-1'), picture: false });
  expect(runs()).toHaveLength(2);

  const { picture } = agent(1).about!;
  await deleteDesign(p, LINK, { work: true });
  expect(p.store.listRuns()).toEqual([]);
  expect(() => p.store.getArtifact(picture!)).toThrow('No artifact');
}, 60_000);

test('many files at once are another branch, and one that is put back is no change', async () => {
  const { call, agent, p } = inside('files');
  await call('design_read_link', { design: LINK, picture: false });
  const at = (f: string) => join(m.shop, 'src', f);
  onTestFinished(() => { m.git('clean', '-fdq'); m.git('checkout', '-q', '.'); });
  const old = readFileSync(at('old/ListingTileOld.tsx'), 'utf8');
  writeFileSync(at('old/ListingTileOld.tsx'), `// x\n${old}`);
  await expect.poll(() => agent().files.length, wait).toBe(1);
  writeFileSync(at('old/ListingTileOld.tsx'), old);
  await expect.poll(() => agent().files.length, wait).toBe(0);
  for (let i = 0; i < 130; i++) writeFileSync(at(`many${i}.ts`), 'x');
  const log = () => p.store.listEvents({ runId: p.store.listRuns()[0]!.id, limit: 500 }).map((e) => e.message);
  await expect.poll(log, wait).toEqual(expect.arrayContaining([expect.stringMatching(/^\d+ files changed at once/), 'src/old/ListingTileOld.tsx is as it was before']));
  expect(agent().files.length).toBeLessThan(100);
});
