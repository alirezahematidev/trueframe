import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { homeOf } from '@trueframe/platform/home';

// Used when the extension is removed too, where there is no editor to ask, so nothing here may need one.

const NAME = 'trueframe';
type Json = Record<string, unknown>;
const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** How to start the server: a program that works as Node, and what it needs to know. */
export interface Entry { command: string; args: string[]; env: Record<string, string> }
/** `ours`: started through the launcher. `other`: somebody set it up by themselves, which stays as it is. */
export type Known = { by: 'ours' | 'other'; command: string; env: unknown } | null;

/**
 * The folder of an extension has its version in its name, so an agent would look for the server in vain after an update.
 * It is given this file instead, which stays where it is and names the servers of all editors that have the extension.
 */
export const launcherOf = (env: NodeJS.ProcessEnv): string => join(homeOf(env), 'editor', 'mcp.mjs');

const SERVERS = /^const servers = (\[.*\]);$/m;
/** The servers that the launcher names and that are still there. */
export function serversOf(env: NodeJS.ProcessEnv): string[] {
  try { return (JSON.parse(SERVERS.exec(readFileSync(launcherOf(env), 'utf8'))![1]!) as string[]).filter((f) => existsSync(f)); } catch { return []; }
}
/** Names these servers in the launcher, the first of which is used. */
export function writeLauncher(env: NodeJS.ProcessEnv, servers: string[]): void {
  const file = launcherOf(env);
  const text = `// Written by the Trueframe extension, which keeps it up to date. Agents start Trueframe with it.
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const servers = ${JSON.stringify([...new Set(servers)])};
const server = servers.find((f) => existsSync(f));
if (!server) {
  console.error('The Trueframe extension is not installed any more. To forget it: claude mcp remove --scope user trueframe');
  process.exit(1);
}
process.argv[1] = server;
await import(pathToFileURL(server).href);
`;
  try { if (readFileSync(file, 'utf8') === text) return; } catch { /* not there yet */ }
  mkdirSync(join(homeOf(env), 'editor'), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.${process.pid}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/** What Claude Code has under this name for all projects. Its file is only read here: it writes to it all the time itself. */
export function knownToClaude(env: NodeJS.ProcessEnv): Known {
  const file = env['CLAUDE_CONFIG_DIR'] ? join(env['CLAUDE_CONFIG_DIR'], '.claude.json') : join(env['HOME'] ?? homedir(), '.claude.json');
  try {
    const all = (JSON.parse(readFileSync(file, 'utf8')) as Json)['mcpServers'];
    const e = isJson(all) ? all[NAME] : undefined;
    if (!isJson(e)) return null;
    return { by: Array.isArray(e['args']) && e['args'][0] === launcherOf(env) ? 'ours' : 'other', command: String(e['command'] ?? ''), env: e['env'] };
  } catch { return null; }
}

const run = (program: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<void>((ok, bad) => {
  execFile(program, args, { env, cwd: homedir(), timeout: 30_000 }, (e, out, err) => (e ? bad(new Error((err || out || e.message).trim().split('\n').slice(-3).join(' '))) : ok()));
});
/** Adds the server to Claude Code, for all projects. Whether that changed something. */
export async function addToClaude(claude: string, entry: Entry, env: NodeJS.ProcessEnv): Promise<boolean> {
  const known = knownToClaude(env);
  if (known?.by === 'other') return false;
  // Added by another editor, it is as good as from here, unless that one is gone.
  if (known && (known.command === entry.command ? JSON.stringify(known.env) === JSON.stringify(entry.env) : existsSync(known.command))) return false;
  if (known) await run(claude, ['mcp', 'remove', '--scope', 'user', NAME], env);
  await run(claude, ['mcp', 'add-json', '--scope', 'user', NAME, JSON.stringify({ type: 'stdio', ...entry })], env);
  return true;
}
/** Takes it out again, if it was added here. */
export async function removeFromClaude(claude: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (knownToClaude(env)?.by !== 'ours') return false;
  await run(claude, ['mcp', 'remove', '--scope', 'user', NAME], env);
  return true;
}

/** What is left to do once the extension in this folder is gone: other versions and other editors go on using the rest. */
export async function forget(folder: string, claude: string | null, env: NodeJS.ProcessEnv): Promise<void> {
  const left = serversOf(env).filter((f) => !f.startsWith(folder + sep));
  if (left.length) writeLauncher(env, left);
  else if (claude) await removeFromClaude(claude, env);
}
