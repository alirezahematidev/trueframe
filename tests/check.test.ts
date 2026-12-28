import { chmodSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { DraftSources, findFormatter, format, readErrors, refused } from '../packages/agent-workflows/src/index.ts';
import { ProjectFiles } from '../packages/project-analyzer/src/index.ts';
import { writeFiles } from './support/project.ts';
import { tempDir } from './support/servers.ts';

let dir: ReturnType<typeof tempDir>;
beforeEach(() => { dir = tempDir(); });
afterEach(() => dir.remove());

describe('errors of a type check', () => {
  const files = ['apps/shop/src/a/card.tsx'];
  test.each<[string, string, object[]]>([
    ['TypeScript, from the root', "apps/shop/src/a/card.tsx(3,7): error TS2322: Type 'x' is not assignable.\n  Because of this.", [{ line: 3, column: 7, message: "TS2322: Type 'x' is not assignable." }]],
    ['TypeScript, from the package', 'src/a/card.tsx(3,7): error TS1: No.', [{ line: 3, column: 7, message: 'TS1: No.' }]],
    ['TypeScript with colours off and pretty on', 'apps/shop/src/a/card.tsx:3:7 - error TS1: No.', [{ line: 3, column: 7, message: 'TS1: No.' }]],
    ['svelte-check', '/home/me/apps/shop/src/a/card.tsx:3:7\nError: No.', [{ line: 3, column: 7, message: 'No.' }]],
    ['another file', 'apps/shop/src/b/card.tsx(3,7): error TS1: No.', []],
    ['a file whose name only ends the same', 'apps/shop/src/a/bigcard.tsx(3,7): error TS1: No.', []],
    ['the same twice', 'src/a/card.tsx(3,7): error TS1: No.\nsrc/a/card.tsx(3,7): error TS1: No.', [{ line: 3, column: 7, message: 'TS1: No.' }]],
    ['no error', 'Found 0 errors.', []],
  ])('%s', (_, output, want) => {
    expect(readErrors(output, files)).toEqual(want.map((w) => ({ file: files[0], ...w })));
  });
});

test('an error is put down to the component it is in, or that its import brings', () => {
  const lines = [
    "import { Button } from '../ui/button';",
    "import { Row } from '../ui/row';",
    'export const Card = () => (',
    '  <div data-pixelforge-node="1:1">',
    '    <Row data-pixelforge-node="1:2"><Button kind="x" data-pixelforge-node="1:3">Pay</Button></Row>',
    '    <p title={1}>Text</p>',
    '  </div>',
    ');',
  ];
  writeFiles(dir.path, { 'src/card.tsx': lines.join('\n') });
  const src = new DraftSources(dir.path, ['src/card.tsx']);
  const reused = [{ nodeId: '1:2', component: 'Row', file: 'ui/row.tsx' }, { nodeId: '1:3', component: 'Button', file: 'ui/button.tsx' }];
  const at = (line: number, part: string) => [{ file: 'src/card.tsx', line, column: lines[line - 1]!.indexOf(part) + 1, message: 'no' }];
  expect([...refused(src, at(5, 'kind='), reused)]).toEqual(['1:3']);
  expect([...refused(src, at(5, 'Row data'), reused)]).toEqual(['1:2']);
  expect([...refused(src, at(1, 'Button'), reused)]).toEqual(['1:3']);
  // Its own markup is nobody else's mistake.
  expect([...refused(src, at(6, 'title'), reused)]).toEqual([]);
});

describe('the formatter of the project', () => {
  const tool = (body: string) => `#!/usr/bin/env node\nlet s = ''; process.stdin.on('data', (d) => { s += d; }).on('end', () => { ${body} });\n`;
  const project = (body: string, extra: Record<string, string> = { '.prettierrc': '{}' }) => {
    writeFiles(dir.path, { 'package.json': '{}', 'node_modules/.bin/prettier': tool(body), ...extra });
    chmodSync(join(dir.path, 'node_modules/.bin/prettier'), 0o755);
    return findFormatter(new ProjectFiles(dir.path), '');
  };
  test('is used only when the project has set it up', () => {
    expect(project('', {})).toBeNull();
    expect(project('')).toMatchObject({ name: 'prettier', cwd: realpathSync(dir.path) });
    dir.remove();
    writeFiles(dir.path, { 'package.json': '{"devDependencies":{"prettier":"3"}}' });
    expect(findFormatter(new ProjectFiles(dir.path), '')).toBeNull();
  });
  test('is given the text and its path, and files it does not know stay as they are', async () => {
    const f = project("process.stdout.write(s.replace(/;/g, '') + '// ' + process.argv.at(-1).split('/').pop())")!;
    const r = await format(f, dir.path, [{ path: 'a.tsx', content: 'x;' }, { path: 'b.png', content: ';' }]);
    expect(r).toEqual({ files: [{ path: 'a.tsx', content: 'x// a.tsx' }, { path: 'b.png', content: ';' }], problem: null });
  });
  test.each([['fails', "console.error('bad settings'); process.exitCode = 2", 'bad settings'], ['says nothing', '', 'it gave nothing back']])('one that %s changes nothing', async (_, body, why) => {
    const r = await format(project(body)!, dir.path, [{ path: 'a.tsx', content: 'x;' }]);
    expect(r).toEqual({ files: [{ path: 'a.tsx', content: 'x;' }], problem: why });
  });
});
