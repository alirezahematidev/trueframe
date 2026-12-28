import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { applyChanges, correct, Corrector, DraftSources, editRule, findStyles, findTag, rulesIn, serveFolder, type CorrectInput } from '../packages/agent-workflows/src/index.ts';
import { buildTree } from '../packages/code-generator/src/index.ts';
import { findTokens, inspectProject, ProjectFiles, tailwindTheme } from '../packages/project-analyzer/src/index.ts';
import { visualHarness } from './support/harness.ts';
import { generateFor, htmlProject, writeFiles } from './support/project.ts';
import { tempDir } from './support/servers.ts';

let h: Awaited<ReturnType<typeof visualHarness>>;
let designId: string;
let corrector: Corrector;
let dir: ReturnType<typeof tempDir>;
let site: Awaited<ReturnType<typeof serveFolder>>;
const dirs: ReturnType<typeof tempDir>[] = [];
const at = (f: string) => join(dir.path, f);
const read = (f: string) => readFileSync(at(f), 'utf8');

beforeAll(async () => {
  h = await visualHarness();
  designId = (await h.designs.open('https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1')).id;
  corrector = new Corrector((await buildTree({ graph: await h.designs.graph(designId), rootId: '10:1', assets: new Map(), reuse: new Map(), tokens: new Map() })).root);
});
afterAll(async () => { await h.close(); dirs.forEach((d) => d.remove()); });
beforeEach(async () => {
  dir = tempDir(); dirs.push(dir);
  htmlProject(dir.path);
  applyChanges(h.store, dir.path, (await generateFor({ root: dir.path, designs: h.designs, designId, nodeId: '10:1' })).files);
  site = await serveFolder(dir.path);
  return () => site.close();
});
async function run(o: Partial<CorrectInput> = {}) {
  const session = h.store.createSession({}).id;
  const compare: CorrectInput['compare'] = async (against) => {
    const r = await h.tester.compareFrame({ designId, nodeId: '10:1', capture: { url: `${site.url}/product-card.html` }, sessionId: session, against });
    return { report: r.report, reportId: r.reportArtifact.id, summary: r.summary };
  };
  return correct({ store: h.store, projectRoot: dir.path, sessionId: session, corrector, start: await compare(undefined as never), compare, maxIterations: 12, ...o });
}
const seed = (edits: [string, string][]) => {
  let css = read('product-card.css');
  for (const [a, b] of edits) { expect(css.split(a).length, a).toBe(2); css = css.replace(a, b); }
  writeFileSync(at('product-card.css'), css);
};

test('seven seeded mistakes are fixed in the rules that hold them, and nothing else changes', async () => {
  const before = read('product-card.css');
  seed([['padding: 24px', 'padding: 20px'], ['gap: 16px', 'gap: 10px'], ['background-color: #D1D5DB', 'background-color: #94a3b8'], ['font-size: 20px', 'font-size: 24px'], ['color: #6B7280', 'color: #111'], ['left: 260px', 'left: 250px'], ['background-color: #2563EB', 'background-color: #1d4ed8']]);
  const r = await run();
  expect(r).toMatchObject({ stopped: 'passed', unfixed: [], questions: [] });
  expect(r.final.report.verdict.status).toBe('pass');
  expect(read('product-card.css')).toBe(before);
  expect(r.steps.length).toBeLessThanOrEqual(3);
}, 60_000);

test('a fix that breaks something else is rolled back and explained', async () => {
  // Title and description share one class, but only the title wants this size.
  writeFileSync(at('product-card.html'), read('product-card.html').replace(/class="product-card__(title|description)"/g, 'class="shared"'));
  writeFileSync(at('product-card.css'), `${read('product-card.css')}\n.shared { margin: 0; font-family: Inter; font-size: 14px; font-weight: 400; line-height: 20px; color: #6B7280; }\n`);
  const before = read('product-card.css');
  const r = await run({ maxIterations: 6 });
  expect(r.final.report.verdict.status).toBe('fail');
  expect(r.steps.some((s) => s.outcome === 'rolled-back' && /caused 10:4/.test(s.why))).toBe(true);
  expect(r.unfixed.map((u) => u.key)).toContain('10:3|color|color');
  const kept = r.steps.filter((s) => s.outcome === 'kept').length;
  if (!kept) expect(read('product-card.css')).toBe(before);
}, 60_000);

test('sample text is never replaced without being asked', async () => {
  writeFileSync(at('product-card.html'), read('product-card.html').replace('Running shoe', 'Walking boot'));
  const r = await run();
  expect(r).toMatchObject({ stopped: 'nothing-left', questions: [{ key: '10:3|text-content|text', edits: [expect.stringContaining('"Walking boot" → "Running shoe"')] }] });
  expect(read('product-card.html')).toContain('Walking boot');
  expect((await run({ approved: new Set(['10:3|text-content|text']) })).stopped).toBe('passed');
  expect(read('product-card.html')).toContain('Running shoe');
}, 60_000);

test('the budget and cancellation are respected', async () => {
  seed([['color: #6B7280', 'color: #111']]);
  expect(await run({ maxIterations: 0 })).toMatchObject({ stopped: 'budget', steps: [], unfixed: [{ key: '10:4|color|color' }] });
  expect(await run({ cancelled: () => true })).toMatchObject({ stopped: 'cancelled', steps: [] });
});

test('a suggestion is measured like any other edit', async () => {
  // Decided by a rule the corrector cannot tie to the element.
  writeFileSync(at('product-card.css'), `${read('product-card.css')}\ndiv > p:nth-of-type(1) { color: #111 !important; }\n`);
  const edit = (newText: string) => ({ key: '10:4|color|color', note: 'x', changes: [{ path: 'product-card.css', edits: [{ oldText: 'color: #111 !important;', newText }] }] });
  const bad = await run({ suggest: async () => [edit('color: red !important;')] });
  expect(bad.steps.at(-1)).toMatchObject({ by: 'model', outcome: 'rolled-back' });
  expect(read('product-card.css')).toContain('#111 !important');
  const good = await run({ suggest: async () => [edit('')] });
  expect(good).toMatchObject({ stopped: 'passed' });
}, 60_000);

test('Tailwind classes are replaced one property at a time', () => {
  writeFiles(dir.path, { 'src/A.jsx': 'export const A = () => <b title={"a > b"} className="flex p-6 text-[#111] text-lg hover:text-red-500" data-pixelforge-node="10:9 10:3" />;' });
  // The generated page shows the same node; the preferred file wins.
  const d = new DraftSources(dir.path, ['src/A.jsx']);
  const t = findStyles(d, findTag(d, '10:3')!, ['color']);
  if ('reason' in t) throw new Error(t.reason);
  t.set({ color: '#fff', gap: '4px', padding: null });
  t.set({ color: '#000' });
  expect(d.read('src/A.jsx')).toContain('className="flex text-[#000] text-lg hover:text-red-500 gap-[4px]" data-pixelforge-node');
  expect([t.says('color', '#000'), t.says('color', '#111')]).toEqual([true, false]);
  expect(findStyles(d, { ...findTag(d, '10:3')!, name: 'i' }, ['left'])).toHaveProperty('where');
});

test("a correction speaks the project's own language, and leaves alone what is right", () => {
  const css = '@import "tailwindcss";\n@theme { --color-ink: #111827; --color-brand: #2563EB; --spacing: 4px; --text-title: 20px; --text-title--line-height: 28px; --text-title--font-weight: 700; }';
  writeFiles(dir.path, { 'package.json': '{"dependencies":{"react":"19","tailwindcss":"4"}}', 'src/app.css': css, 'src/A.jsx': 'export const A = () => <h2 className="px-4 py-2 text-title text-brand" data-pixelforge-node="10:3">x</h2>;' });
  const files = new ProjectFiles(dir.path);
  const d = new DraftSources(dir.path, ['src/A.jsx']);
  const t = findStyles(d, findTag(d, '10:3')!, ['color'], tailwindTheme(files, inspectProject(files), findTokens(files)));
  if ('reason' in t) throw new Error(t.reason);
  const classes = () => /className="([^"]*)"/.exec(d.read('src/A.jsx'))![1]!.split(' ').sort();
  // A name of the project says the same as the value behind it.
  expect([t.says('color', '#2563EB'), t.says('color', '#111827'), t.says('font-size', '20px'), t.says('font-size', '18px')]).toEqual([true, false, true, false]);
  t.set({ color: '#111827' });
  expect(classes()).toEqual(['px-4', 'py-2', 'text-ink', 'text-title']);
  t.set({ padding: '8px 16px 8px 12px' });
  expect(classes()).toEqual(['pl-3', 'pr-4', 'py-2', 'text-ink', 'text-title']);
  // One part of a text style is wrong: the others are kept as they are.
  t.set({ 'line-height': '24px' });
  expect(classes()).toEqual(expect.arrayContaining(['leading-6', 'text-[20px]', 'text-ink']));
  expect(classes().join(' ')).toMatch(/font-(bold|\[(number:)?700\])/);
  expect(classes()).not.toContain('text-title');
});

test('CSS is edited in place, keeping comments and formatting', () => {
  const css = '/* a } */\n.a { color: red; /* keep; */ background: url("x;}.png") }\n@media (min-width: 1px) { .a { color: blue } }\n.b {\n    padding: 1px 2px;\n    padding-left: 3px;\n}\n';
  const [a, nested, b] = rulesIn(css);
  expect([a?.selector, nested?.nested, b?.selector]).toEqual(['.a', true, '.b']);
  expect(editRule(css, a!, { color: '#000', gap: '4px' })).toContain('.a { color: #000; /* keep; */ background: url("x;}.png"); gap: 4px; }');
  expect(editRule(css, b!, { padding: '9px' })).toContain('.b {\n    padding: 9px;\n}\n');
  expect(editRule(css, b!, { padding: null })).toContain('.b {\n}\n');
});
