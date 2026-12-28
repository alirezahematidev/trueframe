import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve, sep } from 'node:path';
import { FIGMA_PLANS } from '@pixelforge/figma-rest';
import { PixelForgeError } from '@pixelforge/shared-types';
import { z } from 'zod';
import { CONFIG_FILE, DATA_FOLDER, findRoot, homeOf } from './home.ts';

export const PERMISSIONS = ['write', 'run', 'approve-baselines', 'approve-changes', 'delete'] as const;
export type Permission = (typeof PERMISSIONS)[number];

const Criteria = z.strictObject({
  maxVisibleDifferencePercent: z.number().min(0).max(100), minSsim: z.number().min(0).max(1), minEdgeSimilarity: z.number().min(0).max(1), minGeometryAccuracy: z.number().min(0).max(1), minTypographyAccuracy: z.number().min(0).max(1),
  minAssetAccuracy: z.number().min(0).max(1), maxHighSeverityFindings: z.number().int().min(0), maxConfirmedFindings: z.number().int().min(0),
}).partial();
const host = z.string().regex(/^[a-z0-9.-]+(:\d+)?$/i, 'must be a host such as staging.example.com:8080');
/** Must match `IMAGE_RULES` of the comparison; the settings do not load it. */
export const IMAGES = ['placeholder', 'exact'] as const;
export const DEVICE_PARTS_RULES = ['leave-out', 'build'] as const;
export const TOOL_SETS = ['focused', 'all'] as const;
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Preferences people can change while PixelForge runs. No secrets belong here. */
export const Settings = z.strictObject({
  permissions: z.array(z.enum(PERMISSIONS)).default([]),
  projectRoots: z.array(z.string().min(1)).default([]),
  allowedHosts: z.array(host).default([]),
  browser: z.strictObject({ name: z.enum(['chromium', 'firefox', 'webkit']).default('chromium'), colorScheme: z.enum(['light', 'dark']).default('light') }).prefault({}),
  criteria: Criteria.default({}),
  /** Whether a page may show other pictures than the design. */
  images: z.enum(IMAGES).default('placeholder'),
  /** What a design only shows to look real: a phone around the screen, its status bar, home indicator, keyboard, a browser's bar. */
  deviceParts: z.enum(DEVICE_PARTS_RULES).default('leave-out'),
  maxIterations: z.number().int().min(0).max(50).default(12),
  /** Decides how many requests a minute Figma gets. The smallest is right for every plan. */
  figmaPlan: z.enum(FIGMA_PLANS).default('starter'),
  figmaDesktopUrl: z.union([z.literal('off'), z.url({ protocol: /^http$/, hostname: /^(127\.0\.0\.1|localhost)$/ })]).default('http://127.0.0.1:3845/mcp'),
  llm: z.strictObject({
    /** Nothing is sent to a model until this is on. */
    enabled: z.boolean().default(false),
    provider: z.literal('anthropic').default('anthropic'),
    model: z.string().min(1).default('claude-opus-5-6'),
    effort: z.enum(EFFORTS).default('medium'),
    share: z.strictObject({ design: z.boolean().default(false), screenshots: z.boolean().default(false), source: z.boolean().default(false) }).prefault({}),
    maxCostUsdPerRun: z.number().min(0).max(1000).default(1),
  }).prefault({}),
  cacheLimitMb: z.number().int().min(50).max(1_000_000).default(5000),
});
export type Settings = z.infer<typeof Settings>;

/** `pixelforge.config.json` in an app: every setting, and what is decided before the dashboard runs. */
export const ConfigFile = z.strictObject({
  $schema: z.string().optional(),
  port: z.number().int().min(1).max(65535).optional().describe('Port of the dashboard. Default: 4777, or the next free one.'),
  mcp: z.strictObject({ autoConnect: z.boolean().default(true).describe('Whether starting the dashboard adds PixelForge to .mcp.json and reconnects agents that are running'),
    tools: z.enum(TOOL_SETS).default('focused').describe('"focused": the few tools that an agent needs to go from a link to a checked change. "all": every single step as a tool of its own, which costs an agent several times as much to read') }).prefault({}),
  ...Settings.shape,
});
type FileValues = z.input<typeof ConfigFile>;
/** Something a file asks for that a person must allow on this machine first, since the file can come from someone else. */
export interface Ask { grant: string; label: string; from: string }
interface Trusted { root: string; grants: string[]; /** Whether the keys in its folder were entered on this machine. */ keys: boolean }
const Trust = z.record(z.string(), z.strictObject({ root: z.string(), grants: z.array(z.string()), keys: z.boolean() }));
const Credentials = z.strictObject({ figmaToken: z.string().min(1).optional(), figmaTokenType: z.enum(['pat', 'oauth']).optional(), anthropicApiKey: z.string().min(1).optional(), /** Lets the Figma plugin send data to this machine. */ bridgeKey: z.string().min(20).optional() });
export type Credentials = z.infer<typeof Credentials>;

export interface Config {
  /** The app PixelForge was started in, if there is one. */
  readonly root: string | null;
  /** The same, or the app around the folder it was started in that knows nothing of PixelForge yet. Data is not kept there. */
  readonly app: string | null;
  readonly dataDir: string;
  /** What is kept per person: trust, Figma's limits, connected agents. */
  readonly home: string;
  /** The app's `pixelforge.config.json`, if it has one. */
  readonly file: string | null;
  readonly port: number | undefined;
  readonly autoConnect: boolean;
  /** Which tools an agent is offered. Other callers have all of them. */
  readonly toolSet: (typeof TOOL_SETS)[number];
  /** Whether settings made earlier for this app were taken over from the person's folder. */
  readonly imported: boolean;
  readonly figmaBaseUrl: string | undefined;
  readonly llmBaseUrl: string | undefined;
  /** What holds now: the file over what was saved, without what nobody has allowed yet. */
  readonly settings: Settings;
  readonly permissions: ReadonlySet<Permission>;
  readonly projectRoots: string[];
  readonly allowedHosts: string[];
  readonly desktopUrl: string | undefined;
  readonly figmaToken: string | undefined;
  readonly figmaTokenType: 'pat' | 'oauth';
  readonly anthropicApiKey: string | undefined;
  /** Made on first use. */
  readonly bridgeKey: string;
  /** Settings the dashboard cannot change, and what fixes them. A part of a setting is named like `browser.name`. */
  readonly fixed: Record<string, 'environment' | 'file'>;
  readonly asks: Ask[];
  /** The same for a project that a person chose. */
  forProject(root: string): Config;
  /** The same without a project, for the time until one is chosen. */
  forNone(): Config;
  /** A person's decision. Nothing an agent can call leads here. */
  accept(grants: string[]): void;
  update(changes: unknown): Settings;
  setCredentials(changes: { [K in keyof Credentials]: Credentials[K] | null }): void;
  /** Where a key comes from. `person` is shared by all apps of this person. */
  keyFrom(key: 'figmaToken' | 'anthropicApiKey'): 'environment' | 'app' | 'person' | null;
}

/** A file others may be changing too, so it is read again whenever it is newer. */
class JsonFile<T> {
  readonly path: string;
  readonly #schema: z.ZodType<T>;
  readonly #raw: boolean;
  #seen = -1;
  #value: T;
  /** With `raw`, the value stays as written: checked, but without defaults. */
  constructor(path: string, schema: z.ZodType<T>, raw = false) { this.path = path; this.#schema = schema; this.#raw = raw; this.#value = this.#read({}); }
  #read(raw: unknown): T {
    const r = this.#schema.safeParse(raw);
    if (!r.success) throw new PixelForgeError('bad_config', `${this.path}: ${z.prettifyError(r.error)}`);
    return this.#raw ? raw as T : r.data;
  }
  get(): T {
    const at = existsSync(this.path) ? statSync(this.path).mtimeMs : 0;
    if (at === this.#seen) return this.#value;
    let raw: unknown = {};
    if (at) try { raw = JSON.parse(readFileSync(this.path, 'utf8')); } catch { throw new PixelForgeError('bad_config', `${this.path} is not valid JSON`); }
    this.#value = this.#read(raw);
    this.#seen = at;
    return this.#value;
  }
  set(value: unknown): T {
    const r = this.#schema.safeParse(value);
    if (!r.success) throw new PixelForgeError('bad_settings', z.prettifyError(r.error));
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(r.data, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
    this.#seen = -1;
    return this.get();
  }
}

/** What was allowed for a project goes with its data. A folder that is made there later has to be trusted anew. */
export function forgetTrust(home: string, root: string): void {
  const f = new JsonFile<Record<string, Trusted>>(join(home, 'trust.json'), Trust);
  const all = f.get();
  const rest = Object.fromEntries(Object.entries(all).filter(([, t]) => t.root !== root));
  if (Object.keys(rest).length < Object.keys(all).length) f.set(rest);
}

const list = (v: string | undefined, by = ',') => v?.split(by).map((s) => s.trim()).filter(Boolean);
type Tree = Record<string, unknown>;
const isTree = (v: unknown): v is Tree => typeof v === 'object' && v !== null && !Array.isArray(v);
const at = (v: unknown, path: string) => path.split('.').reduce<unknown>((o, k) => (isTree(o) ? o[k] : undefined), v);
const leaves = (v: Tree, before = ''): string[] => Object.entries(v).flatMap(([k, x]) => (isTree(x) ? leaves(x, `${before}${k}.`) : [before + k]));
const merge = (a: Tree, b: Tree): Tree => { const out = { ...a }; for (const [k, v] of Object.entries(b)) if (v !== undefined) out[k] = isTree(v) && isTree(out[k]) ? merge(out[k], v) : v; return out; };
const put = (v: Tree, path: string, x: unknown): Tree => { const [k, ...rest] = path.split('.') as [string, ...string[]]; return { ...v, [k]: rest.length ? put(isTree(v[k]) ? v[k] : {}, rest.join('.'), x) : x }; };
const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
const within = (p: string, root: string) => { const [a, b] = [real(p), real(root)]; return a === b || a.startsWith(b + sep); };
const DEFAULTS = Settings.parse({});

/** What of some settings lets PixelForge do or send more than it would by itself. */
function grantsOf(v: FileValues, root: string | null): { grant: string; label: string; path: string; item?: string }[] {
  const says: Record<Permission, string> = { write: 'write files', run: 'run scripts of the project', 'approve-baselines': 'let agents approve baselines', 'approve-changes': 'let agents pass on your decisions', delete: 'let agents delete workflows and designs' };
  const cost = v.llm?.maxCostUsdPerRun ?? 0;
  return [
    ...(v.permissions ?? []).map((p) => ({ grant: `permission:${p}`, label: says[p], path: 'permissions', item: p })),
    ...(v.projectRoots ?? []).map((p) => ({ p, full: resolve(root ?? '.', p) })).filter(({ full }) => !root || !within(full, root)).map(({ p, full }) => ({ grant: `folder:${real(full)}`, label: `work in ${full}`, path: 'projectRoots', item: p })),
    ...(v.allowedHosts ?? []).map((h) => ({ grant: `host:${h.toLowerCase()}`, label: `open pages of ${h}`, path: 'allowedHosts', item: h })),
    ...(v.llm?.enabled ? [{ grant: 'llm', label: 'use a language model with your key', path: 'llm.enabled' }] : []),
    ...(['design', 'screenshots', 'source'] as const).filter((k) => v.llm?.share?.[k]).map((k) => ({ grant: `share:${k}`, label: `send ${{ design: 'design data', screenshots: 'screenshots', source: 'source code' }[k]} to that model`, path: `llm.share.${k}` })),
    ...(cost > DEFAULTS.llm.maxCostUsdPerRun ? [{ grant: `cost:${cost}`, label: `spend up to ${cost} USD on a run`, path: 'llm.maxCostUsdPerRun' }] : []),
  ];
}

/**
 * Environment variables win over the app's file, and that wins over saved settings.
 * With `adopt`, the app that `cwd` is in gets its own folder; otherwise only one that has PixelForge set up or installed.
 * `root` is a project someone chose, whatever is around it.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd(), o: { adopt?: boolean; root?: string } = {}): Config {
  const forced = list(env['PIXELFORGE_PERMISSIONS']);
  const bad = forced?.filter((p) => !PERMISSIONS.includes(p as Permission)) ?? [];
  if (bad.length) throw new PixelForgeError('bad_config', `Unknown PIXELFORGE_PERMISSIONS: ${bad.join(', ')}`, `Known: ${PERMISSIONS.join(', ')}`);
  const forcedTools = env['PIXELFORGE_TOOLS'] || undefined;
  if (forcedTools && !TOOL_SETS.includes(forcedTools as (typeof TOOL_SETS)[number])) throw new PixelForgeError('bad_config', `Unknown PIXELFORGE_TOOLS: ${forcedTools}`, `Known: ${TOOL_SETS.join(', ')}`);
  // Tokens go to these addresses, so only a local test server may stand in for the real ones.
  const local = (name: string) => {
    const v = env[name];
    if (v && !['127.0.0.1', 'localhost'].includes(new URL(v).hostname)) throw new PixelForgeError('bad_config', `${name} may only point to this machine`);
    return v || undefined;
  };
  const root = o.root === undefined ? findRoot(cwd, env, o.adopt) : real(o.root);
  const home = homeOf(env);
  const inApp = !env['PIXELFORGE_DATA'] && root !== null;
  const dataDir = inApp ? join(root, DATA_FOLDER) : resolve(env['PIXELFORGE_DATA'] || home);
  // A link could make PixelForge write anywhere, and would come with the repository.
  if (inApp && existsSync(dataDir) && !lstatSync(dataDir).isDirectory()) throw new PixelForgeError('bad_config', `${dataDir} is not a folder`);
  const fresh = !existsSync(dataDir);
  for (const d of [home, dataDir]) mkdirSync(d, { recursive: true, mode: 0o700 });
  // Designs and keys must not end up in the repository, whatever its own .gitignore says.
  if (inApp && !existsSync(join(dataDir, '.gitignore'))) writeFileSync(join(dataDir, '.gitignore'), '*\n');

  const saved = new JsonFile<Settings>(join(dataDir, 'settings.json'), Settings as z.ZodType<Settings>);
  const file = root ? new JsonFile<FileValues>(join(root, CONFIG_FILE), ConfigFile as unknown as z.ZodType<FileValues>, true) : undefined;
  const credentials = new JsonFile<Credentials>(join(dataDir, 'credentials.json'), Credentials);
  const own = new JsonFile<Credentials>(join(home, 'credentials.json'), Credentials);
  const trust = new JsonFile<Record<string, Trusted>>(join(home, 'trust.json'), Trust);

  // A folder made on this machine carries an ID that only this machine knows. One that came with a repository does not.
  const idFile = join(dataDir, 'id');
  const id = () => (inApp ? (existsSync(idFile) ? readFileSync(idFile, 'utf8').trim() : '') : `dir:${dataDir}`);
  const trusted = (): Trusted | undefined => { const k = id(); return k && Object.hasOwn(trust.get(), k) ? trust.get()[k] : undefined; };
  const setTrusted = (change: Partial<Trusted>) => {
    const known = trusted();
    let k = id();
    if (!known && inApp) { k = randomBytes(16).toString('hex'); writeFileSync(idFile, k, { mode: 0o600 }); }
    trust.set({ ...trust.get(), [k]: { root: root ?? dataDir, grants: [], keys: false, ...known, ...change } });
  };

  const fileValues = (): FileValues => { const { $schema: _, port: __, mcp: ___, ...v } = file?.get() ?? {}; return v; };
  /** What is asked for, and which of it holds. Settings saved outside an app can only come from this machine. */
  const state = () => {
    const [f, s] = [fileValues(), saved.get()];
    const has = new Set(trusted()?.grants);
    const pending = [
      ...grantsOf(f, root).map((g) => ({ ...g, from: CONFIG_FILE })),
      ...(inApp ? grantsOf(s, root).filter((g) => at(f, g.path) === undefined).map((g) => ({ ...g, from: `${DATA_FOLDER}/settings.json` })) : []),
    ].filter((g) => !has.has(g.grant));
    let v = merge(s, f as Tree);
    for (const g of pending) {
      const now = at(v, g.path);
      v = put(v, g.path, Array.isArray(now) ? now.filter((x) => x !== g.item) : at(DEFAULTS, g.path));
    }
    const settings = v as unknown as Settings;
    return { pending, settings: { ...settings, projectRoots: settings.projectRoots.map((p) => resolve(root ?? '.', p)) } };
  };

  let imported = false;
  if (inApp && fresh) {
    const before = new JsonFile<Settings>(join(home, 'settings.json'), Settings as z.ZodType<Settings>).get();
    imported = before.projectRoots.some((p) => within(root, p));
    const { projectRoots: _, ...rest } = before;
    if (imported) saved.set(rest);
    setTrusted({ grants: imported ? grantsOf(rest, root).map((g) => g.grant) : [] });
  }

  const roots = list(env['PIXELFORGE_PROJECT_ROOTS'], delimiter);
  const hosts = list(env['PIXELFORGE_ALLOWED_HOSTS']);
  const desktop = env['PIXELFORGE_FIGMA_DESKTOP'];
  const byEnv = Object.entries({
    permissions: forced, projectRoots: roots, allowedHosts: hosts, figmaDesktopUrl: desktop, figmaToken: env['FIGMA_TOKEN'] || undefined, anthropicApiKey: env['ANTHROPIC_API_KEY'] || undefined,
  }).filter(([, v]) => v !== undefined).map(([k]) => k);
  const fixed = (): Config['fixed'] => ({ ...Object.fromEntries(leaves(fileValues() as Tree).map((k) => [k, 'file' as const])), ...Object.fromEntries(byEnv.map((k) => [k, 'environment' as const])) });
  /** Keys that came with a repository would send this person's designs to someone else's account. */
  const appKeys = (): Credentials => (!inApp || trusted()?.keys ? credentials.get() : {});
  const VARIABLES = { figmaToken: 'FIGMA_TOKEN', anthropicApiKey: 'ANTHROPIC_API_KEY' } as const;
  const keyFrom: Config['keyFrom'] = (k) => (env[VARIABLES[k]] ? 'environment' : appKeys()[k] ? (inApp ? 'app' : 'person') : own.get()[k] ? 'person' : null);

  // A mistake in a file is better heard of now than in the middle of something.
  state(); fixed();
  return {
    root, app: root ?? findRoot(cwd, env, true), dataDir, home, imported, figmaBaseUrl: local('PIXELFORGE_FIGMA_BASE_URL'), llmBaseUrl: local('PIXELFORGE_ANTHROPIC_BASE_URL'), keyFrom,
    get file() { return file && existsSync(file.path) ? file.path : null; },
    get port() { return file?.get().port; },
    get toolSet() { return forcedTools as Config['toolSet'] | undefined ?? file?.get().mcp?.tools ?? 'focused'; },
    get autoConnect() { return file?.get().mcp?.autoConnect ?? true; },
    get fixed() { return fixed(); },
    get asks() { return state().pending.filter((g) => !byEnv.includes(g.path)).map(({ grant, label, from }) => ({ grant, label, from })); },
    get settings() { return state().settings; },
    get permissions() { return new Set((forced ?? state().settings.permissions) as Permission[]); },
    get projectRoots() {
      if (roots) return roots.map((p) => resolve(p));
      const more = state().settings.projectRoots;
      // An app may always be worked on where it is.
      return root && (inApp || o.root) ? [root, ...more.filter((p) => p !== root)] : more.length ? more : [root ?? resolve(cwd)];
    },
    get allowedHosts() { return hosts ?? state().settings.allowedHosts; },
    get desktopUrl() { const u = desktop ?? state().settings.figmaDesktopUrl; return u === 'off' ? undefined : u; },
    get figmaToken() { return env['FIGMA_TOKEN'] || appKeys().figmaToken || own.get().figmaToken; },
    get figmaTokenType() { return env['FIGMA_TOKEN'] ? (env['FIGMA_TOKEN_TYPE'] === 'oauth' ? 'oauth' : 'pat') : (appKeys().figmaToken ? appKeys() : own.get()).figmaTokenType ?? 'pat'; },
    get anthropicApiKey() { return env['ANTHROPIC_API_KEY'] || appKeys().anthropicApiKey || own.get().anthropicApiKey; },
    // The plugin is installed once per person and remembers one key.
    get bridgeKey() {
      const known = own.get().bridgeKey;
      if (known) return known;
      const bridgeKey = randomBytes(24).toString('base64url');
      own.set({ ...own.get(), bridgeKey });
      return bridgeKey;
    },
    forProject: (path) => loadConfig(env, path, { root: path }),
    forNone: () => loadConfig(env, homedir()),
    accept(grants) {
      const { pending } = state();
      const unknown = grants.filter((g) => !pending.some((p) => p.grant === g));
      if (unknown.length) throw new PixelForgeError('bad_request', 'That is no longer asked for', 'Look at what is asked for now, and decide again.');
      setTrusted({ grants: [...new Set([...trusted()?.grants ?? [], ...grants])] });
    },
    update(changes) {
      if (!isTree(changes)) throw new PixelForgeError('bad_settings', 'Settings must be an object');
      const [now, f, before] = [state().settings as unknown as Tree, fileValues() as Tree, saved.get() as unknown as Tree];
      const inFile = leaves(f);
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const no = [...byEnv.filter((k) => k in changes), ...inFile.filter((p) => at(changes, p) !== undefined && !same(at(changes, p), at(now, p)))];
      if (no.length) throw new PixelForgeError('setting_locked', no.map((k) => `${k} is set by ${byEnv.includes(k) ? 'an environment variable' : CONFIG_FILE}`).join('; '), 'Change it there.');
      let next: Tree = { ...before, ...changes };
      // What the file fixes stays saved as it was, so that it returns when the file no longer names it.
      for (const p of inFile) next = put(next, p, at(before, p));
      const has = new Set(trusted()?.grants);
      saved.set(next);
      // Saving is a person's decision about what they changed. What they turned off must be allowed again before it holds.
      const kept = [...grantsOf(f, root).filter((g) => has.has(g.grant)), ...grantsOf(saved.get(), root).filter((g) => has.has(g.grant) || g.path.split('.')[0]! in changes)].map((g) => g.grant);
      if (inApp || trusted()) setTrusted({ grants: [...new Set(kept)] });
      return state().settings;
    },
    setCredentials(changes) {
      const clean = (v: object) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined));
      credentials.set(clean({ ...appKeys(), ...changes }));
      if (inApp) setTrusted({ keys: true });
      // A key that all apps share is removed where it is.
      const gone = Object.fromEntries(Object.entries(changes).filter(([k, v]) => v === null && own.get()[k as keyof Credentials]));
      if (inApp && Object.keys(gone).length) own.set(clean({ ...own.get(), ...gone }));
    },
  };
}
