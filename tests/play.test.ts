import { afterAll, beforeAll, expect, test } from 'vitest';
import { join } from 'node:path';
import { startApi, type Api } from '../apps/api/src/server.ts';
import { frame, PROTOTYPE_URL, prototypeNodes, variants } from '../fixtures/prototype/design.ts';
import { createPlatform, loadConfig, play, type Platform } from '../packages/platform/src/index.ts';
import type { ScenePart } from '../packages/shared-types/src/index.ts';
import { mockFigma, tempDir } from './support/servers.ts';

// 1×1, so that its size never fits: it stays centred where the layer is.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
let p: Platform;
let api: Api;
beforeAll(async () => {
  dir = tempDir();
  figma = await mockFigma();
  figma.state.nodes = prototypeNodes();
  figma.state.render = PNG;
  for (const id of [...Object.keys(variants), ...frame.children.map((c) => c.id), '50:1']) figma.state.drawable.add(id);
  p = createPlatform(loadConfig({ FIGMA_TOKEN: 'secret', PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_DATA: join(dir.path, 'data') }, dir.path));
  api = await startApi(p, { port: 0 });
});
afterAll(async () => { await api?.close(); await p?.close(); await figma?.close(); dir?.remove(); });
const flat = (x: ScenePart): ScenePart[] => [x, ...x.parts.flatMap(flat)];

test('a frame is taken apart where it moves, and its pictures are asked for together', async () => {
  const d = await p.open(PROTOTYPE_URL);
  const before = figma.count('/images/');
  const { scenes: [s], missing } = await play(p, d.id, ['50:1']);
  expect(missing).toEqual([]);
  expect(figma.count('/images/') - before).toBe(1);
  expect(s).toMatchObject({ id: '50:1', name: 'Offer', width: 300, height: 480, root: { css: { 'background-color': '#FFFFFF' }, picture: null } });
  expect(s!.root.parts.map((x) => x.id)).toEqual(frame.children.map((c) => c.id));
  expect(s!.slots).toEqual([{ id: '50:2', name: 'Buy', own: false, rect: { x: 16, y: 16, width: 99, height: 48 }, apart: true, shows: '60:1' }, { id: '50:3', name: 'Save', own: false, rect: { x: 16, y: 80, width: 70, height: 48 }, apart: true, shows: '61:1' }]);
  expect(s!.places).toEqual({ '50:9': { x: 16, y: 344, width: 65, height: 24 } });
  expect(flat(s!.root).filter((x) => x.motion).map((x) => x.id)).toEqual(['50:8']);
  expect(s!.hotspots.find((h) => h.id === '50:3')!.interactions).toMatchObject([{ trigger: 'click', actions: [{ kind: 'change_to', destinationId: '61:2', owner: '50:3' }] }]);
  expect(s!.destinations).toMatchObject({ '60:2': 'State=Hover', '70:1': 'Cart', '70:2': 'Menu' });
  expect(s!.notes).toEqual([expect.stringContaining('fills')]);

  // Everything it leads to, in one request more. A variant's own click is about the variant itself.
  const next = await play(p, d.id, ['60:2', '61:2', '70:1', '99:9']);
  expect(figma.count('/images/') - before).toBe(2);
  expect(next.missing).toEqual([{ id: '99:9', reason: 'Figma did not give this layer' }]);
  expect(next.scenes.find((x) => x.id === '61:2')!.hotspots[0]!.interactions[0]!.actions[0]).toMatchObject({ kind: 'change_to', destinationId: '61:1', owner: null });
  // Asked again, nothing is.
  await play(p, d.id, ['50:1', '60:2', '61:2', '70:1']);
  expect(figma.count('/images/') - before).toBe(2);
});

test('what cannot be taken apart stays one picture, and that is said', async () => {
  const masked = { ...structuredClone(frame), children: [{ id: '50:20', name: 'Hole', type: 'RECTANGLE', isMask: true, absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 480 }, fills: [] }, ...structuredClone(frame.children)] };
  figma.state.nodes = prototypeNodes({ frame: masked });
  figma.state.version = '77';
  try {
    // Another node of the same frame would be known already, so this asks under a version of its own.
    const d = await p.designs.openNode('abcDEF1234567890', '50:1', { version: '77' });
    const { scenes: [s] } = await play(p, d.id, ['50:1']);
    expect(s!.root).toMatchObject({ css: null, parts: [] });
    expect(s!.slots.map((x) => x.apart)).toEqual([false, false]);
    expect(s!.notes).toContain('"Spinner" stands still here: "Offer" has a mask, so it cannot be taken apart.');
  } finally { figma.state.nodes = prototypeNodes(); figma.state.version = '42'; }
});

test('an instance that does not look like its component is told apart from one that does', async () => {
  figma.state.version = '78';
  figma.state.pictures.set('50:2@2', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+P+/HgAFhAJ/wlseKgAAAABJRU5ErkJggg==', 'base64'));
  figma.state.drawable.delete('61:1');
  try {
    const d = await p.designs.openNode('abcDEF1234567890', '50:1', { version: '78' });
    const { scenes: [s] } = await play(p, d.id, ['50:1']);
    // The second cannot be compared, and nothing is claimed about it.
    expect(s!.slots.map((x) => [x.name, x.own])).toEqual([['Buy', true], ['Save', null]]);
    expect(s!.notes.filter((n) => n.includes('of its own'))).toEqual([expect.stringMatching(/^"Buy" looks different from its component/)]);
  } finally { figma.state.version = '42'; figma.state.pictures.clear(); figma.state.drawable.add('61:1'); }
});

test('only the dashboard plays, and it gets no picture that was not fetched for it', async () => {
  const signIn = await fetch(`${api.url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: new URL(api.loginUrl).hash.slice(5) }) });
  const cookie = signIn.headers.get('set-cookie')!.split(';')[0]!;
  const ask = (path: string, o: RequestInit = {}) => fetch(`${api.url}${path}`, { ...o, headers: { cookie, 'content-type': 'application/json' } });
  const r = await (await ask('/api/play', { method: 'POST', body: JSON.stringify({ design: PROTOTYPE_URL, nodes: ['50:1'] }) })).json() as { designId: string; scenes: { root: ScenePart }[] };
  const part = (node: string) => `/api/part?${new URLSearchParams({ design: r.designId, node }).toString()}`;
  const png = await ask(part('50:8'));
  expect([png.status, png.headers.get('content-type')]).toEqual([200, 'image/png']);
  expect((await ask(part('../../x'))).status).toBe(404);
  expect((await fetch(`${api.url}${part('50:8')}`)).status).toBe(401);
  // They go with the design.
  p.store.deleteDesign('abcDEF1234567890', '50:1');
  expect((await ask(part('50:8'))).status).toBe(404);
});
