import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import type { Config } from '@pixelforge/platform';
import { authorizeProject, fullPath } from '@pixelforge/project-analyzer';
import { PixelForgeError } from '@pixelforge/shared-types';

const MAX_FOLDERS = 1000;
export interface Folder { name: string; path: string; /** Has a package.json. */ project: boolean }
export interface Listing extends Folder { parent: string | null; /** Lies in a folder PixelForge may use. */ allowed: boolean; /** Holds the home folder, so allowing it would allow nearly everything. */ wide: boolean; folders: Folder[]; total: number; places: { name: string; path: string }[] }

const isFolder = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const describe = (path: string): Folder => ({ name: basename(path) || path, path, project: existsSync(join(path, 'package.json')) });

/** Holds the home folder, so allowing it would allow nearly everything. */
export const isWide = (path: string): boolean => { const home = homedir(); return path === home || home.startsWith(path.endsWith(sep) ? path : path + sep); };

/** The folders inside a folder, so that a person can point at a project instead of typing its path.
 * Only names are read, and only for the dashboard: agents have no tool for this. With `near`, a path that does not exist gives its closest parent. */
export function listFolders(config: Config, wanted: string, near = false): Listing {
  const home = homedir();
  const typed = wanted.trim();
  const complete = isAbsolute(typed) || /^~($|[\\/])/.test(typed);
  if (typed && !complete && !near) throw new PixelForgeError('bad_path', 'Enter the full path');
  let path = complete ? fullPath(typed) : home;
  while (near && !isFolder(path) && dirname(path) !== path) path = dirname(path);
  if (!existsSync(path)) throw new PixelForgeError('folder_not_found', `There is no folder ${path}`);
  if (!isFolder(path)) throw new PixelForgeError('not_a_folder', `${path} is a file, not a folder`);
  let names;
  try {
    names = readdirSync(path, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules' && (e.isDirectory() || (e.isSymbolicLink() && isFolder(join(path, e.name))))).map((e) => e.name);
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (code !== 'EACCES' && code !== 'EPERM') throw e;
    throw new PixelForgeError('folder_not_readable', `This computer does not let PixelForge read ${path}`, process.platform === 'darwin' ? 'Allow it for the app that runs PixelForge, under System Settings > Privacy & Security > Files and Folders.' : undefined);
  }
  names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  let allowed = true;
  try { authorizeProject(path, config.projectRoots); } catch { allowed = false; }
  const places = [home, ...['Desktop', 'Documents', 'Developer', 'Projects'].map((n) => join(home, n)), ...config.projectRoots.map(fullPath)].filter((p, i, all) => all.indexOf(p) === i && isFolder(p));
  return {
    ...describe(path), parent: dirname(path) === path ? null : dirname(path), allowed, wide: isWide(path),
    folders: names.slice(0, MAX_FOLDERS).map((n) => describe(join(path, n))), total: names.length,
    places: places.map((p) => ({ name: p === home ? 'Home' : basename(p) || p, path: p })),
  };
}
