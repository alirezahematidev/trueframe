import type { TailwindTheme } from '@pixelforge/project-analyzer';
import type { Css } from './tree.ts';
import { sorted } from './styles.ts';

type Theme = TailwindTheme | null | undefined;

const FIXED: Record<string, string> = {
  'display:flex': 'flex', 'display:block': 'block', 'display:inline': 'inline', 'display:grid': 'grid', 'display:none': 'hidden', 'flex-direction:column': 'flex-col', 'flex-direction:row': 'flex-row', 'flex-wrap:wrap': 'flex-wrap',
  'justify-content:center': 'justify-center', 'justify-content:flex-start': 'justify-start', 'justify-content:flex-end': 'justify-end', 'justify-content:space-between': 'justify-between',
  'align-items:center': 'items-center', 'align-items:flex-start': 'items-start', 'align-items:flex-end': 'items-end', 'align-items:baseline': 'items-baseline', 'align-items:stretch': 'items-stretch',
  'align-self:stretch': 'self-stretch', 'align-self:center': 'self-center', 'align-self:flex-start': 'self-start', 'align-self:flex-end': 'self-end',
  'position:absolute': 'absolute', 'position:relative': 'relative', 'overflow:hidden': 'overflow-hidden', 'flex-shrink:0': 'shrink-0', 'white-space:nowrap': 'whitespace-nowrap', 'white-space:pre-line': 'whitespace-pre-line', 'white-space:pre': 'whitespace-pre',
  'object-fit:cover': 'object-cover', 'object-fit:contain': 'object-contain', 'text-align:center': 'text-center', 'text-align:left': 'text-left', 'text-align:right': 'text-right', 'text-align:justify': 'text-justify',
  'box-sizing:border-box': 'box-border', 'cursor:pointer': 'cursor-pointer', 'inset:0': 'inset-0',
};
/** Only where the project has a theme to read, since older code is recognised by the exact forms above. */
const NAMED: Record<string, string> = {
  'flex:1 1 0': 'flex-1', 'width:100%': 'w-full', 'height:100%': 'h-full', 'min-height:100dvh': 'min-h-dvh', 'width:auto': 'w-auto', 'height:auto': 'h-auto',
  'text-overflow:ellipsis': 'text-ellipsis', 'text-decoration-line:underline': 'underline', 'text-decoration-line:none': 'no-underline', 'text-decoration-line:line-through': 'line-through',
  'text-transform:uppercase': 'uppercase', 'text-transform:lowercase': 'lowercase', 'text-transform:capitalize': 'capitalize', 'font-style:italic': 'italic', 'background-color:transparent': 'bg-transparent', 'isolation:isolate': 'isolate',
};
const PREFIX: Record<string, string> = {
  width: 'w', height: 'h', 'min-width': 'min-w', 'min-height': 'min-h', 'max-width': 'max-w', 'max-height': 'max-h', left: 'left', top: 'top', right: 'right', bottom: 'bottom', gap: 'gap', padding: 'p', margin: 'm',
  'background-color': 'bg', color: 'text', 'font-size': 'text', 'font-weight': 'font', 'line-height': 'leading', 'letter-spacing': 'tracking', 'border-radius': 'rounded', opacity: 'opacity',
};
const HINT: Record<string, string> = { 'background-color': 'color:', color: 'color:', 'font-size': 'length:', 'font-weight': 'number:' };
const ON_SCALE = new Set(['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'left', 'top', 'right', 'bottom', 'gap']);
/** What the reset that Tailwind loads already says, so that nobody writes it. */
const RESET = new Set(['box-sizing:border-box', 'border-style:solid', 'border:0', 'border-width:0', 'margin:0', 'padding:0', 'font:inherit', 'color:inherit', 'text-align:inherit', 'letter-spacing:0']);

const pixels = (v: string): number | null => (v === '0' ? 0 : /^-?[\d.]+px$/.test(v) ? parseFloat(v) : null);
const escape = (v: string) => v.replaceAll('_', '\\_').replace(/\s+/g, '_').replaceAll('"', "'");
const tight = (v: string) => escape(v.replace(/,\s+/g, ','));
const round = (v: number) => Math.round(v * 1000) / 1000;

/** A length as it is written after a dash: `4`, `4.5`, `px` or `[343px]`. */
function step(value: string, theme: TailwindTheme): string {
  const px = pixels(value);
  if (px === null) return `[${escape(value)}]`;
  const size = Math.abs(px);
  if (size === 0) return '0';
  const n = theme.step ? round(size / theme.step) : null;
  if (n !== null && (theme.steps ? theme.steps.has(n) : Number.isInteger(n * 2))) return String(n);
  return size === 1 ? 'px' : `[${round(size)}px]`;
}
const signed = (prefix: string, value: string, theme: TailwindTheme) => `${(pixels(value) ?? 0) < 0 ? '-' : ''}${prefix}-${step(value, theme)}`;

/** Names of the theme that stand for exactly this colour, the one the project uses most for such a thing first. */
export function colorNames(theme: TailwindTheme, prefix: string, hex: string): string[] {
  const same = [...theme.colors].filter(([, v]) => v === hex.toUpperCase()).map(([k]) => k);
  return same.sort((a, b) => (theme.uses.get(`${prefix}-${b}`) ?? 0) - (theme.uses.get(`${prefix}-${a}`) ?? 0) || a.length - b.length || a.localeCompare(b));
}
function color(prefix: string, value: string, theme: TailwindTheme): string | null {
  const own = /^var\(--color-([\w-]+)\)$/.exec(value)?.[1];
  if (own && theme.colors.has(own)) return `${prefix}-${own}`;
  if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) return null;
  const whole = colorNames(theme, prefix, value)[0];
  if (whole) return `${prefix}-${whole}`;
  const alpha = value.length === 9 ? parseInt(value.slice(7), 16) / 255 : 1;
  const base = alpha < 1 ? colorNames(theme, prefix, value.slice(0, 7))[0] : undefined;
  const percent = Math.round(alpha * 100);
  // Black at 30% is #0000004D; what a percentage cannot say exactly keeps its own value.
  return base && Math.round((percent / 100) * 255) === Math.round(alpha * 255) && (theme.version === 4 || percent % 5 === 0) ? `${prefix}-${base}/${percent}` : `${prefix}-[${value}]`;
}
/** Four sides as few classes as they need. Zeros say nothing where the reset has cleared them. */
function box(prefix: 'p' | 'm', value: string, theme: TailwindTheme): string {
  const v = value.split(/\s+/);
  if (v.length > 4 || v.some((x) => pixels(x) === null)) return `${prefix}-[${escape(value)}]`;
  const [t, r = t!, b = t!, l = r] = v as [string, string?, string?, string?];
  if (t === r && r === b && b === l) return signed(prefix, t, theme);
  const out: string[] = [];
  const put = (side: string, x: string) => { if (pixels(x) !== 0 || !theme.preflight) out.push(signed(prefix + side, x, theme)); };
  if (l === r) put('x', l!); else { put('l', l!); put('r', r!); }
  if (t === b) put('y', t!); else { put('t', t!); put('b', b!); }
  return out.join(' ');
}
function radius(value: string, theme: TailwindTheme): string {
  const v = value.split(/\s+/);
  const name = (x: string): string | null => {
    const px = pixels(x);
    if (px === null) return null;
    const known = [...theme.radii].filter(([, r]) => r === px).map(([k]) => k).sort((a, b) => a.length - b.length)[0];
    return px >= 500 ? 'full' : px === 0 && !theme.radii.has('none') ? 'none' : known ?? `[${round(px)}px]`;
  };
  const cls = (side: string, n: string) => `rounded${side}${n ? `-${n}` : ''}`;
  const [tl, tr = tl, br = tl, bl = tr] = v.map(name);
  if (v.length > 4 || [tl, tr, br, bl].some((x) => x == null)) return `rounded-[${escape(value)}]`;
  if (tl === tr && tr === br && br === bl) return cls('', tl!);
  if (tl === tr && br === bl) return [tl !== 'none' ? cls('-t', tl!) : '', br !== 'none' ? cls('-b', br!) : ''].filter(Boolean).join(' ');
  if (tl === bl && tr === br) return [tl !== 'none' ? cls('-l', tl!) : '', tr !== 'none' ? cls('-r', tr!) : ''].filter(Boolean).join(' ');
  return ([['-tl', tl], ['-tr', tr], ['-br', br], ['-bl', bl]] as const).filter(([, x]) => x !== 'none').map(([s, x]) => cls(s, x!)).join(' ');
}
function borderWidth(value: string): string {
  const v = value.split(/\s+/);
  if (v.length > 4 || v.some((x) => pixels(x) === null)) return `border-[length:${escape(value)}]`;
  const [t, r = t!, b = t!, l = r] = v as [string, string?, string?, string?];
  const cls = (side: string, x: string) => { const n = pixels(x)!; return n === 1 ? `border${side}` : `border${side}-${Number.isInteger(n) ? n : `[${n}px]`}`; };
  if (t === r && r === b && b === l) return cls('', t);
  return ([['-t', t], ['-r', r], ['-b', b], ['-l', l]] as const).filter(([, x]) => pixels(x!) !== 0).map(([s, x]) => cls(s, x!)).join(' ');
}

/**
 * One declaration as Tailwind writes it: with the project's names where they mean exactly this value, and the
 * value itself where they do not. Empty for what is so anyway.
 */
export function tailwindClass(prop: string, value: string, theme?: Theme): string {
  if (theme) {
    if (theme.preflight && RESET.has(`${prop}:${value}`)) return '';
    const named = NAMED[`${prop}:${value}`];
    if (named) return named;
    if (prop === 'padding' || prop === 'margin') return box(prop === 'padding' ? 'p' : 'm', value, theme);
    if (prop === 'border-radius') return radius(value, theme);
    if (prop === 'border-width') return borderWidth(value);
    if (prop === 'background-color' || prop === 'color' || prop === 'border-color') { const c = color({ 'background-color': 'bg', color: 'text', 'border-color': 'border' }[prop], value, theme); if (c) return c; }
    if (ON_SCALE.has(prop) && !/\s/.test(value) && pixels(value) !== null) return signed(PREFIX[prop]!, value, theme);
    if (prop === 'font-weight') { const n = [...theme.weights].find(([, v]) => v === value)?.[0]; if (n) return `font-${n}`; }
    if (prop === 'line-height' && theme.version === 4 && pixels(value) !== null) return `leading-${step(value, theme)}`;
    if (prop === 'font-size') { const n = [...theme.text].find(([, t]) => t.size === pixels(value) && t.lineHeight === null)?.[0]; if (n) return `text-${n}`; }
    if (prop === 'opacity' && /^0?\.\d+$/.test(value)) { const n = round(parseFloat(value) * 100); if (theme.version === 4 ? Number.isInteger(n) : n % 5 === 0) return `opacity-${n}`; }
    if (prop === 'z-index' && /^-?\d+$/.test(value) && (theme.version === 4 || Number(value) % 10 === 0)) return value.startsWith('-') ? `-z-${value.slice(1)}` : `z-${value}`;
    if (prop === 'flex') return `flex-[${escape(value)}]`;
    if (prop === 'box-shadow') return `shadow-[${tight(value)}]`;
    if (prop === 'background-image' && /^(linear|radial|conic)-gradient\(.*\)$/.test(value)) return `bg-[${tight(value)}]`;
    if (prop === 'backdrop-filter' || prop === 'filter') { const blur = /^blur\(([\d.]+px)\)$/.exec(value)?.[1]; if (blur) return `${prop === 'filter' ? '' : 'backdrop-'}blur-[${blur}]`; }
    // Names of plain words need no quotes, which would only be in the way inside a class.
    if (prop === 'font-family') return `[font-family:${tight(value.replace(/(["'])([a-z][\w-]*(?: [a-z][\w-]*)*)\1/gi, '$2'))}]`;
    if (prop === 'aspect-ratio') return `aspect-[${escape(value)}]`;
  }
  const fixed = FIXED[`${prop}:${value}`];
  if (fixed) return fixed;
  const v = escape(value);
  const p = PREFIX[prop];
  if (p && (value === '0' || value === 'inherit')) return `${p}-${value}`;
  if (!p || /\s/.test(value)) return `[${prop}:${v}]`;
  return `${p}-[${value.startsWith('var(') || prop === 'font-weight' ? HINT[prop] ?? '' : ''}${v}]`;
}

/** All of an element's declarations. Some say together what has a name of its own. */
export function tailwindClasses(css: Css, theme: Theme, tag = ''): string[] {
  const left: Css = { ...css };
  const out = new Map<string, string>();
  const take = (at: string, cls: string, ...props: string[]) => { for (const p of props) delete left[p]; out.set(at, cls); };
  if (theme) {
    if (left['display'] === 'block' && tag === 'img' && theme.preflight) delete left['display'];
    // Version 4 leaves buttons without a hand; the rest of what a button needs is reset.
    if (tag === 'button' && theme.preflight && left['background-color'] === 'transparent') delete left['background-color'];
    if (tag === 'a' && theme.preflight && left['text-decoration-line'] === 'none') delete left['text-decoration-line'];
    if (left['overflow'] === 'hidden' && left['text-overflow'] === 'ellipsis' && left['white-space'] === 'nowrap') take('overflow', 'truncate', 'overflow', 'text-overflow', 'white-space');
    if (left['display'] === '-webkit-box' && /^\d+$/.test(left['-webkit-line-clamp'] ?? '')) take('overflow', `line-clamp-${left['-webkit-line-clamp']}`, 'display', '-webkit-box-orient', '-webkit-line-clamp', 'overflow', 'text-overflow');
    const [size, lh, weight] = [pixels(left['font-size'] ?? ''), pixels(left['line-height'] ?? ''), left['font-weight'] ?? null];
    const style = size === null ? undefined : [...theme.text].filter(([, t]) => t.size === size && t.lineHeight !== null && lh !== null && Math.abs(t.lineHeight - lh) < 0.05 && (t.weight === null || t.weight === weight))
      .sort((a, b) => Number(b[1].weight !== null) - Number(a[1].weight !== null) || (theme.uses.get(`text-${b[0]}`) ?? 0) - (theme.uses.get(`text-${a[0]}`) ?? 0))[0];
    if (style) take('font-size', `text-${style[0]}`, 'font-size', 'line-height', ...(style[1].weight !== null ? ['font-weight'] : []));
    if (left['left'] === '0' && left['right'] === '0') take('left', 'inset-x-0', 'left', 'right');
    if (left['width'] && left['width'] === left['height'] && pixels(left['width']) !== null) take('width', `size-${step(left['width'], theme)}`, 'width', 'height');
  }
  for (const [k, v] of Object.entries(left)) out.set(k, tailwindClass(k, v, theme));
  return [...new Set(sorted(Object.fromEntries(out)).flatMap(([, c]) => c.split(' ')).filter(Boolean))];
}

/** The same for a state. Nothing is so anyway there: what it says is what changes. */
export const stateClasses = (css: Css, theme: Theme, prefix: string): string[] =>
  sorted(css).flatMap(([k, v]) => tailwindClass(k, v, theme ? { ...theme, preflight: false } : theme).split(' ')).filter(Boolean).map((c) => `${prefix}:${c}`);

const SETS: Record<string, RegExp> = {
  'background-image': /^bg-(\[(url|linear|radial|conic)|gradient|linear|radial)/, 'backdrop-filter': /^backdrop-/, filter: /^blur-/, isolation: /^isolat/,
  width: /^(w|size)-/, height: /^(h|size)-/, 'min-width': /^min-w-/, 'max-width': /^max-w-/, 'min-height': /^min-h-/, 'max-height': /^max-h-/, left: /^-?(left|inset|inset-x)-/, top: /^-?(top|inset|inset-y)-/,
  right: /^-?(right|inset|inset-x)-/, bottom: /^-?(bottom|inset|inset-y)-/, inset: /^-?inset-(?![xy]-)/, gap: /^gap(-[xy])?-/, padding: /^p[xytrbles]?-/, margin: /^-?m[xytrbles]?-/, 'background-color': /^bg-(?!\[url|\[linear|\[radial|\[conic|gradient|linear|radial|cover|contain|center|no-repeat)/,
  color: /^text-(?!(left|right|center|justify|start|end|ellipsis|clip|xs|sm|base|lg|\d*xl)$|\[(length:)?[\d.]|\[length:)/, 'font-size': /^text-(xs$|sm$|base$|lg$|\d*xl$|\[(length:)?[\d.]|\[length:)/, 'font-weight': /^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\d|\[(number:)?\d)/,
  'line-height': /^leading-/, 'letter-spacing': /^tracking-/, 'border-radius': /^rounded/, opacity: /^opacity-/, 'border-width': /^border(-[trblxy])?(-\d+|-\[[\d.].*|-\[length:.*)?$/, 'border-color': /^border-(?!([trblxy](-|$)|\d|\[\d|\[length|solid|dashed|dotted|none))/,
  'border-style': /^border-(solid|dashed|dotted|none)$/, 'box-shadow': /^shadow/, display: /^(flex|grid|block|inline|inline-block|inline-flex|hidden|contents|line-clamp-\d+)$/, position: /^(absolute|relative|fixed|sticky|static)$/,
  'flex-direction': /^flex-(row|col)/, 'flex-wrap': /^flex-(wrap|nowrap)/, 'justify-content': /^justify-(?!items|self)/, 'align-items': /^items-/, 'align-self': /^self-/, 'flex-shrink': /^shrink/, flex: /^flex-(1|auto|none|initial|\[)/,
  'box-sizing': /^box-(border|content)$/, 'white-space': /^(whitespace-|truncate$)/, 'text-align': /^text-(left|right|center|justify|start|end)$/, 'font-family': /^font-(sans|serif|mono)$/, 'z-index': /^-?z-/, 'aspect-ratio': /^aspect-/,
  overflow: /^(overflow-|truncate$|line-clamp-\d)/, 'text-overflow': /^(text-ellipsis|text-clip|truncate)$/, 'object-fit': /^object-(cover|contain|fill|none|scale-down)$/,
};
/** Whether a class decides a property. A size of the project, such as `text-body`, looks like a colour without its theme. */
export function classSets(token: string, prop: string, theme?: Theme): boolean {
  if (token.startsWith(`[${prop}:`)) return true;
  const style = theme?.text.get(token.replace(/^text-/, ''));
  if (token.startsWith('text-') && style) return prop === 'font-size' || (prop === 'line-height' && style.lineHeight !== null) || (prop === 'font-weight' && style.weight !== null);
  return SETS[prop]?.test(token) ?? false;
}
export const classesSetAny = (token: string, theme?: Theme): boolean => Object.keys(SETS).some((p) => classSets(token, p, theme));
/** Says in more than one class what one said together, so that a part of it can be changed. */
export function splitClass(token: string): string[] {
  if (token.startsWith('size-')) return [`w-${token.slice(5)}`, `h-${token.slice(5)}`];
  if (/^-?inset-x-/.test(token)) return [token.replace('inset-x', 'left'), token.replace('inset-x', 'right')];
  if (/^-?inset-(?!y-)/.test(token)) return ['left', 'top', 'right', 'bottom'].map((s) => token.replace('inset', s));
  if (token === 'truncate') return ['overflow-hidden', 'text-ellipsis', 'whitespace-nowrap'];
  return [token];
}
