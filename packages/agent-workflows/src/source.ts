import { posix } from 'node:path';
import { tailwindClass } from '@pixelforge/code-generator';
import { declarationsIn, editRule, rivals, rulesIn, type CssRule } from './css-source.ts';

/** Project files as they would be after the edits made so far. */
export interface SourceSet { files: string[]; read(path: string): string; write(path: string, content: string): void }

export interface Tag { path: string; name: string; start: number; /** Just after the closing `>`. */ end: number }
export interface StyleTarget {
  /** Where the declarations live, for people. */
  where: string;
  current(prop: string): string | undefined;
  /** Whether it already says this. */
  says(prop: string, value: string): boolean;
  set(values: Record<string, string | null>): void;
}

const MARKUP = /\.(tsx|jsx|vue|svelte|astro|html?)$/;
const isClassAt = (sel: string, name: string) => sel.split(',').some((s) => s.trim() === name);

/** End of the opening tag that starts at `start`, minding quotes and `{}` expressions. */
function tagEnd(s: string, start: number): number {
  let depth = 0;
  for (let i = start + 1; i < s.length; i++) {
    const c = s[i]!;
    if (c === '"' || c === "'" || (c === '`' && depth > 0)) { const j = s.indexOf(c, i + 1); if (j < 0) return -1; i = j; } else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return i + 1;
  }
  return -1;
}

/** The element written for a Figma node, found by its `data-pixelforge-node` attribute. */
export function findTag(src: SourceSet, nodeId: string): Tag | null {
  for (const path of src.files) {
    if (!MARKUP.test(path)) continue;
    const s = src.read(path);
    if (!s.includes(nodeId)) continue;
    for (const m of s.matchAll(/data-pixelforge-node=(["'])([^"']*)\1/g)) {
      if (!m[2]!.split(/\s+/).includes(nodeId)) continue;
      for (let at = s.lastIndexOf('<', m.index); at >= 0; at = s.lastIndexOf('<', at - 1)) {
        const name = /^<([A-Za-z][\w.-]*)/.exec(s.slice(at, at + 80))?.[1];
        const end = name ? tagEnd(s, at) : -1;
        if (end > m.index) return { path, name: name!, start: at, end };
        if (m.index - at > 5000) break;
      }
    }
  }
  return null;
}

interface Sheet { path: string; from: number; to: number }
function sheetsFor(src: SourceSet, path: string): Sheet[] {
  const s = src.read(path);
  const out: Sheet[] = [];
  const whole = (p: string) => { if (src.files.includes(p) && !out.some((x) => x.path === p)) out.push({ path: p, from: 0, to: src.read(p).length }); };
  for (const m of s.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) { const from = m.index + m[0].indexOf('>') + 1; out.push({ path, from, to: from + m[1]!.length }); }
  const dir = posix.dirname(path);
  for (const m of s.matchAll(/import\s+["'](\.[^"']+\.(?:css|scss|less))["']|<link\b[^>]*\bhref=["'](?!https?:|\/\/)([^"']+\.css)["']/g)) whole(posix.join(m[2]?.startsWith('/') ? '.' : dir, (m[1] ?? m[2])!));
  for (const f of src.files) if (/\.(css|scss|less)$/.test(f) && !/\.module\./.test(f)) whole(f);
  return out;
}

/** The place in the source that decides how an element looks, or why it could not be found. */
export function findStyles(src: SourceSet, tag: Tag, props: string[]): StyleTarget | { reason: string } {
  const s = src.read(tag.path);
  const open = s.slice(tag.start, tag.end);
  const inline = /\bstyle=(["'])([\s\S]*?)\1/.exec(open);
  if (inline && props.some((p) => new RegExp(`(^|;)\\s*${p}\\s*:`).test(inline[2]!))) return { reason: 'an inline style decides it' };

  const mod = /\bclassName=\{\s*(\w+)(?:\.(\w+)|\[['"]([\w-]+)['"]\])\s*\}/.exec(open);
  if (mod) {
    const file = new RegExp(`import\\s+${mod[1]}\\s+from\\s+["'](\\.[^"']+)["']`).exec(s)?.[1];
    const path = file && posix.join(posix.dirname(tag.path), file);
    if (!path || !src.files.includes(path)) return { reason: `the stylesheet behind ${mod[1]} was not found` };
    const name = `.${mod[2] ?? mod[3]}`;
    return inSheets(src, [{ path, from: 0, to: src.read(path).length }], [name], props) ?? { reason: `${path} has no plain rule for ${name}` };
  }
  const cls = /\bclass(?:Name)?=(["'])([^"']*)\1/.exec(open);
  if (!cls && /\b(class(Name)?=\{|:class=)/.test(open)) return { reason: 'its classes are computed in code' };
  const names = cls?.[2]!.split(/\s+/).filter(Boolean) ?? [];
  const id = /\bid=(["'])([\w-]+)\1/.exec(open)?.[2];
  const found = inSheets(src, sheetsFor(src, tag.path), [/^[a-z]/.test(tag.name) ? tag.name : '', ...names.map((n) => `.${n}`), id ? `#${id}` : ''].filter(Boolean), props);
  if (found) return found;
  if (cls && names.some((n) => setsAny(n, Object.keys(TAILWIND)) || /^(flex|grid|block|absolute|relative|items-|justify-)/.test(n))) return inClasses(src, tag, cls[2]!);
  return { reason: names.length ? `no plain rule for .${names.join(', .')} was found` : 'it has no class of its own' };
}

/** `selectors` go from least to most specific. */
function inSheets(src: SourceSet, sheets: Sheet[], selectors: string[], props: string[]): StyleTarget | null {
  const hits: { sheet: Sheet; index: number; rule: CssRule; selector: string; rank: number; sets: boolean }[] = [];
  for (const sheet of sheets) {
    const css = src.read(sheet.path);
    rulesIn(css, sheet.from, sheet.to).forEach((rule, index) => {
      const rank = rule.nested ? -1 : selectors.findLastIndex((sel) => isClassAt(rule.selector, sel));
      if (rank < 0) return;
      const has = declarationsIn(css, rule).map((d) => d.prop);
      hits.push({ sheet, index, rule, selector: rule.selector, rank, sets: props.some((p) => has.some((h) => rivals(p, h))) });
    });
  }
  const best = hits.filter((h) => h.sets).sort((a, b) => a.rank - b.rank).at(-1) ?? hits.sort((a, b) => a.rank - b.rank).at(-1);
  if (!best) return null;
  // Looked up again each time: earlier edits move everything after them.
  const now = () => {
    const css = src.read(best.sheet.path);
    const to = best.sheet.from === 0 ? css.length : css.indexOf('</style', best.sheet.from);
    return { css, rule: rulesIn(css, best.sheet.from, to)[best.index]! };
  };
  const current = (prop: string) => { const { css, rule } = now(); return declarationsIn(css, rule).filter((d) => rivals(prop, d.prop)).at(-1)?.value; };
  return {
    where: `${best.sheet.path} ${best.selector}`, current,
    says: (prop, value) => tidy(current(prop)) === tidy(value),
    set: (values) => { const { css, rule } = now(); src.write(best.sheet.path, editRule(css, rule, values)); },
  };
}

const tidy = (v: string | undefined) => v?.toLowerCase().replace(/\s+/g, ' ').replace(/\s*,\s*/g, ',').replace(/\b0px\b/g, '0').trim();
const TAILWIND: Record<string, RegExp> = {
  width: /^(w|size)-/, height: /^(h|size)-/, 'min-width': /^min-w-/, 'max-width': /^max-w-/, 'min-height': /^min-h-/, 'max-height': /^max-h-/, left: /^-?(left|inset|inset-x)-/, top: /^-?(top|inset|inset-y)-/,
  right: /^-?right-/, bottom: /^-?bottom-/, gap: /^gap(-[xy])?-/, padding: /^p[xytrbles]?-/, margin: /^-?m[xytrbles]?-/, 'background-color': /^bg-(?!\[url|gradient|linear|radial|cover|contain|center|no-repeat)/,
  color: /^text-(?!(left|right|center|justify|start|end|xs|sm|base|lg|\d*xl)$|\[(length:)?[\d.]|\[length:)/, 'font-size': /^text-(xs$|sm$|base$|lg$|\d*xl$|\[(length:)?[\d.]|\[length:)/, 'font-weight': /^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\d|\[(number:)?\d)/,
  'line-height': /^leading-/, 'letter-spacing': /^tracking-/, 'border-radius': /^rounded/, opacity: /^opacity-/, 'border-width': /^border(-[trblxy])?(-\d+|-\[[\d.])?$/, 'border-color': /^border-(?!([trblxy](-|$)|\d|\[\d|solid|dashed|dotted|none))/,
  'border-style': /^border-(solid|dashed|dotted|none)$/, 'box-shadow': /^shadow/, display: /^(flex|grid|block|inline|inline-block|inline-flex|hidden|contents)$/, position: /^(absolute|relative|fixed|sticky|static)$/,
  'flex-direction': /^flex-(row|col)/, 'flex-wrap': /^flex-(wrap|nowrap)/, 'justify-content': /^justify-(?!items|self)/, 'align-items': /^items-/, 'align-self': /^self-/, 'flex-shrink': /^shrink/, flex: /^flex-(1|auto|none|initial|\[)/,
  'box-sizing': /^box-(border|content)$/, 'white-space': /^whitespace-/, 'text-align': /^text-(left|right|center|justify|start|end)$/, 'font-family': /^font-(sans|serif|mono)$/,
};
const sets = (token: string, prop: string) => token.startsWith(`[${prop}:`) || (TAILWIND[prop]?.test(token) ?? false);
const setsAny = (token: string, props: string[]) => props.some((p) => sets(token, p));

function inClasses(src: SourceSet, tag: Tag, classes: string): StyleTarget {
  let value = classes;
  // Named utilities such as `p-6` cannot be read back as a value without the theme.
  const current = (prop: string) => { const t = value.split(/\s+/).filter((c) => sets(c, prop)); return t.length ? t.join(' ') : undefined; };
  return {
    where: `${tag.path} classes of <${tag.name}>`, current,
    says: (prop, v) => current(prop) === tailwindClass(prop, v),
    set: (values) => {
      let list = value.split(/\s+/).filter(Boolean);
      for (const [prop, v] of Object.entries(values)) {
        const at = list.findIndex((c) => sets(c, prop));
        list = list.filter((c) => !sets(c, prop));
        if (v !== null) list.splice(at < 0 ? list.length : at, 0, tailwindClass(prop, v));
      }
      const s = src.read(tag.path);
      const open = s.slice(tag.start, tag.start + (s.slice(tag.start).indexOf(value) + value.length));
      const next = list.join(' ');
      src.write(tag.path, s.slice(0, tag.start) + open.slice(0, open.length - value.length) + next + s.slice(tag.start + open.length));
      value = next;
    },
  };
}
export const isTailwind = (t: StyleTarget) => t.where.includes(' classes of <');
