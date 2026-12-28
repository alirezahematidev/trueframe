import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProjectFiles } from './files.ts';
import { git, uncommitted } from './git.ts';

export interface FileChange {
  path: string; change: 'added' | 'changed' | 'deleted';
  /** Lines. `null` where they cannot be counted: no text, too long, or what was there before is not known. */
  added: number | null; removed: number | null;
}
/** `null`: there is no such file. `undefined`: it cannot be compared. */
type Text = string | null | undefined;

const MAX_BYTES = 1_000_000;
/** How much is kept in memory of what git does not have. */
const MAX_KEPT = 8_000_000;
const text = (s: string): Text => (s.length > MAX_BYTES || s.includes('\0') ? undefined : s);
function read(root: string, path: string): Text | 'folder' {
  const full = join(root, path);
  try {
    const s = lstatSync(full);
    if (s.isDirectory()) return 'folder';
    return s.isFile() && s.size <= MAX_BYTES ? text(readFileSync(full, 'utf8')) : undefined;
  } catch { return null; }
}

/** Lines that only one of two texts has, in order. */
export function countLines(before: string, after: string): { added: number; removed: number } {
  const lines = (t: string) => { const l = t.split(/\r?\n/); if (l.at(-1) === '') l.pop(); return l; };
  let [a, b] = [lines(before), lines(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  [a, b] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  let same = 0;
  if (a.length * b.length <= 4_000_000) {
    let row = new Uint32Array(b.length + 1);
    for (const x of a) {
      const next = new Uint32Array(b.length + 1);
      for (let j = 0; j < b.length; j++) next[j + 1] = x === b[j] ? row[j]! + 1 : Math.max(row[j + 1]!, next[j]!);
      row = next;
    }
    same = row[b.length]!;
  } else {
    // Too much to put in order. Lines that moved then count as the same.
    const left = new Map<string, number>();
    for (const x of a) left.set(x, (left.get(x) ?? 0) + 1);
    for (const x of b) { const n = left.get(x) ?? 0; if (n) { same++; left.set(x, n - 1); } }
  }
  return { added: b.length - same, removed: a.length - same };
}

/** How a project was at one moment, to say later what is different. Reads only; the project and its repository stay as they are. */
export class Since {
  readonly root: string;
  /** The commit it was at. `null` without git. */
  readonly head: string | null;
  /** What was not committed at that moment. */
  readonly dirty: string[];
  /** Files as they were: what that commit does not have, or everything where there is none, and what was read of it since. */
  readonly #kept: Map<string, Text>;
  readonly #known: boolean;
  private constructor(root: string, head: string | null, kept: Map<string, Text>, known: boolean) { this.root = root; this.head = head; this.dirty = head ? [...kept.keys()] : []; this.#kept = kept; this.#known = known; }

  static async start(root: string): Promise<Since> {
    const head = (await git(root, ['rev-parse', '--verify', 'HEAD']))?.trim() || null;
    let room = MAX_KEPT;
    const kept = new Map<string, Text>();
    for (const f of head ? await uncommitted(root) : new ProjectFiles(root).files) {
      const t = room > 0 ? read(root, f) : undefined;
      if (t === 'folder') continue;
      room -= t?.length ?? 0;
      kept.set(f, t);
    }
    return new Since(root, head, kept, true);
  }
  /** Goes on from a moment that another process noted. What had not been committed then is not known any more. */
  static from(root: string, head: string | null, dirty: string[]): Since { return new Since(root, head, new Map(dirty.map((f) => [f, undefined])), head !== null); }

  async #before(path: string): Promise<Text> {
    if (this.#kept.has(path)) return this.#kept.get(path);
    if (!this.#known) return undefined;
    if (!this.head) return null;
    const blob = await git(this.root, ['cat-file', 'blob', `${this.head}:./${path}`]);
    const t = blob === null ? null : text(blob);
    this.#kept.set(path, t);
    return t;
  }
  /** Of these files, those that are different now, and those that are as they were. Folders and what git ignores are left out. */
  async look(paths: string[]): Promise<{ changed: FileChange[]; same: string[] }> {
    const ignored = this.head && paths.length ? new Set((await git(this.root, ['check-ignore', '--', ...paths]))?.split('\n').filter(Boolean)) : new Set<string>();
    const out = { changed: [] as FileChange[], same: [] as string[] };
    for (const path of paths) {
      if (ignored.has(path)) continue;
      const after = read(this.root, path);
      if (after === 'folder') continue;
      const before = await this.#before(path);
      if (before === after && before !== undefined) { out.same.push(path); continue; }
      const n = before === undefined || after === undefined ? null : countLines(before ?? '', after ?? '');
      out.changed.push({ path, change: before === null ? 'added' : after === null ? 'deleted' : 'changed', added: n?.added ?? null, removed: n?.removed ?? null });
    }
    return out;
  }
}
