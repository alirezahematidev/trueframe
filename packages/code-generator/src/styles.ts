import type { Css, ElementNode } from './tree.ts';
import { camel, kebab } from './names.ts';

const ORDER = ['box-sizing', 'position', 'left', 'top', 'display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap', 'flex', 'flex-shrink', 'align-self',
  'width', 'min-width', 'max-width', 'height', 'min-height', 'max-height', 'margin', 'padding', 'border', 'border-width', 'border-style', 'border-color', 'border-radius', 'overflow',
  'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'font', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color', 'text-align'];
const rank = (k: string) => { const i = ORDER.indexOf(k); return i < 0 ? ORDER.length : i; };
export const sorted = (css: Css): [string, string][] => Object.entries(css).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));

export interface Rule { name: string; css: Css }

/** Gives every styled element a class. Elements with the same declarations share one. */
export function assignClasses(root: ElementNode): { classOf: Map<ElementNode, string>; rules: Rule[] } {
  const classOf = new Map<ElementNode, string>();
  const byCss = new Map<string, string>();
  const taken = new Set<string>();
  const rules: Rule[] = [];
  const visit = (e: ElementNode, isRoot: boolean) => {
    if (Object.keys(e.css).length) {
      const key = JSON.stringify(sorted(e.css));
      let name = byCss.get(key);
      if (!name) {
        const base = isRoot ? 'root' : kebab(e.name, { img: 'image', p: 'text', span: 'text', button: 'button' }[e.tag] ?? 'box');
        name = base;
        for (let i = 2; taken.has(name) || (name === 'root' && !isRoot); i++) name = `${base}-${i}`;
        taken.add(name);
        byCss.set(key, name);
        rules.push({ name, css: e.css });
      }
      classOf.set(e, name);
    }
    for (const c of e.children) if (typeof c === 'object') visit(c, false);
  };
  visit(root, true);
  return { classOf, rules };
}
export const stylesheet = (rules: Rule[], className: (name: string) => string) =>
  `${rules.map((r) => `.${className(r.name)} {\n${sorted(r.css).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`).join('\n\n')}\n`;
export const moduleName = camel;

const FIXED: Record<string, string> = {
  'display:flex': 'flex', 'display:block': 'block', 'display:grid': 'grid', 'flex-direction:column': 'flex-col', 'flex-direction:row': 'flex-row', 'flex-wrap:wrap': 'flex-wrap',
  'justify-content:center': 'justify-center', 'justify-content:flex-start': 'justify-start', 'justify-content:flex-end': 'justify-end', 'justify-content:space-between': 'justify-between',
  'align-items:center': 'items-center', 'align-items:flex-start': 'items-start', 'align-items:flex-end': 'items-end', 'align-items:baseline': 'items-baseline', 'align-self:stretch': 'self-stretch',
  'position:absolute': 'absolute', 'position:relative': 'relative', 'overflow:hidden': 'overflow-hidden', 'flex-shrink:0': 'shrink-0', 'white-space:nowrap': 'whitespace-nowrap', 'object-fit:cover': 'object-cover',
  'object-fit:contain': 'object-contain', 'text-align:center': 'text-center', 'text-align:left': 'text-left', 'text-align:right': 'text-right', 'box-sizing:border-box': 'box-border', 'cursor:pointer': 'cursor-pointer',
};
const PREFIX: Record<string, string> = {
  width: 'w', height: 'h', 'min-width': 'min-w', 'min-height': 'min-h', 'max-width': 'max-w', 'max-height': 'max-h', left: 'left', top: 'top', gap: 'gap', padding: 'p', margin: 'm',
  'background-color': 'bg', color: 'text', 'font-size': 'text', 'font-weight': 'font', 'line-height': 'leading', 'letter-spacing': 'tracking', 'border-radius': 'rounded', opacity: 'opacity',
};
const HINT: Record<string, string> = { 'background-color': 'color:', color: 'color:', 'font-size': 'length:', 'font-weight': 'number:' };

/** One Tailwind class per declaration, with exact arbitrary values where the scale has none. */
export function tailwindClass(prop: string, value: string): string {
  const fixed = FIXED[`${prop}:${value}`];
  if (fixed) return fixed;
  const v = value.replaceAll('_', '\\_').replace(/\s+/g, '_').replaceAll('"', "'");
  const p = PREFIX[prop];
  if (p && (value === '0' || value === 'inherit')) return `${p}-${value}`;
  if (!p || /\s/.test(value)) return `[${prop}:${v}]`;
  return `${p}-[${value.startsWith('var(') || prop === 'font-weight' ? HINT[prop] ?? '' : ''}${v}]`;
}
