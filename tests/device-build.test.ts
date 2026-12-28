import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { bar, content, figma, homeLine, homeStrip, L, looseBar, mockup, namedBar, screen, systemKeyboard, T, type Layer } from '../fixtures/phone/design.ts';
import { createPlan, describeRun, DevServers, serveFolder, Workflows } from '../packages/agent-workflows/src/index.ts';
import { findComponents, findTokens, inspectProject, ProjectFiles } from '../packages/project-analyzer/src/index.ts';
import type { FrameReport } from '../packages/visual-testing/src/index.ts';
import { draw, drawingBrowser } from './support/draw.ts';
import { visualHarness } from './support/harness.ts';
import { generateFor, htmlProject, writeFiles } from './support/project.ts';

let h: Awaited<ReturnType<typeof visualHarness>>;
let browser: Browser;
let fonts: Awaited<ReturnType<typeof serveFolder>>;
const folder = () => { const root = mkdtempSync(join(h.dir, 'site-')); htmlProject(root); return root; };
const byId = new Map<string, object>();
let n = 0;
beforeAll(async () => {
  [h, browser] = await Promise.all([visualHarness({ many: true }), drawingBrowser()]);
  fonts = await serveFolder(folder());
  h.figma.state.nodes = (ids) => ({ name: 'Phones', lastModified: '2026-01-01', version: '1', nodes: Object.fromEntries(ids.map((id) => [id, { document: byId.get(id), components: {}, componentSets: {}, styles: {} }])) });
});
afterAll(async () => { await Promise.all([browser.close(), fonts.close()]); await h.close(); });

type Drawn = { id: string; name: string; children?: Drawn[] };
const all = (x: Drawn): Drawn[] => [x, ...(x.children ?? []).flatMap(all)];
/** Puts a design into Figma, with the picture that Figma has of it and of the screen in it. */
async function design(layer: Layer) {
  const id = `${700 + ++n}:1`;
  const own = figma(layer, id) as Drawn;
  byId.set(id, own);
  const screens = all(own).filter((x) => x === own || x.name === 'Order');
  for (const [k, v] of await draw(browser, screens, fonts.url)) h.figma.state.pictures.set(k, v);
  return { id, link: `https://www.figma.com/design/abcDEF1234567890/Phones?node-id=${id.replace(':', '-')}`, layer: (name: string) => all(own).find((x) => x.name === name)!.id };
}
/** Builds it, looks at it next to the design, and at the page as a browser without any bars shows it. */
async function build(layer: Layer, change = (css: string) => css) {
  const f = await design(layer);
  const d = await h.designs.open(f.link);
  const { id } = await h.designs.screen(d.id, f.id);
  const root = folder();
  const g = await generateFor({ root, designs: h.designs, designId: d.id, nodeId: id });
  writeFiles(root, Object.fromEntries(g.files.map((x) => [x.path, x.path.endsWith('.css') ? change(x.content) : x.content])));
  const site = await serveFolder(root);
  try {
    const url = site.url + g.preview!.path;
    const [{ report }, plain] = await Promise.all([
      h.tester.compareFrame({ designId: d.id, nodeId: id, capture: { url, rootSelector: g.rootSelector }, images: 'exact' }),
      h.browser.capture({ url, width: 375, height: 700 }),
    ]);
    const at = (name: string) => { const e = plain.elements.find((x) => x.figmaIds.includes(f.layer(name))); return e ? [e.rect.y, e.rect.height] : null; };
    return { f, d, g, report, at, code: g.files.map((x) => x.content).join('\n'), findings: report.findings.map((x) => `${x.nodeName} ${x.property}`), plain };
  } finally { await site.close(); }
}
const flow = { layoutMode: 'VERTICAL', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED', primaryAxisAlignItems: 'MIN', counterAxisAlignItems: 'MIN' };
const fixed = { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' };

describe.concurrent('a screen is built without what the phone draws', () => {
  const free = (kids: Layer[], more: Partial<Layer> = {}) => screen(kids, { constraints: { horizontal: 'LEFT', vertical: 'TOP' }, ...more });
  test('and is the same as the design where the phone has its bars', async () => {
    const x = await build(free([bar(), ...content(), homeLine()]));
    expect(x.code).not.toMatch(/9:41|Cellular|Battery|cellular|battery/);
    expect(x.g.assets).toEqual([]);
    expect([x.findings, x.report.verdict.status]).toEqual([[], 'pass']);
    expect(x.report.notes.join('\n')).toContain('The status bar and the home indicator in the design are drawn by the phone, not by the page, so those areas were not judged. The page was told to keep 44px at the top and 13px at the bottom clear.');
  });
  test('and leaves no gap where there are none', async () => {
    const { at, code } = await build(free([...looseBar(), ...content(), homeLine()]));
    // The lowest of the clock and the icons ends at 31px; the title stands at 60px.
    expect(at('Your order')).toEqual([29, 24]);
    expect(code).toContain('top: calc(env(safe-area-inset-top) + 29px)');
    const x = await build(free([L('Hero', [0, 0, 375, 300], { fill: '#FDE68A' }), bar(), L('Card', [16, 320, 343, 120], { fill: '#F3F4F6' })]));
    expect([x.at('Hero'), x.at('Card')]).toEqual([[0, 256], [276, 120]]);
    expect(x.report.verdict.status).toBe('pass');
  });
  test('also when the bar is inside a header, whose own parts stay', async () => {
    const x = await build(free([L('Header', [0, 0, 375, 100], { fill: '#F3F4F6', kids: [bar(), L('App bar', [0, 44, 375, 56], { kids: [T('Orders', [16, 16, 52, 24], 16)] })] }), ...content(100)]));
    expect([x.at('Header'), x.at('App bar'), x.at('Your order')]).toEqual([[0, 56], [0, 56], [72, 24]]);
    expect([x.findings, x.report.verdict.status]).toEqual([[], 'pass']);
  });
  test('also in a column, where each part follows the one before', async () => {
    const x = await build(screen([{ ...namedBar(), ...fixed }, L('Picture', [0, 44, 375, 200], { fill: '#2563EB', ...fixed }), { ...homeStrip(), at: [0, 244, 375, 34], ...fixed }], { ...flow }, [375, 278]));
    expect(x.code).toContain('height: env(safe-area-inset-top)');
    expect(x.code).toContain('height: env(safe-area-inset-bottom)');
    expect(x.at('Picture')).toEqual([0, 200]);
    expect([x.findings, x.report.verdict.status]).toEqual([[], 'pass']);
  });
  test('or its keyboard', async () => {
    const x = await build(free([bar(), ...content(), systemKeyboard()]));
    expect(x.code).not.toMatch(/>(return|space|q)</);
    expect(x.report.verdict.status).toBe('pass');
    expect(x.report.notes.join('\n')).toContain('The status bar and the keyboard');
  });
  test('and a real mistake beside those parts is still found', async () => {
    const x = await build(free([bar(), ...content(), homeLine()]), (css) => css.replace('#2563EB', '#DC2626').replace('+ 272px', '+ 290px'));
    expect(x.report.verdict.status).toBe('fail');
    expect(x.findings).toEqual(expect.arrayContaining(['Picture background-color', 'Note position']));
  });
  test('and has no round corners of the glass, which are not asked of it either', async () => {
    const x = await build(free([bar(), L('Hero', [0, 0, 375, 300], { fill: '#2563EB' }), ...content(320)], { cornerRadius: 40 }));
    expect(x.g.decisions.find((d) => d.choice === 'square corners')).toMatchObject({ reason: expect.stringContaining('40px'), confidence: 0.7 });
    expect([x.findings, x.report.verdict.status]).toEqual([[], 'pass']);
    expect(x.report.image.ignoredPercent).toBeLessThan(6);
  });
});

test('of a phone with a screen on it, a run builds and compares only the screen', async () => {
  const f = await design(mockup(screen([bar(), ...content(), homeStrip()], { cornerRadius: 40 }), { name: 'iPhone presentation' }));
  const root = folder();
  const w = new Workflows({ store: h.store, designs: h.designs, tester: h.tester, devServers: new DevServers(), open: (d) => (/^https/.test(d) ? h.designs.open(d) : Promise.resolve(h.designs.get(d))), authorize: (p) => p, mayRun: () => false, allowedHosts: [] });
  try {
    const run = w.start({ design: f.link, project: root });
    await w.wait(run.id, 50_000);
    const r = describeRun(h.store, run.id);
    expect([r.status, r.error]).toEqual(['completed', null]);
    const said = h.store.listEvents({ runId: run.id }).map((e) => e.message);
    expect(said).toContain('Only the screen "Order" is built, not the device around it: it has a status bar of its own, and "iPhone 15 bezel" is around it');
    expect(said.filter((m) => m.startsWith('left out: '))).toHaveLength(2);
    const files = h.store.getRun(run.id).state as { generated: { files: string[] }; nodeId: string; lastReport: string };
    expect(files.nodeId).toBe(f.layer('Order'));
    const code = files.generated.files.map((x) => readFileSync(join(root, x), 'utf8')).join('\n');
    expect(code).not.toMatch(/9:41|bezel|#111111|border-radius: 40px/);
    const report = JSON.parse(readFileSync(h.store.getArtifact(files.lastReport).path, 'utf8')) as FrameReport;
    expect([report.design.name, report.verdict.status, report.findings]).toEqual(['Order', 'pass', []]);
  } finally { await w.close(); }
});

test('a plan names what is left out and what it was recognised by, and counts none of it as work', async () => {
  const icon = (l: Layer): Layer => ({ ...l, type: 'VECTOR' });
  const f = await design(screen([{ ...bar(), kids: bar().kids!.map((k) => (k.text ? k : icon(k))) }, ...content()]));
  const d = await h.designs.open(f.link);
  const root = folder();
  const files = new ProjectFiles(root);
  const plan = await createPlan({ design: d, graph: await h.designs.graph(d.id), nodeId: f.id, files, profile: inspectProject(files), components: findComponents(files).components, tokens: findTokens(files), links: new Map() });
  expect(plan.leftOut).toEqual([{ what: 'status bar', name: 'Frame 12', nodeIds: [f.layer('Frame 12')], recognisedBy: 'a clock beside signs for the network and the battery', confidence: 0.9, room: '44px at the top, kept with env(safe-area-inset-top)' }]);
  expect(plan.assets).toEqual([]);
  expect(plan.layout.map((l) => l.name)).toEqual(['Order']);
  const two = await design(L('Flow', [0, 0, 900, 860], { kids: [mockup(screen([bar(), ...content()])), { ...mockup(screen([bar(), ...content()])), at: [450, 0, 423, 860] }] }));
  const o = await h.designs.open(two.link);
  const both = await createPlan({ design: o, graph: await h.designs.graph(o.id), nodeId: two.id, files, profile: inspectProject(files), components: [], tokens: [], links: new Map() });
  expect(both.uncertainties.join('\n')).toMatch(/"Flow" shows 2 screens on devices \("Order", \S+; "Order", \S+\) among other things/);
});
