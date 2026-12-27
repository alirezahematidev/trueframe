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
  const state = { render: Buffer.alloc(0), /** The same at twice the size, where a test needs it. */ render2: null as Buffer | null, /** Another design instead of the card. */ nodes: null as ((ids: string[]) => object) | null, version: file.version };
  const server = await serve((req, res) => {
    const u = new URL(req.url ?? '/', server.url);
    requests.push({ path: u.pathname, query: u.searchParams, token: req.headers['x-figma-token'] as string | undefined });
    const special = intercept.shift();
    if (special) return special(req, res);
    if (u.pathname === '/render.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(u.searchParams.get('scale') === '2' && state.render2 ? state.render2 : state.render);
    if (req.headers['x-figma-token'] !== (o.token ?? 'secret')) return json(res, 403, { status: 403, err: 'Invalid token' });
    const [, , kind, key, sub] = u.pathname.split('/');
    if (key !== 'abcDEF1234567890') return json(res, 404, { status: 404, err: 'Not found' });
    const ids = (u.searchParams.get('ids') ?? '').split(',');
    if (kind === 'images') return json(res, 200, { err: null, images: Object.fromEntries(ids.map((i) => [i, i === '10:1' ? `${server.url}/render.png?scale=${u.searchParams.get('scale')}` : null])) });
    if (sub === 'meta') return json(res, 200, { file: { name: file.name, version: state.version, last_touched_at: file.lastModified } });
    if (sub === 'nodes') return json(res, 200, { ...(state.nodes ?? nodesResponse)(ids), version: state.version });
    if (sub === 'variables') return o.variables === false ? json(res, 403, { status: 403, error: true, message: 'Limited by Figma plan' }) : json(res, 200, variablesResponse);
    if (sub === 'images') return json(res, 200, { error: false, status: 200, meta: { images: { photo: `${server.url}/render.png` } } });
    if (!sub) return json(res, 200, fileResponse);
    return json(res, 404, { status: 404, err: 'Not found' });
  });
  return { ...server, requests, intercept, state, json, count: (part: string) => requests.filter((r) => r.path.includes(part)).length };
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
