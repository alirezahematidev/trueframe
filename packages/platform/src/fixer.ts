import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alive, describeRun, fixInput, fixPrompt, fixView, joined, sourceOf, type FixInput, type FixRequest, type FixView } from '@pixelforge/agent-workflows';
import { assertAllowedUrl } from '@pixelforge/browser-runner';
import { authorizeProject } from '@pixelforge/project-analyzer';
import { PixelForgeError } from '@pixelforge/shared-types';
import { lines } from '@pixelforge/shared-types/lines';
import type { Fix, Store } from '@pixelforge/storage';
import type { Config } from './config.ts';

/** An agent that goes on for longer is lost. */
const LONGEST_MS = 45 * 60_000;
/** An agent that did something so short a time ago is still at it. */
const QUIET_MS = 60_000;
/** What it may use besides PixelForge. Nothing that runs a program or reaches the network. */
const TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];

/** Claude Code on this machine, or `null`. `PIXELFORGE_CLAUDE` names another file, or is "off". */
export function findClaude(env: NodeJS.ProcessEnv = process.env): string | null {
  const works = (f: string) => { try { accessSync(f, constants.X_OK); return statSync(f).isFile(); } catch { return false; } };
  const own = env['PIXELFORGE_CLAUDE'];
  if (own) return own !== 'off' && isAbsolute(own) && works(own) ? own : null;
  const home = env['HOME'] ?? homedir();
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  // An editor starts programs with a shorter PATH than a terminal has.
  return [...(env['PATH'] ?? '').split(delimiter).filter(isAbsolute), join(home, '.local/bin'), join(home, '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin'].map((d) => join(d, name)).find(works) ?? null;
}
/** The program that serves the tools: this very PixelForge, whatever the project has installed. */
function ownProgram(): string {
  const here = fileURLToPath(import.meta.url);
  const found = [join(dirname(here), 'pixelforge.js'), join(dirname(here), '../../../apps/cli/src/main.ts')].find((f) => existsSync(f));
  if (!found) throw new PixelForgeError('internal', 'PixelForge does not find its own program');
  return found;
}
type Json = Record<string, unknown>;
const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Gives differences to Claude Code, one piece of work after the other. */
export class Fixer {
  readonly #store: Store;
  readonly #config: Config;
  #now: { id: string; child: ChildProcess; end: (status: 'stopped' | 'failed', why: string | null) => void; over: Promise<void> } | undefined;
  #timer: NodeJS.Timeout | undefined;
  #closed = false;
  constructor(o: { store: Store; config: Config }) { this.#store = o.store; this.#config = o.config; }

  get active(): boolean { return !!this.#now || !!this.#timer; }
  /** Whether there is an agent to start here. */
  get agent(): string | null { return findClaude() ? 'Claude Code' : null; }
  /** What was asked for about something, the newest first. */
  list(source: string): FixView[] { return this.#store.listFixes({ source }).map((f) => fixView(this.#store, f, alive)); }
  /** The fix that a workflow is about, and where it came from. */
  of(runId: string): (FixView & { source: string }) | null { const f = this.#store.listFixes({ runId })[0]; return f ? { ...fixView(this.#store, f, alive), source: f.source } : null; }
  /** The request in words, for an agent that somebody runs by themselves. */
  text(r: FixRequest): string { return fixPrompt(fixInput(this.#store, r, this.#config.root)); }

  /** `anyway`: also where the page is gone, so that nothing can be measured. */
  async add(r: FixRequest, o: { anyway?: boolean } = {}): Promise<FixView> {
    const [store, source] = [this.#store, sourceOf(r)];
    const input = fixInput(store, r, this.#config.root);
    if (!findClaude()) throw new PixelForgeError('no_agent', 'Claude Code was not found on this computer', 'Install it, or copy the request and give it to your own agent.');
    if (!input.project) throw new PixelForgeError('no_app', 'It is not known which project this belongs to', 'Open the project first.');
    input.project = authorizeProject(input.project, this.#config.projectRoots);
    if ('run' in r) {
      const { agent, updatedAt } = describeRun(store, r.run);
      if (agent && !agent.done && agent.connected && (agent.now.length || Date.now() - Date.parse(updatedAt) < QUIET_MS)) throw new PixelForgeError('agent_at_work', 'An agent is working on this right now', 'Two at once would undo what the other does. Wait until it is done.');
    }
    if (!o.anyway) await this.#answers([...new Set(input.checks.map((c) => c.url))]);
    this.#tidy();
    const waiting = store.listFixes({ source, open: true });
    const twice = (f: Fix) => input.items.every((i) => (f.input as unknown as FixInput).items.some((x) => x.ref === i.ref && x.nodeIdOfCheck === i.nodeIdOfCheck && x.kind === i.kind));
    // Pressed twice, or in two windows.
    const same = waiting.find(twice);
    if (same) return fixView(store, same, alive);
    const open = waiting.find((f) => f.status === 'queued' && f.owner === process.pid);
    const into = open && store.updateFix(open.id, { input: joined(open.input as unknown as FixInput, input) as unknown as Json }, ['queued']) ? open.id : store.createFix(source, input as unknown as Json, process.pid).id;
    this.#next();
    return fixView(store, store.getFix(into), alive);
  }
  async stop(id: string): Promise<FixView> {
    const store = this.#store;
    const f = store.getFix(id);
    if (this.#now?.id === id) { const { end, over } = this.#now; end('stopped', null); await over; }
    else if (f.status === 'queued' || !alive(f.owner)) store.updateFix(id, { status: 'stopped' }, ['queued', 'running']);
    else if (f.status === 'running') throw new PixelForgeError('elsewhere', 'Another PixelForge started this', 'Stop it in the dashboard where it was started.');
    return fixView(store, store.getFix(id), alive);
  }
  /** Before a workflow is deleted: nobody shall go on with what is gone. */
  async leave(runId: string): Promise<void> {
    for (const f of [...this.#store.listFixes({ source: `run:${runId}`, open: true }), ...this.#store.listFixes({ runId, open: true })]) await this.stop(f.id).catch(() => undefined);
  }
  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const f of this.#store.listFixes({ open: true })) if (f.owner === process.pid && f.status === 'queued') this.#store.updateFix(f.id, { status: 'stopped', error: 'PixelForge was closed' }, ['queued']);
    if (this.#now) { const { end, over } = this.#now; end('stopped', 'PixelForge was closed'); await over; }
  }

  /** Nothing can be measured on a page that is not there. */
  async #answers(urls: string[]): Promise<void> {
    for (const url of urls) {
      assertAllowedUrl(url, this.#config.allowedHosts);
      await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: 'manual' }).then((r) => r.body?.cancel(), () => { throw new PixelForgeError('page_gone', `${url} does not answer`, 'The agent measures its work on this page. Start your app, then try again. A page that PixelForge only made for a comparison is gone after it: compare a page of your app instead.'); });
    }
  }
  /** One whose PixelForge is gone would block all others. */
  #tidy(): void { for (const f of this.#store.listFixes({ open: true })) if (!alive(f.owner)) this.#store.updateFix(f.id, { status: 'stopped', error: 'PixelForge was closed before it was finished' }, ['queued', 'running']); }
  #next(): void {
    if (this.#closed || this.#now) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const mine = this.#store.listFixes({ open: true }).filter((f) => f.status === 'queued' && f.owner === process.pid).at(-1);
    if (!mine) return;
    if (this.#store.claimFix(mine.id)) { this.#start(this.#store.getFix(mine.id)); return; }
    // Another PixelForge has one running in the same project.
    this.#timer = setTimeout(() => { this.#timer = undefined; this.#tidy(); this.#next(); }, 2000);
  }
  #start(f: Fix): void {
    const store = this.#store;
    const input = f.input as unknown as FixInput;
    const state: { said?: string; doing?: string | null } = {};
    let over!: () => void;
    const done = new Promise<void>((r) => { over = r; });
    let ended = false;
    let result: { ok: boolean; text: string } | undefined;
    let stderr = '';
    let kill: NodeJS.Timeout | undefined;
    let ending: { status: 'stopped' | 'failed'; why: string | null } | undefined;
    const save = (u: Parameters<Store['updateFix']>[1]) => { try { store.updateFix(f.id, { state, ...u }, ['running']); } catch { /* deleted meanwhile */ } };
    const finish = (status: 'done' | 'failed' | 'stopped', error: string | null) => {
      if (ended) return;
      ended = true;
      clearTimeout(kill);
      clearTimeout(limit);
      state.doing = null;
      save({ status, error });
      this.#now = undefined;
      over();
      this.#next();
    };
    // Set by a Claude Code that this was started from. The new one is no part of it.
    const { CLAUDECODE: _, CLAUDE_CODE_ENTRYPOINT: _e, CLAUDE_CODE_SSE_PORT: _p, CLAUDE_CODE_SESSION_ID: _s, PIXELFORGE_AGENT: _a, ...env } = process.env;
    const limit = setTimeout(() => end('failed', 'It did not come to an end, so it was stopped'), LONGEST_MS);
    limit.unref();
    let child: ChildProcess;
    const end = (status: 'stopped' | 'failed', why: string | null) => {
      if (ended || ending) return;
      ending = { status, why };
      child.kill('SIGTERM');
      kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    };
    try {
      // The same data as here, and a server that knows the project, also where none is open in the dashboard.
      const where = this.#config.root ? { PIXELFORGE_APP: this.#config.root } : { PIXELFORGE_APP: input.project, PIXELFORGE_DATA: this.#config.dataDir };
      const servers = { mcpServers: { pixelforge: { type: 'stdio', command: process.execPath, args: [ownProgram(), 'mcp'], env: { PIXELFORGE_FIX: f.id, ...where, PIXELFORGE_TOOLS: 'focused' } } } };
      child = spawn(findClaude() ?? 'claude', ['-p', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', JSON.stringify(servers), '--permission-mode', 'acceptEdits', '--tools', TOOLS.join(','), '--allowedTools', 'mcp__pixelforge'], { cwd: input.project, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { queueMicrotask(() => finish('failed', (e as Error).message)); this.#now = { id: f.id, child: undefined as never, end: () => undefined, over: done }; return; }
    this.#now = { id: f.id, child, end, over: done };
    child.stdin!.on('error', () => { /* it has stopped; "close" says so */ });
    child.stdin!.end(fixPrompt(input));
    child.stderr!.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
    lines(child.stdout!, (line) => {
      let m: unknown;
      try { m = JSON.parse(line.toString('utf8')); } catch { return; }
      if (!isJson(m)) return;
      if (m['type'] === 'result') { result = { ok: m['is_error'] !== true && m['subtype'] === 'success', text: typeof m['result'] === 'string' ? m['result'].trim() : '' }; return; }
      if (m['type'] !== 'assistant' || !isJson(m['message']) || !Array.isArray(m['message']['content'])) return;
      const before = JSON.stringify(state);
      for (const c of m['message']['content'].filter(isJson)) {
        if (c['type'] === 'text' && typeof c['text'] === 'string' && c['text'].trim()) { state.said = cut(c['text'].trim(), 2000); state.doing = null; }
        if (c['type'] === 'tool_use') state.doing = doing(String(c['name']), isJson(c['input']) ? c['input'] : {}, input.project);
      }
      if (JSON.stringify(state) !== before) save({});
    });
    child.on('error', (e) => finish('failed', `Claude Code could not be started: ${e.message}`));
    child.on('close', (code) => {
      if (result?.text) state.said = cut(result.text, 2000);
      if (ending) finish(ending.status, ending.why);
      else if (result?.ok) finish('done', null);
      else finish('failed', cut(result?.text || stderr.trim().split('\n').slice(-3).join(' ') || `Claude Code ended with code ${code} and gave no reason`, 500));
    });
  }
}
/** What a call of the agent is about, as people say it. */
function doing(name: string, a: Json, root: string): string | null {
  const path = typeof a['file_path'] === 'string' ? a['file_path'] : null;
  const file = path ? (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path) : 'a file';
  if (name === 'Read') return `Reading ${file}`;
  if (name === 'Edit' || name === 'Write') return `Changing ${file}`;
  if (name === 'Glob' || name === 'Grep') return 'Searching the code';
  if (name.includes('visual_')) return 'Measuring on the page';
  if (name.includes('locate_design')) return 'Looking for the code it belongs to';
  return name.startsWith('mcp__pixelforge__') ? 'Reading the design' : null;
}
