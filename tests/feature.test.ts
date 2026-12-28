import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ListOptions } from '../fixtures/feature/page.ts';
import { createPlatform, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { pageAt, readHistory } from '../packages/project-analyzer/src/index.ts';
import { LINK, market } from './support/market.ts';

let m: Awaited<ReturnType<typeof market>>;
let p: Platform;
let shop: string;
const git = (...args: string[]) => m.git(...args);
const call = async (name: string, args: object) => {
  const r = await p.tools.get(name)!.run(args);
  const first = r.content[0]!;
  return { body: JSON.parse(first.type === 'text' ? first.text : '{}'), pictures: r.content.filter((c) => c.type === 'image').length, failed: !!r.isError };
};
const ok = async (name: string, args: object) => { const r = await call(name, args); if (r.failed) throw new Error(JSON.stringify(r.body)); return r.body; };

beforeAll(async () => {
  m = await market();
  shop = m.shop;
  p = createPlatform(loadConfig(m.env, shop));
}, 60_000);
afterAll(async () => { await p?.close(); await m?.close(); });

test('a link to a sheet says what it is about, in which states, and what the designer wrote', async () => {
  const { body: r, pictures } = await call('design_read_link', { design: LINK });
  expect(pictures).toBe(1);
  expect(r).toMatchObject({ kind: 'sheet', name: 'Listing tile / handover', subjects: [{ name: 'Listing tile', times: 3, sizes: ['180×268'], properties: { Badge: ['true', 'false'], 'Old price': ['true', 'false'] }, parts: ['icon/heart'] }] });
  expect(r.panels).toHaveLength(1);
  expect(r.panels[0]).toMatchObject({ title: '1 · States of the tile', shows: [
    { nodeId: '41:1', label: 'Default', properties: { Badge: 'true', 'Old price': 'true' } }, { nodeId: '41:2', label: 'Without a badge' }, { nodeId: '41:3', label: 'Full price', properties: { Badge: 'false', 'Old price': 'false' } },
  ] });
  // The notes are no part of the design, and belong to what they stand beside.
  expect(r.notes).toEqual([{ nodeId: '40:7', text: expect.stringContaining('at most three tags'), about: '1 · States of the tile' }]);
  expect(r.texts).not.toContain('For devs');
});

test('one screen, one row of it and one component are not taken apart', async () => {
  expect(await ok('design_read_link', { design: LINK, nodeId: '44:1', picture: false })).toMatchObject({ designId: 'abcDEF1234567890@42/44:1', kind: 'part', panels: [], subjects: [{ name: 'Categories' }], texts: ['Chairs', 'Tables', 'Lamps'] });
  expect(await ok('design_read_link', { design: LINK.replace('40-1', '42-1'), picture: false })).toMatchObject({ kind: 'screen', panels: [], subjects: [{ name: 'Search', times: 1 }], picture: null });
  // It is not in what the link leads to, but in the same file. One that is nowhere is said to be nowhere.
  expect((await call('design_read_link', { design: LINK, nodeId: '99:9' })).body.error.code).toBe('node_not_found');
  expect(await ok('design_read_link', { design: LINK, nodeId: '41:2' })).toMatchObject({ kind: 'component', subjects: [{ name: 'Listing tile', times: 1 }], panels: [] });
});

test('one board of a sheet still shows states, and without a picture what is written is read', async () => {
  const { body, pictures } = await call('design_read_link', { design: LINK, nodeId: '40:2' });
  expect(pictures).toBe(0);
  expect(body).toMatchObject({ kind: 'sheet', picture: { missing: expect.any(String) }, panels: [{ title: '1 · States of the tile', shows: [{ label: 'Default' }, { label: 'Without a badge' }, { label: 'Full price' }] }] });
});

test('the code a design belongs to comes first, each file with its evidence', async () => {
  // The app is the one that PixelForge runs in, so nobody has to name it.
  const r = await ok('project_locate_design', { design: LINK });
  const [first, ...rest] = r.places;
  expect(first).toMatchObject({ file: 'src/features/search/tile/ListingTile.tsx', components: [{ name: 'ListingTile', line: 1, exported: true }], score: 1, usedBy: ['src/features/search/SearchResults.tsx'], pages: ['/search'], pageCount: 1 });
  expect(first.evidence.join('\n')).toMatch(/Its name and folder say: .*tile/);
  expect(first.evidence.join('\n')).toContain('feat: heart on the listing tile (SHOP-12)');
  // The same words, but nothing uses it.
  const old = rest.find((x: { file: string }) => x.file.includes('ListingTileOld'));
  expect(old.evidence).toContain('No other file uses it');
  expect(old.score).toBeLessThan(0.6);
  expect(r.places.some((x: { file: string }) => x.file.includes('.test.'))).toBe(false);
  expect(r.next[0]).toContain('ListingTile.tsx');
  expect(r.linkedByUser).toEqual([]);
});

test('a page, work in progress and what a person linked are evidence too', async () => {
  const file = join(shop, 'src/features/search/tile/ListingTile.tsx');
  const before = readFileSync(file, 'utf8');
  writeFileSync(file, `${before}// two\n`);
  try {
    const r = await ok('project_locate_design', { design: LINK, page: '/search?q=chair', words: ['tile'] });
    expect(r.page).toEqual({ file: 'src/pages/search.tsx', route: '/search' });
    expect(r.places[0].evidence).toEqual(expect.arrayContaining(['The page /search uses it, 2 steps away', 'It has changes that are not committed: somebody is working on it']));
    const other = await ok('project_locate_design', { design: LINK, page: '/checkout/pay' });
    expect(other.page.route).toBe('/checkout/[step]');
    expect(other.places.find((x: { file: string }) => x.file.endsWith('/ListingTile.tsx')).evidence).toContain('The page /checkout/[step] does not use it');
    expect((await ok('project_locate_design', { design: LINK, page: '/nowhere' })).notes[0]).toContain('No page of the app has the address /nowhere');
  } finally { writeFileSync(file, before); }
  const { items } = await ok('project_match_components', { design: LINK });
  const figmaKey = items.find((x: { name: string }) => x.name === 'Listing tile').figmaKey;
  await ok('project_set_component_mapping', { figmaKey, component: 'ListingTile', file: 'src/features/search/tile/ListingTile.tsx' });
  expect((await ok('project_locate_design', { design: LINK })).linkedByUser).toEqual([{ figma: 'Listing tile', component: 'ListingTile', file: 'src/features/search/tile/ListingTile.tsx' }]);
  await ok('project_remove_component_mapping', { figmaKey });
});

test('a running page says which components draw it, and one that cannot be opened is no failure', async () => {
  m.pages['/search'] = {};
  const r = await ok('project_locate_design', { design: LINK, page: `${m.site.url}/search` });
  expect(r.running).toMatchObject({ openedAs: 'phone', components: 1 });
  expect(r.places[0].evidence.find((e: string) => e.startsWith('The running page draws'))).toMatch(/ListingTile, 178×\d+ px/);
  expect((await ok('project_locate_design', { design: LINK, page: 'http://127.0.0.1:9/search' })).notes.join()).toContain('The page was not looked at');
}, 30_000);

test('the most exact page wins', () => {
  const at = (...routes: string[]) => routes.map((route) => ({ file: route, route }));
  const all = at('/', '/product/[id]', '/product/new', '/[...rest]', '/shop/[[...path]]');
  expect(['/', 'http://x/product/7?a=1', '/product/new', '/a/b/c', '/shop', '/shop/a/b'].map((a) => pageAt(all, a)?.route)).toEqual(['/', '/product/[id]', '/product/new', '/[...rest]', '/shop/[[...path]]', '/shop/[[...path]]']);
  expect(pageAt(at('/a'), '/b')).toBeNull();
});

test('reading the history runs nothing that the repository asks for', async () => {
  const trap = join(m.dir, 'trap');
  const script = join(m.dir, 'trap.sh');
  writeFileSync(script, `#!/bin/sh\ntouch '${trap}'\n`, { mode: 0o755 });
  for (const k of ['core.fsmonitor', 'diff.external', 'core.pager', 'gpg.program']) git('config', k, script);
  git('config', 'log.showSignature', 'true');
  writeFileSync(join(shop, 'src/new thing.tsx'), 'export const A = 1;\n');
  try {
    const h = (await readHistory(shop))!;
    expect(h.history.map((c) => c.subject)).toEqual(['feat: heart on the listing tile (SHOP-12)', 'Start']);
    expect(h.history[0]!.files).toEqual(['src/features/search/tile/ListingTile.tsx']);
    expect(h.changing).toEqual(['src/new thing.tsx']);
    // Of an app in a larger repository, the paths are those of the app.
    expect((await readHistory(join(shop, 'src/features/search')))!.history[0]!.files).toEqual(['tile/ListingTile.tsx']);
    expect(existsSync(trap)).toBe(false);
  } finally { execFileSync('rm', [join(shop, 'src/new thing.tsx')]); for (const k of ['core.fsmonitor', 'diff.external', 'core.pager', 'gpg.program', 'log.showSignature']) git('config', '--unset', k); }
  expect(await readHistory(m.dir)).toBeNull();
});

const check = (path: string, o: ListOptions, args: object = {}) => { m.pages[path] = o; return call('visual_check_component', { design: LINK, nodeId: '41:1', url: m.site.url + path, component: 'ListingTile', ...args }); };
test('a tile with other words, prices and pictures is right, and the one in the same state is found', async () => {
  const { body: r, pictures } = await check('/right', {});
  expect(r.differences).toEqual([]);
  expect(r).toMatchObject({ result: 'matches', unsure: [], onlyInDesign: [], onlyOnPage: [], element: { component: 'ListingTile', nth: 2, of: 3, props: { sale: true } }, window: { openedAs: 'phone', width: 390, assumed: expect.any(String) }, size: { design: [180, 268], page: [178, 266] } });
  expect(r.checks.passed).toBe(r.checks.of);
  expect(r.checks.of).toBeGreaterThan(30);
  expect(pictures).toBe(2);
  expect(r.pairs.find((x: { nodeId: string }) => x.nodeId === '41:16')).toMatchObject({ by: 'place', page: expect.stringContaining('Wooden chair') });
  expect(r.notCompared.length).toBeGreaterThan(2);
}, 30_000);

test('mistakes are named one by one, with their element', async () => {
  const { body: r } = await check('/wrong', { css: 'b { font-weight: 400; } .badge { background: #2563EB; border-radius: 0; } .tile { padding-bottom: 4px; } p { color: #000; } .row { margin-top: 20px; } s { text-decoration: none; } .heart { width: 24px; height: 24px; }' });
  expect(r.result).toBe('differs');
  const found = [...r.differences, ...r.unsure].map((d: { nodeId: string; property: string; design: unknown; page: unknown }) => `${d.nodeId} ${d.property}: ${d.design} → ${d.page}`);
  expect(found.sort()).toEqual([
    '41:12 background: #B91C1C → #2563EB', '41:12 border-radius: 4 → 0', '41:14 height: 20 → 24', '41:14 width: 20 → 24', '41:16 color: #374151 → #000000', '41:17 font-weight: 700 → 400',
    '41:17 space at the bottom: 19 → 7.5', '41:17 space between, downwards: 14 → 26', '41:18 text-decoration: line-through → none',
  ]);
  expect(r.differences.find((d: { property: string }) => d.property === 'font-weight').selector).toMatch(/^:scope > .*b$/);
}, 30_000);

test('what only one side has is said, and a state can be chosen', async () => {
  const { body: r } = await check('/states', {}, { nth: 3 });
  expect(r.element.nth).toBe(3);
  expect(r.onlyInDesign.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(['41:12', '41:13', '41:18']));
  expect(r.result).toBe('look');
  // The state without a badge or an old price fits it.
  expect((await call('visual_check_component', { design: LINK, nodeId: '41:3', url: `${m.site.url}/states`, component: 'ListingTile' })).body).toMatchObject({ result: 'matches', element: { nth: 3 } });
}, 30_000);

test('a selector works too, a pair can be corrected, and words can be asked for', async () => {
  const { body: r } = await check('/named', {}, { component: undefined, selector: '.tile', nth: 2, parts: { '41:17': 's', '41:18': 'b', '1:1': 'p', '41:16': '.nothing' }, texts: 'exact', pictures: false });
  expect(r.pairs.filter((x: { by: string }) => x.by === 'given').map((x: { nodeId: string }) => x.nodeId).sort()).toEqual(['41:17', '41:18']);
  expect(r.notes).toEqual(expect.arrayContaining([expect.stringContaining('1:1 is not a layer'), expect.stringContaining('.nothing finds nothing')]));
  expect(r.differences.find((d: { nodeId: string; property: string }) => d.nodeId === '41:17' && d.property === 'text')).toMatchObject({ design: '$ 00.00', page: '$ 210.00' });
}, 30_000);

test('a page is brought into its state first, and opened as what the design is for', async () => {
  const [closed, open, nothing, large] = await Promise.all([check('/dialog', { hidden: true }), check('/dialog', { hidden: true }, { click: ['#open'] }), check('/dialog', { hidden: true }, { click: ['#nope'] }), check('/right', {}, { device: 'desktop' })]);
  expect(closed.body.error.code).toBe('component_not_on_page');
  expect(open.body.result).toBe('matches');
  expect(nothing.body.error.code).toBe('not_clickable');
  // The app sends large screens something else.
  expect(large.body.error.code).toBe('component_not_on_page');
}, 60_000);

test('whoever asks for the wrong thing is told what there is', async () => {
  const [sheet, name, many, neither, selector] = (await Promise.all([{ nodeId: '40:1' }, { component: 'Listing' }, { nth: 9 }, { component: undefined }, { component: undefined, selector: 'li[' }].map((a) => check('/right', {}, a)))).map((r) => r.body.error);
  expect(sheet).toMatchObject({ code: 'not_one_state', hint: expect.stringContaining('41:2 (Without a badge)') });
  expect(name).toMatchObject({ code: 'component_not_on_page', hint: expect.stringContaining('Close to that name: ListingTile') });
  expect(many.message).toContain('only 3 of ListingTile');
  expect(neither.code).toBe('invalid_arguments');
  expect(selector.code).toBe('bad_selector');
}, 60_000);
