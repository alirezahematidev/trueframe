import { connect } from 'node:net';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { PixelForgeError } from '@pixelforge/shared-types';

export interface DevServer { id: string; projectRoot: string; script: string; url: string; pid: number; /** Someone else started it. It is used, and never stopped. */ reused?: true }
interface Running { info: DevServer; child: ChildProcess; log: string }

/** Vite and Next.js refuse to run twice for one project, and say where the first one is. A port taken by something else reads differently. */
const ANOTHER = /\banother\b[^\n]*\b(?:dev|server)\b/i;
const ansi = /\u001b\[[0-9;]*m/g;

/** Credentials meant for PixelForge are not the project's business. */
const projectEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(FIGMA_|PIXELFORGE_|ANTHROPIC_)/.test(k))), BROWSER: 'none', FORCE_COLOR: '0' });
const requireScript = (scripts: Record<string, string>, script: string) => {
  if (!Object.hasOwn(scripts, script)) throw new PixelForgeError('script_not_found', `package.json has no script "${script}"`, `Available: ${Object.keys(scripts).join(', ') || 'none'}`);
};

/** Runs a script that ends by itself, such as a type check. */
export async function runScript(o: { projectRoot: string; script: string; scripts: Record<string, string>; packageManager: string; timeoutMs?: number }): Promise<{ ok: boolean; output: string }> {
  requireScript(o.scripts, o.script);
  const child = spawn(o.packageManager, ['run', o.script], { cwd: o.projectRoot, env: projectEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  const onData = (d: Buffer) => { output = (output + d.toString().replace(ansi, '')).slice(-50_000); };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  const code = await new Promise<number | null>((r) => {
    const timer = setTimeout(() => { output += '\nstopped: it took too long'; try { process.kill(-child.pid!, 'SIGTERM'); } catch { child.kill(); } }, o.timeoutMs ?? 120_000);
    child.on('error', (e) => { clearTimeout(timer); output += e.message; r(null); });
    child.on('close', (c) => { clearTimeout(timer); r(c); });
  });
  return { ok: code === 0, output };
}

const answers = (host: string, port: number) => new Promise<boolean>((done) => {
  const s = connect({ host, port, timeout: 300 }, () => { s.destroy(); done(true); });
  s.on('error', () => done(false)).on('timeout', () => { s.destroy(); done(false); });
});
/** Where development servers usually listen. */
const USUAL = [3000, 4200, 4321, 5000, 5173, 8000, 8080].flatMap((p) => Array.from({ length: p === 3000 || p === 5173 ? 10 : 2 }, (_, i) => p + i));
const LOCAL = { '127.0.0.1': '127.0.0.1', '[::1]': '::1' };
/** Addresses that a process group listens on, or null where the system cannot say. */
const listening = (group: number) => new Promise<string[] | null>((done) => {
  execFile('lsof', ['-nP', '-a', '-g', String(group), '-iTCP', '-sTCP:LISTEN', '-Fn'], { timeout: 3000 }, (e, out) => done(e ? null : out.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1))));
});
/**
 * Two programs can hold one port, for instance on IPv4 and on IPv6, and then `localhost` may lead to the
 * other one. Given what answered before the script started, returns an address of its own, or null.
 */
async function ownAddress(url: string, taken: ReadonlySet<string>, group: number): Promise<string | null> {
  const u = new URL(url);
  const port = Number(u.port || 80);
  const hosts = Object.keys(LOCAL) as (keyof typeof LOCAL)[];
  if (!hosts.some((h) => taken.has(`${h}:${port}`))) return url;
  const free = hosts.filter((h) => !taken.has(`${h}:${port}`));
  const own = await listening(group);
  const mine = own ? hosts.filter((h) => own.includes(`${h}:${port}`) || (own.includes(`*:${port}`) && free.includes(h)))
    : (await Promise.all(free.map(async (h) => (await answers(LOCAL[h], port) ? [h] : [])))).flat();
  if (u.hostname !== 'localhost') return mine.some((h) => h === u.hostname) ? url : null;
  if (!mine[0]) return null;
  u.hostname = mine[0];
  return u.href;
}

/** Runs scripts a project already defines. It takes a script name, never a command. */
export class DevServers {
  readonly #running = new Map<string, Running>();
  /** Started, but not answering yet. */
  readonly #starting = new Set<ChildProcess>();

  async start(o: { projectRoot: string; script: string; scripts: Record<string, string>; packageManager: string; url?: string | undefined; timeoutMs?: number }): Promise<DevServer> {
    requireScript(o.scripts, o.script);
    const existing = [...this.#running.values()].find((r) => r.info.projectRoot === o.projectRoot && r.info.script === o.script);
    if (existing) return existing.info;
    const taken = new Set((await Promise.all(USUAL.flatMap((port) => Object.entries(LOCAL).map(async ([h, host]) => (await answers(host, port) ? `${h}:${port}` : ''))))).filter(Boolean));
    const child = spawn(o.packageManager, ['run', o.script], { cwd: o.projectRoot, env: projectEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    this.#starting.add(child);
    const state = { log: '', ended: null as string | null };
    const onData = (d: Buffer) => { state.log = (state.log + d.toString().replace(ansi, '')).slice(-20_000); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { state.ended = e.message; });
    // Not "exit": the last output may still be on its way then.
    child.on('close', (c, s) => { this.#starting.delete(child); state.ended ??= s ?? `exit code ${c}`; });
    const deadline = Date.now() + (o.timeoutMs ?? 60_000);
    while (Date.now() < deadline) {
      const reused = ANOTHER.test(state.log);
      if (state.ended && !reused) break;
      // An address in a complaint belongs to someone else's server.
      const said = reused ? state.log : state.log.split('\n').filter((l) => !/\bin use\b|\balready\b|EADDRINUSE|\berror\b/i.test(l)).join('\n');
      const found = o.url ?? /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+[^\s]*/.exec(said)?.[0];
      const url = found && !reused && !o.url ? await ownAddress(found, taken, child.pid!) : found;
      if (url && await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' }).then((r) => r.status < 500, () => false)) {
        // One that answers while the script is on its way out is not this project's either.
        if (!reused) { await new Promise((r) => setTimeout(r, 300)); if (state.ended) break; }
        const info: DevServer = { id: `srv_${randomUUID()}`, projectRoot: o.projectRoot, script: o.script, url, pid: child.pid!, ...(reused ? { reused } : {}) };
        const running: Running = { info, child, get log() { return state.log; } } as Running;
        this.#running.set(info.id, running);
        this.#starting.delete(child);
        if (reused) this.#kill(child); else child.on('exit', () => this.#running.delete(info.id));
        return info;
      }
      if (state.ended) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    this.#kill(child);
    throw new PixelForgeError('dev_server_failed', `"${o.script}" ${state.ended ? `stopped (${state.ended})` : 'did not answer in time'}: ${state.log.slice(-1500).trim()}`, 'If it prints no address, pass its URL.');
  }

  /** Stops the whole process group: package managers start the server as a child. */
  #kill(child: ChildProcess): void {
    if (child.pid === undefined || child.exitCode !== null) return;
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  }
  log(id: string): string { return this.#get(id).log; }
  #get(id: string): Running {
    const r = this.#running.get(id);
    if (!r) throw new PixelForgeError('server_not_found', `No running server ${id}`);
    return r;
  }
  async stop(id: string): Promise<void> {
    const { child, info } = this.#get(id);
    if (info.reused) { this.#running.delete(id); return; }
    const gone = new Promise<void>((r) => child.once('exit', () => r()));
    this.#kill(child);
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
    this.#running.delete(id);
  }
  stopAll(): void { for (const r of this.#running.values()) this.#kill(r.child); this.#running.clear(); for (const c of this.#starting) this.#kill(c); }
}
