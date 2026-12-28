import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { PixelForgeError } from '@pixelforge/shared-types';
import type { Store } from '@pixelforge/storage';

export type Change =
  /** `expectedSha256` is required to replace a file that exists. */
  | { path: string; content: string; expectedSha256?: string | undefined }
  /** Copies a stored asset. Its bytes never pass through an agent. */
  | { path: string; artifact: string; expectedSha256?: string | undefined }
  | { path: string; edits: { oldText: string; newText: string }[] };

interface Entry { path: string; before: string | null; /** A picture is no text, and is kept in base64. */ binary?: true; beforeSha: string | null; afterSha: string }
interface Planned { full: string; path: string; before: string | Buffer | null; beforeSha: string | null; after: string | Buffer }
interface Checkpoint { projectRoot: string; entries: Entry[] }

const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
export const fileSha = (root: string, path: string) => sha(readFileSync(join(root, path)));
const PROTECTED = /(^|\/)(\.git|node_modules|\.pixelforge)(\/|$)|(^|\/)\.env(\.|$)|(^|\/)pixelforge\.config\.json$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i;

function locate(root: string, path: string): string {
  const rel = normalize(path).split(sep).join('/');
  if (rel.startsWith('..') || rel.startsWith('/') || rel === '.') throw new PixelForgeError('path_not_allowed', `${path} is outside the project`);
  if (PROTECTED.test(rel)) throw new PixelForgeError('path_not_allowed', `${path} is protected and cannot be changed here`);
  const full = join(root, rel);
  // A linked folder or file could lead out of the project.
  let dir = dirname(full);
  while (!existsSync(dir)) dir = dirname(dir);
  const real = realpathSync(dir);
  if (real !== root && !real.startsWith(root + sep)) throw new PixelForgeError('path_not_allowed', `${path} leads outside the project through a link`);
  if (existsSync(full) && !lstatSync(full).isFile()) throw new PixelForgeError('path_not_allowed', `${path} is not a regular file`);
  return full;
}
function write(full: string, content: string | Buffer): void {
  mkdirSync(dirname(full), { recursive: true });
  const tmp = `${full}.pixelforge-tmp`;
  writeFileSync(tmp, content, existsSync(full) ? { mode: lstatSync(full).mode } : {});
  renameSync(tmp, full);
}

/** Applies all changes or none, after saving a checkpoint that {@link rollback} restores. */
export function applyChanges(store: Store, projectRoot: string, changes: Change[], sessionId?: string): { checkpoint: string; files: { path: string; action: 'created' | 'modified'; sha256: string }[] } {
  if (sessionId) store.requireActive(sessionId);
  const root = realpathSync(projectRoot);
  const seen = new Set<string>();
  // Everything is checked before anything is written.
  const planned = changes.flatMap((c): Planned[] => {
    const full = locate(root, c.path);
    const path = relative(root, full).split(sep).join('/');
    if (seen.has(path)) throw new PixelForgeError('duplicate_path', `${path} appears twice; combine its changes`);
    seen.add(path);
    if ('artifact' in c) {
      const a = store.getArtifact(c.artifact);
      if (a.kind !== 'asset') throw new PixelForgeError('not_an_asset', `${c.artifact} is a ${a.kind}, not an exported asset`);
      if (!existsSync(full)) return [{ full, path, before: null, beforeSha: null, after: readFileSync(a.path) }];
      const old = readFileSync(full);
      if (sha(old) === a.sha256) return [];
      if (c.expectedSha256 === sha(old)) return [{ full, path, before: old, beforeSha: sha(old), after: readFileSync(a.path) }];
      throw new PixelForgeError('file_exists', `${path} already exists with other content`, 'Choose another path for the asset.');
    }
    const before = existsSync(full) ? readFileSync(full, 'utf8') : null;
    const beforeSha = before === null ? null : sha(before);
    let after: Buffer | string;
    if ('content' in c) {
      if (before === c.content) return [];
      if (beforeSha && c.expectedSha256 !== beforeSha) {
        throw new PixelForgeError(c.expectedSha256 ? 'file_changed' : 'file_exists', `${path} ${c.expectedSha256 ? 'changed since you read it' : 'already exists'}`,
          `Use edits, or pass expectedSha256 "${beforeSha}" to replace it.`);
      }
      after = c.content;
    } else {
      if (before === null) throw new PixelForgeError('file_not_found', `${path} does not exist, so it cannot be edited`);
      let text = before;
      for (const [i, e] of c.edits.entries()) {
        const n = e.oldText ? text.split(e.oldText).length - 1 : 0;
        if (n !== 1) throw new PixelForgeError('edit_not_unique', `Edit ${i + 1} of ${path} matches ${n} places; it must match exactly one`);
        text = text.replace(e.oldText, () => e.newText);
      }
      after = text;
    }
    return [{ full, path, before, beforeSha, after }];
  });
  const checkpoint: Checkpoint = { projectRoot: root, entries: planned.map((p) => ({ path: p.path, ...(Buffer.isBuffer(p.before) ? { before: p.before.toString('base64'), binary: true as const } : { before: p.before }), beforeSha: p.beforeSha, afterSha: sha(p.after) })) };
  const saved = store.addArtifact({ data: Buffer.from(JSON.stringify(checkpoint)), mime: 'application/json', kind: 'checkpoint', sessionId, meta: { projectRoot: root, files: planned.map((p) => p.path) } });
  const done: typeof planned = [];
  try {
    for (const p of planned) { write(p.full, p.after); done.push(p); }
  } catch (e) {
    for (const p of done) if (p.before === null) rmSync(p.full); else write(p.full, p.before);
    throw new PixelForgeError('write_failed', `Nothing was changed: ${(e as Error).message}`);
  }
  return { checkpoint: saved.id, files: planned.map((p) => ({ path: p.path, action: p.before === null ? 'created' : 'modified', sha256: sha(p.after) })) };
}

/** The files that a checkpoint is about, as they were right after it. */
export function writtenIn(store: Store, checkpointId: string): { path: string; sha256: string }[] {
  try { return (JSON.parse(readFileSync(store.getArtifact(checkpointId).path, 'utf8')) as Checkpoint).entries.map((e) => ({ path: e.path, sha256: e.afterSha })); } catch { return []; }
}

/** Undoes one `applyChanges`. Refuses if a file was edited since, rather than lose that edit. */
export function rollback(store: Store, checkpointId: string, allowed: (root: string) => void): { restored: string[]; removed: string[] } {
  const a = store.getArtifact(checkpointId);
  if (a.kind !== 'checkpoint') throw new PixelForgeError('not_a_checkpoint', `${checkpointId} is a ${a.kind}, not a checkpoint`);
  const c = JSON.parse(readFileSync(a.path, 'utf8')) as Checkpoint;
  allowed(c.projectRoot);
  const files = c.entries.map((e) => ({ ...e, full: locate(c.projectRoot, e.path) }));
  const changed = files.filter((f) => !existsSync(f.full) || sha(readFileSync(f.full)) !== f.afterSha).map((f) => f.path);
  if (changed.length) throw new PixelForgeError('file_changed', `Edited or removed since the checkpoint: ${changed.join(', ')}`, 'Roll back later checkpoints first, newest to oldest.');
  for (const f of files) if (f.before === null) rmSync(f.full); else write(f.full, f.binary ? Buffer.from(f.before, 'base64') : f.before);
  return { restored: files.filter((f) => f.before !== null).map((f) => f.path), removed: files.filter((f) => f.before === null).map((f) => f.path) };
}
