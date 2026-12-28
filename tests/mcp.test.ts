import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { page } from '../fixtures/product-card/page.ts';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { FOCUSED } from '../packages/platform/src/index.ts';
import { mockApp, mockFigma, tempDir } from './support/servers.ts';

const URL_ = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1';
const main = fileURLToPath(new URL('../apps/mcp-server/src/main.ts', import.meta.url));
const root = fileURLToPath(new URL('..', import.meta.url));
let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
let app: Awaited<ReturnType<typeof mockApp>>;
let full: Client;
let limited: Client;

async function connect(env: Record<string, string>): Promise<Client> {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [main], env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', PIXELFORGE_FIGMA_DESKTOP: 'off', ...env } }));
  return c;
}
async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await c.callTool({ name, arguments: args });
  const content = r.content as { type: string; text?: string }[];
  const body = JSON.parse(content[0]?.text ?? 'null');
  return { ok: !r.isError, body, content };
}
const ok = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await call(full, name, args);
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
  return r.body;
};

beforeAll(async () => {
  dir = tempDir();
  // A small project whose page is the product card with two mistakes.
  const p = join(dir.path, 'shop');
  mkdirSync(join(p, 'src/components'), { recursive: true });
  writeFileSync(join(p, 'package.json'), JSON.stringify({ name: 'shop', scripts: { dev: 'node dev.mjs' }, dependencies: { react: '19' } }));
  writeFileSync(join(p, 'src/components/Button.jsx'), `export function Button({ variant, size, children }) { return <button className={variant + size}>{children}</button>; }`);
  writeFileSync(join(p, 'index.html'), page({ tagged: true, css: 'h2 { color: #DC2626; }\n.pic { border-radius: 0; }' }));
  writeFileSync(join(p, 'theme.css'), ':root { --text-strong: #111827; }');
  writeFileSync(join(p, 'dev.mjs'), `import h from 'node:http'; import { readFileSync } from 'node:fs';
const fonts = ${JSON.stringify(join(root, 'node_modules/@fontsource/inter/files'))};
const s = h.createServer((q, r) => { try { if (q.url.startsWith('/fonts/')) r.end(readFileSync(fonts + '/' + q.url.slice(7))); else { r.setHeader('content-type', 'text/html'); r.end(readFileSync('index.html')); } } catch { r.writeHead(404).end(); } }).listen(0, '127.0.0.1', () => console.log('http://localhost:' + s.address().port + '/'));`);
  [figma, app] = await Promise.all([mockFigma(), mockApp({ '/truth': page() })]);
  const browser = new BrowserRunner();
  figma.state.render = Buffer.from((await browser.capture({ url: `${app.url}/truth`, width: 360, height: 352 })).png);
  await browser.close();
  const env = { FIGMA_TOKEN: 'secret', PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_PROJECT_ROOTS: p };
  [full, limited] = await Promise.all([
    connect({ ...env, PIXELFORGE_DATA: join(dir.path, 'data'), PIXELFORGE_PERMISSIONS: 'write,run,approve-baselines', PIXELFORGE_TOOLS: 'all' }),
    connect({ PIXELFORGE_DATA: join(dir.path, 'data2'), PIXELFORGE_PROJECT_ROOTS: p, PIXELFORGE_TOOLS: 'all' }),
  ]);
});
afterAll(async () => {
  await Promise.all([full?.close(), limited?.close(), figma.close(), app.close()]);
  dir.remove();
});

test('every tool has a description and a closed input schema', async () => {
  const { tools } = await full.listTools();
  expect(tools.length).toBeGreaterThan(55);
  for (const t of tools) {
    expect(t.name).toMatch(/^(figma|design|project|implementation|visual|session)_[a-z_]+$/);
    expect(t.description?.length, t.name).toBeGreaterThan(20);
    expect(t.inputSchema.type).toBe('object');
  }
});

test('an agent is offered the few tools that a link needs, and works in the app it was started in', async () => {
  const c = new Client({ name: 'test', version: '1' });
  const cwd = join(dir.path, 'shop');
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [main], cwd, env: { PATH: process.env['PATH'] ?? '', HOME: join(dir.path, 'nobody'), FIGMA_TOKEN: 'secret', PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_HOME: join(dir.path, 'home3') } }));
  try {
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    // A name that no longer exists would only be missing.
    expect(names.toSorted()).toEqual([...FOCUSED].toSorted());
    expect(names.length).toBeLessThan(16);
    expect(JSON.stringify(tools).length).toBeLessThan(20_000);
    // What it reads first names no tool that it does not have.
    const { prompts } = await c.listPrompts();
    expect(prompts).toMatchObject([{ name: 'design', arguments: [{ name: 'link', required: true }, { name: 'wish', required: false }] }]);
    const said = `${c.getInstructions()}${JSON.stringify(await c.getPrompt({ name: 'design', arguments: { link: URL_, wish: 'make it blue' } }))}${JSON.stringify(tools)}`;
    expect(said).toContain('make it blue');
    for (const [name] of said.matchAll(/\b(?:figma|design|project|implementation|visual|session)_[a-z]+(?:_[a-z]+)+\b/g)) expect(names, name).toContain(name);
    // Nobody named the project, and nothing was set up in it.
    const place = await call(c, 'project_locate_design', { design: URL_, words: ['add to cart button'] });
    expect(place.body.places[0].file).toBe('src/components/Button.jsx');
    expect(existsSync(join(cwd, '.pixelforge'))).toBe(false);
    expect((await call(c, 'project_locate_design', { design: URL_, project: dir.path })).body.error.code).toBe('project_not_allowed');
  } finally { await c.close(); }
  expect(full.getInstructions()).toContain('implementation_run_workflow');
});

test('a component is linked by hand, used by the plan, and unlinked', async () => {
  const project = join(dir.path, 'shop');
  const args = { project, design: URL_ };
  const components = async () => (await ok('project_match_components', args)).items;
  const [button] = await components();
  expect(button).toMatchObject({ name: 'Button', count: 1, decision: 'automatic', link: null, problem: null, examples: [{ nodeId: '10:5', texts: ['Add to cart'] }] });
  const link = { project, figmaKey: button.figmaKey, figmaName: 'Button', component: 'Button', file: 'src/components/Button.jsx' };
  const refused = async (o: object) => JSON.stringify(await full.callTool({ name: 'project_set_component_mapping', arguments: { ...link, ...o } }));
  expect(await refused({ component: 'Nope' })).toContain('component_not_found');
  expect(await refused({ props: [{ figma: 'Size', prop: 'nope' }] })).toContain('prop_not_found');
  expect(await refused({ props: [{ figma: 'Size', prop: 'size' }, { figma: 'Variant', prop: 'size' }] })).toContain('linked_twice');
  expect((await ok('project_list_component_mappings', { project })).items).toEqual([]);

  await ok('project_set_component_mapping', { ...link, props: [{ figma: 'Size', prop: 'size', values: { Large: 'lg' } }] });
  expect((await components())[0]).toMatchObject({ decision: 'linked', candidates: [{ source: 'manual', usage: expect.stringContaining('size="lg"') }] });
  expect((await ok('implementation_create_plan', args)).components[0]).toMatchObject({ decision: 'reuse', candidates: [{ source: 'manual' }] });
  expect((await ok('project_match_component', { ...args, nodeId: '10:5' }))).toMatchObject({ figmaKey: button.figmaKey, candidates: [{ source: 'manual', usage: expect.stringContaining('>Add to cart<') }] });
  expect((await ok('project_list_component_mappings', { project })).items).toMatchObject([{ figmaKey: button.figmaKey, figmaName: 'Button', component: 'Button', broken: false }]);

  await ok('project_set_component_mapping', { project, figmaKey: button.figmaKey, component: null });
  expect((await components())[0]).toMatchObject({ decision: 'markup' });
  expect((await ok('implementation_create_plan', args)).components[0]).toMatchObject({ decision: 'create' });
  expect(await ok('project_remove_component_mapping', { project, figmaKey: button.figmaKey })).toEqual({ removed: true });
  expect((await components())[0]).toMatchObject({ decision: 'automatic' });
});

test('from a link to a verified page, through the protocol only', async () => {
  const project = join(dir.path, 'shop');
  const overview = await ok('design_analyze_frame', { design: URL_ });
  expect(overview).toMatchObject({ version: '42', frame: { name: 'Product card' }, components: { Button: 1 } });
  const design = overview.designId as string;

  const plan = await ok('implementation_create_plan', { design, project });
  expect(plan.components[0]).toMatchObject({ figmaComponent: 'Button', decision: 'reuse', candidates: [{ component: 'Button', usage: '<Button size="Large" variant="Primary">Add to cart</Button>' }] });
  expect(plan.tokens.matches[0]).toMatchObject({ status: 'matched', use: '--text-strong' });
  expect(plan.fonts.missing).toEqual([]);
  expect(plan.uncertainties.join(' ')).toContain('360px wide');

  const server = await ok('implementation_run_project', { project });
  const session = (await ok('session_create', { goal: 'card' })).id as string;
  const compare = () => ok('visual_compare_frame', { design, url: server.url, sessionId: session });
  const first = await compare();
  expect(first).toMatchObject({ verdict: { status: 'fail' }, iteration: 1 });
  const { fix } = await ok('implementation_get_corrections', { reportId: first.reportId });
  expect(fix.map((f: { nodeId: string; property: string }) => `${f.nodeId} ${f.property}`).sort()).toEqual(['10:2 border-radius', '10:3 color']);

  const edit = (oldText: string, newText: string) => ok('implementation_apply_changes', { project, sessionId: session, changes: [{ path: 'index.html', edits: [{ oldText, newText }] }] });
  await edit('h2 { color: #DC2626; }', '');
  const second = await compare();
  expect(second.progress).toMatchObject({ outcome: 'improved', resolved: ['10:3|color|color'] });
  const wrong = await edit('.pic { border-radius: 0; }', '.pic { border-radius: 0; } button { background: #000; }');
  const third = await compare();
  expect(third.progress.outcome).toBe('regressed');
  await ok('implementation_rollback', { checkpoint: wrong.checkpoint });
  await edit('.pic { border-radius: 0; }', '');
  expect(await compare()).toMatchObject({ verdict: { status: 'pass' }, iteration: 4, findings: { total: 0 } });

  const report = await ok('implementation_get_report', { sessionId: session });
  expect(report).toMatchObject({ verified: true, changedFiles: ['index.html'], remaining: [] });
  expect(report.iterations.map((i: { verdict: string }) => i.verdict)).toEqual(['fail', 'fail', 'fail', 'pass']);
  await ok('implementation_stop_project', { serverId: server.id });
}, 60_000);

test('code is generated, and a page with mistakes is corrected, through the protocol', async () => {
  const project = join(dir.path, 'shop');
  const made = await ok('implementation_generate_code', { design: URL_, project });
  expect(made.files.map((f: { path: string }) => f.path)).toContain('src/components/ProductCard.jsx');
  expect(made.written ?? null).toBeNull();

  const html = join(project, 'index.html');
  const good = readFileSync(html, 'utf8');
  writeFileSync(html, page({ tagged: true, css: 'h2 { color: #DC2626; }\n.pic { border-radius: 0; }' }));
  const server = await ok('implementation_run_project', { project });
  const first = await ok('visual_compare_frame', { design: URL_, url: server.url });
  expect(first.verdict.status).toBe('fail');
  const fixed = await ok('implementation_fix_visual_differences', { project, reportId: first.reportId });
  expect(fixed).toMatchObject({ status: 'completed', verdict: 'pass', unfixed: [] });
  // The project's variable was tried first, but this page does not load the file that defines it.
  expect(JSON.stringify(fixed.corrections)).toContain('var(--text-strong) → #111827, as the variable has no effect here');

  const wide = await ok('visual_compare_responsive', { design: URL_, frames: ['10:1'], url: server.url, otherWidths: [320] });
  expect(wide.frames).toMatchObject([{ width: 360, verdict: { status: 'pass' } }]);
  // The card has a fixed width, so a narrower screen must scroll.
  expect(wide.otherWidths).toMatchObject([{ width: 320, scrollsSideways: true }]);
  await ok('implementation_stop_project', { serverId: server.id });
  writeFileSync(html, good);
}, 60_000);

test('images are inlined only on request, and artifacts are resources', async () => {
  const quiet = await call(full, 'figma_get_node_screenshot', { design: URL_ });
  expect(quiet.content).toHaveLength(1);
  const shown = await call(full, 'figma_get_node_screenshot', { design: URL_, includeImage: true });
  expect(shown.content[1]?.type).toBe('image');
  const r = await full.readResource({ uri: quiet.body.artifact.uri });
  expect(r.contents[0]).toMatchObject({ mimeType: 'image/png' });
});

test('a designId still works in a new process', async () => {
  expect((await ok('figma_get_node_tree', { design: 'abcDEF1234567890@42/10:1', maxDepth: 1 })).total).toBe(6);
});

test('errors are clear and carry a next step', async () => {
  expect(await call(full, 'figma_get_node_details', { design: URL_, nodeId: '77:7' })).toMatchObject({ ok: false, body: { error: { code: 'node_not_found', message: 'There is no node 77:7 in this file' } } });
  expect(await call(full, 'project_inspect', { project: '/etc' })).toMatchObject({ ok: false, body: { error: { code: 'project_not_allowed' } } });
  expect(await call(full, 'visual_capture_implementation', { url: 'https://example.com', width: 10, height: 10 })).toMatchObject({ ok: false, body: { error: { code: 'blocked_url' } } });
  expect(await call(limited, 'design_analyze_frame', { design: URL_ })).toMatchObject({ ok: false, body: { error: { code: 'figma_token_missing', hint: expect.stringContaining('FIGMA_TOKEN') } } });
});

test('writing, running and approving are off by default', async () => {
  for (const [name, args] of [
    ['implementation_apply_changes', { project: dir.path, changes: [{ path: 'x', content: 'x' }] }], ['implementation_run_project', { project: dir.path }], ['visual_approve_baseline', { baselineId: 'x' }],
  ] as const) expect(await call(limited, name, args)).toMatchObject({ ok: false, body: { error: { code: 'permission_required' } } });
});

test('a list too long for one answer comes in parts, and nothing is lost', async () => {
  const project = join(dir.path, 'shop');
  const props = Array.from({ length: 25 }, (_, i) => `someProperty${i}?: 'first' | 'second' | 'third'`).join('; ');
  writeFileSync(join(project, 'src/Many.tsx'), Array.from({ length: 150 }, (_, i) => `export function Part${i}(p: { ${props} }) { return <i />; }`).join('\n'));
  const names: string[] = [];
  let shortened = 0;
  for (let offset: number | null = 0; offset !== null;) {
    const r = await call(full, 'project_list_components', { project, limit: 200, offset });
    expect(r.content[0]!.text!.length).toBeLessThanOrEqual(60_000);
    names.push(...r.body.items.map((c: { name: string }) => c.name));
    if (r.body.shortened) shortened++;
    offset = r.body.nextOffset;
  }
  expect(shortened).toBeGreaterThan(0);
  expect(names.filter((n) => n.startsWith('Part'))).toHaveLength(150);
  expect(new Set(names).size).toBe(names.length);
});
