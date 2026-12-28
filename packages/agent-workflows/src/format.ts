import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, posix } from 'node:path';
import { ProjectFiles } from '@pixelforge/project-analyzer';
import { lastWords, projectEnv } from './dev-server.ts';

export interface Formatter { name: string; bin: string; /** Where its settings are. */ cwd: string; args: (file: string) => string[] }

const KNOWN: { name: string; config: RegExp; args: Formatter['args'] }[] = [
  { name: 'oxfmt', config: /^\.oxfmtrc\.jsonc?$|^oxfmt\.config\.[cm]?[jt]s$/, args: (f) => [`--stdin-filepath=${f}`] },
  { name: 'biome', config: /^biome\.jsonc?$/, args: (f) => ['format', `--stdin-file-path=${f}`] },
  { name: 'dprint', config: /^\.?dprint\.jsonc?$/, args: (f) => ['fmt', '--stdin', f] },
  { name: 'prettier', config: /^\.prettierrc(\.\w+)?$|^prettier\.config\.[cm]?[jt]s$/, args: (f) => ['--stdin-filepath', f] },
];
const FORMATS = /\.(tsx?|jsx?|vue|svelte|css|html)$/;

/** The formatter that a project has set up and installed. One that is only installed may not be what it uses. */
export function findFormatter(files: ProjectFiles, appRoot: string): Formatter | null {
  const folders = [...new Set([appRoot, ''])];
  for (const dir of folders) {
    const pkg = files.json(posix.join(dir, 'package.json'));
    const asked = { ...(pkg?.['dependencies'] as object | undefined), ...(pkg?.['devDependencies'] as object | undefined) };
    for (const k of KNOWN) {
      const configured = files.files.some((f) => posix.dirname(f) === (dir || '.') && k.config.test(posix.basename(f)));
      if (!configured && !(k.name in asked) && !(k.name === 'prettier' && pkg?.['prettier'])) continue;
      const bin = folders.map((d) => join(files.root, d, 'node_modules/.bin', k.name)).find(existsSync);
      if (bin) return { name: k.name, bin, cwd: join(files.root, dir), args: k.args };
    }
  }
  return null;
}

/** Hands each file to the formatter and takes back what it says. The formatter itself writes nothing. */
export async function format<T extends { path: string; content: string }>(f: Formatter, root: string, files: T[]): Promise<{ files: T[]; problem: string | null }> {
  let problem: string | null = null;
  const one = (file: T) => new Promise<T>((done) => {
    const child = spawn(f.bin, f.args(join(root, file.path)), { cwd: f.cwd, env: projectEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let [out, err] = ['', ''];
    const give = (why?: string) => { clearTimeout(timer); if (why) problem ??= why; done(why ? file : { ...file, content: out }); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); give('it took too long'); }, 20_000);
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err += d; });
    child.on('error', (e) => give(e.message));
    child.stdin.on('error', () => { /* It ended before reading; its exit code says so. */ });
    child.on('close', (code) => give(code !== 0 ? lastWords(err, 3) || `exit code ${code}` : out.trim() ? undefined : 'it gave nothing back'));
    child.stdin.end(file.content);
  });
  const done = await Promise.all(files.map((x) => (FORMATS.test(x.path) ? one(x) : x)));
  return { files: done, problem };
}
