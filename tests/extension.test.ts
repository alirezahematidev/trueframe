import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { addToClaude, forget, knownToClaude, launcherOf, removeFromClaude, serversOf, writeLauncher, type Entry } from '../apps/vscode/src/claude.ts';
import { finish, findRuntime, startDashboard } from '../apps/vscode/src/runtime.ts';
import { startApi } from '../apps/api/src/server.ts';
import { listAgents } from '../packages/platform/src/agents.ts';
import { createPlatform, loadConfig } from '../packages/platform/src/index.ts';
import { LINK, market } from './support/market.ts';
import { tempDir } from './support/servers.ts';

const cli = fileURLToPath(new URL('../apps/cli/src/main.ts', import.meta.url));
const node = { command: process.execPath, env: {} };
let dir: ReturnType<typeof tempDir>;
beforeAll(() => { dir = tempDir(); });
afterAll(() => dir.remove());
const until = async <T>(f: () => T | undefined | false | null, ms = 15_000): Promise<T> => { for (const end = Date.now() + ms; Date.now() < end;) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 30)); } throw new Error('It did not happen'); };

/** A person with Claude Code, which keeps its servers as the real one does. */
function person(name: string) {
  const home = join(dir.path, name);
  mkdirSync(home);
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: home, TRUEFRAME_HOME: join(home, '.trueframe') };
  const claude = join(home, 'claude');
  const file = join(home, '.claude.json');
  writeFileSync(claude, `#!${process.execPath}
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const [, verb, scope, user, name, json] = process.argv.slice(2);
const all = existsSync(${JSON.stringify(file)}) ? JSON.parse(readFileSync(${JSON.stringify(file)}, 'utf8')) : {};
all.mcpServers ??= {}; all.calls = [...(all.calls ?? []), verb];
if (scope !== '--scope' || user !== 'user') process.exit(9);
if (verb === 'add-json') { if (all.mcpServers[name]) { console.error('MCP server ' + name + ' already exists'); process.exit(1); } all.mcpServers[name] = JSON.parse(json); }
else delete all.mcpServers[name];
writeFileSync(${JSON.stringify(file)}, JSON.stringify(all));
`);
  chmodSync(claude, 0o755);
  const read = () => JSON.parse(readFileSync(file, 'utf8')) as { calls: string[]; mcpServers: Record<string, Entry> };
  const entry = (command = process.execPath): Entry => ({ command, args: [launcherOf(env), 'mcp'], env: { TRUEFRAME_ADOPT: '1' } });
  return { home, env, claude, file, read, entry };
}

test('Claude Code is connected once, and what somebody set up themselves stays', async () => {
  const p = person('once');
  expect(knownToClaude(p.env)).toBeNull();
  expect(await addToClaude(p.claude, p.entry(), p.env)).toBe(true);
  expect(p.read().mcpServers['trueframe']).toEqual({ type: 'stdio', ...p.entry() });
  expect(await addToClaude(p.claude, p.entry(), p.env)).toBe(false);
  // Another editor that is there is as good. One that is gone is replaced.
  const other = join(p.home, 'other-editor');
  writeFileSync(other, '');
  expect(await addToClaude(p.claude, p.entry(other), p.env)).toBe(false);
  writeFileSync(p.file, JSON.stringify({ mcpServers: { trueframe: p.entry(join(p.home, 'gone')) } }));
  expect(await addToClaude(p.claude, p.entry(), p.env)).toBe(true);
  expect(p.read()).toMatchObject({ calls: ['remove', 'add-json'], mcpServers: { trueframe: { command: process.execPath } } });
  // An update can need other variables.
  expect(await addToClaude(p.claude, { ...p.entry(), env: { MORE: '1' } }, p.env)).toBe(true);
  expect(await removeFromClaude(p.claude, p.env)).toBe(true);
  expect(p.read().mcpServers).toEqual({});
  const own = { command: 'npx', args: ['trueframe', 'mcp'] };
  writeFileSync(p.file, JSON.stringify({ mcpServers: { trueframe: own } }));
  expect([await addToClaude(p.claude, p.entry(), p.env), await removeFromClaude(p.claude, p.env)]).toEqual([false, false]);
  expect(p.read()).toEqual({ mcpServers: { trueframe: own } });
});

test('the launcher outlives an update, and is forgotten with the last extension', async () => {
  const p = person('launcher');
  const server = (version: string) => { const f = join(p.home, version, 'server.mjs'); mkdirSync(join(p.home, version)); writeFileSync(f, `console.log(${JSON.stringify(version)}, process.argv[1] === ${JSON.stringify(f)}, process.argv[2]);`); return f; };
  const [one, two] = [server('one'), server('two')];
  writeLauncher(p.env, [one]);
  await addToClaude(p.claude, p.entry(), p.env);
  writeLauncher(p.env, [two, ...serversOf(p.env)]);
  const start = () => finish(node, [launcherOf(p.env), 'mcp']);
  expect((await start()).out).toBe('two true mcp\n');
  rmSync(join(p.home, 'two'), { recursive: true });
  expect((await start()).out).toBe('one true mcp\n');
  await forget(join(p.home, 'two'), p.claude, p.env);
  expect(knownToClaude(p.env)).toMatchObject({ by: 'ours' });
  await forget(join(p.home, 'one'), p.claude, p.env);
  expect(knownToClaude(p.env)).toBeNull();
  rmSync(join(p.home, 'one'), { recursive: true });
  expect(await start()).toMatchObject({ code: 1, err: expect.stringContaining('claude mcp remove') });
});

test('a Node that is too old or missing is not used', async () => {
  expect(await findRuntime(process.execPath)).toEqual(node);
  expect(await findRuntime(join(dir.path, 'no-node'))).toBeNull();
  const old = join(dir.path, 'old-node');
  writeFileSync(old, '#!/bin/sh\necho 20.1.0\n');
  chmodSync(old, 0o755);
  expect(await findRuntime(old)).toBeNull();
});

test('work on a design sets the app up, is announced, and is what the dashboard of the editor shows', async ({ onTestFinished }) => {
  const m = await market();
  const { TRUEFRAME_DATA: _, ...env } = m.env;
  const home = env.TRUEFRAME_HOME;
  const c = new Client({ name: 'claude-code', version: '1' });
  onTestFinished(async () => { await c.close(); await m.close(); });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], stderr: 'ignore', env: { PATH: process.env['PATH'] ?? '', HOME: join(m.dir, 'nobody'), ...env, TRUEFRAME_ADOPT: '1', CLAUDE_PROJECT_DIR: m.shop } }));
  const data = join(m.shop, '.trueframe');
  const me = () => listAgents({ home, root: m.shop, dataDir: data })[0];
  // Only looking around leaves nothing in the app.
  await c.callTool({ name: 'project_get_conventions', arguments: { project: m.shop } });
  expect(me()).toMatchObject({ root: null, work: null });
  expect(existsSync(data)).toBe(false);
  // Several calls at once: those before are answered, those after wait for the server that has the folder.
  const calls = await Promise.all([
    c.callTool({ name: 'project_get_conventions', arguments: {} }), c.callTool({ name: 'design_read_link', arguments: { design: LINK } }),
    c.callTool({ name: 'project_get_conventions', arguments: {} }), c.callTool({ name: 'project_locate_design', arguments: { design: LINK } }),
  ]);
  expect(calls.map((r) => !!r.isError)).toEqual([false, false, false, false]);
  expect(existsSync(join(data, 'trueframe.db'))).toBe(true);
  const { work } = await until(() => me()?.work && me());
  expect(work).toMatchObject({ run: expect.stringMatching(/^run_/), root: expect.stringMatching(/market$/) });

  let log = '';
  const d = await startDashboard(node, cli, { cwd: m.shop, env: { ...env, HOME: join(m.dir, 'nobody') }, log: (t) => { log += t; } });
  const before = me()!.connectedAt;
  const key = new URL(d.loginUrl).hash.replace('#key=', '');
  const login = (body: object) => fetch(`${d.url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, ...body }) });
  const cookie = (await login({ embedded: true })).headers.get('set-cookie')!;
  // In a panel the page is a part of another one, whose cookies need this.
  expect(cookie).toMatch(/HttpOnly; SameSite=None; Secure; Partitioned; Path=\/api$/);
  expect((await login({})).headers.get('set-cookie')).toContain('SameSite=Strict');
  const get = (path: string, site: string) => fetch(d.url + path, { headers: { cookie: cookie.split(';')[0]!, 'sec-fetch-site': site } });
  expect(await (await get(`/api/run/${work!.run}`, 'same-origin')).json()).toMatchObject({ runId: work!.run, agent: { client: 'claude-code' } });
  expect((await get('/api/overview', 'cross-site')).status).toBe(403);
  expect((await get('/api/overview', 'same-site')).status).toBe(403);
  // The agent shares its data already, so it is left in peace, and nothing is written for Claude Code.
  await new Promise((r) => setTimeout(r, 1200));
  expect(me()).toMatchObject({ state: 'ready', connectedAt: before });
  expect(existsSync(join(m.shop, '.mcp.json'))).toBe(false);
  d.close();
  await d.closed;
  expect(log).toBe('');
}, 60_000);

test('only an editor may frame the dashboard, and only where one started it', async ({ onTestFinished }) => {
  const dist = join(dir.path, 'page');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<p>Dashboard');
  const p = createPlatform(loadConfig({ TRUEFRAME_DATA: join(dir.path, 'frame-data'), TRUEFRAME_FIGMA_DESKTOP: 'off' }, dir.path));
  onTestFinished(() => p.close());
  for (const [embed, who] of [[true, 'vscode-webview: vscode-file:'], [false, "'none'"]] as const) {
    const api = await startApi(p, { port: 0, dist, embed });
    const r = await fetch(api.url);
    await api.close();
    expect(r.headers.get('content-security-policy')).toMatch(new RegExp(`frame-ancestors ${who}$`));
  }
});

test('the dashboard of an editor ends with it, and takes another port when its own is in use', async ({ onTestFinished }) => {
  const app = join(dir.path, 'port-app');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), '{"name":"port-app"}');
  const env = { TRUEFRAME_HOME: join(dir.path, 'port-home'), TRUEFRAME_FIGMA_DESKTOP: 'off', HOME: join(dir.path, 'nobody') };
  const one = await startDashboard(node, cli, { cwd: app, env, log: () => undefined });
  onTestFinished(() => one.close());
  writeFileSync(join(app, 'trueframe.config.json'), JSON.stringify({ port: Number(new URL(one.url).port) }));
  // Started by something that is killed, as an editor that crashes.
  const crashes = spawn(process.execPath, ['--input-type=module', '-e', `import { spawn } from 'node:child_process';
    const c = spawn(process.execPath, [${JSON.stringify(cli)}, 'dashboard', '--editor'], { cwd: ${JSON.stringify(app)}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    c.on('message', (m) => console.log(JSON.stringify({ ...m, pid: c.pid })));`], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  crashes.stdout.on('data', (d: Buffer) => { out += d.toString(); });
  await until(() => out.includes('\n'));
  const two = JSON.parse(out) as { url: string; pid: number };
  expect(two.url).not.toBe(one.url);
  crashes.kill('SIGKILL');
  await until(() => { try { process.kill(two.pid, 0); return false; } catch { return true; } });
}, 30_000);

test('a token is kept for all apps, and what is none is refused without repeating it', async () => {
  const env = { TRUEFRAME_HOME: join(dir.path, 'token-home'), FIGMA_TOKEN: '', HOME: join(dir.path, 'nobody') };
  const give = (input: string) => finish(node, [cli, 'token'], { cwd: dir.path, env, input });
  const bad = await give('my secret words\n');
  expect(bad).toMatchObject({ code: 2, err: expect.stringContaining('not a token') });
  expect(bad.err + bad.out).not.toContain('secret words');
  expect((await give('figd_a-real-one\n')).code).toBe(0);
  expect(JSON.parse(readFileSync(join(env.TRUEFRAME_HOME, 'credentials.json'), 'utf8'))).toEqual({ figmaToken: 'figd_a-real-one' });
  const found = JSON.parse((await finish(node, [cli, 'doctor', '--json'], { cwd: dir.path, env })).out) as { name: string; state: string }[];
  expect(found).toContainEqual({ name: 'Figma token', state: 'ok', says: 'set for all your apps, not checked with Figma' });
}, 30_000);
