import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'vitest';
import { watchProject, type WatchBy } from '../packages/project-analyzer/src/index.ts';
import { writeFiles } from './support/project.ts';
import { tempDir } from './support/servers.ts';

// A single watch over everything only exists on macOS and Windows.
const WAYS: WatchBy[] = [...(process.platform === 'linux' ? [] : ['tree' as const]), 'folders', 'looking'];
describe.concurrent.each(WAYS)('a project watched by %s', (by) => {
  test('says which files changed, also in new folders, and nothing about what is built or installed', async ({ expect, onTestFinished }) => {
    const dir = tempDir();
    writeFiles(dir.path, { 'package.json': '{}', 'src/a.ts': '1', 'src/old/b.ts': '1', 'node_modules/x/index.js': '1', '.next/cache.js': '1', 'dist/out.js': '1', '.pixelforge/settings.json': '{}' });
    const seen: string[] = [];
    const calls: string[][] = [];
    const stop = watchProject(dir.path, (files) => { seen.push(...files); calls.push(files); }, by, 300);
    onTestFinished(() => { stop(); dir.remove(); });
    const wait = { timeout: 9000, interval: 50 };
    // macOS still reports what happened just before.
    await new Promise((r) => { setTimeout(r, 500); });
    seen.length = 0;

    writeFileSync(join(dir.path, 'src/a.ts'), '22');
    await expect.poll(() => seen, wait).toContain('src/a.ts');
    seen.length = calls.length = 0;

    for (const f of ['node_modules/x/index.js', '.next/cache.js', 'dist/out.js', '.pixelforge/settings.json']) writeFileSync(join(dir.path, f), 'later');
    mkdirSync(join(dir.path, 'src/new/deep'), { recursive: true });
    writeFileSync(join(dir.path, 'src/new/deep/c.ts'), '1');
    await expect.poll(() => seen, wait).toContain('src/new/deep/c.ts');
    writeFileSync(join(dir.path, 'src/new/deep/c.ts'), '4444');
    rmSync(join(dir.path, 'src/old/b.ts'));
    await expect.poll(() => seen, wait).toContain('src/old/b.ts');
    renameSync(join(dir.path, 'src/a.ts'), join(dir.path, 'src/z.ts'));
    await expect.poll(() => seen, wait).toEqual(expect.arrayContaining(['src/a.ts', 'src/z.ts']));
    expect(seen.filter((f) => /node_modules|\.next|dist|\.pixelforge/.test(f))).toEqual([]);

    // Gone and made again, a folder is still seen.
    rmSync(join(dir.path, 'src/new'), { recursive: true });
    await expect.poll(() => seen.filter((f) => f.startsWith('src/new')).length, wait).toBeGreaterThan(1);
    await new Promise((r) => { setTimeout(r, 400); });
    mkdirSync(join(dir.path, 'src/new'));
    await new Promise((r) => { setTimeout(r, 100); });
    writeFileSync(join(dir.path, 'src/new/again.ts'), '1');
    await expect.poll(() => seen, wait).toContain('src/new/again.ts');

    stop();
    calls.length = 0;
    writeFileSync(join(dir.path, 'src/z.ts'), 'after');
    await new Promise((r) => { setTimeout(r, 500); });
    expect(calls).toEqual([]);
  }, 60_000);
});
