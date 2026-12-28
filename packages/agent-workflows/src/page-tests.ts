import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { BrowserRunner } from '@pixelforge/browser-runner';
import { CoreClient } from '@pixelforge/core-client';
import { DesignSource } from '@pixelforge/design-source';
import { inspectProject, ProjectFiles } from '@pixelforge/project-analyzer';
import { PixelForgeError } from '@pixelforge/shared-types';
import { Store } from '@pixelforge/storage';
import { VisualTester } from '@pixelforge/visual-testing';
import { z } from 'zod';
import { DevServers } from './dev-server.ts';
import { serveFolder } from './static-server.ts';

/** Everything lives in the project, so that baselines are reviewed and versioned like code. */
export const TESTS_DIR = 'pixelforge';
const SIZE = /^(\d{2,4})x(\d{2,5})$/;
const size = z.string().regex(SIZE, 'must be a width and height such as 1280x800');
const look = {
  sizes: z.array(size).min(1).max(10).optional().describe('Window sizes, such as "1280x800"'),
  colorScheme: z.enum(['light', 'dark']).optional(),
  maxVisibleDifferencePercent: z.number().min(0).max(100).optional().describe('How much may visibly differ from the baseline. Default: 0.'),
  mask: z.array(z.string().min(1)).max(50).optional().describe('CSS selectors of what differs on each visit, such as pictures from a CMS. They are covered with a flat colour, so only their place and size are compared.'),
};
export const PageTests = z.strictObject({
  $schema: z.string().optional(),
  start: z.string().min(1).optional().describe('package.json script that serves the site. It is stopped afterwards.'),
  url: z.url({ protocol: /^https?$/ }).optional().describe('Where the site runs. Not needed if the script prints its address, or for plain HTML.'),
  browser: z.enum(['chromium', 'firefox', 'webkit']).default('chromium'),
  scale: z.number().min(0.5).max(4).default(1).describe('Device pixel ratio'),
  ...look,
  pages: z.array(z.strictObject({
    name: z.string().max(80).regex(/^[a-z0-9][a-z0-9_-]*$/i, 'may only have letters, digits, - and _'),
    path: z.string().startsWith('/').describe('Address of the page within the site'),
    rootSelector: z.string().min(1).optional().describe('Test this element instead of the whole window'),
    waitForSelector: z.string().min(1).optional(),
    scrollY: z.number().int().min(0).optional(),
    device: z.enum(['phone', 'desktop']).optional().describe('"phone": open it as a phone would, for apps that send phones another page'),
    ...look,
  })).min(1).max(200),
}).refine((c) => new Set(c.pages.map((p) => p.name.toLowerCase())).size === c.pages.length, { message: 'Two pages have the same name', path: ['pages'] });
export type PageTests = z.infer<typeof PageTests>;

export interface PageTestResult {
  name: string;
  size: string;
  /** `new`: there is no baseline for this environment. `error`: the page could not be captured. */
  status: 'pass' | 'fail' | 'new' | 'error';
  message: string | null;
  /** File name of the baseline. Engines and platforms draw differently, so each has its own. */
  baseline: string | null;
  visibleDifferencePercent: number | null;
  limit: number;
  stable: boolean;
  warnings: string[];
}

const EXAMPLE = '{ "start": "dev", "sizes": ["1280x800", "390x844"], "pages": [{ "name": "home", "path": "/" }] }';

function folders(project: string) {
  const root = existsSync(project) ? realpathSync(project) : '';
  if (!root) throw new PixelForgeError('project_not_found', `${project} does not exist`);
  const dir = join(root, TESTS_DIR);
  // A linked folder would make this read and write somewhere else.
  for (const d of [dir, join(dir, 'baselines'), join(dir, 'results')]) if (existsSync(d) && realpathSync(d) !== d) throw new PixelForgeError('path_not_allowed', `${d} leads somewhere else through a link`);
  return { root, dir, baselines: join(dir, 'baselines'), results: join(dir, 'results') };
}
export function loadPageTests(project: string): PageTests {
  const file = join(folders(project).dir, 'tests.json');
  if (!existsSync(file)) throw new PixelForgeError('no_tests', `${file} does not exist`, `Create it, for example with: ${EXAMPLE}`);
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new PixelForgeError('bad_tests', `${file} is not valid JSON: ${(e as Error).message}`); }
  const r = PageTests.safeParse(raw);
  if (!r.success) throw new PixelForgeError('bad_tests', `${file}: ${z.prettifyError(r.error)}`);
  return r.data;
}
function pick<T extends { name: string }>(all: T[], only: string[] | undefined): T[] {
  const missing = only?.filter((n) => !all.some((x) => x.name === n)) ?? [];
  if (missing.length) throw new PixelForgeError('unknown_test', `There is no page called ${missing.join(', ')}`, `Known: ${[...new Set(all.map((x) => x.name))].join(', ')}`);
  return only ? all.filter((x) => only.includes(x.name)) : all;
}

/**
 * Compares the project's pages with their baselines. Never changes a baseline. Personal settings and
 * stored designs play no part, so that the result is the same on every machine of one kind.
 */
export async function runPageTests(o: { project: string; only?: string[] | undefined; allowedHosts?: string[]; onResult?: (r: PageTestResult) => void; signal?: AbortSignal }): Promise<{ passed: boolean; results: PageTestResult[]; report: string }> {
  const at = folders(o.project);
  const config = loadPageTests(at.root);
  const pages = pick(config.pages, o.only);
  mkdirSync(at.results, { recursive: true });
  writeFileSync(join(at.results, '.gitignore'), '*\n');

  const data = mkdtempSync(join(tmpdir(), 'pixelforge-tests-'));
  const [core, store, browser, servers] = [new CoreClient(), new Store(data), new BrowserRunner(), new DevServers()];
  const tester = new VisualTester({ core, store, browser, designs: new DesignSource({ core, store }) });
  const stop = () => servers.stopAll();
  o.signal?.addEventListener('abort', stop);
  let site: { url: string; close(): Promise<void> } | null = null;
  try {
    if (config.start) {
      const profile = inspectProject(new ProjectFiles(at.root));
      const s = await servers.start({ projectRoot: at.root, script: config.start, scripts: profile.scripts, packageManager: profile.packageManager?.value ?? 'npm', url: config.url });
      site = { url: s.url, /* It may have been stopped by an interruption already. */ close: () => servers.stop(s.id).catch(() => undefined) };
    } else if (config.url) site = { url: config.url, close: async () => {} };
    else site = await serveFolder(at.root);
    const base = site.url;

    const jobs = pages.flatMap((page) => (page.sizes ?? config.sizes ?? ['1280x800']).map((s) => ({ page, size: s })));
    const results: PageTestResult[] = [];
    const one = async ({ page, size }: (typeof jobs)[number]): Promise<PageTestResult> => {
      const [, w, h] = SIZE.exec(size)!;
      const out = join(at.results, `${page.name}@${size}`);
      rmSync(out, { recursive: true, force: true });
      mkdirSync(out);
      const limit = page.maxVisibleDifferencePercent ?? config.maxVisibleDifferencePercent ?? 0;
      const result: PageTestResult = { name: page.name, size, status: 'error', message: null, baseline: null, visibleDifferencePercent: null, limit, stable: true, warnings: [] };
      try {
        const { capture, artifact } = await tester.capture({
          url: new URL(page.path, base).href, width: Number(w), height: Number(h), deviceScaleFactor: config.scale, browser: config.browser, colorScheme: page.colorScheme ?? config.colorScheme ?? 'light', device: page.device,
          rootSelector: page.rootSelector, waitForSelector: page.waitForSelector, scrollY: page.scrollY ?? 0, mask: [...(config.mask ?? []), ...(page.mask ?? [])], allowedHosts: o.allowedHosts ?? [],
        });
        copyFileSync(artifact.path, join(out, 'actual.png'));
        Object.assign(result, { stable: capture.stable, warnings: capture.warnings, baseline: `${VisualTester.environmentKey(capture.environment).replaceAll('/', '-')}.png` });
        const known = join(at.baselines, page.name, result.baseline!);
        if (!existsSync(known)) {
          const others = existsSync(join(at.baselines, page.name)) ? readdirSync(join(at.baselines, page.name)).filter((f) => f.endsWith('.png')) : [];
          return Object.assign(result, { status: 'new', message: `no baseline ${result.baseline}${others.length ? `; there is ${others.join(', ')}` : ''}` });
        }
        copyFileSync(known, join(out, 'baseline.png'));
        const reference = store.addArtifact({ data: readFileSync(known), mime: 'image/png', kind: 'baseline' });
        const { report, artifacts } = await tester.compareImages({ reference: reference.id, actual: artifact.id });
        copyFileSync(store.getArtifact(artifacts.heatmap).path, join(out, 'heatmap.png'));
        const percent = report.color.overThresholdPercent;
        const passed = report.dimensionsMatch && percent <= limit;
        return Object.assign(result, {
          status: passed ? 'pass' : 'fail', visibleDifferencePercent: percent,
          message: !report.dimensionsMatch ? `its size changed from ${report.reference.width}x${report.reference.height} to ${report.actual.width}x${report.actual.height}`
            : passed ? null : `${percent < 0.01 ? 'under 0.01' : percent.toFixed(2)}% of pixels visibly differ${limit ? `, ${limit}% is allowed` : ''}${capture.stable ? '' : '; the page kept changing while it was captured'}`,
        });
      } catch (e) {
        if (!(e instanceof PixelForgeError)) throw e;
        return Object.assign(result, { status: 'error', message: e.message });
      } finally { writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2)); }
    };
    // A few at a time: more would compete for the processor and make pages settle later.
    const queue = jobs.map((job, i) => ({ job, i }));
    await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, async () => {
      for (let next = queue.shift(); next && !o.signal?.aborted; next = queue.shift()) { const r = await one(next.job); results[next.i] = r; o.onResult?.(r); }
    }));
    if (o.signal?.aborted) throw new PixelForgeError('stopped', 'Stopped before all pages were tested');
    const report = join(at.results, 'index.html');
    writeFileSync(report, html(results));
    return { passed: results.every((r) => r.status === 'pass'), results, report };
  } finally {
    o.signal?.removeEventListener('abort', stop);
    await site?.close();
    servers.stopAll();
    await browser.close();
    core.close();
    store.close();
    rmSync(data, { recursive: true, force: true });
  }
}

/** Makes the pictures of the last run the baselines: exactly those that could be looked at, not new ones. */
export function approvePageTests(o: { project: string; only?: string[] | undefined }): { name: string; size: string; file: string; action: 'added' | 'replaced' }[] {
  const at = folders(o.project);
  const config = loadPageTests(at.root);
  const all = (existsSync(at.results) ? readdirSync(at.results, { withFileTypes: true }) : []).filter((d) => d.isDirectory() && existsSync(join(at.results, d.name, 'result.json')))
    .map((d) => ({ dir: join(at.results, d.name), ...(JSON.parse(readFileSync(join(at.results, d.name, 'result.json'), 'utf8')) as PageTestResult) }))
    // Results may come from another machine, so nothing in them is trusted as a path.
    .filter((r) => config.pages.some((p) => p.name === r.name));
  if (!all.length) throw new PixelForgeError('no_results', 'There are no results to approve', 'Run `pixelforge test` first, and look at what it reports.');
  // Hidden files get lost when results are downloaded from CI.
  writeFileSync(join(at.results, '.gitignore'), '*\n');
  const open = pick(all, o.only).filter((r) => r.status === 'fail' || r.status === 'new');
  const bad = open.filter((r) => !r.stable);
  if (bad.length) throw new PixelForgeError('unstable_page', `${bad.map((r) => `${r.name} ${r.size}`).join(', ')} kept changing while captured, so it cannot be a baseline`, 'Nothing was approved. Make the page settle, or test a part of it with rootSelector.');
  return open.map((r) => {
    if (!/^[\w.@-]+\.png$/.test(r.baseline ?? '') || r.baseline!.startsWith('.')) throw new PixelForgeError('bad_results', `${r.dir}/result.json does not name a baseline`);
    const target = join(at.baselines, r.name, r.baseline!);
    if (existsSync(join(at.baselines, r.name)) && !realpathSync(join(at.baselines, r.name)).startsWith(at.baselines + sep)) throw new PixelForgeError('path_not_allowed', `${r.name} leads somewhere else through a link`);
    const action = existsSync(target) ? 'replaced' as const : 'added' as const;
    mkdirSync(join(at.baselines, r.name), { recursive: true });
    copyFileSync(join(r.dir, 'actual.png'), `${target}.tmp`);
    renameSync(`${target}.tmp`, target);
    writeFileSync(join(r.dir, 'result.json'), JSON.stringify({ ...r, dir: undefined, status: 'pass', message: 'approved' }, null, 2));
    return { name: r.name, size: r.size, file: `${TESTS_DIR}/baselines/${r.name}/${r.baseline}`, action };
  });
}

const text = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** One file to look at, also when downloaded from a CI run together with its pictures. */
function html(results: PageTestResult[]): string {
  const order = { error: 0, fail: 1, new: 2, pass: 3 };
  const label = { error: 'Could not be tested', fail: 'Changed', new: 'No baseline', pass: 'Same' };
  const picture = (r: PageTestResult, file: string, name: string) => `<figure><figcaption>${name}</figcaption><a href="${r.name}@${r.size}/${file}"><img loading="lazy" src="${r.name}@${r.size}/${file}" alt="${name}"></a></figure>`;
  const section = (r: PageTestResult) => `<details${r.status === 'pass' ? '' : ' open'}><summary><b>${r.name}</b> ${r.size} · ${label[r.status]}${r.message ? `: ${text(r.message)}` : ''}</summary>
${r.warnings.map((w) => `<p>${text(w)}</p>`).join('')}<div>${r.visibleDifferencePercent === null ? '' : picture(r, 'baseline.png', 'Baseline')}${r.status === 'error' ? '' : picture(r, 'actual.png', 'Now')}${r.visibleDifferencePercent === null ? '' : picture(r, 'heatmap.png', 'Difference')}</div></details>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Visual tests</title>
<style>:root{color-scheme:light dark}body{font:14px/1.5 system-ui,sans-serif;margin:24px}details{border-top:1px solid #8885;padding:10px 0}summary{cursor:pointer}div{display:flex;gap:16px;overflow:auto;padding-top:10px}figure{margin:0;flex:1 1 0;min-width:200px}img{box-sizing:border-box;max-width:100%;border:1px solid #8885}figcaption{margin-bottom:4px}</style>
<h1>Visual tests</h1><p>${results.filter((r) => r.status === 'pass').length} of ${results.length} are the same as their baseline.</p>
${[...results].sort((a, b) => order[a.status] - order[b.status]).map(section).join('\n')}</html>\n`;
}
