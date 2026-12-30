import { mkdirSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { nodesResponse } from '../fixtures/product-card/design.ts';
import { page } from '../fixtures/product-card/page.ts';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { createPlatform, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { compareLooks, paint, sameBorder, shapeLikeness, type Look } from '../packages/visual-testing/src/index.ts';
import { writeFiles } from './support/project.ts';
import { mockApp, mockFigma, serve, tempDir } from './support/servers.ts';

const design = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1';
const modules = fileURLToPath(new URL('../apps/dashboard/node_modules/', import.meta.url));
const LENS = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#111827" stroke-width="2"><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/></svg>';
const CROSS = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#111827" stroke-width="2"><path d="M5 5l14 14M19 5 5 19"/></svg>';
let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
let app: { url: string; close(): Promise<void> };
let p: Platform;
const jsx = (svg: string) => svg.replaceAll('stroke-width', 'strokeWidth');
const run = async (name: string, args: object) => {
  const r = await p.tools.get(name)!.run(args, { whole: true });
  const c = r.content[0]!;
  const body = JSON.parse(c.type === 'text' ? c.text : '{}');
  if (r.isError) throw new Error(JSON.stringify(body));
  return body;
};

beforeAll(async () => {
  dir = tempDir();
  const shop = join(dir.path, 'shop');
  mkdirSync(shop);
  // A real React app on a real development server. Its names say nothing about those in Figma.
  writeFiles(shop, {
    'package.json': '{"name":"shop","dependencies":{"react":"19","vite":"8"}}',
    'index.html': '<div id="root"></div><script type="module" src="/src/main.jsx"></script>',
    'src/parts.jsx': `import { forwardRef, memo } from 'react';
const base = { font: '700 16px/24px sans-serif', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', border: 0 };
export const Cta = memo(forwardRef(function Cta({ tone = 'loud', children }, ref) { return <button ref={ref} style={{ ...base, height: 48, width: 280, borderRadius: 8, color: tone === 'loud' ? '#fff' : '#111827', background: tone === 'loud' ? 'oklch(0.5461 0.2152 262.88)' : 'transparent', outline: 0 }}>{children}</button>; }));
export function Pill({ children }) { return <span style={{ ...base, height: 24, width: 70, fontSize: 12, borderRadius: 12, color: '#fff', background: '#2563EB' }}>{children}</span>; }
export function Field() { return <input placeholder="Email" style={{ height: 48, width: 312, borderRadius: 8, border: '1px solid #D1D5DB', fontSize: 16 }} />; }
export const Lens = () => ${jsx(LENS)};
export const Cross = () => ${jsx(CROSS)};
export function Pair() { return <><Lens /><Cross /></>; }
export const Unused = () => <b>never shown</b>;`,
    'src/main.jsx': `import { createRoot } from 'react-dom/client';
import { Cta, Field, Pair, Pill } from './parts.jsx';
createRoot(document.getElementById('root')).render(<main style={{ display: 'grid', gap: 20, height: 1500, alignContent: 'space-between' }}><Pill>New</Pill><Field /><Cta tone="quiet">Later</Cta><Pair /><Cta tone="loud">Buy now, at the very bottom</Cta></main>);`,
  });
  symlinkSync(modules, join(shop, 'node_modules'));
  const from = createRequire(join(modules, 'x.js'));
  const [{ createServer }, { default: react }] = await Promise.all([import(pathToFileURL(from.resolve('vite')).href), import(pathToFileURL(from.resolve('@vitejs/plugin-react')).href)]);
  const vite = await createServer({ root: shop, configFile: false, logLevel: 'silent', plugins: [react()], cacheDir: join(dir.path, 'cache'), server: { host: '127.0.0.1', port: 0, fs: { strict: false } } });
  await vite.listen();
  app = { url: String(vite.resolvedUrls.local[0]), close: () => vite.close() };

  // The card, with an icon that is an instance too.
  figma = await mockFigma();
  figma.state.nodes = (ids) => {
    const r = nodesResponse(ids);
    const icon = { id: '10:9', name: 'icon / find', type: 'INSTANCE', componentId: '7:1', absoluteBoundingBox: { x: 100 + 40, y: 200 + 40, width: 24, height: 24 }, children: [{ id: 'I10:9;7:2', name: 'Vector', type: 'VECTOR', absoluteBoundingBox: { x: 143, y: 243, width: 18, height: 18 }, strokes: [{ type: 'SOLID', color: { r: 0.07, g: 0.09, b: 0.15, a: 1 } }], strokeWeight: 2 }] };
    return { ...r, nodes: Object.fromEntries(Object.entries(r.nodes).map(([k, v]) => { const doc = v!.document as { absoluteBoundingBox: { x: number; y: number }; children: object[] }; const { x, y } = doc.absoluteBoundingBox; const move = <T extends { absoluteBoundingBox: { x: number; y: number } }>(n: T): T => ({ ...n, absoluteBoundingBox: { ...n.absoluteBoundingBox, x: n.absoluteBoundingBox.x - 100 + x, y: n.absoluteBoundingBox.y - 200 + y } }); return [k, { ...v, document: { ...doc, children: [...doc.children, { ...move(icon), children: icon.children.map(move) }] } }]; })) };
  };
  const [truth, browser] = [await mockApp({ '/truth': page({ extra: `<div style="position:absolute;left:40px;top:40px;line-height:0">${LENS}</div>` }) }), new BrowserRunner()];
  const shoot = async (scale: number) => Buffer.from((await browser.capture({ url: `${truth.url}/truth`, width: 360, height: 352, deviceScaleFactor: scale })).png);
  [figma.state.render, figma.state.render2] = [await shoot(1), await shoot(2)];
  await Promise.all([browser.close(), truth.close()]);
  p = createPlatform(loadConfig({ FIGMA_TOKEN: 'secret', PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_DATA: join(dir.path, 'data'), PIXELFORGE_PROJECT_ROOTS: dir.path }, dir.path));
}, 60_000);
afterAll(async () => { await p?.close(); await app?.close(); await figma?.close(); dir?.remove(); });

test('components with other names are found by how they look on a running page, and only suggested', async () => {
  const project = join(dir.path, 'shop');
  const before = await run('project_match_components', { project, design });
  expect(before.items.map((x: { name: string; decision: string }) => [x.name, x.decision])).toEqual([['Button', 'none'], ['icon / find', 'none']]);
  const r = await run('project_find_lookalikes', { project, design, urls: [app.url] });
  expect(r.pages[0]).toMatchObject({ components: ['Cross', 'Cta', 'Field', 'Lens', 'Pill'], scale: 2 });
  expect(r.notOnThesePages).toEqual(['Pair', 'Unused']);
  const [button, icon] = r.items;
  // The loud one at the bottom, far below the window, not the quiet one.
  expect(button).toMatchObject({ name: 'Button', lookalikes: [{ component: 'Cta', file: 'src/parts.jsx', nodeId: '10:5', uses: 2, props: { tone: 'loud' }, standsFor: null, same: expect.arrayContaining(['height', 'background', 'corners', 'text size']) }] });
  expect(button.lookalikes[0].score).toBeGreaterThan(0.9);
  // Two icons of one size and colour differ only in what they show.
  expect(icon.lookalikes[0]).toMatchObject({ component: 'Lens', same: expect.arrayContaining(['drawing']) });
  expect(icon.lookalikes.find((x: { component: string }) => x.component === 'Cross')?.score ?? 0).toBeLessThan(icon.lookalikes[0].score - 0.15);
  // Nothing was decided.
  expect((await run('project_match_components', { project, design })).items.every((x: { decision: string }) => x.decision === 'none')).toBe(true);
}, 30_000);

test('a page that names no components says what is needed', async () => {
  const s = await serve((_, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end('<button>Buy</button>'); });
  try {
    const r = await run('project_find_lookalikes', { project: join(dir.path, 'shop'), design, urls: [s.url] });
    expect(r.items.every((x: { lookalikes: unknown[] }) => x.lookalikes.length === 0)).toBe(true);
    expect(r.notes).toEqual([expect.stringContaining('development server')]);
  } finally { await s.close(); }
  await expect(run('project_find_lookalikes', { project: join(dir.path, 'shop'), design, urls: ['https://example.com/'] })).rejects.toThrow(/blocked_url/);
});

test('Vue and Svelte say which component drew an element, and from which file', async () => {
  // Written as these frameworks leave it on elements; both were tried once in real projects.
  const s = await serve((_, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end(`<div id="a"><button id="b">Buy</button></div><section id="c"><p id="d">Hi</p></section><script>
    const $ = (x) => document.getElementById(x);
    const app = { type: { __name: 'App', __file: '/x/App.vue' }, subTree: { el: $('a') }, props: {} };
    $('a').__vueParentComponent = app;
    $('b').__vueParentComponent = { type: { __name: 'BuyButton', __file: '/x/src/BuyButton.vue' }, subTree: { el: $('b') }, props: { size: 'lg', on: () => 1 }, parent: app };
    $('c').__svelte_meta = { loc: { file: 'src/App.svelte' } }; $('d').__svelte_meta = { loc: { file: 'src/Note.svelte' } };
  </script>`); });
  const b = new BrowserRunner();
  try {
    const { elements } = await b.capture({ url: s.url, width: 300, height: 200, components: true });
    const of = (id: string) => elements.find((e) => e.selector === `#${id}`)!.components;
    expect(of('b')).toEqual([{ name: 'BuyButton', file: '/x/src/BuyButton.vue', props: { size: 'lg' } }]);
    expect(of('a')).toEqual([{ name: 'App', file: '/x/App.vue', props: {} }]);
    expect(of('d')).toEqual([{ name: 'Note', file: 'src/Note.svelte', props: {} }]);
    // Not collected unless asked for.
    expect((await b.capture({ url: s.url, width: 300, height: 200 })).elements.some((e) => e.components)).toBe(false);
  } finally { await b.close(); await s.close(); }
});

test('a border that the browser rounded down is the same one', () => {
  expect([[1.5, 1], [1.5, 1.5], [2.5, 2], [1, 1]].map(([a, b]) => sameBorder(a!, b!))).toEqual([true, true, true, true]);
  expect([[2, 1], [1.5, 2], [0.5, 0], [1.5, 0]].map(([a, b]) => sameBorder(a!, b!))).toEqual([false, false, false, false]);
});

test('likeness follows what people notice', () => {
  const button: Look = { width: 120, height: 40, fill: '#2563EB', border: null, radius: 8, shadow: false, text: { size: 14, weight: 600, color: '#FFFFFF', count: 1 }, icon: false, picture: false };
  const score = (change: Partial<Look>) => compareLooks(button, { ...button, ...change }, null).score;
  expect(score({})).toBe(1);
  expect(score({ width: 300 })).toBeGreaterThan(0.9);
  expect(score({ fill: '#3B82F6' })).toBeGreaterThan(score({ fill: '#DC2626' }));
  expect(score({ radius: 20 })).toBeLessThan(score({ radius: 6 }));
  // A card of the same colour is no button.
  expect(score({ height: 200, text: { size: 20, weight: 700, color: '#FFFFFF', count: 4 }, picture: true })).toBeLessThan(0.65);
  expect(compareLooks(button, { ...button, height: 32, radius: 16 }, null).differs).toEqual(['height 40 in the design, 32 here', 'corners 8 in the design, 16 here']);
  const [bar, same, other, flat] = [[0, 0, 255, 255], [40, 40, 200, 200], [0, 255, 0, 255], [9, 9, 9, 9]];
  expect(shapeLikeness(bar, same)).toBeCloseTo(1);
  // Light on dark is the same drawing.
  expect(shapeLikeness(bar, bar.map((v) => 255 - v))).toBeCloseTo(1);
  expect(shapeLikeness(bar, other)).toBeCloseTo(0);
  expect(shapeLikeness(bar, flat)).toBeNull();
});

test('a fill that lets through what lies behind it is not read as a solid one', () => {
  // Half a black over a photo is grey glass. Called black, it would be told apart from a white glass by the wrong thing.
  expect([paint('#00000080'), paint('rgba(255, 255, 255, 0.5)'), paint('rgb(37, 99, 235)'), paint('#2563EBFF'), paint('rgba(0, 0, 0, 0.99)')]).toEqual(['#00000080', '#FFFFFF80', '#2563EB', '#2563EB', '#000000']);
  // As good as nothing is nothing.
  expect([paint('transparent'), paint('rgba(0, 0, 0, 0.03)'), paint(null), paint('none')]).toEqual([null, null, null, null]);
});
