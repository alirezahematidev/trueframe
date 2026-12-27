import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeRun } from '@pixelforge/agent-workflows';
import { saveSnapshot } from '@pixelforge/figma-plugin-bridge';
import type { Platform } from '@pixelforge/platform';
import { PixelForgeError } from '@pixelforge/shared-types';
import { z } from 'zod';
import { listFolders } from './folders.ts';

export const DEFAULT_PORT = 4777;
/** Beside the bundle when packaged, in the dashboard's own folder otherwise. */
export const DASHBOARD = [new URL('./dashboard/', import.meta.url), new URL('../../dashboard/dist/', import.meta.url)].map((u) => fileURLToPath(u)).find((d) => existsSync(d)) ?? '';
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_JSON = 2_000_000;
const MAX_SNAPSHOT = 80_000_000;

export interface Api { url: string; /** Opens the dashboard signed in. Works until this process ends. */ loginUrl: string; close(): Promise<void> }

const equal = (a: string | undefined, b: string) => { const [x, y] = [Buffer.from(a ?? ''), Buffer.from(b)]; return x.length === y.length && timingSafeEqual(x, y); };

/** Serves the dashboard and what it needs, to this machine only. */
export async function startApi(platform: Platform, o: { port?: number; dist?: string } = {}): Promise<Api> {
  const { store, tools, config } = platform;
  const dist = o.dist ?? DASHBOARD;
  // One secret opens a browser session; the cookie then carries another, so the link can be forgotten.
  const key = randomBytes(32).toString('base64url');
  const cookie = randomBytes(32).toString('base64url');
  const streams = new Set<ServerResponse>();
  let hosts: string[] = [];

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }).end(JSON.stringify(body));
  const read = async (req: IncomingMessage, limit: number): Promise<unknown> => {
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new PixelForgeError('bad_request', 'Send application/json');
    const parts: Buffer[] = [];
    let size = 0;
    for await (const d of req as AsyncIterable<Buffer>) { size += d.length; if (size > limit) throw new PixelForgeError('too_large', `More than ${limit} bytes`); parts.push(d); }
    try { return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown; } catch { throw new PixelForgeError('bad_request', 'That is not valid JSON'); }
  };
  const settings = () => ({
    settings: config.settings, effective: { permissions: [...config.permissions], projectRoots: config.projectRoots, allowedHosts: config.allowedHosts, figmaDesktopUrl: config.desktopUrl ?? 'off' }, locked: config.locked, dataDir: config.dataDir,
    // Whether a secret is set, never the secret.
    credentials: { figmaToken: !!config.figmaToken, figmaTokenType: config.figmaTokenType, anthropicApiKey: !!config.anthropicApiKey },
  });

  /** The two pictures of a report, for previews. A report never changes, so its file is read once. */
  const known = new Map<string, { reference: string; actual: string } | null>();
  const pictures = (reportId: string | null) => {
    if (!reportId) return null;
    if (!known.has(reportId)) {
      let v = null;
      try { const { reference, actual } = (JSON.parse(readFileSync(store.getArtifact(reportId).path, 'utf8')) as { artifacts: { reference: string; actual: string } }).artifacts; v = { reference, actual }; } catch { /* removed since: no preview */ }
      known.set(reportId, v);
    }
    return known.get(reportId)!;
  };

  const routes: [method: string, path: RegExp, run: (m: RegExpExecArray, req: IncomingMessage, url: URL) => unknown][] = [
    ['GET', /^\/api\/overview$/, () => { const names = new Map(store.recentDesigns(200).map((d) => [d.id, d.name])); return {
      designs: store.recentDesigns(12), projects: store.recentProjects(12), runs: store.listRuns(30).map((r) => { const d = describeRun(store, r.id); return { runId: d.runId, status: d.status, stage: d.stage, interrupted: d.interrupted, verdict: d.verdict, visibleDifferencePercent: d.visibleDifferencePercent, reportId: d.reportId, pictures: pictures(d.reportId), component: d.component?.name ?? null, project: r.input['project'], design: d.designId ?? r.input['design'], designName: names.get(d.designId ?? '') ?? null, pending: d.approvals.filter((a) => a.status === 'pending').length, createdAt: d.createdAt, updatedAt: d.updatedAt, error: d.error }; }),
      tests: store.recentArtifacts('report', 15).map((a) => ({ reportId: a.id, sessionId: a.sessionId, createdAt: a.createdAt, pictures: pictures(a.id), ...a.meta })), sessions: store.listSessions(20), lastEvent: store.lastEventSeq(),
    }; }],
    ['POST', /^\/api\/tool\/([a-z_]+)$/, async (m, req) => {
      const t = tools.get(m[1]!);
      if (!t) throw new PixelForgeError('tool_not_found', `No tool ${m[1]}`);
      const r = await t.run(await read(req, MAX_JSON), { whole: true });
      const text = r.content[0]?.type === 'text' ? r.content[0].text : '{}';
      const value = JSON.parse(text) as { error?: { code: string; message: string; hint?: string } };
      if (r.isError && value.error) throw new PixelForgeError(value.error.code, value.error.message, value.error.hint);
      return value;
    }],
    ['GET', /^\/api\/run\/([\w-]+)$/, (m) => { const d = describeRun(store, m[1]!); return { ...d, pictures: pictures(d.reportId), events: store.listEvents({ runId: m[1]!, limit: 2000 }) }; }],
    ['GET', /^\/api\/report\/([\w-]+)$/, (m) => {
      const a = store.getArtifact(m[1]!);
      if (a.kind !== 'report') throw new PixelForgeError('not_a_report', `${a.id} is a ${a.kind}`);
      return { reportId: a.id, sessionId: a.sessionId, ...(JSON.parse(readFileSync(a.path, 'utf8')) as object), iterations: a.sessionId ? store.listIterations(a.sessionId).map(({ summary: { regions: _, ...summary }, ...i }) => ({ ...i, summary })) : [] };
    }],
    ['POST', /^\/api\/approval\/([\w-]+)$/, async (m, req) => store.decideApproval(m[1]!, z.strictObject({ decision: z.enum(['approved', 'rejected']) }).parse(await read(req, 1000)).decision, 'dashboard')],
    ['GET', /^\/api\/baselines$/, () => store.listBaselines()],
    ['POST', /^\/api\/baseline\/([\w-]+)\/approve$/, async (m, req) => { await read(req, 1000); return store.approveBaseline(m[1]!); }],
    ['GET', /^\/api\/folders$/, (_m, _req, url) => listFolders(config, url.searchParams.get('path') ?? '', url.searchParams.has('near'))],
    ['GET', /^\/api\/settings$/, settings],
    ['PUT', /^\/api\/settings$/, async (_, req) => { config.update(await read(req, 100_000)); return settings(); }],
    ['PUT', /^\/api\/credentials$/, async (_, req) => {
      const secret = z.string().trim().min(8).max(1000).regex(/^[\x21-\x7e]+$/, 'must be a single line without spaces').nullable().optional();
      const c = z.strictObject({ figmaToken: secret, figmaTokenType: z.enum(['pat', 'oauth']).optional(), anthropicApiKey: secret }).safeParse(await read(req, 10_000));
      // The message must not repeat what was typed.
      if (!c.success) throw new PixelForgeError('bad_settings', `Not saved: ${c.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
      const fixed = Object.keys(c.data).filter((k) => config.locked.includes(k));
      if (fixed.length) throw new PixelForgeError('setting_locked', `${fixed.join(', ')} is set by an environment variable`);
      config.setCredentials(c.data);
      return settings();
    }],
    ['GET', /^\/api\/bridge$/, () => ({ key: config.bridgeKey, address: `http://localhost:${hosts[0]!.split(':')[1]}`, snapshots: store.recentArtifacts('plugin-snapshot', 10).map((a) => ({ id: a.id, createdAt: a.createdAt, ...a.meta })) })],
    ['GET', /^\/api\/storage$/, () => ({ dataDir: config.dataDir, usage: store.usage() })],
    ['POST', /^\/api\/cache\/clear$/, async (_, req) => { await read(req, 1000); return store.pruneCache(0); }],
  ];

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const { key: given } = z.object({ key: z.string() }).parse(await read(req, 1000));
      if (!equal(given, key)) return json(res, 401, { error: { code: 'unauthorized', message: 'This link is from an earlier start. Use the newest one.' } });
      return json(res, 200, { ok: true }, { 'set-cookie': `pixelforge=${cookie}; HttpOnly; SameSite=Strict; Path=/api` });
    }
    const signedIn = equal(/(?:^|;\s*)pixelforge=([^;]+)/.exec(req.headers.cookie ?? '')?.[1], cookie);
    if (req.method === 'GET' && url.pathname === '/api/session') return json(res, 200, { signedIn });
    if (!signedIn) return json(res, 401, { error: { code: 'unauthorized', message: 'Open the dashboard with the link PixelForge printed.' } });

    if (req.method === 'GET' && url.pathname === '/api/events') return stream(req, res, url);
    const art = /^\/api\/artifact\/([\w-]+)$/.exec(url.pathname);
    if (req.method === 'GET' && art) {
      const a = store.getArtifact(art[1]!);
      // Exported SVGs come from a design and could hold scripts: shown on their own, they may do nothing.
      res.writeHead(200, { 'content-type': a.mime, 'content-length': String(statSync(a.path).size), 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
      return createReadStream(a.path).on('error', () => res.destroy()).pipe(res);
    }
    for (const [method, path, run] of routes) {
      const m = path.exec(url.pathname);
      if (m && method === req.method) return json(res, 200, await run(m, req, url));
    }
    return json(res, 404, { error: { code: 'not_found', message: 'No such endpoint' } });
  }

  /** Sends events as they are written, by whichever process writes them. */
  function stream(req: IncomingMessage, res: ServerResponse, url: URL) {
    const runId = url.searchParams.get('run') ?? undefined;
    let after = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? store.lastEventSeq());
    if (!Number.isSafeInteger(after)) after = 0;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.write(': connected\n\n');
    streams.add(res);
    let quiet = 0;
    const timer = setInterval(() => {
      for (const e of store.listEvents({ runId, after, limit: 200 })) { after = e.seq; quiet = 0; res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`); }
      if (++quiet % 40 === 0) res.write(': still here\n\n');
    }, 400);
    res.on('close', () => { clearInterval(timer); streams.delete(res); });
  }

  /** The Figma plugin runs on another origin without cookies, so it has its own key and one thing it may do. */
  async function bridge(req: IncomingMessage, res: ServerResponse) {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'POST', 'access-control-allow-private-network': 'true' };
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
    if (req.method !== 'POST') return json(res, 405, { error: { code: 'bad_request', message: 'Use POST' } }, cors);
    if (!equal(req.headers.authorization, `Bearer ${config.bridgeKey}`)) return json(res, 401, { error: { code: 'unauthorized', message: 'Wrong key. Copy it again from the PixelForge settings.' } }, cors);
    try {
      const { artifact, snapshot } = saveSnapshot(store, await read(req, MAX_SNAPSHOT));
      return json(res, 200, { saved: artifact.id, node: snapshot.node.document.name, variables: snapshot.variables.length }, cors);
    } catch (e) {
      if (!(e instanceof PixelForgeError)) throw e;
      return json(res, 400, { error: { code: e.code, message: e.message } }, cors);
    }
  }

  function page(res: ServerResponse, path: string) {
    if (!existsSync(join(dist, 'index.html'))) return res.writeHead(503, { 'content-type': 'text/plain' }).end('The dashboard is not built. Run: pnpm build:dashboard');
    const root = realpathSync(dist);
    const full = path === '/' ? join(root, 'index.html') : join(root, path);
    if (!existsSync(full) || !realpathSync(full).startsWith(root + sep) || !statSync(full).isFile()) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[extname(full)] ?? 'application/octet-stream', 'content-security-policy': PAGE_CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': path.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-store' });
    return createReadStream(full).pipe(res);
  }

  const server = createServer((req, res) => {
    void (async () => {
      // Another site can point its own domain at this address; it would still send its own host name.
      if (!hosts.includes(req.headers.host ?? '')) { res.writeHead(403).end(); return; }
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      if (url.pathname === '/bridge/snapshot') { await bridge(req, res); return; }
      const { origin } = req.headers;
      if (origin && !hosts.some((h) => origin === `http://${h}`)) { json(res, 403, { error: { code: 'forbidden', message: 'Requests from other sites are refused' } }); return; }
      if (url.pathname.startsWith('/api/')) await api(req, res, url); else if (req.method === 'GET') page(res, decodeURIComponent(url.pathname)); else res.writeHead(405).end();
    })().catch((e: unknown) => {
      if (res.headersSent) { res.destroy(); return; }
      if (e instanceof z.ZodError) { json(res, 400, { error: { code: 'bad_request', message: z.prettifyError(e) } }); return; }
      const known = e instanceof PixelForgeError;
      if (!known) console.error(e);
      json(res, known ? 400 : 500, { error: known ? { code: e.code, message: e.message, hint: e.hint } : { code: 'internal', message: 'Something went wrong; see the PixelForge log' } });
    });
  });
  await new Promise<void>((ok, bad) => {
    server.once('error', (e: NodeJS.ErrnoException) => bad(e.code === 'EADDRINUSE' ? new PixelForgeError('port_in_use', `Port ${o.port ?? DEFAULT_PORT} is in use`, 'PixelForge may already be running. Otherwise pass --port.') : e));
    server.listen(o.port ?? DEFAULT_PORT, '127.0.0.1', ok);
  });
  const { port } = server.address() as AddressInfo;
  hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const url = `http://127.0.0.1:${port}`;
  return { url, loginUrl: `${url}/#key=${key}`, close: () => new Promise((r) => { for (const s of streams) s.destroy(); server.closeAllConnections(); server.close(() => r()); }) };
}
