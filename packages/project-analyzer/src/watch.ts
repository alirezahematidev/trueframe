import { readdirSync, realpathSync, statSync, watch, type FSWatcher } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isSkipped } from './files.ts';

/** How a system can be asked. `folders`: one watch for each, where a single one would also cover node_modules. */
export type WatchBy = 'tree' | 'folders' | 'looking';
const PAUSE_MS = 200;

/**
 * Says which files of a project changed, a moment after the last change. It sees what {@link ProjectFiles} reads:
 * neither node_modules nor build output, which change all the time while a development server runs.
 */
export function watchProject(path: string, onChange: (files: string[]) => void, by: WatchBy = process.platform === 'linux' ? 'folders' : 'tree', lookEveryMs = 3000): () => void {
  const root = realpathSync(path);
  const watchers = new Map<string, FSWatcher>();
  const changed = new Set<string>();
  let [timer, looking]: [NodeJS.Timeout | undefined, NodeJS.Timeout | undefined] = [undefined, undefined];
  let over = false;

  const isFolder = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
  const note = (file: string) => {
    const parts = file.split(sep);
    if (!file || over || parts.slice(0, -1).some(isSkipped) || (isSkipped(parts.at(-1)!) && isFolder(join(root, file)))) return;
    changed.add(file.split(sep).join('/'));
    clearTimeout(timer);
    timer = setTimeout(() => { const files = [...changed].sort(); changed.clear(); onChange(files); }, PAUSE_MS);
  };
  const folders = (dir: string): string[] => {
    try { return [dir, ...readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !isSkipped(e.name)).flatMap((e) => folders(join(dir, e.name)))]; } catch { return []; }
  };
  const look = () => {
    const now = new Map<string, number>();
    for (const d of folders(root)) for (const e of readdirSync(d, { withFileTypes: true })) if (e.isFile()) try { const p = join(d, e.name); now.set(relative(root, p), statSync(p).mtimeMs); } catch { /* removed just now */ }
    return now;
  };
  /** Works everywhere, only later. */
  const startLooking = () => {
    for (const w of watchers.values()) w.close();
    watchers.clear();
    if (over || looking) return;
    let before = look();
    looking = setInterval(() => {
      const now = look();
      for (const [f, at] of now) if (before.get(f) !== at) note(f);
      for (const f of before.keys()) if (!now.has(f)) note(f);
      before = now;
    }, lookEveryMs);
  };
  const add = (dir: string, recursive: boolean) => {
    if (watchers.has(dir) || looking) return;
    try {
      const w = watch(dir, { recursive }, (_, name) => {
        if (name === null) return;
        const full = join(dir, name);
        const file = relative(root, full);
        note(file);
        if (recursive || isSkipped(name)) return;
        // Made again later, a folder with the same name is another one.
        if (!isFolder(full)) { for (const [d, old] of watchers) if (d === full || d.startsWith(full + sep)) { old.close(); watchers.delete(d); } return; }
        for (const d of folders(full)) if (!watchers.has(d)) {
          add(d, false);
          // It can hold files before it is watched.
          for (const e of readdirSync(d, { withFileTypes: true })) if (e.isFile()) note(relative(root, join(d, e.name)));
        }
      });
      // A folder that was removed ends its watch; that is no failure.
      w.on('error', () => { w.close(); watchers.delete(dir); if (dir === root) startLooking(); });
      watchers.set(dir, w);
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') startLooking(); /* the system allows no more watches */ }
  };
  if (by === 'looking') startLooking(); else if (by === 'tree') add(root, true); else for (const d of folders(root)) add(d, false);
  return () => { over = true; clearTimeout(timer); clearInterval(looking); for (const w of watchers.values()) w.close(); watchers.clear(); };
}
