import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { applyChanges, DevServers, fileSha, rollback } from '../packages/agent-workflows/src/index.ts';
import { Store } from '../packages/storage/src/index.ts';
import { tempDir } from './support/servers.ts';

let dir: ReturnType<typeof tempDir>;
let data: ReturnType<typeof tempDir>;
let store: Store;
const read = (f: string) => readFileSync(join(dir.path, f), 'utf8');
beforeEach(() => { dir = tempDir(); data = tempDir(); store = new Store(data.path); writeFileSync(join(dir.path, 'a.css'), 'a { color: red; }'); });
afterEach(() => { store.close(); dir.remove(); data.remove(); });

test('changes apply together and roll back exactly', () => {
  const r = applyChanges(store, dir.path, [{ path: 'a.css', edits: [{ oldText: 'red', newText: '$& blue' }] }, { path: 'src/new/b.css', content: 'b' }]);
  expect(r.files.map((f) => f.action)).toEqual(['modified', 'created']);
  expect(read('a.css')).toBe('a { color: $& blue; }');
  expect(rollback(store, r.checkpoint, () => {})).toEqual({ restored: ['a.css'], removed: ['src/new/b.css'] });
  expect(read('a.css')).toBe('a { color: red; }');
  expect(existsSync(join(dir.path, 'src/new/b.css'))).toBe(false);
});
test('one bad change means nothing is written', () => {
  expect(() => applyChanges(store, dir.path, [{ path: 'b.css', content: 'b' }, { path: 'a.css', edits: [{ oldText: 'missing', newText: '' }] }])).toThrow('matches 0 places');
  expect(existsSync(join(dir.path, 'b.css'))).toBe(false);
});
test('an existing file is not replaced blindly, nor a later edit undone', () => {
  expect(() => applyChanges(store, dir.path, [{ path: 'a.css', content: 'x' }])).toThrow('already exists');
  const r = applyChanges(store, dir.path, [{ path: 'a.css', edits: [{ oldText: 'red', newText: 'blue' }] }]);
  writeFileSync(join(dir.path, 'a.css'), 'edited by hand');
  expect(() => rollback(store, r.checkpoint, () => {})).toThrow('Edited or removed since');
  expect(read('a.css')).toBe('edited by hand');
});
test('a picture is replaced only if it is known, and comes back byte by byte', () => {
  const [old, now] = [Buffer.from([0x89, 0x50, 0xff, 0x00, 0xfe]), Buffer.from([0x89, 0x50, 0x01])];
  writeFileSync(join(dir.path, 'a.png'), old);
  const artifact = store.addArtifact({ data: now, mime: 'image/png', kind: 'asset' }).id;
  expect(() => applyChanges(store, dir.path, [{ path: 'a.png', artifact }])).toThrow('already exists with other content');
  const r = applyChanges(store, dir.path, [{ path: 'a.png', artifact, expectedSha256: fileSha(dir.path, 'a.png') }]);
  expect(readFileSync(join(dir.path, 'a.png')).equals(now)).toBe(true);
  rollback(store, r.checkpoint, () => {});
  expect(readFileSync(join(dir.path, 'a.png')).equals(old)).toBe(true);
});
test.each(['../x', '/etc/x', '.env', '.env.local', 'a/../.git/config', 'node_modules/x/i.js', 'pnpm-lock.yaml', 'link/x'])('refuses %s', (path) => {
  const out = tempDir();
  mkdirSync(join(dir.path, 'a'));
  symlinkSync(out.path, join(dir.path, 'link'));
  expect(() => applyChanges(store, dir.path, [{ path, content: 'x' }])).toThrow(expect.objectContaining({ code: 'path_not_allowed' }));
  out.remove();
});

test('runs a script, hides credentials from it and stops it', async () => {
  writeFileSync(join(dir.path, 's.mjs'), `import h from 'node:http'; const s = h.createServer((q, r) => r.end(String(process.env.FIGMA_TOKEN))).listen(0, '127.0.0.1', () => console.log('ready http://localhost:' + s.address().port + '/'));`);
  writeFileSync(join(dir.path, 'package.json'), '{"scripts":{"dev":"node s.mjs","bad":"node -e \\"process.exit(3)\\""}}');
  process.env['FIGMA_TOKEN'] = 'secret';
  const d = new DevServers();
  const scripts = { dev: 'node s.mjs', bad: '' };
  const s = await d.start({ projectRoot: dir.path, script: 'dev', scripts, packageManager: 'npm' });
  delete process.env['FIGMA_TOKEN'];
  expect(await (await fetch(s.url)).text()).toBe('undefined');
  await d.stop(s.id);
  await expect(fetch(s.url)).rejects.toThrow();
  await expect(d.start({ projectRoot: dir.path, script: 'bad', scripts, packageManager: 'npm' })).rejects.toMatchObject({ code: 'dev_server_failed' });
  await expect(d.start({ projectRoot: dir.path, script: 'dev; rm -rf /', scripts, packageManager: 'npm' })).rejects.toMatchObject({ code: 'script_not_found' });
});

// Linux refuses the second one: a server on every address has the port for itself there.
const SHARED: [string, { host: string; ipv6Only?: boolean }][] = [['on another kind of address', { host: '::1', ipv6Only: true }], ...(process.platform === 'linux' ? [] : [['on every address', { host: '::' }] as [string, { host: string }]])];
test.each(SHARED)('is not misled by a server that shares its port %s', async (_, where) => {
  const port = 3009;
  const other = createServer((_, r) => r.end('other'));
  await new Promise<void>((ok, bad) => { other.once('error', bad); other.listen({ port, ...where }, ok); });
  writeFileSync(join(dir.path, 'mine.mjs'), `import h from 'node:http'; h.createServer((q, r) => r.end('mine')).listen(${port}, '127.0.0.1', () => console.log('http://localhost:${port}/'));`);
  const scripts = { dev: 'node mine.mjs' };
  writeFileSync(join(dir.path, 'package.json'), JSON.stringify({ scripts }));
  const d = new DevServers();
  try {
    const s = await d.start({ projectRoot: dir.path, script: 'dev', scripts, packageManager: 'npm' });
    expect(await (await fetch(s.url)).text()).toBe('mine');
    await d.stop(s.id);
  } finally { other.close(); }
});

test('uses the server that already runs for a project, and leaves it running', async () => {
  const mine = createServer((_, r) => r.end('mine')).listen(0, '127.0.0.1');
  await new Promise((r) => mine.once('listening', r));
  const url = `http://127.0.0.1:${(mine.address() as AddressInfo).port}/`;
  writeFileSync(join(dir.path, 'again.mjs'), `console.error('Error: Found another Vite dev process for this project at ${url} (PID 1).'); process.exit(1);`);
  writeFileSync(join(dir.path, 'taken.mjs'), `console.error('Error: Port in use: ${url}'); setTimeout(() => process.exit(1), 700);`);
  const scripts = { dev: 'node again.mjs', other: 'node taken.mjs' };
  writeFileSync(join(dir.path, 'package.json'), JSON.stringify({ scripts }));
  const d = new DevServers();
  const s = await d.start({ projectRoot: dir.path, script: 'dev', scripts, packageManager: 'npm' });
  expect(s).toMatchObject({ url, reused: true });
  await d.stop(s.id);
  expect(await (await fetch(url)).text()).toBe('mine');
  // Next.js first names the port it tried itself, and says where the other one is and what it serves.
  const next = (folder: string) => `console.log('- Local: http://localhost:1'); console.error(${JSON.stringify(`⨯ Another next dev server is already running.\n\n- Local:        ${url}\n- PID:          1\n- Dir:          ${folder}`)}); process.exit(1);`;
  writeFileSync(join(dir.path, 'again.mjs'), next(join(dir.path, 'apps/web')));
  expect(await d.start({ projectRoot: dir.path, script: 'dev', scripts, packageManager: 'npm' })).toMatchObject({ url, reused: true });
  await d.stopAll();
  writeFileSync(join(dir.path, 'again.mjs'), next('/somewhere/else'));
  await expect(d.start({ projectRoot: dir.path, script: 'dev', scripts, packageManager: 'npm' })).rejects.toMatchObject({ code: 'dev_server_failed', message: expect.stringContaining('It belongs to /somewhere/else') });
  // Someone else's server on the wanted port is not this project.
  await expect(d.start({ projectRoot: dir.path, script: 'other', scripts, packageManager: 'npm' })).rejects.toMatchObject({ code: 'dev_server_failed' });
  mine.close();
});
