import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { createPlatform, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { cases, responsive, type Case } from './cases.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const fontFiles = ['inter/files/inter-latin-400-normal', 'inter/files/inter-latin-700-normal', 'vazirmatn/files/vazirmatn-arabic-400-normal', 'vazirmatn/files/vazirmatn-arabic-700-normal'];
const fontPath = (f: string) => join(here, '../node_modules/@fontsource', `${f}.woff2`);
const fontCss = (base: string) => fontFiles.map((f) => { const [family, , weight] = [f.startsWith('inter') ? 'Inter' : 'Vazirmatn', 0, f.includes('-400-') ? 400 : 700]; return `@font-face { font-family: ${family}; font-weight: ${weight}; src: url(${base}${f.split('/').at(-1)}.woff2); }`; }).join('\n');
const html = (body: string, css = '') => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Reference</title><style>${fontCss('/fonts/')}\nbody{margin:0;position:relative}${css}</style><body>${body}</body></html>`;

export interface Result {
  name: string; verdict: string; /** Before any correction. */ firstPercent: number; visiblePercent: number; ssim: number; edges: number; geometry: number | null; typography: number | null; assets: number | null;
  corrections: number; findings: string[]; notes: string[]; wrongProperties: string[]; seconds: number;
}

/** Stands in for api.figma.com: it answers from the cases, and "renders" a frame by showing the hand-made page. */
async function figma(renders: Map<string, Buffer>, photo: () => Buffer) {
  const files = new Map<string, { c: Case | null; nodes: Record<string, unknown>[] }>([...cases.map((c, i) => [`benchmark${String(i).padStart(3, '0')}`, { c, nodes: [c.node] }] as [string, { c: Case | null; nodes: Record<string, unknown>[] }]), ['benchmark900', { c: null, nodes: responsive.frames.map((f) => f.node) }]]);
  const pages = new Map<string, string>([...cases.map((c) => [`/truth/${c.name}`, html(c.truth)] as const), ...responsive.frames.map((f) => [`/truth/${String(f.node['id'])}`, html(f.truth)] as const), ['/responsive', html(responsive.body, responsive.css)] as const,
    ['/photo', html('<svg width="200" height="100" style="display:block"><rect width="200" height="100" fill="#0EA5E9"/><rect y="60" width="200" height="40" fill="#15803D"/><circle cx="150" cy="28" r="16" fill="#FDE047"/><path d="M20 60l40-40 40 40z" fill="#475569"/></svg>')] as const]);
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const send = (type: string, body: string | Buffer) => { res.writeHead(200, { 'content-type': type }).end(body); };
    const json = (v: unknown) => send('application/json', JSON.stringify(v));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const page = pages.get(u.pathname);
    if (page) return send('text/html; charset=utf-8', page);
    if (u.pathname.startsWith('/fonts/')) { const f = fontFiles.find((x) => u.pathname.endsWith(`${x.split('/').at(-1)}.woff2`)); return f ? send('font/woff2', readFileSync(fontPath(f))) : res.writeHead(404).end(); }
    if (u.pathname === '/photo.png') return send('image/png', photo());
    if (u.pathname.startsWith('/render/')) return send('image/png', renders.get(u.pathname.slice(8))!);
    const [, , kind, key = '', sub] = u.pathname.split('/');
    const file = files.get(key);
    const vector = /^\/svg\/([^/]+)\/(.+)$/.exec(decodeURIComponent(u.pathname));
    if (vector) return send('image/svg+xml', files.get(vector[1]!)!.c!.vectors![vector[2]!]!);
    if (!file) return res.writeHead(404).end('{"err":"Not found"}');
    const ids = (u.searchParams.get('ids') ?? '').split(',');
    const meta = { name: file.c?.name ?? responsive.name, version: '1' };
    if (kind === 'images') return json({ err: null, images: Object.fromEntries(ids.map((i) => [i, u.searchParams.get('format') === 'svg' ? (file.c?.vectors?.[i] ? `${base}/svg/${key}/${encodeURIComponent(i)}` : null) : `${base}/render/${file.c?.name ?? i}`])) });
    if (sub === 'meta') return json({ file: { ...meta, last_touched_at: '2026-01-01T00:00:00Z' } });
    if (sub === 'variables') return json({ status: 200, error: false, meta: file.c?.variables ?? { variables: {}, variableCollections: {} } });
    if (sub === 'images') return json({ error: false, status: 200, meta: { images: { photo: `${base}/photo.png` } } });
    if (sub === 'nodes') return json({ ...meta, lastModified: '2026-01-01T00:00:00Z', nodes: Object.fromEntries(ids.map((i) => { const document = file.nodes.find((n) => n['id'] === i); return [i, document ? { document, components: file.c?.components ?? {}, componentSets: file.c?.componentSets ?? {}, styles: {}, schemaVersion: 0 } : null]; })) });
    return res.writeHead(404).end('{"err":"Not found"}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

async function call<T>(p: Platform, name: string, args: unknown): Promise<T> {
  const r = await p.tools.get(name)!.run(args);
  const text = r.content[0]!.type === 'text' ? r.content[0]!.text : '';
  if (r.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text) as T;
}
const link = (i: number | string, id: string) => `https://www.figma.com/design/benchmark${String(i).padStart(3, '0')}/Bench?node-id=${id.replaceAll(':', '-')}`;
const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

/** Runs every case through the same tools an agent uses. `out` keeps what is needed to look into a case. */
export async function runBenchmarks(o: { only?: string | undefined; out?: string | undefined } = {}): Promise<{ results: Result[]; responsive: { verified: boolean; widths: { width: number; verdict: string; percent: number }[]; sideways: number[] } | null }> {
  const dir = mkdtempSync(join(tmpdir(), 'pixelforge-bench-'));
  const renders = new Map<string, Buffer>();
  let photo = Buffer.alloc(0);
  const [server, browser] = [await figma(renders, () => photo), new BrowserRunner()];
  const shoot = async (path: string, width: number, height: number) => Buffer.from((await browser.capture({ url: server.url + path, width, height })).png);
  photo = await shoot('/photo', 200, 100);
  const p = await createPlatform(loadConfig({ PIXELFORGE_DATA: join(dir, 'data'), PIXELFORGE_PROJECT_ROOTS: dir, PIXELFORGE_PERMISSIONS: 'write', PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_FIGMA_BASE_URL: server.url, FIGMA_TOKEN: 'benchmark' }, dir));
  const keep = (name: string, file: string, artifact: string | Buffer) => { if (!o.out) return; mkdirSync(join(o.out, name), { recursive: true }); if (typeof artifact === 'string') copyFileSync(p.store.getArtifact(artifact).path, join(o.out, name, file)); else writeFileSync(join(o.out, name, file), artifact); };

  const one = async (c: Case, i: number): Promise<Result> => {
    const started = performance.now();
    const size = c.node['size'] as { x: number; y: number };
    renders.set(c.name, await shoot(`/truth/${c.name}`, size.x, size.y));
    const project = join(dir, c.name);
    mkdirSync(join(project, 'fonts'), { recursive: true });
    for (const f of fontFiles) copyFileSync(fontPath(f), join(project, 'fonts', `${f.split('/').at(-1)}.woff2`));
    writeFileSync(join(project, 'site.css'), `${fontCss('./fonts/')}\n`);
    writeFileSync(join(project, 'index.html'), `<!doctype html><html lang="en"${c.dir ? ` dir="${c.dir}"` : ''}><title>Site</title><link rel="stylesheet" href="./site.css"><p>Home</p></html>`);
    const design = link(i, '1:1');
    const run = await call<{ error: string | null; sessionId: string; reportId: string; corrections: { outcome: string }[]; component: { notes: string[] } }>(p, 'implementation_run_workflow', { design, project, name: 'Result', waitSeconds: 60 });
    if (!run.reportId) throw new Error(`${c.name}: ${run.error}`);
    const report = JSON.parse(readFileSync(p.store.getArtifact(run.reportId).path, 'utf8')) as import('../packages/visual-testing/src/index.ts').FrameReport;
    const wrong: string[] = [];
    for (const [nodeId, want] of Object.entries(c.expect)) {
      const { css } = await call<{ css: { declarations: Record<string, string> } }>(p, 'design_get_node_styles', { design, nodeId });
      for (const [k, v] of Object.entries(want)) if (css.declarations[k] !== v) wrong.push(`${nodeId} ${k}: ${css.declarations[k] ?? 'absent'}, expected ${v}`);
    }
    keep(c.name, 'figma.png', report.artifacts.reference);
    keep(c.name, 'browser.png', report.artifacts.actual);
    keep(c.name, 'heatmap.png', report.artifacts.heatmap);
    keep(c.name, 'report.json', Buffer.from(JSON.stringify({ verdict: report.verdict, image: { ...report.image, regions: undefined }, accuracy: report.accuracy, findings: report.findings, notes: report.notes, environment: { ...report.environment, url: undefined } }, null, 1)));
    const d = await p.designs.open(design);
    const graph = await p.designs.graph(d.id);
    const ids = (await graph.tree('1:1', { depth: 50, offset: 0, limit: 200 })).items.map((r: { id: string }) => r.id);
    keep(c.name, 'graph.json', Buffer.from(JSON.stringify(await Promise.all(ids.map((id: string) => graph.node(id))), null, 1)));
    for (const f of ['result.html', 'result.css']) keep(c.name, f, readFileSync(join(project, f)));
    const { accuracy: a, image } = report;
    return {
      name: c.name, verdict: report.verdict.status, firstPercent: round(Number(p.store.listIterations(run.sessionId)[0]!.summary['visibleDifferencePercent']), 2), visiblePercent: round(image.color.overThresholdPercent, 2), ssim: round(image.ssim), edges: round(image.edges.similarity),
      geometry: a.geometry.value, typography: a.typography.value, assets: a.assets.value, corrections: run.corrections.filter((x) => x.outcome === 'kept').length,
      findings: report.findings.filter((f) => f.severity !== 'low').map((f) => `${f.nodeId ?? f.selector} ${f.property}: ${f.difference}`), notes: run.component.notes, wrongProperties: wrong, seconds: round((performance.now() - started) / 1000, 1),
    };
  };
  try {
    const todo = cases.map((c, i) => [c, i] as const).filter(([c]) => !o.only || c.name.includes(o.only));
    const results: Result[] = [];
    // Four at a time keeps the machine usable.
    await Promise.all(Array.from({ length: 4 }, async () => { for (let next = todo.shift(); next; next = todo.shift()) results.push(await one(...next)); }));
    results.sort((a, b) => a.name.localeCompare(b.name));
    if (o.only && !responsive.name.includes(o.only)) return { results, responsive: null };
    for (const f of responsive.frames) renders.set(String(f.node['id']), await shoot(`/truth/${String(f.node['id'])}`, f.width, f.height));
    const r = await call<{ verified: boolean; frames: { width: number; reportId: string; verdict: { status: string }; visibleDifferencePercent: number }[]; otherWidths: { width: number; scrollsSideways: boolean }[] }>(p, 'visual_compare_responsive', { design: link(900, String(responsive.frames[0]!.node['id'])), frames: responsive.frames.map((f) => String(f.node['id'])), url: `${server.url}/responsive`, otherWidths: [480, 1024] });
    return { results, responsive: { verified: r.verified, widths: r.frames.map((f) => ({ width: f.width, verdict: f.verdict.status, percent: round(f.visibleDifferencePercent, 2) })), sideways: r.otherWidths.filter((w) => w.scrollsSideways).map((w) => w.width) } };
  } finally {
    await p.close();
    await Promise.all([server.close(), browser.close()]);
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const only = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const out = join(here, 'results');
  const r = await runBenchmarks({ only, out });
  console.table(Object.fromEntries(r.results.map(({ name, findings, notes, wrongProperties, ...x }) => [name, { ...x, findings: findings.length, wrong: wrongProperties.length }])));
  for (const x of r.results) for (const line of [...x.wrongProperties, ...x.findings, ...x.notes]) console.log(`${x.name}: ${line}`);
  if (r.responsive) console.log('responsive:', JSON.stringify(r.responsive));
  if (process.argv.includes('--save')) writeFileSync(join(here, 'baseline.json'), `${JSON.stringify(Object.fromEntries(r.results.map((x) => [x.name, { verdict: x.verdict, visiblePercent: x.visiblePercent, ssim: x.ssim }])), null, 2)}\n`);
}
