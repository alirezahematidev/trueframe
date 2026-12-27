import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startApi, type Api } from '../apps/api/src/server.ts';
import { nodesResponse, variablesResponse } from '../fixtures/product-card/design.ts';
import { page as card } from '../fixtures/product-card/page.ts';
import { mergeSnapshot, saveSnapshot, type Snapshot } from '../integrations/figma-plugin-bridge/src/index.ts';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { createPlatform, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { mockApp, mockFigma, tempDir } from './support/servers.ts';

// Figma itself cannot run here. The plugin's own code runs against an imitation of its API,
// and its real window talks to the real server.
const URL_ = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1';
const plugin = fileURLToPath(new URL('../apps/figma-plugin/', import.meta.url));
const { document, components, componentSets } = nodesResponse(['10:1']).nodes['10:1']!;
let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
let png: Buffer;
let browser: Browser;
const open: { p: Platform; api?: Api }[] = [];
const platform = async (name: string, env: Record<string, string> = {}) => { const p = await createPlatform(loadConfig({ PIXELFORGE_DATA: join(dir.path, name), PIXELFORGE_FIGMA_DESKTOP: 'off', ...env }, dir.path)); open.push({ p }); return p; };
beforeAll(async () => {
  dir = tempDir();
  execFileSync(process.execPath, ['build.ts'], { cwd: plugin, stdio: 'ignore' });
  figma = await mockFigma({ variables: false });
  const [app, runner] = [await mockApp({ '/truth': card() }), new BrowserRunner()];
  png = Buffer.from((await runner.capture({ url: `${app.url}/truth`, width: 360, height: 352, deviceScaleFactor: 2 })).png);
  figma.state.render = Buffer.from(png);
  await Promise.all([runner.close(), app.close()]);
  browser = await chromium.launch();
});
afterAll(async () => { await browser.close(); for (const { p, api } of open) { await api?.close(); await p.close(); } await figma.close(); dir.remove(); });

const vars = variablesResponse.meta;
const snapshot = (over: Partial<Snapshot> = {}) => ({
  protocol: 1, fileName: 'Shop', fileKey: 'abcDEF1234567890', node: { document: structuredClone(document), components, componentSets, styles: {} },
  variables: Object.values(vars.variables), collections: Object.values(vars.variableCollections), render: { scale: 2, png: png.toString('base64') }, ...over,
});

test('from a selection in Figma to an opened design, with its variables', async () => {
  const p = await platform('sent');
  const api = await startApi(p, { port: 0 });
  open.at(-1)!.api = api;
  const page = await browser.newPage();
  const stored: Record<string, unknown> = {};
  const node = { name: document.name, width: 360, height: 352, exportAsync: async (o: { format: string }) => (o.format === 'PNG' ? new Uint8Array(png) : { document, components, componentSets, styles: {} }) };
  const toUi = (m: unknown) => void page.evaluate((x) => (globalThis as any).frames[0].postMessage({ pluginMessage: x }, '*'), m);
  const fake = {
    showUI: () => undefined, currentPage: { selection: [] as unknown[] }, root: { name: 'Shop' }, fileKey: undefined, on: (_: string, f: () => void) => { changed = f; }, base64Encode: (b: Uint8Array) => Buffer.from(b).toString('base64'),
    clientStorage: { getAsync: async (k: string) => stored[k], setAsync: async (k: string, v: unknown) => { stored[k] = v; } }, ui: { postMessage: toUi, onmessage: async (_: unknown) => undefined },
    variables: { getVariableByIdAsync: async (id: string) => (vars.variables as any)[id] ?? null, getVariableCollectionByIdAsync: async (id: string) => (vars.variableCollections as any)[id] ?? null },
  };
  let changed = () => undefined as void;
  vm.runInNewContext(readFileSync(join(plugin, 'dist/code.js'), 'utf8'), { figma: fake, __html__: '' });
  await page.exposeFunction('toPlugin', (m: unknown) => fake.ui.onmessage(m));
  // Figma shows a plugin's window in a sandboxed frame without an origin.
  const ui = readFileSync(join(plugin, 'ui.html'), 'utf8').replace('localhost:4777', new URL(api.url).host.replace('127.0.0.1', 'localhost'));
  await page.setContent(`<script>onmessage = (e) => e.data.pluginMessage && toPlugin(e.data.pluginMessage)</script><iframe sandbox="allow-scripts" srcdoc="${ui.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`);
  const frame = page.frameLocator('iframe');
  const send = frame.getByRole('button', { name: 'Send' });
  expect(await send.isDisabled()).toBe(true);
  fake.currentPage.selection = [node];
  changed();
  await frame.getByText('Product card').waitFor();
  await frame.getByLabel('Key').fill('wrong');
  await send.click();
  await frame.getByText('Wrong key').waitFor();
  await frame.getByLabel('Key').fill(p.config.bridgeKey);
  await send.click();
  await frame.getByText('Sent "Product card" with 1 variables.').waitFor();
  expect(stored['key']).toBe(p.config.bridgeKey);

  // No token is set, so everything comes from the plugin, and says so.
  const d = await p.designs.open(URL_);
  expect(d).toMatchObject({ version: null, summary: { nodeCount: 7 }, sources: [{ source: 'plugin', detail: expect.stringContaining('its version is unknown') }] });
  expect((await (await p.designs.graph(d.id)).node('10:3')).tokens[0]).toMatchObject({ name: 'text/strong', value: '#111827' });
});

test('fills what the REST API may not read, and never overrides what it says', async () => {
  const p = await platform('merged', { FIGMA_TOKEN: 'secret', PIXELFORGE_FIGMA_BASE_URL: figma.url });
  expect((await (await p.designs.graph((await p.designs.open(URL_)).id)).node('10:3')).tokens[0]).toMatchObject({ name: null });
  const s = snapshot();
  (s.node.document as any).children[0].cornerRadius = 40;
  saveSnapshot(p.store, s);
  const d = await p.designs.open(URL_);
  const g = await p.designs.graph(d.id);
  expect((await g.node('10:3')).tokens[0]).toMatchObject({ name: 'text/strong' });
  expect(d.conflicts).toEqual([{ nodeId: '10:2', property: 'cornerRadius', rest: 12, plugin: 40 }]);
  expect((await g.css('10:2')).declarations).toMatchObject({ 'border-radius': '12px' });
});

test('merging leaves the original alone and reports what only one side has', () => {
  const rest = { nodes: { '10:1': { document: { id: '10:1', name: 'A', children: [{ id: '10:2', name: 'B' }] } } } };
  const s = snapshot({ node: { document: { id: '10:1', name: 'A', type: 'FRAME', opacity: 0.5, children: [{ id: '10:9', name: 'New', type: 'FRAME' }] }, components: {}, componentSets: {}, styles: {} } }) as unknown as Snapshot;
  const m = mergeSnapshot(rest, s);
  expect(m).toMatchObject({ filled: [{ property: 'type' }, { property: 'opacity' }], conflicts: [], onlyInPlugin: ['10:9'] });
  expect(rest.nodes['10:1'].document).not.toHaveProperty('opacity');
});

test('a snapshot of another file, or one that is damaged, is not used', async () => {
  const p = await platform('other');
  saveSnapshot(p.store, snapshot({ fileKey: 'zzzzzzzzzzzzzzzz' }));
  await expect(p.designs.open(URL_)).rejects.toThrow();
  expect(() => saveSnapshot(p.store, snapshot({ render: { scale: 1, png: Buffer.from('<svg/>').toString('base64') } }))).toThrow('not a PNG');
  expect(() => saveSnapshot(p.store, { ...snapshot(), node: { document: { id: '../../x', name: 'a', type: 'FRAME' } } })).toThrow('unexpected');
});
