#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createPlatform, loadConfig } from '@pixelforge/platform';
import { createServer } from './server.ts';

// stdout carries the protocol; everything else must go to stderr.
const platform = createPlatform(loadConfig());
const server = createServer(platform);
let closing = false;
const stop = () => {
  if (closing) return;
  closing = true;
  void Promise.all([server.close(), platform.close()]).finally(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.stdin.on('end', stop);
await server.connect(new StdioServerTransport());
