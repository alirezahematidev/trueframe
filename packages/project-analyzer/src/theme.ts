import type { ProjectFiles } from './files.ts';
import type { ProjectProfile } from './inspect.ts';
import { computeTokens, cssVariables, rootAttributes, rootFontSize, type ProjectToken } from './tokens.ts';

/** What the names in Tailwind classes stand for in one project. Values are computed: `#RRGGBB`, or pixels. */
export interface TailwindTheme {
  version: 3 | 4;
  /** Pixels of one step of the scale, as in `p-1`. Null where the project has its own names only. */
  step: number | null;
  /** Steps that can be written, or null for every quarter. */
  steps: ReadonlySet<number> | null;
  colors: ReadonlyMap<string, string>;
  /** `lineHeight` in pixels, where the size sets it. */
  text: ReadonlyMap<string, { size: number; lineHeight: number | null; weight: string | null }>;
  weights: ReadonlyMap<string, string>;
  radii: ReadonlyMap<string, number>;
  /** Whether its reset of the browser's own styles is loaded. */
  preflight: boolean;
  /** How often the project uses a class, without its variants: `bg-white` for `hover:bg-white` too. */
  uses: ReadonlyMap<string, number>;
}

const STEPS_3 = new Set([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96]);
const WEIGHTS: [string, string][] = [['thin', '100'], ['extralight', '200'], ['light', '300'], ['normal', '400'], ['medium', '500'], ['semibold', '600'], ['bold', '700'], ['extrabold', '800'], ['black', '900']];
const TEXT_3: [string, number, number][] = [['xs', 12, 16], ['sm', 14, 20], ['base', 16, 24], ['lg', 18, 28], ['xl', 20, 28], ['2xl', 24, 32], ['3xl', 30, 36], ['4xl', 36, 40], ['5xl', 48, 48], ['6xl', 60, 60]];
const RADII_3: [string, number][] = [['none', 0], ['sm', 2], ['', 4], ['md', 6], ['lg', 8], ['xl', 12], ['2xl', 16], ['3xl', 24]];

const pixels = (v: string | null | undefined) => (v && /^-?[\d.]+px$/.test(v) ? parseFloat(v) : null);
/** `calc(1.25 / 0.875)`, `1.5` and `20px`, as pixels for a text of `size`. */
function lineHeight(raw: string | undefined, value: string | null, size: number): number | null {
  const px = pixels(value);
  if (px !== null) return px;
  const m = /^(?:calc\(\s*)?([\d.]+)\s*(?:\/\s*([\d.]+)\s*\))?$/.exec(raw?.trim() ?? '');
  return m ? Math.round((parseFloat(m[1]!) / parseFloat(m[2] ?? '1')) * size * 100) / 100 : null;
}

/** Reads the theme a project's classes are made from: Tailwind's own, as far as the project keeps it, and its additions. */
export function tailwindTheme(p: ProjectFiles, profile: Pick<ProjectProfile, 'styling' | 'appRoot'>, tokens: ProjectToken[]): TailwindTheme | null {
  const fact = profile.styling.find((s) => s.value.startsWith('Tailwind'));
  if (!fact) return null;
  const uses = new Map<string, number>();
  for (const f of p.matching(/\.([jt]sx|vue|svelte|astro|html?)$/)) {
    for (const m of p.read(f).matchAll(/(?<=["'`\s])(?:[\w-]+:|\[[^\]\s]+\]:)*!?(-?(?:bg|text|border|rounded|font|leading|p[xytrbles]?|m[xytrbles]?|gap|w|h|size)-[\w./-]+)(?=["'`\s])/g)) uses.set(m[1]!, (uses.get(m[1]!) ?? 0) + 1);
  }
  const root = rootFontSize(p);
  const v4 = fact.value.includes('v4');
  const colors = new Map<string, string>();
  const text = new Map<string, { size: number; lineHeight: number | null; weight: string | null }>();
  const weights = new Map<string, string>();
  const radii = new Map<string, number>();
  if (v4) {
    const styles = p.styles();
    const imported = styles.map((s) => s.css).join('\n');
    const whole = /@import\s+["']tailwindcss["']/.test(imported);
    const home = ['', ...(profile.appRoot ? [`${profile.appRoot}/`] : [])].map((d) => `${d}node_modules/tailwindcss/theme.css`).find((f) => p.has(f));
    // `--color-*: initial` takes away what Tailwind brought, and `--*: initial` all of it.
    const wiped = [...imported.matchAll(/--([\w-]*)\*\s*:\s*initial/g)].map((m) => m[1]!);
    const gone = (name: string) => wiped.some((w) => name.startsWith(`--${w}`));
    const base = home && (whole || /tailwindcss\/theme/.test(imported)) ? cssVariables(p.read(home), home).filter((t) => !gone(t.name)) : [];
    const own = tokens.filter((t) => /@theme/.test(t.scope) && t.active);
    const all = new Map<string, ProjectToken>();
    for (const t of [...computeTokens(base, rootAttributes(p), root), ...own]) all.set(t.name, t);
    for (const [name, t] of all) {
      const [, family, key] = /^--(color|text|font-weight|radius)-(.+)$/.exec(name) ?? [];
      if (!family || !key) continue;
      const px = pixels(t.value);
      if (family === 'color' && t.value?.startsWith('#')) colors.set(key, t.value);
      else if (family === 'font-weight' && /^\d+$/.test(t.raw)) weights.set(key, t.raw);
      else if (family === 'radius' && px !== null) radii.set(key, px);
      else if (family === 'text' && !key.includes('--') && px !== null) {
        const lh = all.get(`${name}--line-height`);
        text.set(key, { size: px, lineHeight: lh ? lineHeight(lh.raw, lh.value, px) : null, weight: all.get(`${name}--font-weight`)?.raw ?? null });
      }
    }
    const old = all.get('--radius');
    if (old && pixels(old.value) !== null) radii.set('', pixels(old.value)!);
    return { version: 4, step: pixels(all.get('--spacing')?.value), steps: null, colors, text, weights, radii, uses, preflight: whole || /tailwindcss\/preflight/.test(imported) };
  }
  // Version 3 keeps its scale in JavaScript, which is not run. It has not changed since, so it is written down here.
  const own = tokens.filter((t) => t.scope.startsWith('theme'));
  const replaced = (section: string) => own.some((t) => t.scope === 'theme' && t.name.startsWith(`${section}.`));
  const add = (section: string, set: (key: string, t: ProjectToken) => void) => { for (const t of own) if (t.name.startsWith(`${section}.`)) set(t.name.slice(section.length + 1).split('.').filter((k) => k !== 'DEFAULT').join('-'), t); };
  if (!replaced('colors')) for (const [k, v] of [['white', '#FFFFFF'], ['black', '#000000']] as const) colors.set(k, v);
  if (!replaced('fontWeight')) for (const [k, v] of WEIGHTS) weights.set(k, v);
  if (!replaced('fontSize')) for (const [k, size, lh] of TEXT_3) text.set(k, { size: (size / 16) * root, lineHeight: (lh / 16) * root, weight: null });
  if (!replaced('borderRadius')) for (const [k, v] of RADII_3) radii.set(k, (v / 16) * root);
  add('colors', (k, t) => { if (t.value?.startsWith('#')) colors.set(k, t.value); });
  add('fontWeight', (k, t) => weights.set(k, t.raw));
  add('borderRadius', (k, t) => { const px = pixels(t.value); if (px !== null) radii.set(k, px); });
  add('fontSize', (k, t) => { const px = pixels(t.value); if (px !== null) text.set(k, { size: px, lineHeight: null, weight: null }); });
  return { version: 3, step: replaced('spacing') ? null : root / 4, steps: STEPS_3, colors, text, weights, radii, uses, preflight: !/corePlugins[\s\S]{0,80}preflight:\s*false/.test(p.read(fact.evidence)) };
}

/**
 * What the values of an element's attribute stand for, such as `4xs` for 16px or `content/1` for a colour.
 * Design systems name their variables after the same values, so the family of variables that covers most of them is it.
 */
export function attributeScale(values: string[], tokens: ProjectToken[], kind: 'color' | 'length', prefer = ''): Map<string, string> {
  const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const mine = tokens.filter((t) => t.active && t.name.startsWith('--') && (kind === 'color' ? t.value?.startsWith('#') : pixels(t.value) !== null));
  const families = new Map<string, Map<string, string>>();
  for (const value of values) {
    const end = `-${slug(value)}`;
    for (const t of mine) if (t.name.endsWith(end)) {
      const family = t.name.slice(0, -end.length);
      let f = families.get(family);
      if (!f) families.set(family, f = new Map());
      f.set(value, t.value!);
    }
  }
  const words = (s: string) => (prefer ? prefer.split(/\W+/).filter((w) => s.includes(w)).length : 0);
  const [best] = [...families].sort((a, b) => b[1].size - a[1].size || words(b[0]) - words(a[0]) || a[0].length - b[0].length);
  return best && best[1].size >= Math.max(3, values.length * 0.6) ? best[1] : new Map();
}
