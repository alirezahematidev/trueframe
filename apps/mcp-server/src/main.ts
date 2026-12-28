#!/usr/bin/env node
// An agent talks to the front, which stays; the server behind it can be started anew without the agent losing its tools.
if (process.argv.includes('--server')) await import('./serve.ts');
else await (await import('./front.ts')).front([...process.execArgv, ...process.argv.slice(1), '--server']);
