import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const sdk = (f: string) => createRequire(import.meta.url).resolve(`@modelcontextprotocol/sdk/client/${f}`);
/**
 * A program that is started, asked and read like Claude Code. It uses the tools of PixelForge over the connection that
 * it is given, edits one file, and measures again the way it was told to.
 */
export function agentIn(dir: string, file: string) {
  const at = join(dir, 'agent');
  mkdirSync(at, { recursive: true });
  const program = join(at, 'claude.mjs');
  writeFileSync(program, `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Client } from ${JSON.stringify(sdk('index.js'))};
import { StdioClientTransport } from ${JSON.stringify(sdk('stdio.js'))};
const at = ${JSON.stringify(at)};
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const uses = (name, input) => say({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
const until = async (f) => { while (!existsSync(at + '/' + f)) await new Promise((r) => setTimeout(r, 30)); };
let prompt = '';
for await (const c of process.stdin) prompt += c;
const n = String(Date.now());
writeFileSync(at + '/asked-' + n + '.json', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), prompt }));
const data = JSON.parse(prompt.match(/<data>\\n([\\s\\S]*)\\n<\\/data>/)[1]);
const plan = readFileSync(at + '/plan', 'utf8');
say({ type: 'system', subtype: 'init' });
uses('Read', { file_path: data.project + '/${file}' });
if (plan === 'fail') { say({ type: 'result', subtype: 'success', is_error: true, result: 'You are not signed in' }); process.exit(1); }
if (plan === 'crash') { process.stderr.write('out of memory\\n'); process.exit(3); }
if (plan === 'wait') { await until('go'); say({ type: 'result', subtype: 'success', is_error: false, result: 'Nothing to do' }); process.exit(0); }
const o = JSON.parse(process.argv[process.argv.indexOf('--mcp-config') + 1]).mcpServers.pixelforge;
const c = new Client({ name: 'claude-code', version: '1' });
await c.connect(new StdioClientTransport({ command: o.command, args: o.args, env: { ...process.env, ...o.env }, stderr: 'ignore' }));
const call = async (name, args) => { const r = await c.callTool({ name, arguments: args }); if (r.isError) throw new Error(r.content[0].text); return r; };
await call('implementation_report_progress', { step: 'located', says: 'It is the tile.', files: [data.project + '/${file}'] });
uses('Edit', { file_path: data.project + '/${file}' });
appendFileSync(data.project + '/${file}', '// ' + n + '\\n');
await until('go');
uses('mcp__pixelforge__visual_check_component', {});
if (plan !== 'unmeasured') for (const x of data.checks) await call(x.measuredWith.tool, x.measuredWith.arguments);
if (plan === 'late') { await new Promise((r) => setTimeout(r, 50)); appendFileSync(data.project + '/${file}', '// late\\n'); }
await call('implementation_report_progress', { step: 'done', says: 'Corrected the tile.' });
await c.close();
say({ type: 'assistant', message: { content: [{ type: 'text', text: 'Corrected the tile.' }] } });
say({ type: 'result', subtype: 'success', is_error: false, result: 'Corrected the tile.' });
`);
  chmodSync(program, 0o755);
  const go = join(at, 'go');
  return {
    program,
    /** What it does the next time it is started. It then stops before it measures, until `go`. */
    plan(what: 'fix' | 'late' | 'unmeasured' | 'wait' | 'fail' | 'crash') { rmSync(go, { force: true }); writeFileSync(join(at, 'plan'), what); },
    go() { writeFileSync(go, ''); },
    asked: () => (existsSync(at) ? readdirSync(at) : []).filter((f) => f.startsWith('asked-')).sort().map((f) => JSON.parse(readFileSync(join(at, f), 'utf8')) as { args: string[]; cwd: string; prompt: string }),
  };
}
