import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileResponse, file, nodesResponse, variablesResponse } from '../../fixtures/product-card/design.ts';

export async function serve(handler: RequestListener): Promise<{ url: string; host: string; close(): Promise<void> }> {
  const s = createServer(handler);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${(s.address() as AddressInfo).port}`;
  return { url: `http://${host}`, host, close: () => new Promise((r) => { s.closeAllConnections(); s.close(() => r()); }) };
}
export function tempDir(): { path: string; remove(): void } {
  const path = mkdtempSync(join(tmpdir(), 'pixelforge-test-'));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));

/** Answers like api.figma.com for the product-card fixture. */
export async function mockFigma(o: { variables?: boolean; token?: string } = {}) {
  const requests: { path: string; query: URLSearchParams; token: string | undefined }[] = [];
  /** Handlers used up one per request, before the normal answer. */
  const intercept: ((req: IncomingMessage, res: ServerResponse) => void)[] = [];
  const state = { render: Buffer.alloc(0), /** The same at twice the size, where a test needs it. */ render2: null as Buffer | null, /** Another design instead of the card. */ nodes: null as ((ids: string[]) => object) | null, version: file.version,
    /** Nothing is answered before this, for tests that look at what happens meanwhile. */ hold: null as Promise<void> | null,
    /** Layers that Figma can draw besides the card. */ drawable: new Set<string>(), /** What each looks like by `ID@scale`, where a test needs that. */ pictures: new Map<string, Buffer>(), /** Where a component of a library is, by its key. Asking is refused while this is null. */ library: null as Record<string, { file_key: string; node_id: string }> | null, /** Other files, by key. */ files: {} as Record<string, (ids: string[]) => object> };
  const server = await serve(async (req, res): Promise<unknown> => {
    if (state.hold) await state.hold;
    const u = new URL(req.url ?? '/', server.url);
    requests.push({ path: u.pathname, query: u.searchParams, token: req.headers['x-figma-token'] as string | undefined });
    const special = intercept.shift();
    if (special) return special(req, res);
    if (u.pathname === '/render.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(state.pictures.get(`${u.searchParams.get('of')}@${u.searchParams.get('scale')}`) ?? (u.searchParams.get('scale') === '2' && state.render2 ? state.render2 : state.render));
    if (req.headers['x-figma-token'] !== (o.token ?? 'secret')) return json(res, 403, { status: 403, err: 'Invalid token' });
    const [, , kind, key, sub] = u.pathname.split('/');
    const component = decodeURIComponent(key ?? '');
    if (kind === 'components') return state.library === null ? json(res, 403, { status: 403, err: 'Invalid scope(s). This endpoint requires the library_assets:read scope' }) : state.library[component] ? json(res, 200, { status: 200, error: false, meta: { key, ...state.library[component] } }) : json(res, 404, { status: 404, err: 'Not found' });
    if (state.files[key!] && sub === 'nodes') return json(res, 200, { ...state.files[key!]!((u.searchParams.get('ids') ?? '').split(',')), version: '7' });
    if (key !== 'abcDEF1234567890') return json(res, 404, { status: 404, err: 'Not found' });
    const ids = (u.searchParams.get('ids') ?? '').split(',');
    if (kind === 'images') return json(res, 200, { err: null, images: Object.fromEntries(ids.map((i) => [i, i === '10:1' || state.drawable.has(i) || state.pictures.has(`${i}@1`) ? `${server.url}/render.png?scale=${u.searchParams.get('scale')}&of=${encodeURIComponent(i)}` : null])) });
    if (sub === 'meta') return json(res, 200, { file: { name: file.name, version: state.version, last_touched_at: file.lastModified } });
    if (sub === 'nodes') return json(res, 200, { ...(state.nodes ?? nodesResponse)(ids), version: state.version });
    if (sub === 'variables') return o.variables === false ? json(res, 403, { status: 403, error: true, message: 'Limited by Figma plan' }) : json(res, 200, variablesResponse);
    if (sub === 'images') return json(res, 200, { error: false, status: 200, meta: { images: { photo: `${server.url}/render.png` } } });
    if (!sub) return json(res, 200, fileResponse);
    return json(res, 404, { status: 404, err: 'Not found' });
  });
  return { ...server, requests, intercept, state, json, count: (part: string) => requests.filter((r) => r.path.includes(part)).length };
}

/** Stands for the MCP server of the Figma desktop app, which answers for the file that is open in it. */
export async function mockFigmaApp(answers: Record<string, (args: Record<string, unknown>) => string>) {
  const calls: { tool: string; nodeId: string }[] = [];
  const server = await serve(async (req, res) => {
    if (req.method !== 'POST') return void res.writeHead(405).end();
    let body = '';
    for await (const c of req) body += String(c);
    const m = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } };
    if (m.id === undefined) return void res.writeHead(202).end();
    const { name = '', arguments: args = {} } = m.params ?? {};
    if (m.method === 'tools/call') calls.push({ tool: name, nodeId: String(args['nodeId']) });
    const result = m.method === 'initialize' ? { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Figma', version: '1' } }
      : m.method === 'tools/list' ? { tools: Object.keys(answers).map((n) => ({ name: n, inputSchema: { type: 'object' } })) }
      : answers[name] ? { content: [{ type: 'text', text: answers[name](args) }] } : { isError: true, content: [{ type: 'text', text: `Unknown tool ${name}` }] };
    json(res, 200, { jsonrpc: '2.0', id: m.id, result });
  });
  return { ...server, calls, mcp: `${server.url}/mcp` };
}

/** Serves pages by path, and the Inter font files. */
export async function mockApp(pages: Record<string, string>) {
  const fonts = new URL('../../node_modules/@fontsource/inter/files/', import.meta.url);
  const server = await serve((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const font = /^\/fonts\/([\w-]+\.woff2)$/.exec(path)?.[1];
    if (font && existsSync(new URL(font, fonts))) return res.writeHead(200, { 'content-type': 'font/woff2' }).end(readFileSync(new URL(font, fonts)));
    const body = pages[path];
    if (body === undefined) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
  });
  return { ...server, pages };
}
