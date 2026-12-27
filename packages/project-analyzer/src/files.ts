import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { PixelForgeError } from '@pixelforge/shared-types';

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'vendor', 'storybook-static']);
const MAX_FILES = 20_000;
const MAX_BYTES = 1_000_000;

/** Read-only view of a project. Reads nothing outside its folder. */
export class ProjectFiles {
  readonly root: string;
  readonly files: string[] = [];
  truncated = false;
  readonly #cache = new Map<string, string>();

  constructor(root: string) {
    this.root = realpathSync(root);
    this.#walk(this.root);
    this.files.sort();
  }
  #walk(dir: string): void {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (this.files.length >= MAX_FILES) { this.truncated = true; return; }
      // Symlinks are skipped: they can loop or lead out of the project.
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !e.name.startsWith('.')) this.#walk(join(dir, e.name));
      } else if (e.isFile()) this.files.push(relative(this.root, join(dir, e.name)).split(sep).join('/'));
    }
  }
  has(path: string): boolean { return existsSync(join(this.root, path)); }
  read(path: string): string {
    const hit = this.#cache.get(path);
    if (hit !== undefined) return hit;
    const full = join(this.root, path);
    let text = '';
    if (existsSync(full) && realpathSync(full).startsWith(this.root + sep) && statSync(full).size <= MAX_BYTES) text = readFileSync(full, 'utf8');
    this.#cache.set(path, text);
    return text;
  }
  json(path: string): Record<string, unknown> | undefined {
    try { return JSON.parse(stripJsonComments(this.read(path))) as Record<string, unknown>; } catch { return undefined; }
  }
  /** Stylesheets, and the `<style>` blocks of HTML, Vue, Svelte and Astro files. */
  styles(): { file: string; css: string }[] {
    return [
      ...this.matching(/\.(css|scss|sass|less|pcss)$/).map((file) => ({ file, css: this.read(file) })),
      ...this.matching(/\.(html?|vue|svelte|astro)$/).flatMap((file) => [...this.read(file).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => ({ file, css: m[1] ?? '' }))),
    ];
  }
  matching(re: RegExp): string[] { return this.files.filter((f) => re.test(f)); }
}

/** tsconfig files allow comments and trailing commas. */
export function stripJsonComments(s: string): string {
  return s.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, str: string | undefined) => str ?? '')
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, str: string | undefined) => str ?? '');
}

/** `~` is the home folder, as in a shell. */
export const fullPath = (path: string): string => resolve(path.replace(/^~(?=$|[\\/])/, () => homedir()));

/** Resolves a project path, refusing anything outside the folders the user allowed. */
export function authorizeProject(path: string, allowedRoots: string[]): string {
  const full = fullPath(path);
  if (!existsSync(full) || !statSync(full).isDirectory()) throw new PixelForgeError('project_not_found', `No such folder: ${full}`);
  const real = realpathSync(full);
  const ok = allowedRoots.map(fullPath).some((r) => { if (!existsSync(r)) return false; const a = realpathSync(r); return real === a || real.startsWith(a + sep); });
  if (!ok) throw new PixelForgeError('project_not_allowed', `${real} is outside the allowed project folders`, 'The user can allow it in the dashboard, under Settings > Permissions, or by adding it to PIXELFORGE_PROJECT_ROOTS.');
  return real;
}
