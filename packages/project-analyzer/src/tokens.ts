import { parseSync } from 'oxc-parser';
import type { ProjectFiles } from './files.ts';

export interface ProjectToken {
  name: string;
  /** As written in the source. */
  raw: string;
  /** Colour as `#RRGGBB[AA]`, or a length as `16px`. `null` when it could not be computed. */
  value: string | null;
  file: string;
  /** Selector or theme path it is defined under, e.g. `:root` or `.dark`. */
  scope: string;
}

const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
const toHex = (r: number, g: number, b: number, a = 1) => `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, '0')).join('')}${a < 1 ? clamp(a).toString(16).padStart(2, '0') : ''}`.toUpperCase();
const num = (s: string | undefined, whole = 1) => (s === undefined ? NaN : s.endsWith('%') ? (parseFloat(s) / 100) * whole : parseFloat(s));

/** Computes a CSS colour or length. Returns `null` rather than guess. */
export function cssValue(input: string): string | null {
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
  if (len && (len[2] || len[1] === '0')) return len[2] === 'em' ? null : `${Math.round(parseFloat(len[1]!) * (len[2] === 'rem' ? 16 : 1) * 1000) / 1000}px`;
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
    if (m && stack.length) out.push({ name: m[1]!, raw: m[2]!.replace(/\s+/g, ' '), value: null, file, scope: stack.join(' ') });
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
  const visit = (n: N | undefined, path: string[]) => {
    if (n?.type === 'Literal' && (typeof n.value === 'string' || typeof n.value === 'number')) out.push({ name: path.join('.'), raw: String(n.value), value: null, file, scope: 'theme' });
    else if (n?.type === 'ObjectExpression') for (const p of n.properties ?? []) { const k = p.type === 'Property' ? key(p.key) : undefined; if (k) visit(p.value as N, k === 'extend' && !path.length ? path : [...path, k]); }
  };
  const find = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(find);
    if (typeof n !== 'object' || n === null) return;
    const o = n as N;
    if (o.type === 'Property' && key(o.key) === 'theme') return visit(o.value as N, []);
    Object.values(o).forEach(find);
  };
  find(parseSync(file, source).program);
  return out;
}

export function findTokens(p: ProjectFiles): ProjectToken[] {
  const tokens = p.styles().flatMap((s) => cssVariables(s.css, s.file));
  for (const f of p.matching(/^tailwind\.config\.[cm]?[jt]s$/)) tokens.push(...tailwindConfig(p.read(f), f));
  const lookup = (name: string, scope: string) => tokens.find((t) => t.name === name && t.scope === scope) ?? tokens.find((t) => t.name === name && /^:root|^@theme|^html/.test(t.scope));
  const resolve = (raw: string, scope: string, depth = 0): string | null => {
    if (depth > 10) return null;
    let failed = false;
    const text = raw.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]+))?\)/g, (_, n: string, fallback: string | undefined) => {
      const t = lookup(n, scope);
      const v = t ? resolve(t.raw, scope, depth + 1) ?? (t.raw.includes('var(') ? null : t.raw) : fallback ?? null;
      if (v === null) failed = true;
      return v ?? '';
    });
    if (failed) return null;
    // hsl(var(--x)) where --x was already turned into a hex colour.
    return cssValue(/^(?:hsl|rgb)a?\(\s*(#[0-9A-F]{6})\s*\)$/i.exec(text)?.[1] ?? text);
  };
  for (const t of tokens) t.value = resolve(t.raw, t.scope);
  return tokens;
}
