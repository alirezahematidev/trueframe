import { posix } from 'node:path';
import { findTag, tagEnd, type SourceSet } from './source.ts';

export interface CheckError { file: string; line: number; column: number; message: string }

/** Checkers name a file from where they run, from the package they check, or in full. */
const same = (said: string, file: string) => said === file || said.endsWith(`/${file}`) || (said.includes('/') && file.endsWith(`/${said}`));

/** What a type check says about these files. Understands how TypeScript, vue-tsc and svelte-check write it. */
export function readErrors(output: string, files: string[]): CheckError[] {
  const lines = output.split('\n');
  const out: CheckError[] = [];
  lines.forEach((l, i) => {
    const m = /^\s*(\S.*?\.(?:[cm]?[jt]sx?|vue|svelte|astro))(?:\((\d+),(\d+)\)|:(\d+):(\d+))(?:\s*[:-]\s*|\s*$)(.*)$/.exec(l);
    if (!m) return;
    const said = posix.normalize(m[1]!.replaceAll('\\', '/')).replace(/^(\.\.\/)+/, '');
    const file = files.find((f) => same(said, f));
    if (!file) return;
    const message = (m[6] || lines[i + 1] || '').replace(/^\s*error:?\s*/i, '').trim();
    if (/^(hint|warn(ing)?)\b/i.test(message)) return;
    const e = { file, line: Number(m[2] ?? m[4]), column: Number(m[3] ?? m[5]), message: message.slice(0, 500) };
    if (!out.some((x) => x.file === e.file && x.line === e.line && x.column === e.column && x.message === e.message)) out.push(e);
  });
  return out;
}

/** From the start of an element to the end of its closing tag. */
function extent(s: string, tag: { name: string; start: number; end: number }): number {
  if (s.slice(tag.start, tag.end).endsWith('/>')) return tag.end;
  const name = tag.name.replace(/[.]/g, '\\.');
  let depth = 1;
  for (const m of s.slice(tag.end).matchAll(new RegExp(`<(/?)${name}(?=[\\s/>])`, 'g'))) {
    const at = tag.end + m.index;
    if (m[1]) { if (--depth === 0) return s.indexOf('>', at) + 1; } else if (!s.slice(at, tagEnd(s, at)).endsWith('/>')) depth++;
  }
  return tag.end;
}

/** The project's components that errors are about, by the design node they stand for. An error in nothing reused blames nothing. */
export function refused(src: SourceSet, errors: CheckError[], reused: { nodeId: string; component: string; file: string }[]): Set<string> {
  const out = new Set<string>();
  const places = reused.flatMap((r) => { const t = findTag(src, r.nodeId); return t ? [{ ...r, path: t.path, from: t.start, to: extent(src.read(t.path), t) }] : []; });
  for (const e of errors) {
    const lines = src.read(e.file).split('\n');
    const line = lines[e.line - 1] ?? '';
    const at = lines.slice(0, e.line - 1).reduce((n, l) => n + l.length + 1, 0) + e.column - 1;
    if (/^\s*import\b|\bfrom\s+['"]/.test(line)) {
      const from = /['"]([^'"]+)['"]\s*;?\s*$/.exec(line)?.[1];
      const base = (p: string) => p.replace(/\.\w+$/, '').replace(/\/index$/, '').split('/').pop();
      for (const r of reused) if (new RegExp(`\\b${r.component.replace(/[^\w]/g, '\\$&')}\\b`).test(line) || (from && (r.file === from || base(r.file) === base(from)))) out.add(r.nodeId);
      continue;
    }
    const inner = places.filter((p) => p.path === e.file && p.from <= at && at < p.to).sort((a, b) => a.to - a.from - (b.to - b.from))[0];
    if (inner) out.add(inner.nodeId);
  }
  return out;
}
