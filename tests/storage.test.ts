import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Store } from '../packages/storage/src/index.ts';
import { tempDir } from './support/servers.ts';

let dir: ReturnType<typeof tempDir>;
let store: Store;
beforeEach(() => { dir = tempDir(); store = new Store(dir.path); });
afterEach(() => { store.close(); dir.remove(); });
const art = (s: string) => store.addArtifact({ data: Buffer.from(s), mime: 'image/png', kind: 'screenshot' });

test('equal content is stored once and privately', () => {
  const [a, b] = [art('same'), art('same')];
  expect(a.id).not.toBe(b.id);
  expect(a.path).toBe(b.path);
  expect(statSync(a.path).mode & 0o077).toBe(0);
});

test('a baseline changes only through approval, and history is kept', () => {
  const env = 'chromium';
  const one = store.proposeBaseline({ name: 'home', environment: env, artifactId: art('1').id });
  expect(store.approvedBaseline('home', env)).toBeUndefined();
  store.approveBaseline(one.id);
  const two = store.proposeBaseline({ name: 'home', environment: env, artifactId: art('2').id });
  expect(store.approvedBaseline('home', env)?.id).toBe(one.id);
  expect(store.approveBaseline(two.id).superseded?.id).toBe(one.id);
  expect(store.listBaselines('home').map((b) => [b.version, b.status])).toEqual([[1, 'superseded'], [2, 'approved']]);
  expect(() => store.approveBaseline(one.id)).toThrow('already superseded');
});

test('finished sessions accept nothing more', () => {
  const s = store.createSession({});
  expect([store.addIteration(s.id, {}, 'a').number, store.addIteration(s.id, {}, 'b').number]).toEqual([1, 2]);
  store.setSessionStatus(s.id, 'cancelled');
  expect(() => store.addIteration(s.id, {}, 'c')).toThrow('is cancelled');
  expect(() => store.setSessionStatus(s.id, 'completed')).toThrow('is cancelled');
});

test('one fix at a time is at work in a project, and none changes after its end', () => {
  const dir = tempDir();
  const [a, b] = [new Store(dir.path), new Store(dir.path)];
  try {
    const [x, y] = [a.createFix('run:1', { n: 1 }, 1), b.createFix('run:1', { n: 2 }, 2)];
    expect(a.claimFix(x.id)).toBe(true);
    expect(b.claimFix(y.id)).toBe(false);
    expect(b.updateFix(y.id, { input: { n: 3 } }, ['running'])).toBe(false);
    expect(b.updateFix(y.id, { input: { n: 3 } }, ['queued'])).toBe(true);
    expect(a.updateFix(x.id, { status: 'done' }, ['running'])).toBe(true);
    expect(a.updateFix(x.id, { status: 'failed' }, ['running'])).toBe(false);
    expect(b.claimFix(y.id)).toBe(true);
    expect(a.listFixes({ source: 'run:1' }).map((f) => [f.id, f.status, f.input])).toEqual([[y.id, 'running', { n: 3 }], [x.id, 'done', { n: 1 }]]);
    expect(a.listFixes({ open: true }).map((f) => f.id)).toEqual([y.id]);
  } finally { a.close(); b.close(); dir.remove(); }
});

test('data outlives the process', () => {
  const s = store.createSession({ goal: 'x' });
  store.cachePut('k', Buffer.from('v'), 'application/json');
  store.close();
  store = new Store(dir.path);
  expect(store.getSession(s.id).meta).toEqual({ goal: 'x' });
  expect(store.cacheGet('k')?.mime).toBe('application/json');
});

test('changes are counted by what they are about, whichever connection makes them', () => {
  const other = new Store(dir.path);
  const seen = (f: () => void) => { const before = store.marks(); f(); const now = store.marks(); return Object.keys(now).filter((k) => now[k as keyof typeof now] !== before[k as keyof typeof now]).sort(); };
  const session = other.createSession({});
  expect(seen(() => { other.createSession({}); })).toEqual(['sessions']);
  expect(seen(() => { other.addArtifact({ data: Buffer.from('{}'), mime: 'application/json', kind: 'report', sessionId: session.id }); })).toEqual(['reports', 'stored']);
  expect(seen(() => { other.addArtifact({ data: Buffer.from('{}'), mime: 'application/json', kind: 'plugin-snapshot' }); })).toEqual(['snapshots', 'stored']);
  let run = '';
  expect(seen(() => { run = other.createRun(session.id, {}).id; })).toEqual(['runs']);
  expect(seen(() => { other.requestApproval(run, 'Change it', {}); })).toEqual(['runs']);
  // Looking changes nothing.
  expect(seen(() => { other.listRuns(5); other.listSessions(5); other.usage(); other.recentArtifacts('report', 5); })).toEqual([]);
  other.close();
});

test('several processes can open new data at the same moment', async () => {
  const from = fileURLToPath(new URL('../packages/storage/src/index.ts', import.meta.url));
  const child = `const { Store } = await import(${JSON.stringify(from)}); process.stdout.write('ready ');
    await new Promise((r) => process.stdin.once('data', r));
    try { new Store(process.argv[1]).close(); process.stdout.write('opened'); } catch (e) { process.stdout.write(e.message); } process.exit(0);`;
  const dir = tempDir();
  try {
    // By chance, one time was often enough without a mistake.
    for (let i = 0; i < 4; i++) {
      const kids = Array.from({ length: 6 }, () => {
        const c = spawn(process.execPath, ['--input-type=module', '-e', child, join(dir.path, String(i))], { stdio: ['pipe', 'pipe', 'ignore'] });
        let out = '';
        const ready = new Promise<void>((r) => { c.stdout.on('data', (d) => { out += String(d); r(); }); });
        return { c, ready, said: new Promise<string>((r) => { c.on('close', () => r(out)); }) };
      });
      await Promise.all(kids.map((k) => k.ready));
      for (const k of kids) k.c.stdin.write('go');
      expect(await Promise.all(kids.map((k) => k.said))).toEqual(kids.map(() => 'ready opened'));
    }
  } finally { dir.remove(); }
}, 30_000);
