import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { page } from '../fixtures/product-card/page.ts';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { AgentSeat } from '../packages/platform/src/agents.ts';
import { schemas, SCHEMAS } from '../scripts/schemas.ts';
import { htmlProject, writeFiles } from './support/project.ts';
import { mockApp, mockFigma, tempDir } from './support/servers.ts';

const design = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1';
/** `PIXELFORGE_BIN` tests an installed package instead of the sources. */
const main = process.env['PIXELFORGE_BIN'] ?? fileURLToPath(new URL('../apps/cli/src/main.ts', import.meta.url));
let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
const cli = (...args: string[]) => cliIn(dir.path, {}, ...args);
const cliIn = (cwd: string, more: Record<string, string>, ...args: string[]) => new Promise<{ code: number; out: string; err: string }>((done) => {
  const env = { PATH: process.env['PATH'], HOME: process.env['HOME'], FIGMA_TOKEN: 'secret', PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_DATA: join(dir.path, 'data'), ...more };
  const child = execFile(process.execPath, [main, ...args], { env, cwd }, (_, out, err) => done({ code: child.exitCode ?? -1, out, err }));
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

test('init sets an app up once, and the dashboard tells the agents of the app', async () => {
  const app = join(dir.path, 'app');
  writeFiles(app, { 'package.json': '{"name":"app","devDependencies":{"pixelforge":"1"}}', 'node_modules/pixelforge/package.json': '{}', 'src/a.txt': '' });
  const own = { PIXELFORGE_DATA: '', PIXELFORGE_HOME: join(dir.path, 'person'), HOME: join(dir.path, 'nobody') };
  const first = await cliIn(join(app, 'src'), own, 'init');
  expect(first.out, first.err).toMatch(/pixelforge\.config\.json was written[\s\S]*\.pixelforge holds[\s\S]*added to .*\.mcp\.json[\s\S]*Data folder: .*app\/\.pixelforge/);
  expect(JSON.parse(readFileSync(join(app, 'pixelforge.config.json'), 'utf8'))).toEqual({ port: 4777 });
  // It ends with what it is for, and with what is still missing before that.
  expect(first.out).toMatch(/missing {2}Browser[\s\S]*Claude Code: knows PixelForge from [\s\S]*Next:\n {2}1\. Get what is marked as missing[\s\S]*2\. Start your app[\s\S]*3\. In Claude Code, paste the Figma link[\s\S]*\/mcp__pixelforge__design <link>/);
  expect((await cliIn(app, { ...own, FIGMA_TOKEN: '' }, 'doctor')).out).toMatch(/Next:\n[\s\S]*2\. Let it read Figma: pixelforge dashboard/);
  expect(existsSync(join(app, '.pixelforge/.gitignore'))).toBe(true);
  writeFiles(app, { 'pixelforge.config.json': '{"port":0}' });
  expect(await cliIn(app, own, 'dashboard')).toMatchObject({ code: 2, err: expect.stringMatching(/pixelforge\.config\.json: [\s\S]*port/) });
  writeFiles(app, { 'pixelforge.config.json': '{"permissions":["write"]}' });
  const again = await cliIn(app, own, 'init');
  expect(again.out).toMatch(/is there already and stays as it is[\s\S]*already knows PixelForge[\s\S]*Waiting for you to allow in the dashboard: write files/);
  expect(JSON.parse((await cliIn(app, own, 'connect', '--print')).out)).toEqual({ mcpServers: { pixelforge: { type: 'stdio', command: 'npx', args: ['--no', '--', 'pixelforge', 'mcp'] } } });
  // It runs until it is stopped.
  const seat = new AgentSeat(own.PIXELFORGE_HOME, { cwd: app, root: app, dataDir: join(app, '.pixelforge'), version: '1' });
  seat.set({ client: 'my-agent' });
  const child = spawn(process.execPath, [main, 'dashboard'], { cwd: app, env: { PATH: process.env['PATH'], ...own }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    let out = '';
    await new Promise<void>((ok, bad) => { child.stdout.on('data', (d: Buffer) => { out += d.toString(); if (out.includes('Reconnecting')) ok(); }); child.on('exit', () => bad(new Error(out))); });
    expect(out).toMatch(/http:\/\/127\.0\.0\.1:\d+\/#key=[\s\S]*asks to write files[\s\S]*Reconnecting my-agent/);
    expect(seat.asked()).toBe(true);
  } finally { child.kill(); await new Promise((r) => child.once('exit', r)); seat.close(); }
}, 30_000);

test('the exported schemas are those the tools use', async () => {
  for (const [name, body] of Object.entries(await schemas())) expect(readFileSync(new URL(name, SCHEMAS), 'utf8'), `${name}: run pnpm schemas`).toBe(body);
});
