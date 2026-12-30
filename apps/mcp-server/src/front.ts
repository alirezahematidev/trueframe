import { spawn, type ChildProcess } from 'node:child_process';
import { AgentSeat } from '@trueframe/platform/agents';
import { AS_NODE, dataDirOf, findRoot, homeOf, projectDir, VERSION } from '@trueframe/platform/home';
import { lines } from '@trueframe/shared-types/lines';

interface Message { id?: string | number; method?: string; params?: { clientInfo?: { name?: unknown }; requestId?: string | number; arguments?: { design?: unknown } }; result?: unknown; error?: unknown }
/** Two failures closer together than this are one that would repeat. */
const AGAIN_MS = 10_000;

/**
 * Holds the connection to an agent and passes messages on to a server process. When that is asked to start anew, or
 * stops by itself, the next one is introduced to the agent as the agent once introduced itself, so it never notices.
 */
export async function front(args: string[]): Promise<void> {
  const { env } = process;
  const cwd = projectDir(env);
  /** Set by an editor: the app gets its folder when a design is first worked on, and not before. */
  let adopts = env['TRUEFRAME_ADOPT'] === '1';
  let adopted = false;
  const about = () => { const root = findRoot(cwd, env, adopted); return { root, dataDir: dataDirOf(env, root) }; };
  const seat = new AgentSeat(homeOf(env), { cwd, version: VERSION, ...about() });

  let child: ChildProcess | undefined;
  let up = false;
  let closing = false;
  let wanted = false;
  let failedAt = -Infinity;
  let said = '';
  let hello: { line: Buffer; id: string | number } | undefined;
  /** Whether the agent got the answer to that. */
  let greeted = false;
  let ready: Buffer | undefined;
  let replay = 0;
  /** Requests without an answer yet. */
  const open = new Set<string | number>();
  /** What the agent sent while no server could take it. */
  let waiting: Buffer[] = [];
  /** Set while what the agent sends has to wait for the next server. */
  let holding = false;

  const toAgent = (line: Buffer | string) => process.stdout.write(typeof line === 'string' ? `${line}\n` : Buffer.concat([line, Buffer.from('\n')]));
  const toServer = (line: Buffer) => { if (up && !holding && child?.stdin?.writable) child.stdin.write(Buffer.concat([line, Buffer.from('\n')])); else waiting.push(line); };
  const refuse = (id: string | number, message: string) => toAgent(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message } }));

  function start(): void {
    // The next server goes on with the work of this agent.
    const own = spawn(process.execPath, adopted ? [...args, '--adopt'] : args, { env: { ...env, ...AS_NODE, TRUEFRAME_AGENT: seat.id }, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    child = own;
    said = '';
    own.stderr!.on('data', (d: Buffer) => { said = (said + d.toString()).slice(-2000); process.stderr.write(d); });
    own.stdin!.on('error', () => { /* it has stopped; "exit" says so */ });
    const id = `trueframe-front-${++replay}`;
    const flush = () => { up = true; const w = waiting; waiting = []; for (const l of w) toServer(l); };
    lines(own.stdout!, (line) => {
      let m: Message;
      try { m = JSON.parse(line.toString('utf8')) as Message; } catch { return; }
      if (m.method === undefined && m.id !== undefined) {
        if (m.id === id) {
          if (ready) own.stdin!.write(Buffer.concat([ready, Buffer.from('\n')]));
          seat.set({ ...about(), state: 'ready', error: null, connectedAt: new Date().toISOString() });
          flush();
          // Another version may have other tools.
          toAgent('{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}');
          return;
        }
        if (!greeted && m.id === hello?.id) { greeted = true; seat.set({ state: 'ready', connectedAt: new Date().toISOString() }); }
        open.delete(m.id);
      }
      toAgent(line);
    });
    own.on('message', (m: { work?: { run: string; root: string | null } }) => { if (m.work) seat.set({ work: { ...m.work, at: new Date().toISOString() } }); });
    own.on('exit', () => { if (child === own) stopped(); });
    own.on('error', (e) => { said ||= e.message; if (child === own) stopped(); });
    if (hello && greeted) {
      own.stdin!.write(`${JSON.stringify({ ...JSON.parse(hello.line.toString('utf8')) as object, id })}\n`);
    } else flush();
  }

  /** The server ended without being asked to. */
  function stopped(): void {
    child = undefined;
    up = false;
    if (closing) return;
    const why = said.trim().split('\n').slice(-3).join(' ') || 'It gave no reason.';
    for (const id of open) refuse(id, `Trueframe stopped unexpectedly: ${why}`);
    open.clear();
    waiting = [];
    seat.set({ state: 'failed', error: why });
    // An agent whose first message failed gives up on this process, so there is nothing to keep.
    if (hello && !greeted) { void end(1); return; }
    const early = Date.now() - failedAt < AGAIN_MS;
    failedAt = Date.now();
    // Trying again at once would only fail again. Then the next message does.
    if (!early) start();
  }

  const gone = (c: ChildProcess, ms: number) => new Promise<void>((done) => {
    if (c.exitCode !== null || c.signalCode !== null) { done(); return; }
    const t = setTimeout(() => c.kill('SIGKILL'), ms);
    c.once('exit', () => { clearTimeout(t); done(); });
    c.stdin?.end();
  });
  async function anew(): Promise<void> {
    const old = child;
    child = undefined;
    up = false;
    seat.set({ state: 'starting' });
    if (old) await gone(old, 5000);
    if (!closing && !child) start();
  }
  const busy = () => new Promise<boolean>((done) => {
    const c = child;
    if (!c?.connected) { done(false); return; }
    const t = setTimeout(() => { c.off('message', on); done(true); }, 2000);
    const on = (m: { busy?: boolean }) => { if (m.busy === undefined) return; clearTimeout(t); c.off('message', on); done(m.busy); };
    c.on('message', on);
    c.send('busy?');
  });

  let looking = false;
  const watch = setInterval(() => {
    if (seat.asked()) { wanted = true; seat.set({ state: 'finishing' }); }
    if (!wanted || looking || !hello || open.size) return;
    looking = true;
    void busy().then(async (b) => { if (!b && !open.size) { wanted = false; await anew(); } }).finally(() => { looking = false; });
  }, 500);

  /** The next server has the folder of the app. What was asked before is answered first, and what comes meanwhile waits. */
  async function adopt(): Promise<void> {
    holding = true;
    const before = [...open];
    while (!closing && (looking || before.some((id) => open.has(id)))) await new Promise((r) => setTimeout(r, 30));
    looking = true;
    adopted = true;
    const started = anew();
    holding = false;
    await started;
    looking = false;
  }

  async function end(code: number): Promise<void> {
    if (closing) return;
    closing = true;
    clearInterval(watch);
    if (child) await gone(child, 5000);
    seat.close();
    process.exit(code);
  }

  lines(process.stdin, (line) => {
    if (!line.length) return;
    let m: Message;
    try { m = JSON.parse(line.toString('utf8')) as Message; } catch { toServer(line); return; }
    if (m.method === 'initialize' && m.id !== undefined) {
      hello = { line, id: m.id };
      seat.set({ client: typeof m.params?.clientInfo?.name === 'string' ? m.params.clientInfo.name.slice(0, 80) : null });
    } else if (m.method === 'notifications/initialized') ready = line;
    // Nothing is answered to a request that was cancelled.
    else if (m.method === 'notifications/cancelled' && m.params?.requestId !== undefined) open.delete(m.params.requestId);
    if (adopts && m.method === 'tools/call' && typeof m.params?.arguments?.design === 'string') {
      adopts = false;
      if (!findRoot(cwd, env) && findRoot(cwd, env, true)) void adopt();
    }
    if (m.method && m.id !== undefined) open.add(m.id);
    toServer(line);
    if (!child && !looking) start();
  });
  process.stdin.on('end', () => void end(0));
  process.stdout.on('error', () => void end(0));
  process.on('SIGINT', () => void end(0)).on('SIGTERM', () => void end(0)).on('SIGHUP', () => void end(0));
  start();
}
