import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** The oldest Node that Trueframe runs on. */
const NODE = 24;
/** A program that works as Node, and what makes it do so. */
export interface Runtime { command: string; env: Record<string, string> }

const versionOf = (command: string, env: Record<string, string> = {}) => new Promise<number>((done) => {
  execFile(command, ['-p', 'process.versions.node'], { env: { ...process.env, ...env }, timeout: 10_000 }, (e, out) => done(e ? 0 : Number.parseInt(out, 10) || 0));
});
/** The editor itself is a Node, so nobody has to install one. Older editors have an older one. */
export async function findRuntime(own: string): Promise<Runtime | null> {
  if (own) return await versionOf(own) >= NODE ? { command: own, env: {} } : null;
  const editor: Record<string, string> = process.versions['electron'] ? { ELECTRON_RUN_AS_NODE: '1' } : {};
  if (Number.parseInt(process.versions.node, 10) >= NODE && await versionOf(process.execPath, editor) >= NODE) return { command: process.execPath, env: editor };
  return await versionOf('node') >= NODE ? { command: 'node', env: {} } : null;
}

/** The programs that come with the extension, or those of the sources around it. */
export function programs(extension: string): { server: string; playwright: string } {
  const packed = join(extension, 'server/node_modules');
  if (existsSync(packed)) return { server: join(packed, 'trueframe/trueframe.js'), playwright: join(packed, 'playwright/cli.js') };
  return { server: join(extension, '../cli/src/main.ts'), playwright: join(extension, '../../node_modules/playwright/cli.js') };
}

export interface Ended { code: number; out: string; err: string }
/** Runs a program to its end. */
export function finish(r: Runtime, args: string[], o: { cwd?: string | undefined; env?: Record<string, string>; input?: string; log?: (text: string) => void } = {}): Promise<Ended> {
  return new Promise((done) => {
    const c = spawn(r.command, args, { cwd: o.cwd, env: { ...process.env, ...r.env, ...o.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let [out, err] = ['', ''];
    c.stdout.on('data', (d: Buffer) => { out += d.toString(); o.log?.(d.toString()); });
    c.stderr.on('data', (d: Buffer) => { err += d.toString(); o.log?.(d.toString()); });
    c.on('error', (e) => done({ code: -1, out, err: err || e.message }));
    c.on('close', (code) => done({ code: code ?? -1, out, err }));
    c.stdin.on('error', () => { /* it has ended; "close" says so */ });
    c.stdin.end(o.input ?? '');
  });
}

/** The dashboard of one project, for as long as the window is open. */
export interface Dashboard { url: string; loginUrl: string; close(): void; readonly closed: Promise<void> }
export function startDashboard(r: Runtime, server: string, o: { cwd: string | undefined; env: Record<string, string>; log: (text: string) => void }): Promise<Dashboard> {
  return new Promise((ok, bad) => {
    const c: ChildProcess = spawn(r.command, [server, 'dashboard', '--editor'], { cwd: o.cwd, env: { ...process.env, ...r.env, ...o.env }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let said = '';
    for (const s of [c.stdout!, c.stderr!]) s.on('data', (d: Buffer) => { said = (said + d.toString()).slice(-2000); o.log(d.toString()); });
    const closed = new Promise<void>((done) => { c.once('exit', () => done()); });
    c.once('error', bad);
    void closed.then(() => bad(new Error(said.trim() || 'It stopped and gave no reason')));
    c.once('message', (m) => { const { url, loginUrl } = m as { url: string; loginUrl: string }; ok({ url, loginUrl, closed, close: () => { c.kill(); } }); });
  });
}
