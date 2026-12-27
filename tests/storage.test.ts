import { statSync } from 'node:fs';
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

test('data outlives the process', () => {
  const s = store.createSession({ goal: 'x' });
  store.cachePut('k', Buffer.from('v'), 'application/json');
  store.close();
  store = new Store(dir.path);
  expect(store.getSession(s.id).meta).toEqual({ goal: 'x' });
  expect(store.cacheGet('k')?.mime).toBe('application/json');
});
