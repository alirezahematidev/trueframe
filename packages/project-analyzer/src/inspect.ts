import type { ProjectFiles } from './files.ts';
import { readAliases } from './imports.ts';

/** A conclusion and the file it was drawn from. */
export interface Fact<T = string> { value: T; evidence: string }

export interface ProjectProfile {
  root: string;
  /** Folder of the app inside the project, as in `apps/web`. Empty where they are the same. */
  appRoot: string;
  name: string | null;
  framework: { name: string; version: string | null; versionSource: 'installed' | 'declared' | null; evidence: string } | null;
  language: Fact<'typescript' | 'javascript'>;
  packageManager: Fact | null;
  buildTools: Fact[];
  routing: Fact | null;
  styling: Fact[];
  uiLibraries: Fact[];
  testing: Fact[];
  formatting: Fact[];
  importAliases: Record<string, string[]>;
  breakpoints: Fact<Record<string, string>> | null;
  fonts: Fact[];
  direction: Fact<'rtl' | 'ltr'> | null;
  directories: { components: string[]; assets: string[]; styles: string[] };
  /** Files in which the project tells people and agents how it wants its code. */
  guides: string[];
  scripts: Record<string, string>;
  /** Packages of a monorepo. Inspect one of these to generate code for it. */
  workspaces: string[];
  uncertainties: string[];
}

const FRAMEWORKS: [string, string][] = [
  ['next', 'Next.js'], ['nuxt', 'Nuxt'], ['@sveltejs/kit', 'SvelteKit'], ['@angular/core', 'Angular'], ['@remix-run/react', 'Remix'], ['astro', 'Astro'],
  ['vue', 'Vue'], ['svelte', 'Svelte'], ['react', 'React'],
];
const BUILD = ['vite', 'webpack', 'turbo', 'nx', 'parcel', 'rollup', 'esbuild', '@rspack/core', '@angular/cli', 'react-scripts'];
const UI: [RegExp, string][] = [
  [/^@radix-ui\/|^radix-ui$/, 'Radix UI'], [/^@mui\/material$/, 'MUI'], [/^@chakra-ui\/react$/, 'Chakra UI'], [/^antd$/, 'Ant Design'], [/^@mantine\/core$/, 'Mantine'],
  [/^@headlessui\//, 'Headless UI'], [/^(react-)?bootstrap$/, 'Bootstrap'], [/^vuetify$/, 'Vuetify'], [/^element-plus$/, 'Element Plus'], [/^primevue$/, 'PrimeVue'],
  [/^@angular\/material$/, 'Angular Material'], [/^@base-ui/, 'Base UI'], [/^@heroui\//, 'HeroUI'], [/^bits-ui$/, 'Bits UI'], [/^lucide-/, 'Lucide icons'],
];
const TESTING = ['vitest', 'jest', '@playwright/test', 'cypress', 'karma', '@testing-library/react', '@testing-library/vue', '@testing-library/svelte'];
const FORMATTING = ['prettier', 'eslint', '@biomejs/biome', 'stylelint', 'oxlint', 'oxfmt', 'dprint'];

interface Package { name?: string; scripts?: Record<string, string>; packageManager?: string; workspaces?: string[] | { packages: string[] }; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string> }
const packageOf = (p: ProjectFiles) => p.json('package.json') as Package | undefined;
const depsOf = (pkg: Package | undefined): Record<string, string> => ({ ...pkg?.peerDependencies, ...pkg?.devDependencies, ...pkg?.dependencies });
/** Whose configuration file marks the folder of an app. */
const CONFIG: Record<string, string> = { next: 'next', nuxt: 'nuxt', '@sveltejs/kit': 'svelte', astro: 'astro', '@angular/core': 'angular' };

/** Apps in a project whose dependencies are listed at its root, as in Nx: `['apps/shop', 'apps/admin']`. */
function appFolders(p: ProjectFiles, dependency: string | undefined): string[] {
  if (!dependency) return [];
  const name = new RegExp(`^(?:(.+)/)?(?:${CONFIG[dependency] ?? 'vite'})\\.(?:config\\.[cm]?[jt]s|json)$`);
  return [...new Set(p.matching(name).map((f) => name.exec(f)![1] ?? ''))];
}
/** The folder of the app. Of several, the one that the project's own start script names. Empty if it is the root, or cannot be told. */
export function appFolder(p: ProjectFiles): string {
  const pkg = packageOf(p);
  const deps = depsOf(pkg);
  const all = appFolders(p, FRAMEWORKS.find(([d]) => deps[d])?.[0]);
  if (all.length === 1) return all[0]!;
  for (const script of [pkg?.scripts?.['dev'], pkg?.scripts?.['start']]) {
    const named = script?.split(/[\s=]+/).map((w) => w.replace(/^\.\//, '').replace(/\/$/, '')).filter((w) => all.includes(w));
    if (named?.[0]) return named[0];
  }
  return '';
}

/** Version 4 may be imported whole or in its parts. */
const TAILWIND_4 = /@import\s+["']tailwindcss(\/(theme|utilities)(\.css)?)?["']/;
const GUIDES = ['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md', '.cursorrules', '.github/copilot-instructions.md'];
const escape = (s: string) => s.replace(/[.+^${}()|[\]\\*?/]/g, '\\$&');

export function inspectProject(p: ProjectFiles): ProjectProfile {
  const pkg = packageOf(p);
  const deps = depsOf(pkg);
  const uncertainties: string[] = [];
  const listed = (names: string[]): Fact[] => names.filter((n) => deps[n]).map((n) => ({ value: n, evidence: 'package.json' }));

  let framework: ProjectProfile['framework'] = null;
  const fw = FRAMEWORKS.find(([d]) => deps[d]);
  if (fw) {
    const installed = (p.json(`node_modules/${fw[0]}/package.json`) as { version?: string } | undefined)?.version;
    framework = { name: fw[1], version: installed ?? deps[fw[0]] ?? null, versionSource: installed ? 'installed' : 'declared', evidence: 'package.json' };
    if (!installed) uncertainties.push(`${fw[1]} is not installed, so its exact version is unknown; ${deps[fw[0]]} is only the declared range.`);
  } else if (p.matching(/\.html?$/).length) {
    framework = { name: 'HTML', version: null, versionSource: null, evidence: p.matching(/\.html?$/)[0]! };
  } else uncertainties.push('No known frontend framework was found.');

  // The dependencies may be listed at the root while the only app is further down, as in apps/web.
  const appRoot = appFolder(p);
  const home = appRoot && `${appRoot}/`;
  const apps = appFolders(p, fw?.[0]);
  if (apps.length > 1 && !apps.includes(appRoot)) uncertainties.push(`There are several apps here: ${apps.join(', ')}. Choose the folder of one of them.`);
  const tsconfig = [home, ''].flatMap((d) => ['tsconfig.json', 'tsconfig.app.json', 'jsconfig.json'].map((f) => d + f)).find((f) => p.has(f));
  const tsFiles = p.matching(/\.tsx?$/).length;
  const jsFiles = p.matching(/\.jsx?$/).length;
  const language: ProjectProfile['language'] = tsFiles > jsFiles || (deps['typescript'] && tsFiles > 0)
    ? { value: 'typescript', evidence: `${tsFiles} TypeScript files` } : { value: 'javascript', evidence: `${jsFiles} JavaScript files` };

  const locks: [string, string][] = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm']];
  const found = locks.filter(([f]) => p.has(f));
  if (new Set(found.map((f) => f[1])).size > 1) uncertainties.push(`Several lockfiles exist: ${found.map((f) => f[0]).join(', ')}.`);
  const declared = pkg?.packageManager?.split('@')[0];
  const packageManager = declared ? { value: declared, evidence: 'package.json#packageManager' } : found[0] ? { value: found[0][1], evidence: found[0][0] } : null;

  const first = (re: RegExp) => p.matching(re)[0];
  const styling: Fact[] = [];
  const cssFiles = p.matching(/\.(css|scss|sass|less|pcss)$/);
  const twConfig = [home, ''].map((d) => p.files.find((f) => f.startsWith(d) && /^tailwind\.config\.[cm]?[jt]s$/.test(f.slice(d.length)))).find(Boolean);
  const twCss = cssFiles.find((f) => TAILWIND_4.test(p.read(f)) || /@tailwind\s+(base|utilities)/.test(p.read(f)));
  if (deps['tailwindcss'] || twConfig || twCss) {
    const v4 = twCss !== undefined && TAILWIND_4.test(p.read(twCss));
    styling.push({ value: v4 ? 'Tailwind CSS (v4, configured in CSS)' : 'Tailwind CSS', evidence: twConfig ?? twCss ?? 'package.json' });
  }
  const mod = first(/\.module\.(css|scss|sass|less)$/);
  if (mod) styling.push({ value: 'CSS Modules', evidence: mod });
  const sass = first(/\.(scss|sass)$/);
  if (sass) styling.push({ value: 'Sass', evidence: sass });
  for (const [d, n] of [['styled-components', 'styled-components'], ['@emotion/react', 'Emotion'], ['@emotion/styled', 'Emotion'], ['@vanilla-extract/css', 'vanilla-extract'], ['unocss', 'UnoCSS'], ['@pandacss/dev', 'Panda CSS']] as const) {
    if (deps[d] && !styling.some((s) => s.value === n)) styling.push({ value: n, evidence: 'package.json' });
  }
  const styles = p.styles();
  const vars = styles.find((s) => /(^|[\s;{])--[\w-]+\s*:/.test(s.css));
  if (vars) styling.push({ value: 'CSS variables', evidence: vars.file });
  if (!styling.length && styles[0]) styling.push({ value: 'Plain CSS', evidence: styles[0].file });

  const dir = (re: RegExp) => p.files.find((f) => f.startsWith(home) && re.test(f.slice(home.length)));
  let routing: Fact | null = null;
  const app = dir(/^(src\/)?app\/(.*\/)?page\.[jt]sx?$/);
  const pages = dir(/^(src\/)?pages\/.*\.([jt]sx?|vue)$/);
  if (framework?.name === 'Next.js') routing = app ? { value: 'App Router', evidence: app } : pages ? { value: 'Pages Router', evidence: pages } : null;
  else if (framework?.name === 'Nuxt' && pages) routing = { value: 'File routes in pages/', evidence: pages };
  else if (framework?.name === 'SvelteKit') { const r = dir(/^src\/routes\/.*\+page\.svelte$/); if (r) routing = { value: 'File routes in src/routes/', evidence: r }; }
  routing ??= listed(['react-router', 'react-router-dom', '@tanstack/react-router', 'vue-router', '@angular/router', 'wouter'])[0] ?? null;

  const importAliases = readAliases(p, tsconfig);

  const fonts: Fact[] = [];
  const note = (value: string | undefined, evidence: string) => { if (value && !fonts.some((f) => f.value === value)) fonts.push({ value, evidence }); };
  for (const { file: f, css } of styles) for (const m of css.matchAll(/@font-face\s*{[^}]*font-family:\s*["']?([^;"'}]+)/g)) note(m[1]?.trim(), f);
  for (const d of Object.keys(deps)) { const m = /^@fontsource(?:-variable)?\/(.+)$/.exec(d); if (m) note(m[1]!.replaceAll('-', ' '), 'package.json'); }
  const markup = p.matching(/\.(html?|[jt]sx|vue|svelte|astro)$/);
  for (const f of p.matching(/\.([jt]sx?|vue)$/)) {
    const m = /import\s*{([^}]+)}\s*from\s*["']next\/font\/google["']/.exec(p.read(f));
    for (const n of m?.[1]?.split(',') ?? []) note(n.trim().replaceAll('_', ' '), f);
    if (/from\s*["']next\/font\/local["']/.test(p.read(f))) note('(local files via next/font/local)', f);
  }
  for (const f of markup) for (const m of p.read(f).matchAll(/fonts\.googleapis\.com\/css2?\?([^"'\s>]+)/g)) for (const q of m[1]!.matchAll(/family=([^:&]+)/g)) note(decodeURIComponent(q[1]!).replaceAll('+', ' '), f);

  // `dir` on a small element says little, so only document-level markup counts.
  let direction: ProjectProfile['direction'] = null;
  const aside = (f: string) => /(^|\/)(docs?|tests?|e2e|examples?|benchmarks?)\//.test(f);
  for (const f of [...markup.filter((x) => !aside(x)), ...markup.filter(aside)]) {
    const m = /<[Hh]tml\b[^>]*\bdir=["'{]+(rtl|ltr)/.exec(p.read(f));
    if (m) { direction = { value: m[1] as 'rtl' | 'ltr', evidence: f }; break; }
  }
  if (!direction) uncertainties.push('No document direction is set in markup; it may be set at run time.');

  let breakpoints: ProjectProfile['breakpoints'] = null;
  for (const { file: f, css } of styles) {
    const m = [...css.matchAll(/--breakpoint-([\w-]+)\s*:\s*([^;]+);/g)];
    if (m.length) { breakpoints = { value: Object.fromEntries(m.map((x) => [x[1]!, x[2]!.trim()])), evidence: f }; break; }
  }
  if (!breakpoints) {
    const widths = new Map<string, number>();
    for (const { css } of styles) for (const m of css.matchAll(/@media[^{]*?\(\s*(?:min-width|max-width|width\s*[<>]=?)\s*:?\s*([\d.]+(?:px|em|rem))/g)) widths.set(m[1]!, (widths.get(m[1]!) ?? 0) + 1);
    if (widths.size) breakpoints = { value: Object.fromEntries([...widths].sort((a, b) => parseFloat(a[0]) - parseFloat(b[0])).map(([w, n]) => [w, `${n} media queries`])), evidence: 'media queries' };
  }

  const dirs = (re: RegExp) => [...new Set(p.files.map((f) => re.exec(f)?.[1]).filter((d): d is string => !!d))];
  const ws = Array.isArray(pkg?.workspaces) ? pkg.workspaces : pkg?.workspaces?.packages ?? [...p.read('pnpm-workspace.yaml').matchAll(/^\s*-\s*["']?([^"'\n#]+?)["']?\s*$/gm)].map((m) => m[1]!);
  const workspaces = p.matching(/^.+\/package\.json$/).map((f) => f.slice(0, -'/package.json'.length))
    .filter((d) => ws.some((g) => new RegExp(`^${g.replace(/^\.\//, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('**', '\0').replaceAll('*', '[^/]+').replaceAll('\0', '.+')}$`).test(d)));
  if (workspaces.length && !fw) uncertainties.push('This is a monorepo root. Inspect the package you want to work in.');
  if (p.truncated) uncertainties.push('The project has more than 20,000 files; the rest were not read.');

  return {
    root: p.root, appRoot, name: pkg?.name ?? null, framework, language, packageManager, routing, styling, breakpoints, fonts, direction, importAliases, workspaces, uncertainties,
    buildTools: listed(BUILD), testing: listed(TESTING), formatting: listed(FORMATTING),
    uiLibraries: UI.flatMap(([re, value]) => (Object.keys(deps).some((d) => re.test(d)) ? [{ value, evidence: 'package.json' }] : [])).concat(p.has('components.json') ? [{ value: 'shadcn/ui', evidence: 'components.json' }] : []),
    directories: { components: dirs(/^(.*?\bcomponents)\//), assets: dirs(new RegExp(`^(${escape(home)}(?:src/|app/)?(?:public|static|assets|images))/`)), styles: dirs(/^(.*?\bstyles)\//) },
    scripts: pkg?.scripts ?? {},
    guides: [...new Set(['', home])].flatMap((d) => GUIDES.map((g) => d + g)).filter((f) => p.has(f)),
  };
}
