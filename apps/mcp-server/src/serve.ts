import { randomUUID } from 'node:crypto';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createPlatform, loadConfig, projectDir } from '@pixelforge/platform';
import { PixelForgeError } from '@pixelforge/shared-types';
import { createServer } from './server.ts';

try {
  // stdout carries the protocol; everything else must go to stderr.
  const platform = createPlatform(loadConfig(process.env, projectDir(process.env)));
  const server = createServer(platform);
  // The front holds the connection, and stays when this process is replaced.
  const id = process.env['PIXELFORGE_AGENT'];
  platform.work.connect({ id: id ?? randomUUID(), owner: id ? process.ppid : process.pid, client: () => server.server.getClientVersion()?.name.slice(0, 80) ?? null, fix: process.env['PIXELFORGE_FIX'] });
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    void Promise.all([server.close(), platform.close()]).finally(() => process.exit(0));
  };
  process.on('SIGINT', stop).on('SIGTERM', stop).on('disconnect', stop);
  process.stdin.on('end', stop);
  // The front starts it anew only when that interrupts nothing.
  process.on('message', (m) => { if (m === 'busy?') process.send?.({ busy: platform.busy() }); });
  await server.connect(new StdioServerTransport());
} catch (e) {
  console.error(e instanceof PixelForgeError ? `${e.message}${e.hint ? `\n${e.hint}` : ''}` : e);
  process.exit(2);
}
