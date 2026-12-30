import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { TrueframeError } from '@trueframe/shared-types';

// Loaded by the small process that keeps an agent connected, so it must stay light.

/** One agent that has Trueframe open as its MCP server. */
export interface Agent {
  id: string; pid: number; cwd: string; root: string | null; dataDir: string; version: string;
  /** As the agent names itself. */
  client: string | null; startedAt: string; connectedAt: string | null;
  state: 'starting' | 'ready' | /** Asked to reconnect, once its work is done. */ 'finishing' | 'failed';
  error: string | null;
  /** The latest piece of work on a design that it began. An editor opens the dashboard there. */
  work: { run: string; root: string | null; at: string } | null;
}
const folder = (home: string) => join(home, 'agents');
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** This process's own entry. It is a file, so that a dashboard started later finds it. */
export class AgentSeat {
  readonly #dir: string;
  #value: Agent;
  constructor(home: string, about: Pick<Agent, 'cwd' | 'root' | 'dataDir' | 'version'>) {
    this.#dir = folder(home);
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    this.#value = { ...about, id: randomUUID(), pid: process.pid, client: null, startedAt: new Date().toISOString(), connectedAt: null, state: 'starting', error: null, work: null };
    this.set({});
  }
  get id(): string { return this.#value.id; }
  set(change: Partial<Agent>): void {
    this.#value = { ...this.#value, ...change };
    const path = join(this.#dir, `${this.#value.id}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify(this.#value), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }
  /** Whether someone asked for a new connection since the last call. */
  asked(): boolean {
    const path = join(this.#dir, `${this.#value.id}.reconnect`);
    if (!existsSync(path)) return false;
    rmSync(path, { force: true });
    return true;
  }
  close(): void { for (const end of ['json', 'reconnect']) rmSync(join(this.#dir, `${this.#value.id}.${end}`), { force: true }); }
}

const inside = (p: string, root: string) => { try { return `${realpathSync(p)}${sep}`.startsWith(`${realpathSync(root)}${sep}`); } catch { return false; } };
/** Agents that work in this app, or that share its data. */
export function listAgents(c: { home: string; root: string | null; dataDir: string }): Agent[] {
  const dir = folder(c.home);
  if (!existsSync(dir)) return [];
  const all = readdirSync(dir).filter((f) => f.endsWith('.json')).flatMap((f): Agent[] => {
    try {
      const a = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Agent;
      if (alive(a.pid)) return [a];
      // It was killed before it could tidy up.
      for (const end of ['json', 'reconnect']) rmSync(join(dir, f.replace(/json$/, end)), { force: true });
    } catch { /* being written or removed right now */ }
    return [];
  });
  // One started above the app has not heard yet that this is the app someone chose.
  return all.filter((a) => a.dataDir === c.dataDir || (c.root !== null && (inside(a.cwd, c.root) || (a.root === null && inside(c.root, a.cwd))))).sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
}
/** Asks agents to start Trueframe anew without losing their connection. They do so once nothing is running in them. */
export function reconnectAgents(c: { home: string; root: string | null; dataDir: string }, id?: string, o: { /** Only those that keep their data elsewhere. */ strayed?: boolean } = {}): Agent[] {
  const agents = listAgents(c).filter((a) => (id === undefined || a.id === id) && !(o.strayed && a.dataDir === c.dataDir));
  if (id !== undefined && !agents.length) throw new TrueframeError('agent_not_found', 'That agent is no longer connected');
  for (const a of agents) writeFileSync(join(folder(c.home), `${a.id}.reconnect`), '', { mode: 0o600 });
  return agents;
}

const NAME = 'trueframe';
/** `--no`: if it is not installed, npx must not fetch whatever has this name. */
export const MCP_ENTRY = { type: 'stdio', command: 'npx', args: ['--no', '--', 'trueframe', 'mcp'] };
export interface Connection {
  /** `added` now, `present` before, `available`: could be added, `not-installed`: this app does not have Trueframe as a package, `unreadable`: the file must be corrected by hand. */
  state: 'added' | 'present' | 'available' | 'not-installed' | 'unreadable';
  /** The file that names Trueframe, or would. */
  file: string;
}
type Json = Record<string, unknown>;
const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (v: unknown) => isJson(v) && isJson(v['mcpServers']) && NAME in v['mcpServers'];

/** Whether Claude Code knows Trueframe in this app. With `write`, it is added to the app's `.mcp.json`; other entries stay as they are. */
export function connectClaude(root: string, o: { write: boolean; env?: NodeJS.ProcessEnv }): Connection {
  const { env = process.env } = o;
  const file = join(root, '.mcp.json');
  let text = '';
  let own: unknown = {};
  try { if (existsSync(file)) { text = readFileSync(file, 'utf8'); own = JSON.parse(text); } } catch { return { state: 'unreadable', file }; }
  if (!isJson(own) || (own['mcpServers'] !== undefined && !isJson(own['mcpServers']))) return { state: 'unreadable', file };
  if (has(own)) return { state: 'present', file };
  // Claude Code's own settings are only read. An entry there would hide the one in the app, or be hidden by it.
  const claude = env['CLAUDE_CONFIG_DIR'] ? join(env['CLAUDE_CONFIG_DIR'], '.claude.json') : join(env['HOME'] ?? homedir(), '.claude.json');
  try {
    const c = JSON.parse(readFileSync(claude, 'utf8')) as Json;
    if (has(c) || (isJson(c['projects']) && has(c['projects'][root]))) return { state: 'present', file: claude };
  } catch { /* Claude Code is not used here, or keeps this elsewhere */ }
  if (!existsSync(join(root, 'node_modules', NAME, 'package.json'))) return { state: 'not-installed', file };
  if (!o.write) return { state: 'available', file };
  const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? '  ';
  writeFileSync(file, `${JSON.stringify({ ...own, mcpServers: { ...own['mcpServers'] as Json | undefined, [NAME]: MCP_ENTRY } }, null, indent)}\n`);
  return { state: 'added', file };
}

/** What opening the dashboard, or another project in it, does for agents. A failure is told, not thrown: the dashboard works without them. */
export function connectAgents(c: { home: string; root: string | null; dataDir: string; autoConnect: boolean }): { claude: Connection | null; agents: Agent[]; error: string | null } {
  let claude: Connection | null = null;
  try {
    if (!c.autoConnect) return { claude, agents: [], error: null };
    if (c.root) claude = connectClaude(c.root, { write: true });
    return { claude, agents: reconnectAgents(c), error: null };
  } catch (e) { return { claude, agents: [], error: (e as Error).message }; }
}
