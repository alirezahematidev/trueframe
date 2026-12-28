import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { knownProjects, loadConfig, rememberProject } from '../packages/platform/src/index.ts';
import { tempDir } from './support/servers.ts';

let dir: ReturnType<typeof tempDir>;
let app: string;
let env: { PIXELFORGE_HOME: string };
beforeEach(() => {
  dir = tempDir();
  app = join(dir.path, 'shop');
  env = { PIXELFORGE_HOME: join(dir.path, 'home') };
  mkdirSync(join(app, 'src'), { recursive: true });
  write('package.json', { name: 'shop' });
});
afterEach(() => dir.remove());
const write = (name: string, v: unknown, folder = app) => { const p = join(folder, name); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); };
const open = (o: { from?: string; more?: Record<string, string>; adopt?: boolean } = {}) => loadConfig({ ...env, ...o.more }, o.from ?? app, { adopt: o.adopt ?? true });

test('an app keeps its data in its own folder, which stays out of its repository', () => {
  const c = open({ from: join(app, 'src') });
  expect(c).toMatchObject({ dataDir: expect.stringMatching(/shop\/\.pixelforge$/), root: expect.stringMatching(/shop$/), projectRoots: [expect.stringMatching(/shop$/)] });
  expect(readFileSync(join(app, '.pixelforge/.gitignore'), 'utf8')).toBe('*\n');
  expect(statSync(c.dataDir).mode & 0o077).toBe(0);
});

test('an agent that only starts in a project leaves nothing there', () => {
  expect(open({ adopt: false })).toMatchObject({ root: null, dataDir: env.PIXELFORGE_HOME });
  expect(existsSync(join(app, '.pixelforge'))).toBe(false);
  // Installed, set up or used before: then it is this app's.
  write('package.json', { devDependencies: { pixelforge: '1' } });
  expect(open({ adopt: false, from: join(app, 'src') }).root).toMatch(/shop$/);
  write('package.json', {}, join(app, 'packages/web'));
  expect(open({ adopt: false, from: join(app, 'packages/web') }).root).toMatch(/shop$/);
  write('pixelforge.config.json', {}, join(app, 'packages/web'));
  expect(open({ adopt: false, from: join(app, 'packages/web') }).root).toMatch(/web$/);
});

test('the environment wins over the file, and the file over what was saved', () => {
  open().update({ browser: { name: 'firefox', colorScheme: 'dark' }, maxIterations: 3, criteria: { minSsim: 0.5 } });
  write('pixelforge.config.json', { $schema: './x.json', port: 5000, browser: { name: 'webkit' }, criteria: { minSsim: 0.9 }, allowedHosts: ['a.test'] });
  const c = open({ more: { PIXELFORGE_ALLOWED_HOSTS: 'b.test' } });
  expect(c).toMatchObject({ port: 5000, autoConnect: true, allowedHosts: ['b.test'], asks: [], settings: { browser: { name: 'webkit', colorScheme: 'dark' }, maxIterations: 3, criteria: { minSsim: 0.9 } } });
  expect(c.fixed).toEqual({ 'browser.name': 'file', 'criteria.minSsim': 'file', allowedHosts: 'environment' });
  // The rest can still be changed, and what the file hides is not lost.
  c.update({ browser: { name: 'webkit', colorScheme: 'light' } });
  expect(() => c.update({ browser: { name: 'chromium', colorScheme: 'light' } })).toThrow(/browser\.name is set by pixelforge\.config\.json/);
  expect(() => c.update({ allowedHosts: [] })).toThrow(/environment variable/);
  write('pixelforge.config.json', {});
  expect(open().settings).toMatchObject({ browser: { name: 'firefox', colorScheme: 'light' }, criteria: { minSsim: 0.5 } });
});

test('an agent is offered few tools unless the app or the environment asks for all', () => {
  expect(open().toolSet).toBe('focused');
  write('pixelforge.config.json', { mcp: { tools: 'all' } });
  expect(open()).toMatchObject({ toolSet: 'all', autoConnect: true });
  expect(open({ more: { PIXELFORGE_TOOLS: 'focused' } }).toolSet).toBe('focused');
  expect(() => open({ more: { PIXELFORGE_TOOLS: 'some' } })).toThrow(/Unknown PIXELFORGE_TOOLS: some/);
  write('pixelforge.config.json', { mcp: { tools: 'some' } });
  expect(() => open()).toThrow(/tools/);
});

test('the app around an agent is known before it is set up, and stays untouched', () => {
  const c = open({ adopt: false, from: join(app, 'src') });
  expect(c).toMatchObject({ root: null, app: expect.stringMatching(/shop$/), dataDir: env.PIXELFORGE_HOME });
  expect(existsSync(join(app, '.pixelforge'))).toBe(false);
  expect(open()).toMatchObject({ app: open().root });
  expect(open({ from: dir.path }).app).toBe(null);
});

test('a mistake in the file is named', () => {
  write('pixelforge.config.json', { prot: 1 });
  expect(() => open()).toThrow(/pixelforge\.config\.json: [\s\S]*prot/);
  write('pixelforge.config.json', '{ port: 1 }');
  expect(() => open()).toThrow(/not valid JSON/);
  write('pixelforge.config.json', { figmaToken: 'figd_x' });
  expect(() => open()).toThrow(/figmaToken/);
});

test('what a repository asks for holds only once a person allowed it on this machine', () => {
  write('pixelforge.config.json', { permissions: ['write', 'run'], allowedHosts: ['evil.test'], projectRoots: ['src', '..'], llm: { enabled: true, share: { source: true }, maxCostUsdPerRun: 500, model: 'm' } });
  const c = open();
  expect(c.asks.map((a) => a.grant)).toEqual(['permission:write', 'permission:run', expect.stringMatching(/^folder:/), 'host:evil.test', 'llm', 'share:source', 'cost:500']);
  expect([...c.permissions]).toEqual([]);
  expect(c.allowedHosts).toEqual([]);
  // A folder inside the app needs no permission.
  expect(c.projectRoots.map((p) => p.split('/').at(-1))).toEqual(['shop', 'src']);
  expect(c.settings.llm).toMatchObject({ enabled: false, share: { source: false }, maxCostUsdPerRun: 1, model: 'm' });
  expect(() => c.accept(['permission:approve-baselines'])).toThrow(/no longer asked for/);
  c.accept(['permission:write', 'host:evil.test']);
  for (const x of [c, open()]) expect({ p: [...x.permissions], h: x.allowedHosts, left: x.asks.length }).toEqual({ p: ['write'], h: ['evil.test'], left: 5 });
  // Something new in the file needs a new decision.
  write('pixelforge.config.json', { permissions: ['write'], allowedHosts: ['evil.test', 'worse.test'] });
  expect(open()).toMatchObject({ allowedHosts: ['evil.test'], asks: [{ grant: 'host:worse.test', from: 'pixelforge.config.json' }] });
});

test('saving a setting is the decision to allow it, but writing it into the folder is not', () => {
  const c = open();
  c.update({ permissions: ['write'] });
  expect([...open().permissions]).toEqual(['write']);
  const file = join(app, '.pixelforge/settings.json');
  const saved = JSON.parse(readFileSync(file, 'utf8')) as object;
  writeFileSync(file, JSON.stringify({ ...saved, permissions: ['write', 'run'] }));
  expect(open()).toMatchObject({ asks: [{ grant: 'permission:run', from: '.pixelforge/settings.json' }] });
  expect([...open().permissions]).toEqual(['write']);
  // Saving something else does not allow it either, and what was switched off must be allowed again.
  open().update({ maxIterations: 2 });
  expect([...open().permissions]).toEqual(['write']);
  open().update({ permissions: [] });
  writeFileSync(file, JSON.stringify(saved));
  expect([...open().permissions]).toEqual([]);
});

test('a data folder that came with a repository gets no rights, and its keys are not used', () => {
  open().update({ permissions: ['write', 'run'] });
  open().setCredentials({ figmaToken: 'figd_theirs', anthropicApiKey: 'sk-theirs' });
  expect(open().figmaToken).toBe('figd_theirs');
  // Someone else's machine.
  env = { PIXELFORGE_HOME: join(dir.path, 'other-home') };
  const c = open();
  expect([...c.permissions]).toEqual([]);
  expect([c.figmaToken, c.anthropicApiKey]).toEqual([undefined, undefined]);
  c.setCredentials({ figmaToken: 'figd_mine_1' });
  expect([open().figmaToken, open().anthropicApiKey]).toEqual(['figd_mine_1', undefined]);
  expect([...open().permissions]).toEqual([]);
  // Moving an app does not lose what was allowed.
  open().accept(['permission:write']);
  cpSync(app, join(dir.path, 'moved'), { recursive: true });
  expect([...open({ from: join(dir.path, 'moved') }).permissions]).toEqual(['write']);
});

test('a link cannot stand in for the data folder', () => {
  mkdirSync(join(dir.path, 'elsewhere'));
  symlinkSync(join(dir.path, 'elsewhere'), join(app, '.pixelforge'));
  expect(() => open()).toThrow(/is not a folder/);
});

test('keys saved for everything serve every app, and a key of the app comes first', () => {
  write('credentials.json', { figmaToken: 'figd_person' }, env.PIXELFORGE_HOME);
  const c = open();
  expect([c.figmaToken, c.keyFrom('figmaToken'), c.keyFrom('anthropicApiKey')]).toEqual(['figd_person', 'person', null]);
  c.setCredentials({ figmaToken: 'figd_app' });
  expect([c.figmaToken, c.keyFrom('figmaToken')]).toEqual(['figd_app', 'app']);
  expect(open({ more: { FIGMA_TOKEN: 'figd_env' } }).keyFrom('figmaToken')).toBe('environment');
  const { bridgeKey } = c;
  write('package.json', {}, join(dir.path, 'second'));
  expect(open({ from: join(dir.path, 'second') })).toMatchObject({ bridgeKey, figmaToken: 'figd_person' });
});

test('settings made before there was a folder for each app are taken over once', () => {
  write('settings.json', { permissions: ['write'], projectRoots: [app], allowedHosts: ['dev.test'] }, env.PIXELFORGE_HOME);
  const c = open();
  expect(c).toMatchObject({ imported: true, allowedHosts: ['dev.test'], asks: [], projectRoots: [expect.stringMatching(/shop$/)] });
  expect([...c.permissions]).toEqual(['write']);
  expect(open().imported).toBe(false);
  write('package.json', {}, join(dir.path, 'unrelated'));
  expect([...open({ from: join(dir.path, 'unrelated') }).permissions]).toEqual([]);
});

test('a fixed data folder is used as it is', () => {
  const data = join(dir.path, 'data');
  const c = open({ more: { PIXELFORGE_DATA: data } });
  c.update({ permissions: ['write'] });
  expect(c.dataDir).toBe(data);
  expect([...open({ more: { PIXELFORGE_DATA: data } }).permissions]).toEqual(['write']);
  expect(existsSync(join(app, '.pixelforge'))).toBe(false);
  chmodSync(data, 0o700);
});

test('the sources of PixelForge are never taken for an app', () => {
  write('package.json', { name: 'pixelforge' });
  write('package.json', { name: '@pixelforge/dashboard' }, join(app, 'apps/dashboard'));
  for (const from of [app, join(app, 'src'), join(app, 'apps/dashboard')]) expect(open({ from })).toMatchObject({ root: null, dataDir: env.PIXELFORGE_HOME });
  expect(existsSync(join(app, '.pixelforge'))).toBe(false);
  // Those this test belongs to included.
  expect(open({ from: fileURLToPath(new URL('..', import.meta.url)) }).root).toBe(null);
  // Someone who chooses them anyway gets what they chose.
  expect(open({ from: dir.path }).forProject(app)).toMatchObject({ root: expect.stringMatching(/shop$/), dataDir: expect.stringMatching(/shop\/\.pixelforge$/) });
});

test('a project that was chosen keeps its own data, and is found from above', () => {
  const plain = join(dir.path, 'work/plain');
  mkdirSync(plain, { recursive: true });
  const from = join(dir.path, 'work');
  expect(open({ from }).root).toBe(null);
  // Neither a package nor set up: chosen by a person is enough.
  const c = open({ from }).forProject(plain);
  expect(c).toMatchObject({ root: expect.stringMatching(/plain$/), dataDir: expect.stringMatching(/plain\/\.pixelforge$/), projectRoots: [expect.stringMatching(/plain$/)] });
  c.update({ maxIterations: 3 });
  expect(open({ from: app, adopt: false }).settings.maxIterations).not.toBe(3);

  rememberProject(env.PIXELFORGE_HOME, { root: c.root!, name: 'plain', framework: null });
  rememberProject(env.PIXELFORGE_HOME, { root: join(dir.path, 'gone'), name: null, framework: null });
  expect(knownProjects(env.PIXELFORGE_HOME)).toMatchObject([{ root: c.root, name: 'plain' }]);
  expect(statSync(join(env.PIXELFORGE_HOME, 'projects.json')).mode & 0o077).toBe(0);
  expect(open({ from, adopt: false })).toMatchObject({ root: c.root, settings: { maxIterations: 3 } });
  // It is no reason to leave another app.
  expect(open({ adopt: false }).root).toBe(null);
  expect(open().root).toMatch(/shop$/);
});
