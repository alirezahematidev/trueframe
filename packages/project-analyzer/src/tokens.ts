import { parseSync } from 'oxc-parser';
import type { ProjectFiles } from './files.ts';
import { appFolder } from './inspect.ts';

export interface ProjectToken {
  name: string;
  /** As written in the source. */
  raw: string;
  /** Colour as `#RRGGBB[AA]`, or a length as `16px`. `null` when it could not be computed. */
  value: string | null;
  file: string;
  /** Selector or theme path it is defined under, e.g. `:root` or `.dark`. */
  scope: string;
  /** Holds on the page itself, not only under a class or in another theme. */
  active: boolean;
}

const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
const toHex = (r: number, g: number, b: number, a = 1) => `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, '0')).join('')}${a < 1 ? clamp(a).toString(16).padStart(2, '0') : ''}`.toUpperCase();
const num = (s: string | undefined, whole = 1) => (s === undefined ? NaN : s.endsWith('%') ? (parseFloat(s) / 100) * whole : parseFloat(s));

/** Computes a CSS colour or length. Returns `null` rather than guess. */
export const cssValue = (input: string): string | null => valueWith(input, 16);
/** `rem` is the root's font size. */
function valueWith(input: string, rem: number): string | null {
  const v = input.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    let h = m[1]!;
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length === 8 && h.endsWith('ff')) h = h.slice(0, 6);
    return h.length === 6 || h.length === 8 ? `#${h.toUpperCase()}` : null;
  }
  if (v === 'white') return '#FFFFFF';
  if (v === 'black') return '#000000';
  // shadcn/ui stores bare HSL channels and wraps them in hsl() where used.
  const bare = /^([\d.]+)(?:deg)?\s+([\d.]+%)\s+([\d.]+%)$/.exec(v);
  m = bare ? null : /^(rgba?|hsla?|oklch)\(([^()]*)\)$/.exec(v);
  if (bare || m) {
    const p = bare ? bare.slice(1) : m![2]!.split(/[\s,/]+/).filter(Boolean);
    const a = p[3] === undefined ? 1 : num(p[3]);
    const kind = bare ? 'hsl' : m![1]!;
    if (kind.startsWith('rgb')) { const c = p.slice(0, 3).map((x) => num(x, 255) / 255); return c.length === 3 && [...c, a].every(Number.isFinite) ? toHex(c[0]!, c[1]!, c[2]!, a) : null; }
    if (kind.startsWith('hsl')) {
      const [h, s, l] = [parseFloat(p[0] ?? ''), num(p[1]), num(p[2])];
      if (![h, s, l, a].every(Number.isFinite)) return null;
      const f = (n: number) => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
      return toHex(f(0), f(8), f(4), a);
    }
    const [L, C, H] = [num(p[0]), num(p[1], 0.4), p[2] === 'none' ? 0 : parseFloat(p[2] ?? '')];
    if (![L, C, H, a].every(Number.isFinite)) return null;
    const [x, y] = [C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180)];
    const [l, md, s] = [(L + 0.3963377774 * x + 0.2158037573 * y) ** 3, (L - 0.1055613458 * x - 0.0638541728 * y) ** 3, (L - 0.0894841775 * x - 1.291485548 * y) ** 3];
    const g = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
    return toHex(g(4.0767416621 * l - 3.3077115913 * md + 0.2309699292 * s), g(-1.2684380046 * l + 2.6097574011 * md - 0.3413193965 * s), g(-0.0041960863 * l - 0.7034186147 * md + 1.707614701 * s), a);
  }
  const len = /^(-?[\d.]+)(px|rem|em)?$/.exec(v);
  if (len && (len[2] || len[1] === '0')) return len[2] === 'em' ? null : `${Math.round(parseFloat(len[1]!) * (len[2] === 'rem' ? rem : 1) * 1000) / 1000}px`;
  return null;
}

/** Custom properties of a stylesheet, with the selector each is declared under. */
export function cssVariables(css: string, file: string): ProjectToken[] {
  const out: ProjectToken[] = [];
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\n)\s*\/\/[^\n]*/g, '');
  const stack: string[] = [];
  let buf = '';
  let quote = '';
  const flush = () => {
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(buf);
    if (m && stack.length) out.push({ name: m[1]!, raw: m[2]!.replace(/\s+/g, ' '), value: null, file, scope: stack.join(' '), active: false });
    buf = '';
  };
  for (const c of src) {
    if (quote) { buf += c; if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; buf += c; } else if (c === '{') { stack.push(buf.trim().replace(/\s+/g, ' ')); buf = ''; } else if (c === '}') { flush(); stack.pop(); } else if (c === ';') flush(); else buf += c;
  }
  return out;
}

/** Literal values in a Tailwind config. The file is parsed, never executed. */
function tailwindConfig(source: string, file: string): ProjectToken[] {
  const out: ProjectToken[] = [];
  type N = { type: string; properties?: N[]; key?: N; value?: N | string | number; name?: string };
  const key = (n: N | undefined) => (n?.type === 'Identifier' ? n.name : n?.type === 'Literal' ? String(n.value) : undefined);
  const visit = (n: N | undefined, path: string[], scope: string) => {
    if (n?.type === 'Literal' && (typeof n.value === 'string' || typeof n.value === 'number')) out.push({ name: path.join('.'), raw: String(n.value), value: null, file, scope, active: false });
    else if (n?.type === 'ObjectExpression') for (const p of n.properties ?? []) { const k = p.type === 'Property' ? key(p.key) : undefined; if (k) { if (k === 'extend' && !path.length) visit(p.value as N, path, 'theme extend'); else visit(p.value as N, [...path, k], scope); } }
  };
  const find = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(find);
    if (typeof n !== 'object' || n === null) return;
    const o = n as N;
    if (o.type === 'Property' && key(o.key) === 'theme') return visit(o.value as N, [], 'theme');
    Object.values(o).forEach(find);
  };
  find(parseSync(file, source).program);
  return out;
}

/** What the pages' root element says of itself, such as `data-theme` and its classes. Only what is written out, not what is set as it runs. */
export function rootAttributes(p: ProjectFiles): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of p.matching(/\.(html?|[jt]sx|vue|svelte|astro)$/)) {
    if (/(^|\/)(docs?|tests?|e2e|examples?|benchmarks?)\//.test(f)) continue;
    const tag = /<[Hh]tml\b((?:[^>"'{]|"[^"]*"|'[^']*'|\{[^{}]*\})*)>/.exec(p.read(f))?.[1];
    if (!tag) continue;
    for (const m of tag.matchAll(/([\w:-]+)=(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']*)["']\s*\})/g)) out.set(m[1] === 'className' ? 'class' : m[1]!, m[2] ?? m[3] ?? m[4] ?? '');
    if (out.size) break;
  }
  return out;
}

/** What one `rem` is. Many projects set the root to 62.5%, which makes it 10px. */
export function rootFontSize(p: ProjectFiles): number {
  for (const { css } of p.styles()) {
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[}\s,;])(?:html|:root)\s*(?:,[^{}]*)?\{([^{}]*)\}/g)) {
      const size = /(?:^|[;\s])font-size\s*:\s*([\d.]+)(px|%)/.exec(m[1]!);
      if (size) return size[2] === '%' ? (parseFloat(size[1]!) / 100) * 16 : parseFloat(size[1]!);
    }
  }
  return 16;
}

/** The font that a page's text has unless something says otherwise. */
export function pageFont(p: ProjectFiles, tokens: ProjectToken[]): string | null {
  const values = new Map(tokens.filter((t) => t.active).map((t) => [t.name, t.raw]));
  const first = (v: string, depth = 0): string | null => {
    const ref = /^var\(\s*(--[\w-]+)/.exec(v.trim())?.[1];
    if (ref) { const raw = values.get(ref); return raw && depth < 5 ? first(raw, depth + 1) : null; }
    const name = v.split(',')[0]!.trim().replace(/^["']|["']$/g, '');
    return name && !/^(inherit|initial|unset|sans-serif|serif|monospace|system-ui|-apple-system|ui-[\w-]+)$/.test(name) ? name : null;
  };
  const found = new Map<string, string>();
  for (const { css } of p.styles()) for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[{};])\s*([^{};@]+)\{([^{}]*)\}/g)) {
    const family = /(?:^|[;\s])font-family\s*:\s*([^;]+)/.exec(m[2]!)?.[1];
    const name = family && first(family.replace(/!important/, ''));
    if (name) for (const s of m[1]!.split(',')) if (!found.has(s.trim())) found.set(s.trim(), name);
  }
  for (const s of ['body', 'html', ':root', '*', ':host']) { const f = found.get(s); if (f) return f; }
  for (const n of ['--default-font-family', '--font-sans']) { const raw = values.get(n); const f = raw && first(raw); if (f) return f; }
  return null;
}

/** How strongly a rule applies to the root element, or null if it does not. `scope` is what {@link cssVariables} says. */
export function rootMatch(scope: string, root: ReadonlyMap<string, string>): number | null {
  // Tailwind's own blocks end up in :root. What depends on the window or the device is not what always holds.
  const s = scope.replace(/@theme[\w\s]*|@layer [\w\s.,-]*(?=:|\[|\.|html|$)/g, ' ').trim();
  if (!s) return 0;
  if (s.startsWith('@')) return null;
  if (s === 'theme' || s === 'theme extend') return 0;
  let best: number | null = null;
  for (const one of splitTop(s.replace(/:(?:where|is)\(([^()]*)\)/g, (_, x: string) => (x.includes(',') ? '' : x)))) {
    let weight = 0;
    let rest = one.trim();
    if (!rest) continue;
    while (rest) {
      const m = /^(?::root|html(?![\w-])|\*|\[([\w:-]+)(?:=["']?([^"'\]]*)["']?)?\]|\.([\w-]+))/.exec(rest);
      if (!m) break;
      if (m[1] && (!root.has(m[1]) || (m[2] !== undefined && root.get(m[1]) !== m[2]))) break;
      if (m[3] && !root.get('class')?.split(/\s+/).includes(m[3])) break;
      weight += m[0] === 'html' ? 0.1 : m[0] === '*' ? 0 : 1;
      rest = rest.slice(m[0].length);
    }
    if (!rest && (best === null || weight > best)) best = weight;
  }
  return best;
}
const splitTop = (s: string): string[] => {
  const out: string[] = [''];
  let depth = 0;
  for (const c of s) { if (c === '[' || c === '(') depth++; if (c === ']' || c === ')') depth--; if (c === ',' && !depth) out.push(''); else out[out.length - 1] += c; }
  return out;
};

/** Marks what holds on the root element of a page, and computes every value. */
export function computeTokens(tokens: ProjectToken[], root: ReadonlyMap<string, string>, rem = 16): ProjectToken[] {
  const winners = new Map<string, { token: ProjectToken; weight: number }>();
  const scoped = new Map<string, ProjectToken>();
  const weights = new Map<string, number | null>();
  for (const token of tokens) {
    if (!weights.has(token.scope)) weights.set(token.scope, rootMatch(token.scope, root));
    const weight = weights.get(token.scope)!;
    // As in a browser, the later of two equals wins.
    if (weight !== null && weight >= (winners.get(token.name)?.weight ?? 0)) winners.set(token.name, { token, weight });
    if (!scoped.has(`${token.scope}|${token.name}`)) scoped.set(`${token.scope}|${token.name}`, token);
  }
  const resolve = (raw: string, scope: string, depth = 0): string | null => {
    if (depth > 10) return null;
    let failed = false;
    const text = raw.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]+))?\)/g, (_, n: string, fallback: string | undefined) => {
      const t = scoped.get(`${scope}|${n}`) ?? winners.get(n)?.token;
      // A rule of the page may point at itself by another name; one of its own scope may be overruled there.
      const best = weights.get(scope) != null ? winners.get(n)?.token ?? t : t;
      const v = best ? resolve(best.raw, best.scope, depth + 1) ?? (best.raw.includes('var(') ? null : best.raw) : fallback ?? null;
      if (v === null) failed = true;
      return v ?? '';
    });
    if (failed) return null;
    // hsl(var(--x)) where --x was already turned into a hex colour.
    return valueWith(/^(?:hsl|rgb)a?\(\s*(#[0-9A-F]{6})\s*\)$/i.exec(text)?.[1] ?? text, rem);
  };
  for (const t of tokens) {
    t.active = winners.get(t.name)?.token === t;
    t.value = resolve(t.raw, t.scope);
  }
  return tokens;
}

export function findTokens(p: ProjectFiles, home = appFolder(p)): ProjectToken[] {
  const tokens = p.styles().flatMap((s) => cssVariables(s.css, s.file));
  for (const f of p.files.filter((x) => [`${home}/`, ''].some((d) => x.startsWith(d) && /^tailwind\.config\.[cm]?[jt]s$/.test(x.slice(d.length))))) tokens.push(...tailwindConfig(p.read(f), f));
  return computeTokens(tokens, rootAttributes(p), rootFontSize(p));
}
