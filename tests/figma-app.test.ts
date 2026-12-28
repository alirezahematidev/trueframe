import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { PROTOTYPE_URL, prototypeNodes, variants } from '../fixtures/prototype/design.ts';
import { FigmaDesktopProvider } from '../integrations/figma-desktop/src/index.ts';
import { findSnapshot, saveSnapshot } from '../integrations/figma-plugin-bridge/src/index.ts';
import { FigmaClient } from '../integrations/figma-rest/src/index.ts';
import { CoreClient } from '../packages/core-client/src/index.ts';
import { DesignSource } from '../packages/design-source/src/index.ts';
import { Store } from '../packages/storage/src/index.ts';
import { mockFigma, mockFigmaApp, tempDir } from './support/servers.ts';

// REST tells the ID of a variable but not its name, unless the plan is an expensive one.
const URL_ = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=1-1';
const paint = (hex: string, id?: string) => ({ type: 'SOLID', blendMode: 'NORMAL', color: { r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 }, ...(id ? { boundVariables: { color: { type: 'VARIABLE_ALIAS', id } } } : {}) });
const box = (x: number, y: number, width: number, height: number) => ({ absoluteBoundingBox: { x, y, width, height } });
const panel = () => ({
  id: '1:1', name: 'Panel', type: 'FRAME', ...box(0, 0, 200, 100), fills: [paint('#FFFFFF', 'V:1')], children: [
    { id: '1:2', name: 'Title', type: 'TEXT', ...box(10, 10, 80, 24), characters: 'Hi', style: { fontFamily: 'Inter', fontWeight: 400, fontSize: 16, lineHeightPx: 24 }, fills: [paint('#111827', 'V:2')] },
    { id: '1:3', name: 'Dot', type: 'RECTANGLE', ...box(10, 50, 20, 20), fills: [paint('#2563EB', 'V:3')] },
    { id: '1:4', name: 'Old', type: 'RECTANGLE', visible: false, ...box(40, 50, 20, 20), fills: [paint('#00FF00', 'V:4')] },
    { id: '1:5', name: 'Line', type: 'RECTANGLE', ...box(70, 50, 20, 20), fills: [paint('#ABCDEF', 'V:5')] },
  ],
});
const code = (name = 'Panel') => `export default function Panel() {
  return (
    <div className="bg-[var(--surface\\/base,#ffffff)] relative" data-node-id="1:1" data-name="${name}">
      <p className="text-[color:var(--text\\/strong,#111827)]" data-node-id="1:2" data-name="Title" data-development-annotations="Keep it to one line">Hi</p>
      <div className="bg-[var(--accent,#2563eb)]" data-node-id="1:3" data-name="Dot" />
      <div className="bg-[var(--accent,#2563eb)]" data-node-id="1:5" data-name="Line" />
    </div>
  );
}`;
const motion = {
  nodes: [
    { nodeId: '1:3', codeSnippets: { css: '@keyframes pulse { 0% { opacity: 1; } 50% { opacity: 0.4; animation-timing-function: ease-in; } 100% { opacity: 1; } }\n.dot { animation: pulse 0.8s linear infinite; }' } },
    { nodeId: '1:5', motionSummary: 'moves in some way' },
  ],
  timelineCohorts: [{ rootNodeId: '1:3', durationMs: 800, loopMode: 'loop', memberNodeIds: ['1:3'] }],
};
let dir: ReturnType<typeof tempDir>;
let core: CoreClient;
let store: Store;
let figma: Awaited<ReturnType<typeof mockFigma>>;
const closing: (() => Promise<void>)[] = [];
beforeAll(async () => { dir = tempDir(); core = new CoreClient(); store = new Store(dir.path); figma = await mockFigma({ variables: false }); });
afterEach(async () => { for (const c of closing.splice(0)) await c(); });
afterAll(async () => { core.close(); store.close(); await figma.close(); dir.remove(); });

/** Each state of the file is a version of its own, and is read by somebody who starts anew. */
let version = 100;
const source = async (answers: Parameters<typeof mockFigmaApp>[0] | null, nodes: (ids: string[]) => object = (ids) => ({ name: 'Shop', nodes: Object.fromEntries(ids.map((id) => [id, id === '1:1' ? { document: panel(), components: {}, componentSets: {}, styles: {} } : null])) }), o: { again?: boolean } = {}) => {
  if (!o.again) version++;
  Object.assign(figma.state, { nodes, version: String(version) });
  const app = answers && await mockFigmaApp(answers);
  const desktop = new FigmaDesktopProvider(app?.mcp ?? 'http://127.0.0.1:9/mcp');
  closing.push(async () => { await desktop.close(); await app?.close(); });
  return { app, designs: new DesignSource({ core, store, desktop, rest: new FigmaClient({ token: 'secret', baseUrl: figma.url, extraAssetHosts: [figma.host] }) }) };
};
const answers = (over: Partial<Record<string, () => string>> = {}) => ({
  get_design_context: () => code(), get_variable_defs: () => JSON.stringify({ 'surface/base': '#ffffff', 'text/strong': '#111827', accent: '#2563eb' }), get_motion_context: () => JSON.stringify(motion), ...over,
}) as Record<string, () => string>;

test('the names of variables, notes and animations come from the desktop app, once for each version', async () => {
  const { app, designs } = await source(answers());
  const d = await designs.open(URL_);
  const g = await designs.graph(d.id);
  const { usedVariables } = await g.tokens('1:1');
  const named = Object.fromEntries(usedVariables.map((v) => [v.id, v.name]));
  expect(named).toMatchObject({ 'V:1': 'surface/base', 'V:2': 'text/strong', 'V:3': 'accent' });
  // The code says "accent" there too, but the colour is another one. A name that does not fit is no name.
  expect(named['V:5'] ?? null).toBeNull();
  expect(d.sources.find((s) => s.source === 'figma-desktop:variables')).toMatchObject({ status: 'ok', detail: expect.stringMatching(/3 variables named.*1 could not be told apart.*1 are only on hidden layers/) });

  const { nodes } = await g.behaviour('1:1');
  expect(nodes.find((n) => n.id === '1:2')!.annotations).toMatchObject([{ label: 'Keep it to one line' }]);
  expect(nodes.find((n) => n.id === '1:3')!.motion).toMatchObject({ durationMs: 800, loop: 'loop', tracks: [{ property: 'opacity', keyframes: [{ atMs: 0, value: '1' }, { atMs: 400, value: '0.4', easing: { css: 'ease-in' } }, { atMs: 800, value: '1' }] }] });
  // It is there, and nothing is made up about it.
  expect(nodes.find((n) => n.id === '1:5')!.motion).toMatchObject({ tracks: [], notRead: [expect.stringContaining('all of it')] });

  // Asking counts against the person's Figma plan.
  const asked = app!.calls.length;
  const again = await source(answers(), undefined, { again: true });
  await again.designs.open(URL_);
  expect(again.app!.calls).toEqual([]);
  expect(asked).toBeLessThanOrEqual(5);

  // What the app said goes with the design.
  const kept = () => [`figma-desktop:${d.id}#answer`, `merged:${d.id}`, `merged:${d.id}#variables`].filter((k) => store.cacheGet(k));
  expect(kept()).toHaveLength(3);
  store.deleteDesign('abcDEF1234567890', '1:1');
  expect(kept()).toEqual([]);
});

test('an app that does not run, or shows another file, is no source, and that is said', async () => {
  const off = await (await source(null)).designs.open(URL_);
  expect(off.sources.find((s) => s.source === 'figma-desktop:all')).toMatchObject({ status: 'unavailable', detail: expect.stringMatching(/names of variables and animations are not known.*does not run/) });
  const other = await source(answers({ get_design_context: () => code('Checkout').replace('"Title"', '"Sum"').replace('"Dot"', '"Card"') }));
  const d = await other.designs.open(URL_);
  expect(d.sources.find((s) => s.source === 'figma-desktop:all')).toMatchObject({ status: 'unavailable', detail: expect.stringContaining('another file is open') });
  const g = await other.designs.graph(d.id);
  expect((await g.tokens('1:1')).usedVariables.every((v) => v.name === null)).toBe(true);
  expect((await g.behaviour('1:1')).nodes.filter((n) => n.motion || n.annotations.length)).toEqual([]);
});

test('variants that the plugin sent along are used before Figma is asked', async () => {
  const frame = prototypeNodes()(['50:1']).nodes['50:1'] as { document: object; components: Record<string, { key: string; name: string; description: string }>; componentSets: Record<string, { key: string; name: string; description: string }> };
  const linked = Object.fromEntries(['60:1', '60:2'].map((id) => [id, { document: variants[id]!, components: frame.components, componentSets: frame.componentSets, styles: {} }]));
  const { designs } = await source(null, prototypeNodes());
  saveSnapshot(store, { protocol: 1, fileName: 'Shop', fileKey: 'abcDEF1234567890', node: { ...frame, styles: {} }, linked, variables: [], collections: [], render: null } as unknown as Parameters<typeof saveSnapshot>[1]);
  expect(findSnapshot(store, { fileKey: 'abcDEF1234567890', fileName: 'Shop', nodeId: '50:1' })).not.toBeNull();
  const d = await designs.open(PROTOTYPE_URL);
  const before = figma.count('/nodes');
  const found = await designs.linked(d.id, ['60:1', '60:2']);
  expect([...found].map(([id, l]) => [id, l.shell])).toEqual([['60:1', null], ['60:2', null]]);
  expect(figma.count('/nodes')).toBe(before);
  // Anything else is still asked for.
  expect((await designs.linked(d.id, ['61:2'])).has('61:2')).toBe(true);
  expect(figma.count('/nodes')).toBe(before + 1);
});
