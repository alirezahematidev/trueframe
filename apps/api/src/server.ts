import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeRun, type AgentCheck } from '@trueframe/agent-workflows';
import { saveSnapshot } from '@trueframe/figma-plugin-bridge';
import { aboutDesign, aboutProject, aboutRun, play, CONFIG_FILE, DATA_FOLDER, connectAgents, connectClaude, createPlatform, deleteCheck, deleteDesign, deleteProject, deleteReport, knownProjects, listAgents, MCP_ENTRY, reconnectAgents, rememberProject, type Platform } from '@trueframe/platform';
import { authorizeProject, fullPath, watchProject } from '@trueframe/project-analyzer';
import { TrueframeError } from '@trueframe/shared-types';
import { z } from 'zod';
import { isWide, listFolders } from './folders.ts';

export const DEFAULT_PORT = 4777;
/** Beside the bundle when packaged, in the dashboard's own folder otherwise. */
export const DASHBOARD = [new URL('./dashboard/', import.meta.url), new URL('../../dashboard/dist/', import.meta.url)].map((u) => fileURLToPath(u)).find((d) => existsSync(d)) ?? '';
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
/** An editor shows the page inside its own window, whose parts have these addresses. No website can have one. */
const EDITORS = 'vscode-webview: vscode-file:';
const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_JSON = 2_000_000;
const MAX_SNAPSHOT = 80_000_000;

/** The kinds of data that are stored. */
type Stored = keyof ReturnType<Platform['store']['marks']>;
/** What a page can depend on. `code`: files of the project, `project`: which one is open. */
export type Topic = Stored | 'code' | 'settings' | 'project' | /** Which are connected, and how they are. */ 'agents';
export interface Change { topics: Topic[]; /** The files behind `code`. */ files: string[] }
export interface OpenProject { root: string; name: string | null; framework: string | null }

export interface Api { url: string; /** Opens the dashboard signed in. Works until this process ends. */ loginUrl: string; close(): Promise<void> }

const equal = (a: string | undefined, b: string) => { const [x, y] = [Buffer.from(a ?? ''), Buffer.from(b)]; return x.length === y.length && timingSafeEqual(x, y); };

/** Serves the dashboard and what it needs, to this machine only. */
export async function startApi(first: Platform, o: { port?: number; dist?: string; /** Whether an editor may show the dashboard in a panel. */ embed?: boolean } = {}): Promise<Api> {
  /** Everything of the project that is open: its settings, its data and the tools that work on them. */
  let now = first;
  /** What this was started with, until its data is deleted. */
  let start: Platform | null = first;
  let { store, tools, config } = now;
  const dist = o.dist ?? DASHBOARD;
  // One secret opens a browser session; the cookie then carries another, so the link can be forgotten.
  const key = randomBytes(32).toString('base64url');
  const cookie = randomBytes(32).toString('base64url');
  const streams = new Map<ServerResponse, { after: number; runId: string | undefined; store: typeof store }>();
  let hosts: string[] = [];

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }).end(JSON.stringify(body));
  const read = async (req: IncomingMessage, limit: number): Promise<unknown> => {
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new TrueframeError('bad_request', 'Send application/json');
    const parts: Buffer[] = [];
    let size = 0;
    for await (const d of req as AsyncIterable<Buffer>) { size += d.length; if (size > limit) throw new TrueframeError('too_large', `More than ${limit} bytes`); parts.push(d); }
    try { return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown; } catch { throw new TrueframeError('bad_request', 'That is not valid JSON'); }
  };
  const settings = () => ({
    settings: config.settings, effective: { permissions: [...config.permissions], projectRoots: config.projectRoots, allowedHosts: config.allowedHosts, figmaDesktopUrl: config.desktopUrl ?? 'off' }, fixed: config.fixed, asks: config.asks, root: config.root, file: config.file, home: config.home, dataDir: config.dataDir,
    // Whether a secret is set, never the secret.
    credentials: { figmaToken: !!config.figmaToken, figmaTokenType: config.figmaTokenType, anthropicApiKey: !!config.anthropicApiKey, from: { figmaToken: config.keyFrom('figmaToken'), anthropicApiKey: config.keyFrom('anthropicApiKey') } },
    figmaUsage: now.figmaUsage() ?? null,
    /** The agent that can be started here. */
    agent: now.fixes.agent,
  });

  // ---- the open project ----
  /** Those left while something was still running in them. */
  const left = new Set<Platform>();
  const tidy = () => { for (const p of left) if (!p.busy()) { left.delete(p); void p.close(); } };
  const tidying = setInterval(tidy, 5000);
  tidying.unref();
  /** Reads what it is, which also makes it a project of this person. */
  async function open(): Promise<void> {
    const { root } = config;
    if (!root) return;
    await tools.get('project_inspect')!.run({ project: root }, { whole: true });
    const p = store.recentProjects(50).find((x) => x.root === root);
    rememberProject(config.home, { root, name: p?.name ?? null, framework: p?.framework ?? null });
  }
  const project = (): OpenProject | null => {
    const { root } = config;
    if (!root) return null;
    const { name = null, framework = null } = knownProjects(config.home).find((x) => x.root === root) ?? {};
    return { root, name, framework };
  };
  function turnTo(next: Platform) {
    left.delete(next);
    // The first one belongs to whoever started this, and is closed there.
    if (now !== first) left.add(now);
    now = next;
    ({ store, tools, config } = now);
    watch();
    tidy();
  }
  /** Leaves a project for good. Only a person can, from here: no tool of an agent leads to it. */
  async function removeProject(root: string, data: boolean) {
    const { home } = config;
    const known = [...new Set([now, ...left, ...(start ? [start] : [])])].filter((p) => p.config.root === root);
    if (data && (known.some((p) => p.busy()) || aboutProject(root, home).running)) throw new TrueframeError('project_busy', 'Something is still running in this project', 'Stop its workflows first, then delete it.');
    if (now.config.root === root) turnTo(createPlatform(config.forNone()));
    if (data) for (const p of known) {
      left.delete(p);
      if (p === start) start = null;
      await p.close();
    }
    const { left: kept } = deleteProject(root, home, { data });
    store.forgetProject(root);
    // An agent that works there still has the deleted files open.
    const agents = data ? reconnectAgents({ home, root, dataDir: join(root, DATA_FOLDER) }).length : 0;
    tell({ topics: ['project', 'projects'], files: [] });
    return { project: project(), kept, agents };
  }
  /** Pointing at a folder in the dashboard is a person's decision to work in it. No tool of an agent leads here. */
  async function choose(path: string) {
    if (!path.trim()) throw new TrueframeError('bad_path', 'Choose a folder');
    // Where Trueframe was started with fixed folders, only those can be chosen.
    const root = authorizeProject(path, config.fixed['projectRoots'] === 'environment' ? config.projectRoots : [fullPath(path)]);
    if (isWide(root)) throw new TrueframeError('bad_path', `${root} holds nearly everything on this computer`, 'Choose the folder of your project.');
    if (root !== config.root) {
      turnTo([...(start ? [start] : []), ...left].find((p) => p.config.root === root) ?? createPlatform(config.forProject(root)));
      await open();
      tell({ topics: ['project'], files: [] });
    }
    const { claude, agents, error } = connectAgents(config);
    return { project: project(), dataDir: config.dataDir, imported: config.imported, claude: claude?.state === 'added' ? claude.file : null, agents: agents.length, agentsError: error };
  }

  /** The two pictures of a report, for previews. A report never changes, so its file is read once. */
  const shown = new Map<string, { reference: string; actual: string } | null>();
  const pictures = (reportId: string | null) => {
    if (!reportId) return null;
    if (!shown.has(reportId)) {
      let v = null;
      try { const { reference, actual } = (JSON.parse(readFileSync(store.getArtifact(reportId).path, 'utf8')) as { artifacts: { reference: string; actual: string } }).artifacts; v = { reference, actual }; } catch { /* removed since: no preview */ }
      shown.set(reportId, v);
    }
    return shown.get(reportId)!;
  };

  /** To choose from: what was opened before. */
  const known = (): OpenProject[] => knownProjects(config.home).map((p) => ({ root: p.root, name: p.name, framework: p.framework }));

  const routes: [method: string, path: RegExp, run: (m: RegExpExecArray, req: IncomingMessage, url: URL) => unknown][] = [
    ['GET', /^\/api\/overview$/, () => { const checks: { runId: string; nodeId: string; kind: AgentCheck['kind']; name: string; of: string | null; result: AgentCheck['result']; pictures: AgentCheck['pictures']; at: string }[] = []; const names = new Map(store.recentDesigns(500, { versions: true }).map((d) => [d.id, d.name])); const ofAgents = new Set(store.listRuns(200).filter((r) => r.input['mode'] === 'agent').map((r) => r.sessionId)); return {
      project: project(), projects: known(), designs: store.recentDesigns(12), runs: store.listRuns(30).map((r) => { const d = describeRun(store, r.id, { brief: true }); for (const c of d.agent?.checks ?? d.parts?.checks ?? []) if (c.pictures && !c.reportId) checks.push({ runId: d.runId, nodeId: c.nodeId, kind: c.kind, name: c.label, of: d.agent?.title ?? d.parts?.name ?? null, result: c.result, pictures: c.pictures, at: c.at }); return { runId: d.runId, agent: d.agent && { title: d.agent.title, client: d.agent.client, done: d.agent.done, connected: d.agent.connected, now: d.agent.now.at(-1)?.does ?? null, result: d.agent.result, states: d.agent.states }, status: d.status, stage: d.stage, interrupted: d.interrupted, verdict: d.verdict, visibleDifferencePercent: d.visibleDifferencePercent, reportId: d.reportId, pictures: pictures(d.reportId) ?? d.parts?.checks.find((c) => c.pictures)?.pictures ?? null, component: d.component?.name ?? d.parts?.name ?? null, project: r.input['project'], design: d.designId ?? r.input['design'], designName: names.get(d.designId ?? '') ?? null, pending: d.approvals.filter((a) => a.status === 'pending').length, createdAt: d.createdAt, updatedAt: d.updatedAt, error: d.error }; }),
      /** States of a design that were compared one by one. They have no report of their own, only a place in a workflow. */
      checks: checks.toSorted((a, b) => b.at.localeCompare(a.at)).slice(0, 40),
      tests: store.recentArtifacts('report', 15).map((a) => ({ reportId: a.id, sessionId: a.sessionId, createdAt: a.createdAt, pictures: pictures(a.id), ...a.meta })), sessions: store.listSessions(40).filter((s) => !ofAgents.has(s.id)).slice(0, 20), agents: listAgents(config).filter((a) => a.state !== 'failed').map((a) => ({ id: a.id, client: a.client })), lastEvent: store.lastEventSeq(),
    }; }],
    ['POST', /^\/api\/tool\/([a-z_]+)$/, async (m, req) => {
      const t = tools.get(m[1]!);
      if (!t) throw new TrueframeError('tool_not_found', `No tool ${m[1]}`);
      const r = await t.run(await read(req, MAX_JSON), { whole: true });
      const text = r.content[0]?.type === 'text' ? r.content[0].text : '{}';
      const value = JSON.parse(text) as { error?: { code: string; message: string; hint?: string } };
      if (r.isError && value.error) throw new TrueframeError(value.error.code, value.error.message, value.error.hint);
      return value;
    }],
    ['POST', /^\/api\/project$/, async (_, req) => choose(z.strictObject({ path: z.string().max(4000) }).parse(await read(req, 10_000)).path)],
    // Deleting is a person's decision too. What it would take away is told first.
    ['GET', /^\/api\/removal$/, (_m, _req, url) => {
      const [run, design, root] = ['run', 'design', 'project'].map((k) => url.searchParams.get(k));
      if (run) return aboutRun({ store }, run, describeRun(store, run, { brief: true }));
      if (design) return aboutDesign({ store }, design);
      if (root) return { ...aboutProject(root, config.home), open: root === config.root };
      throw new TrueframeError('bad_request', 'Say what: run, design or project');
    }],
    ['POST', /^\/api\/remove$/, async (_, req) => {
      const a = z.union([z.strictObject({ run: z.string().max(100) }), z.strictObject({ report: z.string().max(100) }), z.strictObject({ check: z.strictObject({ run: z.string().max(100), node: z.string().max(500), kind: z.enum(['component', 'frame', 'behaviour']) }) }), z.strictObject({ design: z.string().max(2000), work: z.boolean() }), z.strictObject({ project: z.string().max(4000), data: z.boolean() })]).parse(await read(req, 10_000));
      if ('run' in a) { await now.fixes.leave(a.run); return now.workflows.remove(a.run); }
      if ('report' in a) { const r = await deleteReport(now, a.report); shown.delete(a.report); tell({ topics: ['reports', 'runs'], files: [] }); return r; }
      if ('check' in a) { const r = deleteCheck(now, a.check.run, a.check.node, a.check.kind); shown.clear(); tell({ topics: ['reports', 'runs'], files: [] }); return r; }
      if ('design' in a) return deleteDesign(now, a.design, { work: a.work });
      return removeProject(a.project, a.data);
    }],
    // Nothing an agent needs: it reads design_get_prototype.
    ['POST', /^\/api\/play$/, async (_, req) => { const a = z.strictObject({ design: z.string().max(2000), nodes: z.array(z.string().max(500)).min(1).max(60) }).parse(await read(req, 100_000)); return play(now, (await now.open(a.design)).id, a.nodes); }],
    ['GET', /^\/api\/run\/([\w-]+)$/, (m) => { const d = describeRun(store, m[1]!); return { ...d, pictures: pictures(d.reportId), fixes: [...now.fixes.list(`run:${d.runId}`), ...(d.reportId ? now.fixes.list(`report:${d.reportId}`) : [])].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)), fixOf: now.fixes.of(d.runId), fixer: now.fixes.agent, events: store.listEvents({ runId: m[1]!, limit: 2000 }) }; }],
    ['GET', /^\/api\/report\/([\w-]+)$/, (m) => {
      const a = store.getArtifact(m[1]!);
      if (a.kind !== 'report') throw new TrueframeError('not_a_report', `${a.id} is a ${a.kind}`);
      return { reportId: a.id, sessionId: a.sessionId, fixes: now.fixes.list(`report:${a.id}`), fixer: now.fixes.agent, ...(JSON.parse(readFileSync(a.path, 'utf8')) as object), iterations: a.sessionId ? store.listIterations(a.sessionId).map(({ summary: { regions: _, ...summary }, ...i }) => ({ ...i, summary })) : [] };
    }],
    ['POST', /^\/api\/approval\/([\w-]+)$/, async (m, req) => store.decideApproval(m[1]!, z.strictObject({ decision: z.enum(['approved', 'rejected']) }).parse(await read(req, 1000)).decision, 'dashboard')],
    // Starting an agent that changes files is a person's decision. Which differences there are is read here, never sent.
    ['POST', /^\/api\/fix$/, async (_, req) => {
      const ids = z.array(z.string().max(3000)).min(1).max(2000).optional();
      const wanted = { run: z.strictObject({ run: z.string().max(100), only: z.array(z.strictObject({ node: z.string().max(500), kind: z.enum(['component', 'frame', 'behaviour']), ids })).min(1).max(100).optional() }), report: z.strictObject({ report: z.string().max(100), ids }) };
      const { about, words, anyway } = z.strictObject({ about: z.union([wanted.run, wanted.report]), words: z.boolean().default(false), anyway: z.boolean().default(false) }).parse(await read(req, MAX_JSON));
      return words ? { text: now.fixes.text(about) } : now.fixes.add(about, { anyway });
    }],
    // An agent that only looks. It uses the account of the person, so a person starts it.
    ['POST', /^\/api\/compare$/, async (_, req) => {
      const { design, ...ask } = z.strictObject({ design: z.string().trim().min(1).max(2000), url: z.url({ protocol: /^https?$/ }).max(4000), about: z.string().trim().max(500).transform((s) => s || null).nullable().default(null), device: z.enum(['phone', 'desktop']).nullable().default(null), selector: z.string().trim().max(500).transform((s) => s || null).nullable().default(null) }).parse(await read(req, 20_000));
      return now.fixes.compare(design, ask);
    }],
    ['POST', /^\/api\/fix\/([\w-]+)\/stop$/, async (m, req) => { await read(req, 1000); return now.fixes.stop(m[1]!); }],
    ['GET', /^\/api\/baselines$/, () => store.listBaselines()],
    ['POST', /^\/api\/baseline\/([\w-]+)\/approve$/, async (m, req) => { await read(req, 1000); return store.approveBaseline(m[1]!); }],
    ['GET', /^\/api\/folders$/, (_m, _req, url) => listFolders(config, url.searchParams.get('path') ?? '', url.searchParams.has('near'))],
    ['GET', /^\/api\/settings$/, settings],
    ['PUT', /^\/api\/settings$/, async (_, req) => { config.update(await read(req, 100_000)); return settings(); }],
    ['POST', /^\/api\/settings\/accept$/, async (_, req) => { config.accept(z.strictObject({ grants: z.array(z.string().max(500)).min(1).max(100) }).parse(await read(req, 100_000)).grants); return settings(); }],
    ['PUT', /^\/api\/credentials$/, async (_, req) => {
      const secret = z.string().trim().min(8).max(1000).regex(/^[\x21-\x7e]+$/, 'must be a single line without spaces').nullable().optional();
      const c = z.strictObject({ figmaToken: secret, figmaTokenType: z.enum(['pat', 'oauth']).optional(), anthropicApiKey: secret }).safeParse(await read(req, 10_000));
      // The message must not repeat what was typed.
      if (!c.success) throw new TrueframeError('bad_settings', `Not saved: ${c.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
      const fixed = Object.keys(c.data).filter((k) => k in config.fixed);
      if (fixed.length) throw new TrueframeError('setting_locked', `${fixed.join(', ')} is set by an environment variable`);
      config.setCredentials(c.data);
      return settings();
    }],
    ['GET', /^\/api\/agents$/, () => ({ agents: listAgents(config), claude: config.root ? connectClaude(config.root, { write: false }) : null, autoConnect: config.autoConnect, entry: MCP_ENTRY })],
    ['POST', /^\/api\/agents\/reconnect$/, async (_, req) => { const { id } = z.strictObject({ id: z.string().max(100).optional() }).parse(await read(req, 1000)); return { asked: reconnectAgents(config, id).length }; }],
    ['POST', /^\/api\/agents\/connect$/, async (_, req) => {
      await read(req, 1000);
      if (!config.root) throw new TrueframeError('no_app', 'No project is open', 'Choose your project first.');
      return connectClaude(config.root, { write: true });
    }],
    ['GET', /^\/api\/bridge$/, () => ({ key: config.bridgeKey, address: `http://localhost:${hosts[0]!.split(':')[1]}`, snapshots: store.recentArtifacts('plugin-snapshot', 10).map((a) => ({ id: a.id, createdAt: a.createdAt, ...a.meta })) })],
    ['GET', /^\/api\/storage$/, () => ({ dataDir: config.dataDir, usage: store.usage() })],
    ['POST', /^\/api\/cache\/clear$/, async (_, req) => { await read(req, 1000); return store.pruneCache(0); }],
  ];

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const { key: given, embedded } = z.object({ key: z.string(), embedded: z.boolean().default(false) }).parse(await read(req, 1000));
      if (!equal(given, key)) return json(res, 401, { error: { code: 'unauthorized', message: 'This link is from an earlier start. Use the newest one.' } });
      return json(res, 200, { ok: true }, { 'set-cookie': `trueframe=${cookie}; HttpOnly; ${o.embed && embedded ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Strict'}; Path=/api` });
    }
    const signedIn = equal(/(?:^|;\s*)trueframe=([^;]+)/.exec(req.headers.cookie ?? '')?.[1], cookie);
    if (req.method === 'GET' && url.pathname === '/api/session') return json(res, 200, { signedIn });
    if (!signedIn) return json(res, 401, { error: { code: 'unauthorized', message: 'Open the dashboard with the link Trueframe printed.' } });

    if (req.method === 'GET' && url.pathname === '/api/events') return stream(req, res, url);
    const art = /^\/api\/artifact\/([\w-]+)$/.exec(url.pathname);
    if (req.method === 'GET' && art) {
      const a = store.getArtifact(art[1]!);
      // Exported SVGs come from a design and could hold scripts: shown on their own, they may do nothing.
      res.writeHead(200, { 'content-type': a.mime, 'content-length': String(statSync(a.path).size), 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
      return createReadStream(a.path).on('error', () => res.destroy()).pipe(res);
    }
    if (req.method === 'GET' && url.pathname === '/api/part') {
      const path = now.designs.partFile(url.searchParams.get('design') ?? '', url.searchParams.get('node') ?? '');
      if (!path) return json(res, 404, { error: { code: 'not_found', message: 'This picture is not here any more' } });
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(statSync(path).size), 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" });
      return createReadStream(path).on('error', () => res.destroy()).pipe(res);
    }
    for (const [method, path, run] of routes) {
      const m = path.exec(url.pathname);
      if (m && method === req.method) return json(res, 200, await run(m, req, url));
    }
    return json(res, 404, { error: { code: 'not_found', message: 'No such endpoint' } });
  }

  // ---- what changes while someone looks ----
  /** Files whose settings hold here. Others may write them: an editor, an agent, a second dashboard. */
  const stamp = () => [...(config.root ? [join(config.root, CONFIG_FILE)] : []), ...['settings.json', 'credentials.json'].map((f) => join(config.dataDir, f)), ...['trust.json', 'credentials.json'].map((f) => join(config.home, f))]
    .map((p) => { try { return statSync(p).mtimeMs; } catch { return 0; } }).join(' ');
  /** An agent that leaves changes nothing in the data. */
  const present = () => listAgents(config).map((a) => `${a.id} ${a.client} ${a.state}`).join('\n');
  let [marks, settled, there, quiet, beat] = [store.marks(), stamp(), present(), 0, 0];
  let unwatch: (() => void) | undefined;
  let ticking: NodeJS.Timeout | undefined;
  const send = (res: ServerResponse, change: Change) => res.write(`event: change\ndata: ${JSON.stringify(change)}\n\n`);
  function tell(change: Change) { for (const res of streams.keys()) send(res, change); }
  /** Follows the open project, as long as someone looks. */
  function watch() {
    unwatch?.();
    unwatch = undefined;
    // Also the end of a connection after everything was closed, so nothing is read here.
    if (!streams.size) { clearInterval(ticking); ticking = undefined; return; }
    [marks, settled, there] = [store.marks(), stamp(), present()];
    if (config.root) try { unwatch = watchProject(config.root, (files) => tell({ topics: ['code'], files: files.slice(0, 50) })); } catch (e) { console.error(`Changes in ${config.root} are not followed: ${(e as Error).message}`); }
    ticking ??= setInterval(tick, 400);
  }
  /** Whichever process writes: the database and the files are asked, not whoever changed them. */
  function tick() {
    for (const [res, s] of streams) {
      // Another project has its own events, counted from one.
      if (s.store !== store) { s.store = store; s.after = store.lastEventSeq(); }
      for (const e of store.listEvents({ runId: s.runId, after: s.after, limit: 200 })) { s.after = e.seq; quiet = 0; res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`); }
    }
    const [m, f] = [store.marks(), stamp()];
    const topics: Topic[] = [...(Object.keys(m) as Stored[]).filter((k) => m[k] !== marks[k]), ...(f === settled ? [] : ['settings' as const])];
    [marks, settled] = [m, f];
    if (++beat % 4 === 0) { const now = present(); if (now !== there) topics.push('agents'); there = now; }
    if (topics.length) { quiet = 0; tell({ topics, files: [] }); }
    if (++quiet % 40 === 0) for (const res of streams.keys()) res.write(': still here\n\n');
  }
  function stream(req: IncomingMessage, res: ServerResponse, url: URL) {
    const after = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? store.lastEventSeq());
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.write(': connected\n\n');
    streams.set(res, { after: Number.isSafeInteger(after) ? after : 0, runId: url.searchParams.get('run') ?? undefined, store });
    if (streams.size === 1) watch();
    res.on('close', () => { streams.delete(res); if (!streams.size) watch(); });
  }

  /** The Figma plugin runs on another origin without cookies, so it has its own key and one thing it may do. */
  async function bridge(req: IncomingMessage, res: ServerResponse) {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'POST', 'access-control-allow-private-network': 'true' };
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
    if (req.method !== 'POST') return json(res, 405, { error: { code: 'bad_request', message: 'Use POST' } }, cors);
    if (!equal(req.headers.authorization, `Bearer ${config.bridgeKey}`)) return json(res, 401, { error: { code: 'unauthorized', message: 'Wrong key. Copy it again from the Trueframe settings.' } }, cors);
    try {
      const { artifact, snapshot } = saveSnapshot(store, await read(req, MAX_SNAPSHOT));
      return json(res, 200, { saved: artifact.id, node: snapshot.node.document.name, variables: snapshot.variables.length }, cors);
    } catch (e) {
      if (!(e instanceof TrueframeError)) throw e;
      return json(res, 400, { error: { code: e.code, message: e.message } }, cors);
    }
  }

  function page(res: ServerResponse, path: string) {
    if (!existsSync(join(dist, 'index.html'))) return res.writeHead(503, { 'content-type': 'text/plain' }).end('The dashboard is not built. Run: pnpm build:dashboard');
    const root = realpathSync(dist);
    const full = path === '/' ? join(root, 'index.html') : join(root, path);
    if (!existsSync(full) || !realpathSync(full).startsWith(root + sep) || !statSync(full).isFile()) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[extname(full)] ?? 'application/octet-stream', 'content-security-policy': o.embed ? PAGE_CSP.replace("frame-ancestors 'none'", `frame-ancestors ${EDITORS}`) : PAGE_CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': path.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-store' });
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
      // The cookie of a panel in an editor would go along with what another site asks for.
      const site = req.headers['sec-fetch-site'];
      if (url.pathname.startsWith('/api/') && site && site !== 'same-origin' && site !== 'none') { json(res, 403, { error: { code: 'forbidden', message: 'Requests from other sites are refused' } }); return; }
      if (url.pathname.startsWith('/api/')) await api(req, res, url); else if (req.method === 'GET') page(res, decodeURIComponent(url.pathname)); else res.writeHead(405).end();
    })().catch((e: unknown) => {
      if (res.headersSent) { res.destroy(); return; }
      if (e instanceof z.ZodError) { json(res, 400, { error: { code: 'bad_request', message: z.prettifyError(e) } }); return; }
      const known = e instanceof TrueframeError;
      if (!known) console.error(e);
      json(res, known ? 400 : 500, { error: known ? { code: e.code, message: e.message, hint: e.hint } : { code: 'internal', message: 'Something went wrong; see the Trueframe log' } });
    });
  });
  const listen = (port: number) => new Promise<void>((ok, bad) => {
    server.once('error', (e: NodeJS.ErrnoException) => bad(e.code === 'EADDRINUSE' ? new TrueframeError('port_in_use', `Port ${port} is in use`, 'Trueframe may already be running there. Otherwise choose another with --port or in trueframe.config.json.') : e));
    server.listen(port, '127.0.0.1', () => { server.removeAllListeners('error'); ok(); });
  });
  // A port someone chose is that one or none. Otherwise a second app's dashboard takes the next.
  if (o.port !== undefined) await listen(o.port);
  else for (let port = DEFAULT_PORT; ; port++) try { await listen(port); break; } catch (e) { if (!(e instanceof TrueframeError) || port >= DEFAULT_PORT + 20) throw e; }
  const { port } = server.address() as AddressInfo;
  hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const url = `http://127.0.0.1:${port}`;
  await open();
  return { url, loginUrl: `${url}/#key=${key}`, async close() {
    clearInterval(tidying);
    for (const s of streams.keys()) s.destroy();
    streams.clear();
    watch();
    server.closeAllConnections();
    await new Promise<void>((r) => { server.close(() => r()); });
    await Promise.all([...left, ...(now === first ? [] : [now])].map((p) => p.close()));
  } };
}
