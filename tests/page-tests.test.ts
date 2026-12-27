import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { writeFiles } from './support/project.ts';
import { tempDir } from './support/servers.ts';

const main = process.env['PIXELFORGE_BIN'] ?? fileURLToPath(new URL('../apps/cli/src/main.ts', import.meta.url));
let dir: ReturnType<typeof tempDir>;
const env = (more = {}) => ({ PATH: process.env['PATH'], HOME: process.env['HOME'], PIXELFORGE_DATA: join(dir.path, 'data'), ...more });
const cli = (args: string[], more = {}) => new Promise<{ code: number; out: string; err: string }>((done) => {
  const child = execFile(process.execPath, [main, 'test', dir.path, ...args], { env: env(more) }, (_, out, err) => done({ code: child.exitCode ?? -1, out, err }));
});
const page = (color: string) => `<!doctype html><title>x</title><body style="margin:0"><div style="width:120px;height:60px;background:${color}"></div>`;
const config = (o: object) => writeFiles(dir.path, { 'pixelforge/tests.json': JSON.stringify(o) });
const baselines = () => (existsSync(join(dir.path, 'pixelforge/baselines')) ? readdirSync(join(dir.path, 'pixelforge/baselines'), { recursive: true }).filter((f) => String(f).endsWith('.png')).map(String).sort() : []);
beforeEach(() => { dir = tempDir(); });
afterEach(() => dir.remove());

test('new, approved, unchanged, changed: and only approving touches a baseline', async () => {
  writeFiles(dir.path, { 'index.html': page('#2563eb'), 'about.html': page('#16a34a') });
  config({ sizes: ['320x200', '640x200'], pages: [{ name: 'home', path: '/' }, { name: 'about', path: '/about.html', sizes: ['320x200'] }] });
  const first = await cli([]);
  expect(first).toMatchObject({ code: 1, out: expect.stringContaining('0 of 3 are the same') });
  expect(first.out).toMatch(/new +home 320x200: no baseline chromium-/);
  expect(baselines()).toEqual([]);

  expect(await cli(['--approve'], { CI: 'true' })).toMatchObject({ code: 2, err: expect.stringContaining('not approved in CI') });
  // The page changes after the run. What was looked at is approved, not what is there now.
  writeFiles(dir.path, { 'about.html': page('#dc2626') });
  expect((await cli(['--approve'])).out.match(/^added/gm)).toHaveLength(3);
  expect(baselines()).toHaveLength(3);
  const before = baselines().map((f) => readFileSync(join(dir.path, 'pixelforge/baselines', f)));

  const second = await cli(['--json'], { CI: 'true' });
  expect(second.code).toBe(1);
  const { passed, results, report } = JSON.parse(second.out);
  expect(passed).toBe(false);
  expect(results).toMatchObject([{ name: 'home', status: 'pass' }, { name: 'home', status: 'pass' }, { name: 'about', status: 'fail', visibleDifferencePercent: 11.25 }]);
  expect(baselines().map((f) => readFileSync(join(dir.path, 'pixelforge/baselines', f)))).toEqual(before);

  const browser = await chromium.launch();
  const p = await browser.newPage();
  await p.goto(pathToFileURL(report).href);
  expect(await p.locator('details[open] summary').allInnerTexts()).toEqual([expect.stringContaining('about 320x200 · Changed: 11.25%')]);
  expect(await p.locator('details[open] img').evaluateAll((all) => (all as HTMLImageElement[]).map((i) => i.naturalWidth))).toEqual([320, 320, 320]);
  await browser.close();

  expect((await cli(['--only', 'home'])).code).toBe(0);
  expect((await cli(['--approve', '--only', 'about'])).out).toMatch(/^replaced +pixelforge\/baselines\/about\//);
  expect(await cli([])).toMatchObject({ code: 0, out: expect.stringContaining('3 of 3 are the same') });
  expect((await cli(['--approve'])).out).toContain('Nothing to approve');
  // Results are for looking at, not for committing.
  expect(readFileSync(join(dir.path, 'pixelforge/results/.gitignore'), 'utf8')).toBe('*\n');
}, 60_000);

test('a missing page does not stop the others, and mistakes in the file are explained', async () => {
  expect(await cli([])).toMatchObject({ code: 2, err: expect.stringMatching(/tests\.json does not exist\nCreate it, for example/) });
  writeFiles(dir.path, { 'index.html': page('#000') });
  config({ pages: [{ name: '../up', path: '/' }] });
  expect(await cli([])).toMatchObject({ code: 2, err: expect.stringContaining('may only have letters') });
  config({ sizes: ['100x100'], pages: [{ name: 'gone', path: '/gone' }, { name: 'home', path: '/' }] });
  const r = await cli([]);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/error +gone 100x100: .*HTTP 404/);
  expect(r.out).toMatch(/new +home/);
  expect(await cli(['--only', 'nope'])).toMatchObject({ code: 2, err: expect.stringContaining('Known: gone, home') });
}, 30_000);

test('a project cannot send the test elsewhere, on the web or on disk', async () => {
  config({ url: 'https://example.com', pages: [{ name: 'home', path: '/' }] });
  expect((await cli([])).out).toContain('is not on this machine');
  mkdirSync(join(dir.path, 'elsewhere'));
  symlinkSync(join(dir.path, 'elsewhere'), join(dir.path, 'pixelforge/baselines'));
  expect(await cli([])).toMatchObject({ code: 2, err: expect.stringContaining('leads somewhere else') });
});

test('it starts the site by its own script, and stops it, also when interrupted', async () => {
  const site = (delay: number) => `import h from 'node:http'; import { writeFileSync } from 'node:fs'; writeFileSync('pid', String(process.pid));
setTimeout(() => h.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(${JSON.stringify(page('#000'))}); }).listen(0, '127.0.0.1', function () { console.log('http://127.0.0.1:' + this.address().port + '/'); }), ${delay});`;
  writeFiles(dir.path, { 'package.json': '{"scripts":{"serve":"node site.mjs","slow":"node slow.mjs"}}', 'site.mjs': site(0), 'slow.mjs': site(60_000) });
  config({ start: 'serve', sizes: ['100x100'], pages: [{ name: 'home', path: '/' }] });
  const runs = (): boolean => { try { process.kill(Number(readFileSync(join(dir.path, 'pid'), 'utf8')), 0); return true; } catch { return false; } };
  expect((await cli([])).out).toMatch(/new +home/);
  await expect.poll(runs).toBe(false);

  config({ start: 'slow', pages: [{ name: 'home', path: '/' }] });
  writeFileSync(join(dir.path, 'pid'), '');
  const child = spawn(process.execPath, [main, 'test', dir.path], { env: env(), stdio: 'ignore' });
  await expect.poll(() => readFileSync(join(dir.path, 'pid'), 'utf8') !== '' && runs(), { timeout: 10_000 }).toBe(true);
  child.kill('SIGINT');
  expect(await new Promise((r) => child.on('exit', r))).toBe(2);
  await expect.poll(runs).toBe(false);
}, 40_000);
