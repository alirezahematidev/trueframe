import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { PixelForgeError } from '@pixelforge/shared-types';
import { z } from 'zod';

export const PERMISSIONS = ['write', 'run', 'approve-baselines', 'approve-changes'] as const;
export type Permission = (typeof PERMISSIONS)[number];

const Criteria = z.strictObject({
  maxVisibleDifferencePercent: z.number().min(0).max(100), minSsim: z.number().min(0).max(1), minEdgeSimilarity: z.number().min(0).max(1), minGeometryAccuracy: z.number().min(0).max(1), minTypographyAccuracy: z.number().min(0).max(1),
  minAssetAccuracy: z.number().min(0).max(1), maxHighSeverityFindings: z.number().int().min(0), maxConfirmedFindings: z.number().int().min(0),
}).partial();
const host = z.string().regex(/^[a-z0-9.-]+(:\d+)?$/i, 'must be a host such as staging.example.com:8080');
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Preferences people can change while PixelForge runs. No secrets belong here. */
export const Settings = z.strictObject({
  permissions: z.array(z.enum(PERMISSIONS)).default([]),
  projectRoots: z.array(z.string().min(1)).default([]),
  allowedHosts: z.array(host).default([]),
  browser: z.strictObject({ name: z.enum(['chromium', 'firefox', 'webkit']).default('chromium'), colorScheme: z.enum(['light', 'dark']).default('light') }).prefault({}),
  criteria: Criteria.default({}),
  maxIterations: z.number().int().min(0).max(50).default(12),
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
const Credentials = z.strictObject({ figmaToken: z.string().min(1).optional(), figmaTokenType: z.enum(['pat', 'oauth']).optional(), anthropicApiKey: z.string().min(1).optional(), /** Lets the Figma plugin send data to this machine. */ bridgeKey: z.string().min(20).optional() });
export type Credentials = z.infer<typeof Credentials>;

export interface Config {
  readonly dataDir: string;
  readonly figmaBaseUrl: string | undefined;
  readonly llmBaseUrl: string | undefined;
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
  /** Settings fixed by an environment variable, which the dashboard cannot change. */
  readonly locked: string[];
  update(changes: unknown): Settings;
  setCredentials(changes: { [K in keyof Credentials]: Credentials[K] | null }): void;
}

/** A file others may be changing too, so it is read again whenever it is newer. */
class JsonFile<T> {
  readonly #path: string;
  readonly #schema: z.ZodType<T>;
  #seen = -1;
  #value: T;
  constructor(path: string, schema: z.ZodType<T>) { this.#path = path; this.#schema = schema; this.#value = schema.parse({}); }
  get(): T {
    const at = existsSync(this.#path) ? statSync(this.#path).mtimeMs : 0;
    if (at === this.#seen) return this.#value;
    if (at) {
      let raw: unknown;
      try { raw = JSON.parse(readFileSync(this.#path, 'utf8')); } catch { throw new PixelForgeError('bad_config', `${this.#path} is not valid JSON`); }
      const r = this.#schema.safeParse(raw);
      if (!r.success) throw new PixelForgeError('bad_config', `${this.#path}: ${z.prettifyError(r.error)}`);
      this.#value = r.data;
    } else this.#value = this.#schema.parse({});
    this.#seen = at;
    return this.#value;
  }
  set(value: unknown): T {
    const r = this.#schema.safeParse(value);
    if (!r.success) throw new PixelForgeError('bad_settings', z.prettifyError(r.error));
    const tmp = `${this.#path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(r.data, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.#path);
    this.#seen = -1;
    return this.get();
  }
}

const list = (v: string | undefined, by = ',') => v?.split(by).map((s) => s.trim()).filter(Boolean);

/** Environment variables win over saved settings, so that whoever starts PixelForge can fix them. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Config {
  const forced = list(env['PIXELFORGE_PERMISSIONS']);
  const bad = forced?.filter((p) => !PERMISSIONS.includes(p as Permission)) ?? [];
  if (bad.length) throw new PixelForgeError('bad_config', `Unknown PIXELFORGE_PERMISSIONS: ${bad.join(', ')}`, `Known: ${PERMISSIONS.join(', ')}`);
  // Tokens go to these addresses, so only a local test server may stand in for the real ones.
  const local = (name: string) => {
    const v = env[name];
    if (v && !['127.0.0.1', 'localhost'].includes(new URL(v).hostname)) throw new PixelForgeError('bad_config', `${name} may only point to this machine`);
    return v || undefined;
  };
  // One place for every project, so that the dashboard shows what an agent did, and no design ends up in a repository.
  const dataDir = resolve(env['PIXELFORGE_DATA'] ?? join(homedir(), '.pixelforge'));
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const settings = new JsonFile<Settings>(join(dataDir, 'settings.json'), Settings as z.ZodType<Settings>);
  const credentials = new JsonFile<Credentials>(join(dataDir, 'credentials.json'), Credentials);
  const roots = list(env['PIXELFORGE_PROJECT_ROOTS'], delimiter);
  const hosts = list(env['PIXELFORGE_ALLOWED_HOSTS']);
  const desktop = env['PIXELFORGE_FIGMA_DESKTOP'];
  const locked = Object.entries({
    permissions: forced, projectRoots: roots, allowedHosts: hosts, figmaDesktopUrl: desktop, figmaToken: env['FIGMA_TOKEN'] || undefined, anthropicApiKey: env['ANTHROPIC_API_KEY'] || undefined,
  }).filter(([, v]) => v !== undefined).map(([k]) => k);
  return {
    dataDir, figmaBaseUrl: local('PIXELFORGE_FIGMA_BASE_URL'), llmBaseUrl: local('PIXELFORGE_ANTHROPIC_BASE_URL'), locked,
    get settings() { return settings.get(); },
    get permissions() { return new Set((forced ?? settings.get().permissions) as Permission[]); },
    get projectRoots() { const saved = settings.get().projectRoots; return (roots ?? (saved.length ? saved : [cwd])).map((p) => resolve(p)); },
    get allowedHosts() { return hosts ?? settings.get().allowedHosts; },
    get desktopUrl() { const u = desktop ?? settings.get().figmaDesktopUrl; return u === 'off' ? undefined : u; },
    get figmaToken() { return env['FIGMA_TOKEN'] || credentials.get().figmaToken; },
    get figmaTokenType() { return env['FIGMA_TOKEN'] ? (env['FIGMA_TOKEN_TYPE'] === 'oauth' ? 'oauth' : 'pat') : credentials.get().figmaTokenType ?? 'pat'; },
    get anthropicApiKey() { return env['ANTHROPIC_API_KEY'] || credentials.get().anthropicApiKey; },
    get bridgeKey() {
      const known = credentials.get().bridgeKey;
      if (known) return known;
      const bridgeKey = randomBytes(24).toString('base64url');
      credentials.set({ ...credentials.get(), bridgeKey });
      return bridgeKey;
    },
    update(changes) {
      if (typeof changes !== 'object' || changes === null) throw new PixelForgeError('bad_settings', 'Settings must be an object');
      const fixed = Object.keys(changes).filter((k) => locked.includes(k));
      if (fixed.length) throw new PixelForgeError('setting_locked', `${fixed.join(', ')} is set by an environment variable`, 'Change it where PixelForge is started.');
      return settings.set({ ...settings.get(), ...changes });
    },
    setCredentials(changes) {
      const next = { ...credentials.get(), ...changes };
      credentials.set(Object.fromEntries(Object.entries(next).filter(([, v]) => v !== null && v !== undefined)));
    },
  };
}
