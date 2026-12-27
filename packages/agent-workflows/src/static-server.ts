import { createReadStream, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.ico': 'image/x-icon',
};

/** Shows a folder of plain HTML to the browser on this machine, and to nothing else. */
export async function serveFolder(folder: string): Promise<{ url: string; close(): Promise<void> }> {
  const root = realpathSync(folder);
  let hosts: string[] = [];
  const server = createServer((req, res) => {
    const no = (status: number) => { res.writeHead(status).end(); };
    // Another site could point its own domain at this address.
    if (!hosts.includes(req.headers.host ?? '')) return no(403);
    if (req.method !== 'GET' && req.method !== 'HEAD') return no(405);
    let path: string;
    try { path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname); } catch { return no(400); }
    if (path.includes('\0') || path.split('/').some((p) => p.startsWith('.'))) return no(404);
    try {
      let full = realpathSync(join(root, path));
      if (statSync(full).isDirectory()) full = realpathSync(join(full, 'index.html'));
      if (!full.startsWith(root + sep) || !statSync(full).isFile()) return no(404);
      res.writeHead(200, { 'content-type': TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      if (req.method === 'HEAD') res.end(); else createReadStream(full).on('error', () => res.destroy()).pipe(res);
    } catch { no(404); }
  });
  await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
  const { port } = server.address() as AddressInfo;
  hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
