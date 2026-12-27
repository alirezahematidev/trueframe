import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { CoreClient } from '../packages/core-client/src/index.ts';
import { build, column, row, sizing, solid, type, type Spec } from './figma.ts';

/** A page of `n` cards with 10 layers each, the size of a large product file. */
const document = (n: number) => build({ id: '1:1', name: 'Large', type: 'FRAME', at: [0, 0, 1440, n * 100], ...column(0, [0, 0, 0, 0]), children: Array.from({ length: n }, (_, i): Spec => ({
  id: `2:${i}`, name: `Card ${i}`, type: 'FRAME', at: [0, i * 100, 1440, 100], ...row(8, [8, 8, 8, 8]), ...sizing('FILL', 'FIXED'), fills: solid('#FFFFFF'),
  children: Array.from({ length: 9 }, (_, k): Spec => ({ id: `${3 + k}:${i}`, name: `Text ${k}`, type: 'TEXT', at: [8 + k * 150, 8, 140, 20], characters: `Item ${i}.${k}`, style: type(14, 400, 20), fills: solid(k % 2 ? '#0F172A' : '#64748B') })),
})) });

const dir = mkdtempSync(join(tmpdir(), 'pixelforge-perf-'));
const core = new CoreClient();
const browser = await chromium.launch();
const rows: Record<string, { ms: number }> = {};
/** The middle one of several runs. */
const time = async (name: string, f: () => Promise<unknown>, runs = 5) => {
  const all: number[] = [];
  for (let i = 0; i < runs; i++) { const t = performance.now(); await f(); all.push(performance.now() - t); }
  rows[name] = { ms: Math.round(all.sort((a, b) => a - b)[Math.floor(runs / 2)]! * 10) / 10 };
};
try {
  const responsePath = join(dir, 'large.json');
  const json = JSON.stringify({ name: 'Large', version: '1', nodes: { '1:1': { document: document(5000), components: {}, componentSets: {}, styles: {}, schemaVersion: 0 } } });
  writeFileSync(responsePath, json);
  const { nodeCount } = await core.buildGraph({ graphId: 'large', responsePath });
  await time(`read a design of ${nodeCount} nodes (${(json.length / 1e6).toFixed(0)} MB)`, () => core.buildGraph({ graphId: 'large', responsePath }), 3);
  const g = core.graph('large');
  await time('first 200 rows of its tree', () => g.tree('1:1', { depth: 50, limit: 200 }));
  await time('details of one node', () => g.node('5:4000'));
  await time('CSS of one node', () => g.css('5:4000'));
  await time('find one text among all', () => g.query({ text: 'Item 4999.3' }));
  await time('boxes of every visible node', () => g.regions('1:1'));
  const shots = await Promise.all(['#2563EB', '#2563F0'].map(async (color, i) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await page.setContent(`<body style="margin:0;height:900px;background:repeating-linear-gradient(45deg,${color} 0 20px,white 0 40px)">`);
    const path = join(dir, `${i}.png`);
    writeFileSync(path, await page.screenshot());
    return path;
  }));
  await time('compare two 2880 x 1800 screenshots, with pictures', () => core.compareImages({ reference: shots[0]!, actual: shots[1]!, outDir: dir }), 3);
} finally { core.close(); await browser.close(); rmSync(dir, { recursive: true, force: true }); }
console.table(rows);
