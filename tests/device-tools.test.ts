import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { content, figma as asFigma, homeLine, L, mockup, screen, T, type Layer } from '../fixtures/phone/design.ts';
import { createPlatform, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { htmlProject, writeFiles } from './support/project.ts';
import { mockFigma, tempDir } from './support/servers.ts';

/** Drawn as in real files: the icons of the bar and the one of the design are vectors. */
const vector = (name: string, at: Layer['at']) => L(name, at, { type: 'VECTOR', fillGeometry: [{ path: `M0 0h${at[2]}v${at[3]}h-${at[2]}z`, windingRule: 'NONZERO' }] });
const statusBar = L('Frame 12', [0, 0, 375, 44], { kids: [T('9:41', [21, 13, 30, 18]), vector('Signal', [293, 17, 17, 11]), vector('Wifi', [315, 17, 15, 11]), vector('Battery', [335, 17, 25, 11])] });
const own = asFigma(mockup(screen([statusBar, ...content(), vector('Heart', [320, 64, 20, 18]), homeLine()])), '900:1') as Drawn;
type Drawn = { id: string; name: string; children?: Drawn[] };
const all = (x: Drawn): Drawn[] => [x, ...(x.children ?? []).flatMap(all)];
const id = (name: string) => all(own).find((x) => x.name === name)!.id;
const design = 'https://www.figma.com/design/abcDEF1234567890/Phones?node-id=900-1';

let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
const open: Platform[] = [];
/** A project of its own, with or without a rule in its settings. */
function platform(name: string, settings?: object, files: Record<string, string> = {}) {
  const root = join(dir.path, name);
  htmlProject(root);
  writeFiles(root, files);
  if (settings) writeFileSync(join(root, 'pixelforge.config.json'), JSON.stringify(settings));
  const p = createPlatform(loadConfig({ PIXELFORGE_HOME: join(dir.path, `${name}-home`), PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_FIGMA_BASE_URL: figma.url, FIGMA_TOKEN: 'secret' }, root, { root }));
  open.push(p);
  return { root, call: async (tool: string, args: object = {}) => { const r = await p.tools.get(tool)!.run({ design, ...args }); const text = (r.content[0] as { text: string }).text; expect(r.isError, text).toBeFalsy(); return JSON.parse(text); } };
}
beforeAll(async () => {
  dir = tempDir();
  figma = await mockFigma();
  figma.state.nodes = (ids) => ({ name: 'Phones', lastModified: '2026-01-01', version: '1', nodes: Object.fromEntries(ids.map((x) => [x, { document: all(own).find((n) => n.id === x), components: {}, componentSets: {}, styles: {} }])) });
});
afterAll(async () => { await Promise.all(open.map((p) => p.close())); await figma.close(); dir.remove(); });

test('an agent is told what not to build, and by what it was recognised', async () => {
  const { root, call } = platform('told');
  const parts = await call('design_get_device_parts');
  expect(parts).toMatchObject({ rule: 'leave-out', screen: { id: id('Order'), name: 'Order' }, around: { nodeId: '900:1' }, severalScreens: [] });
  expect(parts.leftOut.map((x: { what: string; nodeIds: string[]; room?: string }) => [x.what, x.nodeIds, x.room])).toEqual([
    ['status bar', [id('Frame 12')], '44px at the top, kept with env(safe-area-inset-top)'], ['home indicator', [id('Rectangle 4')], '13px at the bottom, kept with env(safe-area-inset-bottom)'],
  ]);
  expect(parts.layers).toEqual(expect.arrayContaining(['Frame 12', '9:41', 'Signal', 'Wifi', 'Battery', 'Rectangle 4'].map(id)));
  expect(parts.layers).not.toContain(id('Heart'));
  expect((await call('design_analyze_frame')).notToBuild).toMatchObject({ screen: id('Order'), leftOut: [{ what: 'status bar' }, { what: 'home indicator' }] });

  const tree = await call('design_get_normalized_tree', { nodeId: id('Order') });
  const row = (name: string) => tree.items.find((x: { id: string }) => x.id === id(name));
  expect([row('Signal').notToBuild, row('Signal').css, row('Heart').notToBuild, !!row('Heart').css]).toEqual([true, undefined, undefined, true]);
  // The bar on its own is still the bar.
  const bar = await call('design_get_normalized_tree', { nodeId: id('Frame 12') });
  expect(bar.items.every((x: { notToBuild?: boolean }) => x.notToBuild)).toBe(true);

  const before = figma.requests.length;
  const assets = await call('design_get_assets', { nodeId: id('Order'), export: true });
  const marked = (ref: string) => assets.assets.find((x: { reference: string }) => x.reference === ref)?.notToBuild;
  expect([marked(id('Battery')), marked(id('Heart'))]).toEqual([true, undefined]);
  expect(assets.files.map((x: { reference: string }) => x.reference)).toEqual([id('Heart')]);
  expect(figma.requests.slice(before).filter((r) => r.path.includes('/images/')).map((r) => r.query.get('ids'))).toEqual([id('Heart')]);

  const plan = await call('implementation_create_plan', { project: root });
  expect(plan.instead).toEqual([expect.stringContaining(`so this is about the screen "Order" (${id('Order')}) only`)]);
  expect(plan.leftOut.map((x: { what: string }) => x.what)).toEqual(['status bar', 'home indicator']);
  expect(JSON.stringify(plan.assets)).not.toMatch(/Battery|Signal/);
});

test('a project whose app draws these parts itself gets them', async () => {
  const { root, call } = platform('drawn', { deviceParts: 'build' });
  expect(await call('design_get_device_parts')).toMatchObject({ rule: 'build', around: null, leftOut: [], layers: [], screen: { id: '900:1' } });
  const plan = await call('implementation_create_plan', { project: root });
  expect([plan.instead, plan.leftOut]).toEqual([undefined, []]);
  expect(JSON.stringify(plan.assets)).toContain(id('Battery'));
});
