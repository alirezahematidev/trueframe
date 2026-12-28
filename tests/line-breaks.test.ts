import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { figma as asFigma, L, T } from '../fixtures/phone/design.ts';
import { serveFolder } from '../packages/agent-workflows/src/index.ts';
import { CoreClient } from '../packages/core-client/src/index.ts';
import { lines } from '../packages/shared-types/src/lines.ts';
import { visualHarness } from './support/harness.ts';
import { generateFor, htmlProject, writeFiles } from './support/project.ts';

/** What Figma stores for Shift+Enter, and its relative. JSON may hold both as they are. */
const [LINE, PARAGRAPH] = ['\u2028', '\u2029'];
let h: Awaited<ReturnType<typeof visualHarness>>;
let browser: Browser;
beforeAll(async () => { [h, browser] = await Promise.all([visualHarness({ many: true }), chromium.launch()]); });
afterAll(async () => { await browser.close(); await h.close(); });

test('only a line feed ends a line, and characters may arrive in parts', async () => {
  const from = new PassThrough();
  const got: string[] = [];
  lines(from, (l) => got.push(l.toString('utf8')));
  const all = Buffer.from(`a${LINE}b${PARAGRAPH}c\u0085d\r\n\nعکس\nrest`);
  for (const byte of all) from.write(Buffer.from([byte]));
  await new Promise((r) => { from.end(r); });
  expect(got).toEqual([`a${LINE}b${PARAGRAPH}c\u0085d\r`, '', 'عکس']);
});

test('a text broken with Shift+Enter is read, and breaks at the same place on the page', async () => {
  const plain = `First${LINE}second${PARAGRAPH}third`;
  const mixed = `Bold${LINE}normal`;
  const own = asFigma(L('Note', [0, 0, 300, 160], { fill: '#FFFFFF', clipsContent: true, kids: [
    T(plain, [16, 16, 60, 60], 15, { name: 'Plain' }),
    T(mixed, [16, 90, 60, 40], 15, { name: 'Mixed', characterStyleOverrides: [1, 1, 1, 1], styleOverrideTable: { 1: { fontWeight: 700 } } }),
  ] }), '800:1');
  h.figma.state.nodes = (ids) => ({ name: 'Notes', lastModified: '2026-01-01', version: '1', nodes: Object.fromEntries(ids.map((id) => [id, { document: own, components: {}, componentSets: {}, styles: {} }])) });
  const d = await h.designs.open('https://www.figma.com/design/abcDEF1234567890/Notes?node-id=800-1');
  const graph = await h.designs.graph(d.id);
  // The words of the designer stay as they are.
  expect([...(await graph.nodes('800:1')).values()].flatMap((n) => n.typography?.characters ?? [])).toEqual([plain, mixed]);

  const root = mkdtempSync(join(h.dir, 'notes-'));
  htmlProject(root);
  const g = await generateFor({ root, designs: h.designs, designId: d.id, nodeId: '800:1' });
  expect(g.files.map((f) => f.content).join('')).not.toMatch(/[\u2028\u2029]/);
  writeFiles(root, Object.fromEntries(g.files.map((f) => [f.path, f.content])));
  const site = await serveFolder(root);
  const page = await browser.newPage();
  try {
    await page.goto(site.url + g.preview!.path);
    const shown = await page.locator('[data-pixelforge-node]').evaluateAll((all) => all.filter((e) => !e.querySelector('[data-pixelforge-node]')).map((e) => (e as HTMLElement).innerText));
    expect(shown).toEqual(['First\nsecond\nthird', 'Bold\nnormal']);
  } finally { await page.close(); await site.close(); }
});

test('an answer that cannot be read fails what waits for it, and nothing else', async () => {
  const fake = join(h.dir, 'fake-core');
  writeFileSync(fake, `#!${process.execPath}\nprocess.stdin.once('data', () => process.stdout.write('{"id":1,"result":"cut o\\n')); setInterval(() => {}, 1000);`, { mode: 0o755 });
  const core = new CoreClient(fake);
  await expect(core.call('anything')).rejects.toMatchObject({ code: 'core_crashed', message: expect.stringContaining('it gave an answer that cannot be read') });
  expect(core.generation).toBe(1);
  // The next one starts it again.
  await expect(core.call('anything')).rejects.toMatchObject({ code: 'core_crashed' });
  core.close();
});
