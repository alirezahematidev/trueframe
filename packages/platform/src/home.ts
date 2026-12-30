import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

// Loaded by the small process that keeps an agent connected, so it must stay light.

export const CONFIG_FILE = 'trueframe.config.json';
/** In an app: designs, pictures, reports and settings of that app. */
export const DATA_FOLDER = '.trueframe';

/** What belongs to a person rather than to an app: which apps they trust, Figma's limits, connected agents. */
export const homeOf = (env: NodeJS.ProcessEnv): string => resolve(env['TRUEFRAME_HOME'] || env['TRUEFRAME_DATA'] || join(homedir(), DATA_FOLDER));

const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
const packageOf = (folder: string): Record<string, unknown> | undefined => { try { return JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Record<string, unknown>; } catch { return undefined; } };
const uses = (folder: string): boolean => {
  const p = packageOf(folder) as Record<string, Record<string, unknown> | undefined> | undefined;
  return !!p && ['dependencies', 'devDependencies', 'optionalDependencies'].some((k) => typeof p[k] === 'object' && p[k] !== null && 'trueframe' in p[k]);
};

/** A project someone chose in the dashboard, the latest first. */
export interface KnownProject { root: string; name: string | null; framework: string | null; openedAt: string }
export function knownProjects(home: string): KnownProject[] {
  try { return (JSON.parse(readFileSync(join(home, 'projects.json'), 'utf8')) as KnownProject[]).filter((p) => typeof p.root === 'string' && existsSync(p.root)); } catch { return []; }
}
export const rememberProject = (home: string, p: Omit<KnownProject, 'openedAt'>): void => saveProjects(home, [{ ...p, openedAt: new Date().toISOString() }, ...knownProjects(home).filter((x) => x.root !== p.root)].slice(0, 12));
export const forgetProject = (home: string, root: string): void => saveProjects(home, knownProjects(home).filter((x) => x.root !== root));
function saveProjects(home: string, all: KnownProject[]): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmp = join(home, `projects.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  renameSync(tmp, join(home, 'projects.json'));
}

/**
 * The app that `from` is in: the nearest folder that was set up for Trueframe, or that has it installed. If there is
 * none, the project further down that was last chosen in the dashboard: agents are often started above it.
 * With `adopt`, any package will do; without it, an agent that merely starts in a project leaves nothing there.
 */
export function findRoot(from: string, env: NodeJS.ProcessEnv, adopt = false): string | null {
  const [stop, home] = [real(homedir()), real(homeOf(env))];
  const up: string[] = [];
  for (let d = real(from); d !== stop; d = dirname(d)) { up.push(d); if (dirname(d) === d) break; }
  // Trueframe's own sources are no app of anyone.
  up.splice(0, up.findLastIndex((d) => packageOf(d)?.['name'] === 'trueframe') + 1);
  if (!up.length) return null;
  const below = () => knownProjects(home).find((p) => real(p.root).startsWith(up[0] + sep))?.root;
  const data = (d: string) => { const p = join(d, DATA_FOLDER); return existsSync(p) && lstatSync(p).isDirectory() && real(p) !== home; };
  return up.find((d) => existsSync(join(d, CONFIG_FILE)) || data(d)) ?? up.find(uses) ?? below() ?? (adopt ? up.find((d) => existsSync(join(d, 'package.json'))) : undefined) ?? null;
}

/** Where an agent works. An agent that the dashboard started works for the app that is open there. Claude Code names the project; others start their servers in it. */
export const projectDir = (env: NodeJS.ProcessEnv): string => env['TRUEFRAME_APP'] || env['CLAUDE_PROJECT_DIR'] || process.cwd();
/** Where data of an app goes, without creating anything. */
export const dataDirOf = (env: NodeJS.ProcessEnv, root: string | null): string => (env['TRUEFRAME_DATA'] ? resolve(env['TRUEFRAME_DATA']) : root ? join(root, DATA_FOLDER) : homeOf(env));

/** An editor's own program can stand in for Node, but only where it is told to. Its children that are not Node must not hear of it. */
export const AS_NODE: Record<string, string> = process.versions['electron'] ? { ELECTRON_RUN_AS_NODE: '1' } : {};

export const VERSION: string = ['./package.json', '../../../package.json'].map((p) => new URL(p, import.meta.url)).filter((u) => existsSync(u)).map((u) => (JSON.parse(readFileSync(u, 'utf8')) as { version: string }).version)[0] ?? '0.0.0';
