import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { countLines, Since } from '../packages/project-analyzer/src/index.ts';
import { writeFiles } from './support/project.ts';
import { tempDir } from './support/servers.ts';

const files = { '.gitignore': '*.log\n', 'src/a.ts': 'one\ntwo\nthree\n', 'src/b.ts': 'b\n', 'src/busy.ts': 'x\n', 'src/gone.ts': '1\n2\n' };
function project(git: boolean) {
  const dir = tempDir();
  onTestFinished(() => dir.remove());
  // The app is one of several in its repository.
  const root = join(dir.path, 'apps/web');
  mkdirSync(root, { recursive: true });
  writeFiles(root, files);
  const run = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir.path, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }, encoding: 'utf8' });
  if (git) { run('init', '-q'); run('add', '.'); run('commit', '-qm', 'Start'); }
  return { root, run, write: (f: string, t: string | Buffer) => writeFileSync(join(root, f), t) };
}

test('lines are counted as they stand, not as a set', () => {
  expect(countLines('a\nb\nc\n', 'a\nc\nd\ne\n')).toEqual({ added: 2, removed: 1 });
  expect(countLines('', 'a\nb\n')).toEqual({ added: 2, removed: 0 });
  expect(countLines('a\nb\n', '')).toEqual({ added: 0, removed: 2 });
  expect(countLines('a\nb', 'b\na')).toEqual({ added: 1, removed: 1 });
  expect(countLines('same\r\n', 'same\n')).toEqual({ added: 0, removed: 0 });
  // Too long to put in order: what moved counts as the same, what is new does not.
  const long = (from: number) => Array.from({ length: 3000 }, (_, i) => `line ${from + i}`).join('\n');
  expect(countLines(`x\n${long(0)}\ny`, `y\n${long(1000)}\nx`)).toEqual({ added: 1000, removed: 1000 });
});

test('only what changed since then counts, not what was being worked on before', async () => {
  const { root, run, write } = project(true);
  write('src/busy.ts', 'x\nmine, not committed\n');
  write('src/draft.ts', 'draft\n');
  const s = await Since.start(root);
  expect(s.dirty.toSorted()).toEqual(['src/busy.ts', 'src/draft.ts']);
  const all = ['src/a.ts', 'src/b.ts', 'src/busy.ts', 'src/draft.ts', 'src/gone.ts', 'src/new.ts', 'debug.log', 'src'];
  expect(await s.look(all)).toEqual({ changed: [], same: ['src/a.ts', 'src/b.ts', 'src/busy.ts', 'src/draft.ts', 'src/gone.ts', 'src/new.ts'] });

  write('src/a.ts', 'one\n2\nthree\nfour\n');
  write('src/busy.ts', 'x\nmine, not committed\nand this\n');
  write('src/new.ts', 'n\n');
  write('debug.log', 'noise');
  rmSync(join(root, 'src/gone.ts'));
  const changed = [
    { path: 'src/a.ts', change: 'changed', added: 2, removed: 1 }, { path: 'src/busy.ts', change: 'changed', added: 1, removed: 0 },
    { path: 'src/gone.ts', change: 'deleted', added: 0, removed: 2 }, { path: 'src/new.ts', change: 'added', added: 1, removed: 0 },
  ];
  expect((await s.look(all)).changed).toEqual(changed);
  // A commit in between changes nothing about what is different.
  run('add', '-A');
  run('commit', '-qm', 'Done');
  expect((await s.look(all)).changed).toEqual(changed);
  write('src/a.ts', files['src/a.ts']);
  expect((await s.look(['src/a.ts'])).same).toEqual(['src/a.ts']);

  // Another process knows the commit, and which files it cannot say more about.
  const later = Since.from(root, s.head, s.dirty);
  expect((await later.look(['src/busy.ts', 'src/new.ts', 'src/a.ts']))).toEqual({ changed: [{ path: 'src/busy.ts', change: 'changed', added: null, removed: null }, changed[3]], same: ['src/a.ts'] });
  write('src/b.ts', Buffer.from([0, 1, 2, 0]));
  expect((await s.look(['src/b.ts'])).changed).toEqual([{ path: 'src/b.ts', change: 'changed', added: null, removed: null }]);
  expect(run('status', '--porcelain')).toContain('src/a.ts');
});

test('it works without git too', async () => {
  const { root, write } = project(false);
  const s = await Since.start(root);
  expect([s.head, s.dirty]).toEqual([null, []]);
  write('src/a.ts', 'one\nthree\n');
  write('src/new.ts', 'n\n');
  expect(await s.look(['src/a.ts', 'src/b.ts', 'src/new.ts'])).toEqual({ changed: [{ path: 'src/a.ts', change: 'changed', added: 0, removed: 1 }, { path: 'src/new.ts', change: 'added', added: 1, removed: 0 }], same: ['src/b.ts'] });
});
