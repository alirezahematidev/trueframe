import type { Css, ElementNode, Keyframes, State } from './tree.ts';
import { camel, kebab } from './names.ts';

const ORDER = ['box-sizing', 'position', 'inset', 'left', 'top', 'right', 'bottom', 'display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap', 'flex', 'flex-shrink', 'align-self',
  'width', 'min-width', 'max-width', 'height', 'min-height', 'max-height', 'margin', 'padding', 'border', 'border-width', 'border-style', 'border-color', 'border-radius', 'overflow',
  'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'font', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color', 'text-align'];
const rank = (k: string) => { const i = ORDER.indexOf(k); return i < 0 ? ORDER.length : i; };
export const sorted = (css: Css): [string, string][] => Object.entries(css).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));

export interface Rule { name: string; css: Css; keyframes?: Keyframes[] }
/** How elements of one class look while an element of another, or they themselves, are in a state. */
export interface StateRule { when: State['when']; of: string; name: string; css: Css }
const WHEN: State['when'][] = ['hover', 'on', 'active'];

/** Gives every styled element a class. Elements with the same declarations share one, if they also react alike. */
export function assignClasses(root: ElementNode): { classOf: Map<ElementNode, string>; rules: Rule[]; states: StateRule[] } {
  const anchors = new Set<ElementNode>();
  const stateful: ElementNode[] = [];
  const look = (e: ElementNode) => { if (e.states) { stateful.push(e); for (const s of e.states) if (s.of) anchors.add(s.of); } for (const c of e.children) if (typeof c === 'object') look(c); };
  look(root);
  const classOf = new Map<ElementNode, string>();
  const byCss = new Map<string, string>();
  const taken = new Set<string>();
  const rules: Rule[] = [];
  const visit = (e: ElementNode, isRoot: boolean) => {
    if (Object.keys(e.css).length || e.states || e.keyframes || anchors.has(e)) {
      const key = JSON.stringify([sorted(e.css), ...(e.states?.map((s) => [s.when, !s.of, sorted(s.css)]) ?? []), ...(e.keyframes?.map((k) => k.name) ?? [])]);
      let name = byCss.get(key);
      if (!name) {
        const base = isRoot ? 'root' : kebab(e.name, { img: 'image', p: 'text', span: 'text', button: 'button' }[e.tag] ?? 'box');
        name = base;
        for (let i = 2; taken.has(name) || (name === 'root' && !isRoot); i++) name = `${base}-${i}`;
        taken.add(name);
        byCss.set(key, name);
        rules.push({ name, css: e.css, ...(e.keyframes ? { keyframes: e.keyframes } : {}) });
      }
      classOf.set(e, name);
    }
    for (const c of e.children) if (typeof c === 'object') visit(c, false);
  };
  visit(root, true);
  const states = new Map<string, StateRule>();
  for (const e of stateful) for (const s of e.states!) { const r = { when: s.when, of: classOf.get(s.of ?? e)!, name: classOf.get(e)!, css: s.css }; states.set(JSON.stringify([r.when, r.of, r.name, sorted(r.css)]), r); }
  return { classOf, rules, states: [...states.values()].sort((a, b) => WHEN.indexOf(a.when) - WHEN.indexOf(b.when)) };
}
const block = (selector: string, css: Css, indent = '') => `${indent}${selector} {\n${sorted(css).map(([k, v]) => `${indent}  ${k}: ${v};`).join('\n')}\n${indent}}`;
const LOOPS: Record<Keyframes['loop'], string> = { once: 'both', loop: 'infinite', boomerang: 'infinite alternate' };
/** The `animation` of an element with these keyframes. */
export const animationOf = (all: Keyframes[], name: (n: string) => string) => all.map((k) => `${name(k.name)} ${Math.round(k.durationMs)}ms ${LOOPS[k.loop]}`).join(', ');

/** Rules for the elements, then for their states, then what moves by itself. */
export function stylesheet(rules: Rule[], className: (name: string) => string, states: StateRule[] = []): string {
  const out = rules.map((r) => ({ ...r, css: r.keyframes ? { ...r.css, animation: animationOf(r.keyframes, className) } : r.css })).filter((r) => Object.keys(r.css).length).map((r) => block(`.${className(r.name)}`, r.css));
  const selector = (s: StateRule) => { const on = `.${className(s.of)}${{ hover: ':hover', active: ':active', on: "[data-on='true']" }[s.when]}`; return s.of === s.name ? on : `${on} .${className(s.name)}`; };
  const hover = states.filter((s) => s.when === 'hover');
  // A finger does not hover, and would leave what it touched last in that state.
  if (hover.length) out.push(`@media (hover: hover) {\n${hover.map((s) => block(selector(s), s.css, '  ')).join('\n\n')}\n}`);
  for (const s of states) if (s.when !== 'hover') out.push(block(selector(s), s.css));
  const moving = rules.filter((r) => r.keyframes);
  for (const k of moving.flatMap((r) => r.keyframes!)) out.push(`@keyframes ${className(k.name)} {\n${k.steps.map((s) => block(`${s.percent}%`, { ...s.css, 'animation-timing-function': s.easing }, '  ')).join('\n\n')}\n}`);
  if (moving.length) out.push(`@media (prefers-reduced-motion: reduce) {\n${moving.map((r) => block(`.${className(r.name)}`, { animation: 'none' }, '  ')).join('\n\n')}\n}`);
  return `${out.join('\n\n')}\n`;
}
export const moduleName = camel;
