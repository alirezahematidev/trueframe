import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { FigmaClient } from '../integrations/figma-rest/src/index.ts';
import { FigmaDesktopProvider, parseMetadataXml } from '../integrations/figma-desktop/src/index.ts';
import { CoreClient } from '../packages/core-client/src/index.ts';
import { DesignSource } from '../packages/design-source/src/index.ts';
import { Store } from '../packages/storage/src/index.ts';
import { mockFigma, tempDir } from './support/servers.ts';

const URL_ = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1';
let figma: Awaited<ReturnType<typeof mockFigma>>;
let dir: ReturnType<typeof tempDir>;
let core: CoreClient;
let store: Store;
const source = () => new DesignSource({ core, store, rest: new FigmaClient({ token: 'secret', baseUrl: figma.url, extraAssetHosts: [figma.host] }) });
beforeEach(async () => { dir = tempDir(); core = new CoreClient(); store = new Store(dir.path); figma = await mockFigma(); });
afterEach(async () => { core.close(); store.close(); dir.remove(); await figma.close(); });

test('opens a frame with every property and its provenance', async () => {
  const s = source();
  const d = await s.open(URL_);
  expect(d).toMatchObject({ version: '42', nodeId: '10:1', depthLimit: null });
  expect(d.summary).toMatchObject({ nodeCount: 7, completeness: { nodesWithWarnings: 0, variablesAvailable: true, unresolvedBindings: 0 } });
  const g = await s.graph(d.id);
  const title = await g.node('10:3', true);
  expect(title.tokens[0]).toMatchObject({ property: 'fills[0].color', name: 'text/strong', value: '#111827' });
  expect(title.raw).toMatchObject({ layoutSizingHorizontal: 'FILL' });
  expect((await g.node('10:5')).component).toMatchObject({ componentSetName: 'Button', properties: expect.arrayContaining([expect.objectContaining({ name: 'Label', value: 'Add to cart' })]) });
  expect((await g.css('10:5')).declarations).toMatchObject({ display: 'flex', 'border-radius': '8px', 'background-color': '#2563EB' });
});

test('a file version is fetched once, also across restarts', async () => {
  await source().open(URL_);
  const first = figma.count('/nodes');
  const again = await source().open(URL_);
  expect([first, figma.count('/nodes'), figma.count('/variables')]).toEqual([1, 1, 1]);
  expect(again.sources.every((s) => s.cached)).toBe(true);
  figma.state.version = '43';
  expect((await source().open(URL_)).version).toBe('43');
  expect(figma.count('/nodes')).toBe(2);
});

test('missing variables are recorded, not fatal and not guessed', async () => {
  await figma.close();
  figma = await mockFigma({ variables: false });
  const s = source();
  const d = await s.open(URL_);
  expect(d.sources[1]).toMatchObject({ source: 'rest:variables', status: 'unavailable', detail: expect.stringContaining('Enterprise') });
  expect((await (await s.graph(d.id)).node('10:3')).tokens[0]).toMatchObject({ value: null, name: null });
});

test('a link without a node lists the file and says it is partial', async () => {
  const d = await source().open('https://www.figma.com/design/abcDEF1234567890/Shop');
  expect(d).toMatchObject({ nodeId: null, depthLimit: 2 });
});

test('a node that does not exist is an error', async () => {
  await expect(source().openNode('abcDEF1234567890', '99:99')).rejects.toMatchObject({ code: 'graph_error', message: expect.stringContaining('99:99') });
});

test('assets are downloaded as they are, and a missing one is reported', async () => {
  figma.state.render = Buffer.from('\x89PNG\r\n\x1a\nrest', 'latin1');
  const s = source();
  const d = await s.open(URL_);
  const r = await s.exportAssets(d.id, [{ kind: 'image', reference: 'photo' }, { kind: 'icon', reference: '10:1' }, { kind: 'image', reference: 'gone' }]);
  expect(r).toMatchObject([{ artifact: { mime: 'image/png', bytes: 12 } }, { artifact: { mime: 'image/svg+xml' } }, { error: expect.stringContaining('no file') }]);
});

test('graphs survive a core restart', async () => {
  const s = source();
  const d = await s.open(URL_);
  core.close();
  expect((await (await s.graph(d.id)).tree('10:1')).total).toBe(7);
});

test('without a token the error says what to do', async () => {
  await expect(new DesignSource({ core, store }).open(URL_)).rejects.toMatchObject({ code: 'figma_token_missing', hint: expect.stringContaining('FIGMA_TOKEN') });
});

test('desktop metadata becomes absolute boxes with an explicit gap', async () => {
  const [root] = parseMetadataXml(`<frame id="1:1" name="A &amp; &quot;B&quot;" x="100" y="50" width="200" height="100">
    <instance id="I1:1;2:2" name="x" x="10" y="5" width="20" height="20"><rounded-rectangle id="1:3" name="r" x="1" y="1" width="2" height="2" /></instance>
    <text id="1:4" name="t" x="0" y="0" width="5" height="5" hidden="true" /></frame>`);
  expect(root).toMatchObject({ name: 'A & "B"', type: 'FRAME' });
  expect(root?.children[0]?.children[0]).toMatchObject({ type: 'RECTANGLE', absoluteBoundingBox: { x: 111, y: 56 } });
  const { path } = store.putBlob(Buffer.from(JSON.stringify({ nodes: { '1:1': { document: root } } })), 'application/json');
  const s = await core.buildGraph({ graphId: 'g', responsePath: path });
  expect(s.completeness.warningsByCode).toMatchObject({ partial_source: 4 });
  expect(s.completeness.warningsByCode).toEqual({ partial_source: 4 });
  expect(s.hiddenNodes).toBe(1);
  expect((await core.graph('g').compare('1:3', '1:3')).notCompared[0]).toContain('did not report: fills');
  expect(() => new FigmaDesktopProvider('http://example.com/mcp')).toThrow('must be on this machine');
});

test('a link to a page names the frames on it, instead of failing on their picture', async () => {
  const s = source();
  const d = await s.open(URL_.replace('10-1', '9-1'));
  expect((await s.frames(d.id, '9:1')).map((f) => f.id)).toEqual(['10:1', '9:3']);
  const e = await s.reference(d.id, '9:1').catch((x: unknown) => x);
  expect(e).toMatchObject({ code: 'not_a_frame', message: '"Shop page" is a whole page, not a frame', hint: 'Choose a frame on it: Product card (10:1), Card, sold out (9:3).' });
  // The frames themselves can be drawn from the page's data, and what has no box says why not.
  figma.state.render = readFileSync(new URL('./support/dot.png', import.meta.url));
  await expect(s.reference(d.id, '10:1')).resolves.toMatchObject({ source: 'rest:images' });
  await expect(s.reference(d.id, '9:5')).rejects.toMatchObject({ code: 'no_bounds', message: expect.stringContaining('"Nothing" (9:5) is hidden') });
  expect(figma.count('/v1/images')).toBe(1);
});

test('while Figma refuses to be asked, what was read before is used and marked', async () => {
  await source().open(URL_);
  const limited = { 'retry-after': '400000' };
  figma.intercept.push((_, res) => figma.json(res, 429, { err: 'Rate limit' }, limited));
  const s = source();
  const d = await s.open(URL_);
  expect(d).toMatchObject({ version: '42', sources: [{ source: 'rest:nodes', cached: true, detail: expect.stringMatching(/version 42, the newest one on \d{4}-.*rate limit does not allow asking/) }, {}] });
  // Something that was never read cannot be made up.
  for (let i = 0; i < 2; i++) figma.intercept.push((_, res) => figma.json(res, 429, { err: 'Rate limit' }, limited));
  await expect(source().openNode('abcDEF1234567890', '10:3')).rejects.toMatchObject({ code: 'figma_rate_limited' });
});

test('variables a plan does not offer are asked for once, not for every frame', async () => {
  await figma.close();
  figma = await mockFigma({ variables: false });
  const s = source();
  for (const version of ['40', '41', '42']) expect((await s.openNode('abcDEF1234567890', '10:1', { version })).sources[1]).toMatchObject({ status: 'unavailable' });
  expect(figma.count('/variables')).toBe(1);
});
