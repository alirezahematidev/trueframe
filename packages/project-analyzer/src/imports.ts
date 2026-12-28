import { posix } from 'node:path';
import type { ProjectFiles } from './files.ts';

/** `paths` of a tsconfig and of those it builds on, relative to the project whichever folder the file is in. */
export function readAliases(p: ProjectFiles, tsconfig: string | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const seen = new Set<string>();
  for (let f = tsconfig; f && !seen.has(f);) {
    seen.add(f);
    const c = p.json(f) as { extends?: string; compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> }; references?: { path: string }[] } | undefined;
    const at = posix.dirname(f);
    const base = posix.join(at, c?.compilerOptions?.baseUrl ?? '.');
    for (const [k, v] of Object.entries(c?.compilerOptions?.paths ?? {})) out[k] ??= base === '.' || base === './' ? v : v.map((x) => `./${posix.join(base, x)}`);
    f = typeof c?.extends === 'string' && c.extends.startsWith('.') ? posix.join(at, c.extends) : c?.references?.map((r) => posix.join(at, r.path)).find((r) => r.endsWith('.json') && !seen.has(r));
  }
  return out;
}

const ENDINGS = ['', '.ts', '.tsx', '.d.ts', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.d.ts', '/index.js', '/index.jsx'];
/** Finds the file of this project that an import names. Packages are not followed. */
export function importResolver(p: ProjectFiles): (from: string, source: string) => string | undefined {
  const files = new Set(p.files);
  const aliases = new Map<string, [string, string[]][]>();
  const find = (path: string) => {
    const at = posix.normalize(path);
    // TypeScript lets an import of ./a.js mean ./a.ts.
    return [at, at.replace(/\.jsx?$/, '')].flatMap((x) => ENDINGS.map((e) => x + e)).find((x) => files.has(x));
  };
  /** Of every folder from the file's up to the project's, the nearest first. */
  const around = (dir: string): [string, string[]][] => {
    let known = aliases.get(dir);
    if (!known) {
      const here = ['tsconfig.json', 'jsconfig.json'].map((n) => posix.join(dir, n)).find((f) => files.has(f));
      known = [...(here ? Object.entries(readAliases(p, here)) : []), ...(dir === '.' ? [] : around(posix.dirname(dir)))];
      aliases.set(dir, known);
    }
    return known;
  };
  return (from, source) => {
    if (source.startsWith('.')) return find(posix.join(posix.dirname(from), source));
    for (const [pattern, targets] of around(posix.dirname(from))) {
      const [start = '', end] = pattern.split('*');
      const rest = end === undefined ? (source === pattern ? '' : null) : source.startsWith(start) && source.endsWith(end) && source.length >= start.length + end.length ? source.slice(start.length, source.length - end.length) : null;
      if (rest === null) continue;
      for (const t of targets) { const hit = find(t.replace('*', () => rest)); if (hit) return hit; }
    }
    return undefined;
  };
}
