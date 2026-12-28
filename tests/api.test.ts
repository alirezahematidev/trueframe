import { request } from 'node:http';
import { chmodSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startApi, type Api } from '../apps/api/src/server.ts';
import { createPlatform, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { tempDir } from './support/servers.ts';

const TOKEN = 'figd_test-secret-000';
let dir: ReturnType<typeof tempDir>;
let p: Platform;
let api: Api;
let cookie = '';
const send = (path: string, o: RequestInit & { signedIn?: boolean } = {}) => fetch(api.url + path, { ...o, headers: { ...(o.body ? { 'content-type': 'application/json' } : {}), ...(o.signedIn === false ? {} : { cookie }), ...(o.headers as Record<string, string>) } });
const json = async (path: string, o: Parameters<typeof send>[1] = {}) => { const r = await send(path, o); return { status: r.status, body: await r.json() as any }; };
const post = (path: string, body: unknown, o: Parameters<typeof send>[1] = {}) => json(path, { method: 'POST', body: JSON.stringify(body), ...o });
const put = (path: string, body: unknown) => json(path, { method: 'PUT', body: JSON.stringify(body) });

beforeAll(async () => {
  dir = tempDir();
  p = await createPlatform(loadConfig({ PIXELFORGE_DATA: join(dir.path, 'data'), PIXELFORGE_FIGMA_DESKTOP: 'off' }, dir.path));
  api = await startApi(p, { port: 0, dist: join(dir.path, 'no-dist') });
});
afterAll(async () => { await api.close(); await p.close(); dir.remove(); });

test('only the printed link signs in, and nothing works before that', async () => {
  for (const path of ['/api/overview', '/api/settings', '/api/bridge', '/api/events', '/api/artifact/x']) expect((await send(path, { signedIn: false })).status).toBe(401);
  expect((await post('/api/tool/session_create', {}, { signedIn: false })).status).toBe(401);
  expect((await post('/api/login', { key: 'x'.repeat(43) })).status).toBe(401);
  const key = new URL(api.loginUrl).hash.replace('#key=', '');
  const r = await send('/api/login', { method: 'POST', body: JSON.stringify({ key }), signedIn: false });
  const set = r.headers.get('set-cookie')!;
  expect(set).toMatch(/HttpOnly; SameSite=Strict; Path=\/api$/);
  expect(set).not.toContain(key);
  expect(await (await send('/api/session', { signedIn: false })).json()).toEqual({ signedIn: false });
  cookie = set.split(';')[0]!;
  expect(await (await send('/api/session')).json()).toEqual({ signedIn: true });
  expect((await send('/api/overview')).status).toBe(200);
});

test('other sites and other host names are refused', async () => {
  expect((await send('/api/overview', { headers: { origin: 'https://evil.example' } })).status).toBe(403);
  expect((await send('/api/settings', { method: 'PUT', body: '{"permissions":["write"]}', headers: { origin: 'null' } })).status).toBe(403);
  // fetch does not let a caller choose the host, so this one is written by hand.
  const status = await new Promise((ok) => request({ port: new URL(api.url).port, host: '127.0.0.1', path: '/api/overview', headers: { host: 'evil.example', cookie } }, (r) => { r.resume(); ok(r.statusCode); }).end());
  expect(status).toBe(403);
  // A form on another site can post text, but not JSON.
  expect((await post('/api/tool/session_create', {}, { headers: { 'content-type': 'text/plain' } })).body.error.message).toContain('application/json');
  expect((await send('/api/overview')).headers.get('access-control-allow-origin')).toBeNull();
});

test('keys can be stored and removed, and are never sent back', async () => {
  expect((await put('/api/credentials', { figmaToken: TOKEN })).body.credentials).toEqual({ figmaToken: true, figmaTokenType: 'pat', anthropicApiKey: false, from: { figmaToken: 'person', anthropicApiKey: null } });
  expect(p.config.figmaToken).toBe(TOKEN);
  const file = join(p.config.dataDir, 'credentials.json');
  expect(statSync(file).mode & 0o777).toBe(0o600);
  for (const path of ['/api/settings', '/api/overview', '/api/bridge', '/api/storage']) expect(await (await send(path)).text()).not.toContain(TOKEN);
  expect(readFileSync(join(p.config.dataDir, 'credentials.json'), 'utf8')).toContain(TOKEN);
  const bad = await put('/api/credentials', { figmaToken: 'my secret with spaces' });
  expect(bad.status).toBe(400);
  expect(JSON.stringify(bad.body)).not.toContain('my secret');
  expect((await put('/api/credentials', { figmaToken: null })).body.credentials.figmaToken).toBe(false);
});

test('settings are checked, take effect at once, and cannot override the environment', async () => {
  expect((await post('/api/tool/implementation_run_workflow', { project: dir.path, design: 'x' })).body.error).toMatchObject({ code: 'permission_required', hint: expect.stringContaining('dashboard') });
  expect((await put('/api/settings', { permissions: ['write'] })).body.effective.permissions).toEqual(['write']);
  expect(p.config.permissions.has('write')).toBe(true);
  expect((await put('/api/settings', { permissions: ['everything'] })).status).toBe(400);
  expect((await put('/api/settings', { figmaDesktopUrl: 'http://evil.example/mcp' })).body.error.code).toBe('setting_locked');
  expect((await put('/api/settings', { surprise: 1 })).status).toBe(400);
});

test('events arrive as they happen, and only those of the run that was asked for', async () => {
  const run = p.store.createRun(p.store.createSession({}).id, {});
  const r = await send(`/api/events?run=${run.id}`);
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
  p.store.addEvent({ runId: 'other', stage: 's', kind: 'info', message: 'not mine' });
  p.store.addEvent({ runId: run.id, stage: 's', kind: 'info', message: 'mine' });
  let text = '';
  while (!text.includes('data:')) text += (await reader.read()).value ?? '';
  await reader.cancel();
  expect(text).toContain('"message":"mine"');
  expect(text).not.toContain('not mine');
});

test('a decision is recorded once', async () => {
  const run = p.store.createRun(p.store.createSession({}).id, {});
  const a = p.store.requestApproval(run.id, 'Change the title', {});
  expect((await post(`/api/approval/${a.id}`, { decision: 'maybe' })).status).toBe(400);
  expect((await post(`/api/approval/${a.id}`, { decision: 'approved' })).body).toMatchObject({ status: 'approved', decidedBy: 'dashboard' });
  expect((await post(`/api/approval/${a.id}`, { decision: 'rejected' })).body.error.message).toContain('already decided');
});

test('an exported file cannot run scripts, and a missing build is explained', async () => {
  const a = p.store.addArtifact({ data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), mime: 'image/svg+xml', kind: 'asset' });
  const r = await send(`/api/artifact/${a.id}`);
  expect(r.headers.get('content-security-policy')).toMatch(/default-src 'none'.*sandbox/);
  expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  const page = await send('/');
  expect(page.status).toBe(503);
  expect(await page.text()).toContain('build:dashboard');
  await expect(startApi(p, { port: Number(new URL(api.url).port) })).rejects.toThrow('in use');
});

const snapshot = (over: object = {}) => ({ protocol: 1, fileName: 'Shop', fileKey: null, node: { document: { id: '1:2', name: 'Card', type: 'FRAME' }, components: {}, componentSets: {}, styles: {} }, variables: [], collections: [], render: null, ...over });
test('the plugin address takes a snapshot with its key, and nothing else', async () => {
  const { key } = (await json('/api/bridge')).body;
  const at = '/bridge/snapshot';
  expect((await send(at, { method: 'OPTIONS', signedIn: false, headers: { origin: 'null' } })).headers.get('access-control-allow-origin')).toBe('*');
  expect((await post(at, snapshot(), { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
  // The browser session is no key for the plugin, nor the other way round.
  expect((await post(at, snapshot())).status).toBe(401);
  expect((await json('/api/overview', { signedIn: false, headers: { authorization: `Bearer ${key}` } })).status).toBe(401);
  const plugin = { signedIn: false, headers: { authorization: `Bearer ${key}`, origin: 'null' } };
  expect((await post(at, snapshot(), plugin)).body).toMatchObject({ node: 'Card', variables: 0 });
  expect((await post(at, { protocol: 99 }, plugin)).status).toBe(400);
  expect((await json('/api/bridge')).body.snapshots).toHaveLength(1);
});

test('the dashboard gets a long answer whole; only agents get it in parts', async () => {
  const project = join(dir.path, 'large');
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(join(project, 'package.json'), '{"name":"large","dependencies":{"react":"19"}}');
  const props = Array.from({ length: 25 }, (_, i) => `someProperty${i}?: 'first' | 'second' | 'third'`).join('; ');
  writeFileSync(join(project, 'src/All.tsx'), Array.from({ length: 150 }, (_, i) => `export function Part${i}(p: { ${props} }) { return <i />; }`).join('\n'));
  const { body } = await post('/api/tool/project_list_components', { project, limit: 100 });
  expect(JSON.stringify(body).length).toBeGreaterThan(60_000);
  expect(body).toMatchObject({ total: 150, nextOffset: 100 });
  expect(body.items).toHaveLength(100);
});

test('folders can be browsed to choose a project, by name only', async () => {
  const at = join(dir.path, 'browse');
  for (const d of ['site 10', 'site 9', '.hidden', 'node_modules', 'closed']) mkdirSync(join(at, d), { recursive: true });
  writeFileSync(join(at, 'site 9/package.json'), '{}');
  writeFileSync(join(at, 'notes.txt'), 'private');
  symlinkSync(join(at, 'site 9'), join(at, 'linked'));
  symlinkSync(join(at, 'gone'), join(at, 'broken'));
  const list = (path: string, o = '') => json(`/api/folders?path=${encodeURIComponent(path)}${o}`);
  const { body } = await list(at);
  expect(body).toMatchObject({ path: at, name: 'browse', parent: dir.path, project: false, allowed: true, wide: false, total: 4 });
  expect(body.folders).toEqual([['closed', false], ['linked', true], ['site 9', true], ['site 10', false]].map(([name, project]) => ({ name, path: join(at, name as string), project })));
  expect((await list('')).body).toMatchObject({ path: homedir(), allowed: false, wide: true });
  expect((await list('/')).body).toMatchObject({ parent: null, wide: true });
  expect((await list('~')).body.path).toBe(homedir());
  expect((await list(join(at, 'nope'))).body.error.code).toBe('folder_not_found');
  expect((await list(join(at, 'nope/deeper'), '&near')).body.path).toBe(at);
  expect((await list(join(at, 'notes.txt'))).body.error.code).toBe('not_a_folder');
  expect((await list('some/where')).body.error.code).toBe('bad_path');
  if (process.getuid?.() !== 0 && process.platform !== 'win32') {
    chmodSync(join(at, 'closed'), 0);
    expect((await list(join(at, 'closed'))).body.error.code).toBe('folder_not_readable');
    chmodSync(join(at, 'closed'), 0o700);
  }
  expect((await send('/api/folders', { signedIn: false })).status).toBe(401);
  expect((await send('/api/folders', { headers: { origin: 'https://evil.example' } })).status).toBe(403);
  // Agents have no such tool.
  expect([...p.tools.keys()].filter((n) => n.includes('folder'))).toEqual([]);
});

test('a person chooses the project; what holds nearly everything, or lies outside of fixed folders, is refused', async () => {
  const [one, home] = [join(dir.path, 'one'), join(dir.path, 'person')];
  mkdirSync(join(one, 'src'), { recursive: true });
  writeFileSync(join(one, 'package.json'), '{"name":"one","dependencies":{"react":"19"}}');
  const real = realpathSync(one);
  const mine = createPlatform(loadConfig({ PIXELFORGE_HOME: home, PIXELFORGE_FIGMA_DESKTOP: 'off' }, dir.path));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'no-dist') });
  const login = await fetch(`${own.url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: new URL(own.loginUrl).hash.replace('#key=', '') }) });
  const headers = { 'content-type': 'application/json', cookie: login.headers.get('set-cookie')!.split(';')[0]! };
  const choose = async (path: string, more: Record<string, string> = {}) => { const r = await fetch(`${own.url}/api/project`, { method: 'POST', headers: { ...headers, ...more }, body: JSON.stringify({ path }) }); return { status: r.status, body: await r.json() as any }; };
  const read = async (path: string) => (await fetch(own.url + path, { headers })).json() as Promise<any>;
  expect((await read('/api/overview')).project).toBe(null);
  expect((await choose(one, { cookie: '' })).status).toBe(401);
  expect((await choose(one, { origin: 'https://evil.example' })).status).toBe(403);
  for (const path of ['', '/', '~', homedir(), join(one, 'nope'), join(one, 'package.json')]) expect((await choose(path)).status, path).toBe(400);
  expect((await read('/api/overview')).project).toBe(null);

  expect((await choose(`${one}/src/..`)).body).toMatchObject({ project: { root: real, name: 'one', framework: 'React' }, dataDir: join(real, '.pixelforge') });
  expect((await read('/api/storage')).dataDir).toBe(join(real, '.pixelforge'));
  expect(await read('/api/overview')).toMatchObject({ project: { root: real, name: 'one' }, projects: [{ root: real, name: 'one' }] });
  // Still the same one: nothing is opened a second time.
  expect((await choose(one)).status).toBe(200);
  await own.close();
  await mine.close();

  const fixed = createPlatform(loadConfig({ PIXELFORGE_HOME: home, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_PROJECT_ROOTS: join(dir.path, 'person') }, dir.path));
  const strict = await startApi(fixed, { port: 0, dist: join(dir.path, 'no-dist') });
  const again = await fetch(`${strict.url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: new URL(strict.loginUrl).hash.replace('#key=', '') }) });
  const r = await fetch(`${strict.url}/api/project`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: again.headers.get('set-cookie')!.split(';')[0]! }, body: JSON.stringify({ path: one }) });
  expect([r.status, (await r.json() as any).error.code]).toEqual([400, 'project_not_allowed']);
  await strict.close();
  await fixed.close();
});

test('whoever looks is told what changed, and which project is open', async () => {
  const [a, b] = [join(dir.path, 'first'), join(dir.path, 'second')];
  for (const d of [a, b]) { mkdirSync(d); writeFileSync(join(d, 'package.json'), '{}'); }
  expect((await post('/api/project', { path: a })).status).toBe(200);
  const r = await send('/api/events');
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
  const told: { topics: string[]; files: string[] }[] = [];
  void (async () => { for (let text = '';;) { const { value, done } = await reader.read(); if (done) return; text += value; const parts = text.split('\n\n'); text = parts.pop()!; for (const x of parts) if (x.startsWith('event: change')) told.push(JSON.parse(x.split('data: ')[1]!)); } })().catch(() => undefined);
  const about = (topic: string) => expect.poll(() => told.find((t) => t.topics.includes(topic)), { timeout: 5000 });
  await new Promise((f) => { setTimeout(f, 300); });
  writeFileSync(join(a, 'page.html'), '<p>');
  await about('code').toEqual({ topics: ['code'], files: ['page.html'] });
  p.store.createSession({});
  await about('sessions').toBeTruthy();
  await put('/api/settings', { maxIterations: 6 });
  await about('settings').toBeTruthy();
  await post('/api/project', { path: b });
  await about('project').toBeTruthy();
  // The one that was left is no longer followed; the new one is.
  told.length = 0;
  await new Promise((f) => { setTimeout(f, 300); });
  writeFileSync(join(a, 'late.html'), '<p>');
  writeFileSync(join(b, 'here.html'), '<p>');
  await about('code').toEqual({ topics: ['code'], files: ['here.html'] });
  expect(told.flatMap((t) => t.files)).not.toContain('late.html');
  await reader.cancel();
});
