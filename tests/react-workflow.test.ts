import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { page } from '../fixtures/product-card/page.ts';
import { describeRun, DevServers, rollback, Workflows, type WorkflowInput } from '../packages/agent-workflows/src/index.ts';
import { visualHarness } from './support/harness.ts';
import { htmlProject, writeFiles } from './support/project.ts';
import { tempDir } from './support/servers.ts';

// A Next.js project whose own scripts stand in for Next.js, TypeScript and Prettier: the workflow only sees what they say.
const FILE = 'src/components/ProductCard.tsx';
/** Serves a page only once its file is there, as Next.js does. */
const DEV = `import http from 'node:http'; import { existsSync, readFileSync } from 'node:fs';
const s = http.createServer((q, r) => {
  const font = q.url.startsWith('/fonts/') && existsSync('.' + q.url);
  if (font) return r.end(readFileSync('.' + q.url));
  if (process.env.SERVES !== 'no' && /^\\/pixelforge-preview\\/?$/.test(q.url) && existsSync('src/pages/pixelforge-preview.tsx')) return r.setHeader('content-type', 'text/html').end(readFileSync('page.html'));
  r.statusCode = q.url === '/' ? 200 : 404; r.end('');
}).listen(0, '127.0.0.1', () => console.log('- Local: http://127.0.0.1:' + s.address().port));`;
/** Refuses every use of the Button, the way tsc says it. */
const CHECK = `import { existsSync, readFileSync } from 'node:fs';
const lines = existsSync('${FILE}') ? readFileSync('${FILE}', 'utf8').split('\\n') : [];
lines.forEach((l, i) => { const c = l.indexOf('<Button'); if (c >= 0) { console.log('${FILE}(' + (i + 1) + ',' + (c + 2) + "): error TS2741: Property 'track' is missing."); process.exitCode = 2; } });`;
/** Puts a line on top, once: formatting what is formatted changes nothing. */
const PRETTIER = `#!/usr/bin/env node
let s = ''; process.stdin.on('data', (d) => { s += d; }).on('end', () => process.stdout.write(s.startsWith('/* tidy */') ? s : '/* tidy */\\n' + s));`;

let h: Awaited<ReturnType<typeof visualHarness>>;
let dir: ReturnType<typeof tempDir>;
let w: Workflows;
const make = (mayRun = true) => new Workflows({ store: h.store, designs: h.designs, tester: h.tester, devServers: new DevServers(), open: (d) => (/^https/.test(d) ? h.designs.open(d) : Promise.resolve(h.designs.get(d))), authorize: (p) => p, allowedHosts: [], mayRun: () => mayRun });
const run = async (o: Partial<WorkflowInput> = {}) => { const r = w.start({ design: 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1', project: dir.path, ...o }); await w.wait(r.id, 50_000); return describeRun(h.store, r.id); };
const code = () => readFileSync(join(dir.path, FILE), 'utf8');
const events = (id: string) => h.store.listEvents({ runId: id }).map((e) => e.message);
beforeAll(async () => { h = await visualHarness(); });
afterAll(() => h.close());
beforeEach(() => {
  dir = tempDir();
  htmlProject(dir.path, {
    'package.json': JSON.stringify({ dependencies: { next: '16', react: '19' }, devDependencies: { prettier: '3' }, scripts: { dev: 'node dev.mjs', typecheck: 'node check.mjs' } }),
    'node_modules/react/package.json': '{"version":"19.2.0"}', 'node_modules/.bin/prettier': PRETTIER, 'dev.mjs': DEV, 'check.mjs': CHECK, 'page.html': page({ tagged: true }), 'tsconfig.json': '{}',
    'src/pages/index.tsx': "import { Button } from '../components/Button';\nexport default function Home() { return <Button variant=\"Primary\" size=\"Large\">Go</Button>; }\n",
    'src/components/Button.tsx': "export function Button({ variant, size, children }: { variant: 'Primary'; size: 'Large'; children: string }) { return <button className={variant + size}>{children}</button>; }\n",
  });
  chmodSync(join(dir.path, 'node_modules/.bin/prettier'), 0o755);
  w = make();
});
afterEach(async () => { await w.close(); dir.remove(); });

test('what the type check refuses is written again without the component it refused', async () => {
  const r = await run();
  expect(r).toMatchObject({ status: 'completed', verdict: 'pass', component: { file: FILE }, projectCheck: { script: 'typecheck', ok: true, errors: [] } });
  expect(events(r.runId).filter((m) => /typecheck|again/.test(m))).toEqual([
    expect.stringMatching(/^"typecheck" found an error in the new code: src\/components\/ProductCard\.tsx:\d+ TS2741: Property 'track' is missing\.$/),
    'Writing it again without Button where the check refused it', '"typecheck" passed',
  ]);
  expect(code()).not.toMatch(/Button['"]?;?$|<Button/m);
  expect(code()).toContain('Add to cart');
  // Formatted, without the names for the comparison, and nothing temporary is left.
  expect(code().startsWith('/* tidy */\n')).toBe(true);
  expect(code()).not.toContain('data-pixelforge');
  expect(readdirSync(join(dir.path, 'src/pages'))).toEqual(['index.tsx']);
  // The same design again starts from the first draft, and may replace what it left itself.
  const finished = code();
  expect(await run()).toMatchObject({ status: 'completed', verdict: 'pass' });
  expect(code()).toBe(finished);
  for (const c of describeRun(h.store, r.runId).undo) rollback(h.store, c, () => {});
  expect(existsSync(join(dir.path, FILE))).toBe(false);
  expect(readdirSync(join(dir.path, 'src/components'))).toEqual(['Button.tsx']);
  await run();
  writeFileSync(join(dir.path, FILE), `${finished}// mine`);
  expect(await run()).toMatchObject({ status: 'failed', stage: 'implement', error: expect.stringContaining('already exists') });
  expect(code()).toBe(`${finished}// mine`);
}, 60_000);

test('a component that the check accepts stays, and an error elsewhere in the project is not blamed on it', async () => {
  writeFileSync(join(dir.path, 'check.mjs'), "console.log('src/pages/old.tsx(1,1): error TS1: No.'); process.exitCode = 2;");
  const r = await run();
  expect(r).toMatchObject({ status: 'completed', projectCheck: { ok: false, inNewFiles: [] } });
  expect(events(r.runId)).toContain('"typecheck" failed, but not in the new files');
  expect(code()).toMatch(/<Button .*>Add to cart<\/Button>/);
}, 60_000);

test('without the right to run commands, nothing is formatted', async () => {
  await w.close();
  w = make(false);
  await run();
  expect(code()).not.toContain('/* tidy */');
}, 60_000);

test('a server that does not show the new page is named as the reason, and the work is kept', async () => {
  writeFiles(dir.path, { 'dev.mjs': DEV.replace("process.env.SERVES !== 'no'", 'false') });
  const r = await run();
  expect(r).toMatchObject({ status: 'failed', stage: 'execute', error: expect.stringMatching(/does not serve the page that shows the new component: .*\/pixelforge-preview.* answers HTTP 404/) });
  expect(existsSync(join(dir.path, FILE))).toBe(true);
  // Once it does, the run goes on from there.
  writeFiles(dir.path, { 'dev.mjs': DEV });
  w.resume(r.runId);
  await w.wait(r.runId, 50_000);
  expect(describeRun(h.store, r.runId)).toMatchObject({ status: 'completed', verdict: 'pass' });
  expect(code()).not.toContain('data-pixelforge');
}, 60_000);
