import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { page } from '../fixtures/product-card/page.ts';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { schemas, SCHEMAS } from '../scripts/schemas.ts';
import { htmlProject, writeFiles } from './support/project.ts';
import { mockApp, mockFigma, tempDir } from './support/servers.ts';

const design = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1';
/** `PIXELFORGE_BIN` tests an installed package instead of the sources. */
const main = process.env['PIXELFORGE_BIN'] ?? fileURLToPath(new URL('../apps/cli/src/main.ts', import.meta.url));
let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
const cli = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>((done) => {
  const env = { PATH: process.env['PATH'], HOME: process.env['HOME'], FIGMA_TOKEN: 'secret', PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_DATA: join(dir.path, 'data') };
  const child = execFile(process.execPath, [main, ...args], { env, cwd: dir.path }, (_, out, err) => done({ code: child.exitCode ?? -1, out, err }));
});

beforeAll(async () => {
  dir = tempDir();
  htmlProject(join(dir.path, 'site'));
  const [app, browser] = [await mockApp({ '/truth': page() }), new BrowserRunner()];
  figma = await mockFigma();
  figma.state.render = Buffer.from((await browser.capture({ url: `${app.url}/truth`, width: 360, height: 352 })).png);
  await Promise.all([browser.close(), app.close()]);
});
afterAll(async () => { await figma?.close(); dir?.remove(); });

test('run changes nothing until allowed, then builds, checks and says so in its exit code', async () => {
  const site = join(dir.path, 'site');
  const asked = await cli('run', design, site);
  expect(asked).toMatchObject({ code: 2, err: expect.stringContaining('--allow write,run') });
  expect(existsSync(join(site, 'product-card.html'))).toBe(false);
  const done = await cli('run', design, site, '--allow', 'write');
  expect(done, done.err).toMatchObject({ code: 0, out: expect.stringContaining('Matches the design') });
  expect(done.err).toContain('Stage: report');
  expect(existsSync(join(site, 'product-card.html'))).toBe(true);
  const json = await cli('run', design, site, '--allow', 'write', '--json');
  expect(JSON.parse(json.out)).toMatchObject({ status: 'completed', verdict: 'pass' });
}, 60_000);

test('a run that fails says what to do next', async () => {
  const project = join(dir.path, 'vite');
  writeFiles(project, { 'package.json': '{"dependencies":{"react":"19","vite":"8"},"scripts":{"dev":"vite"}}', 'index.html': '<div id="root"></div>' });
  const r = await cli('run', design, project, '--allow', 'write,run');
  expect(r).toMatchObject({ code: 2, err: expect.stringMatching(/no node_modules[\s\S]*Run `npm install`/) });
}, 30_000);

test('mistakes are explained, not dumped', async () => {
  const [none, bad, option, link] = await Promise.all([cli(), cli('nonsense'), cli('dashboard', '--prt', '1'), cli('run', 'https://example.com/x', join(dir.path, 'site'), '--allow', 'write')]);
  expect(none).toMatchObject({ code: 0, out: expect.stringContaining('pixelforge <command>') });
  expect(bad.code).toBe(2);
  expect(option).toMatchObject({ code: 2, err: expect.stringContaining("'--prt'") });
  expect(link.code).toBe(2);
  for (const r of [bad, option, link]) expect(r.err).not.toMatch(/\n\s+at /);
});

test('doctor names what is there, without showing keys', async () => {
  const r = await cli('doctor');
  expect(r).toMatchObject({ code: 0, out: expect.stringMatching(/ok +Core: [\s\S]*ok +Browser: Chromium/) });
  expect(r.out + r.err).not.toContain('secret');
});

test('the exported schemas are those the tools use', async () => {
  for (const [name, body] of Object.entries(await schemas())) expect(readFileSync(new URL(name, SCHEMAS), 'utf8'), `${name}: run pnpm schemas`).toBe(body);
});
