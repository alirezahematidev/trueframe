import type { TokensReport } from '@pixelforge/core-client';
import type { ComponentInfo, Prop } from './components.ts';
import type { ProjectToken } from './tokens.ts';

const SYNONYMS: Record<string, string> = {
  xs: 'xsmall', sm: 'small', s: 'small', md: 'medium', m: 'medium', default: 'medium', lg: 'large', l: 'large', xl: 'xlarge', btn: 'button', bg: 'background', fg: 'foreground',
  danger: 'destructive', error: 'destructive', type: 'variant', kind: 'variant', style: 'variant', isdisabled: 'disabled',
};
export const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => SYNONYMS[w] ?? w);
const norm = (s: string) => { const k = s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); return SYNONYMS[k] ?? k; };
function similarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const shared = new Set(a.filter((w) => b.includes(w))).size;
  return shared / new Set([...a, ...b]).size;
}

/** What is known of one Figma instance. A property of kind `layer` is a text inside it that no component property stands for. */
export interface FigmaInstance {
  name: string;
  component?: { componentName: string | null; componentSetName: string | null; properties: { name: string; kind: string; value: unknown }[] } | undefined;
  /** Every visible text inside. Left out when it was not looked up. */
  texts?: string[];
  /** Whether it comes from a published library, and not from the design file itself. */
  library?: boolean;
}
/** How a property is named in a link. */
export const propKey = (p: { name: string; kind: string }) => (p.kind === 'layer' ? `layer:${p.name}` : p.name);
/**
 * The same component has the same key in every Figma file. Node IDs do not: 1:2 is something else in each,
 * so where Figma gave no key, the file is part of it.
 */
export function figmaKey(n: { id: string; component?: { componentId: string | null; componentKey: string | null; componentSetId: string | null; componentSetKey: string | null } | undefined }, fileKey: string): string {
  const c = n.component;
  return c?.componentSetKey || (c?.componentSetId ? undefined : c?.componentKey) || `${fileKey}/${c?.componentSetId ?? c?.componentId ?? n.id}`;
}

/** What a person decided about a Figma component in a project. */
export interface ComponentLink {
  /** `null`: never use a component for it. */
  component: string | null;
  file: string | null;
  figmaName: string | null;
  /** Where the names differ. `prop: null` leaves the property out on purpose; `children` is what goes between the tags. */
  props: { figma: string; prop: string | null; /** Figma's value to the project's. */ values: Record<string, string> }[];
  /** For props the design says nothing about. */
  defaults: Record<string, string>;
}
const record = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(typeof v === 'object' && v !== null ? v : {}).map(([k, x]) => [k, String(x)]));
export const asLinks = (saved: Map<string, Record<string, unknown>>): Map<string, ComponentLink> => new Map([...saved].map(([key, v]) => [key, {
  component: typeof v['component'] === 'string' ? v['component'] : null, file: typeof v['file'] === 'string' ? v['file'] : null, figmaName: typeof v['figmaName'] === 'string' ? v['figmaName'] : null,
  props: (Array.isArray(v['props']) ? v['props'] as Record<string, unknown>[] : []).map((p) => ({ figma: String(p['figma']), prop: typeof p['prop'] === 'string' ? p['prop'] : null, values: record(p['values']) })),
  defaults: record(v['defaults']),
}]));

export interface ComponentCandidate {
  component: string;
  file: string;
  score: number;
  /** `manual` links were made by a person and always come first. */
  source: 'manual' | 'inferred';
  usage: string;
  mappedProps: Record<string, string>;
  /** Figma properties with no counterpart in the component. */
  unmappedProps: string[];
  /** What goes between the tags. */
  content: string | null;
  /** Why the component cannot stand in for this instance without losing something. */
  problem: string | null;
  reasons: string[];
  /** The package it comes from, where it is a custom element. */
  element?: string;
  /** CSS variables that a custom element is to be given. */
  styles?: Record<string, string>;
}

const isNumber = (k: ComponentInfo, prop: string, v: string) => {
  const type = /^-?\d+(\.\d+)?$/.test(v) ? k.props.find((p) => p.name === prop)?.type : null;
  // `number`, or one of the numbers in `1 | 2 | 3`
  return !!type && type.split('|').some((t) => t.trim() === 'number' || t.trim() === v);
};
/** Props that must be written as numbers, not as text. */
export const numericProps = (k: ComponentInfo, props: Record<string, string>): string[] => Object.entries(props).filter(([n, v]) => isNumber(k, n, v)).map(([n]) => n);

/** Where one Figma property goes. */
export interface Placed {
  /** As in a link, see {@link propKey}. */
  figma: string;
  raw: string;
  /** A prop, `children`, or nothing. */
  prop: string | null;
  value: string | null;
  /** `left-out`: a person said it is not needed. `nothing`: no place was found for it. */
  by: 'link' | 'name' | 'left-out' | 'nothing';
}
/** Figma writes values its own way: `{content-1}` for a variable, `xl (48)` with its size, `Label 2` with a space. */
const readings = (raw: string): string[] => {
  const bare = raw.replace(/^\{(.*)\}$/, '$1').trim();
  const [, head, note] = /^(.*?)\s*\(([^()]*)\)$/.exec(bare) ?? [];
  return [...new Set([raw, bare, head, note].filter((x): x is string => !!x))];
};
/** What all of these begin with, up to a separator: `space-` of `space-0`, `space-1`. */
function commonStart(values: string[]): string {
  if (values.length < 3) return '';
  let start = values[0]!;
  for (const v of values) while (!v.startsWith(start)) start = start.slice(0, -1);
  return /^.*[-/_.:]/.exec(start)?.[0] ?? '';
}
/** Which value of a prop a Figma value means. `undefined` if it cannot take it: text for a prop that wants an object would not compile. */
export function fitValue(prop: Pick<Prop, 'values' | 'takes'>, raw: string): string | undefined {
  if (prop.values.length) {
    const start = commonStart(prop.values);
    for (const r of readings(raw)) {
      const hit = prop.values.find((v) => norm(v) === norm(r)) ?? (start ? prop.values.find((v) => norm(v.slice(start.length)) === norm(r)) : undefined);
      if (hit !== undefined) return hit;
    }
  }
  if (!prop.takes) return prop.values.length ? undefined : raw;
  const yesNo = raw === 'true' || raw === 'false';
  if (yesNo) return prop.takes.includes('boolean') ? raw : undefined;
  if (prop.takes.includes('string') || prop.takes.includes('node')) return raw;
  return prop.takes.includes('number') && /^-?\d+(\.\d+)?$/.test(raw) ? raw : undefined;
}

/** Where each property of an instance goes in a component: as linked, and by name for the rest. */
export function placeProps(node: FigmaInstance, k: ComponentInfo, link?: ComponentLink): Placed[] {
  const taken = new Set(link?.props.map((p) => p.prop));
  let children = taken.has('children');
  return (node.component?.properties ?? []).map((p): Placed => {
    const raw = String(p.value);
    const to = (by: Placed['by'], prop: string | null = null, value: string | null = null): Placed => ({ figma: propKey(p), raw, prop, value, by });
    const said = link?.props.find((x) => x.figma === propKey(p));
    if (said) {
      if (said.prop === null) return to('left-out');
      const own = Object.hasOwn(said.values, raw) ? said.values[raw] : undefined;
      if (said.prop === 'children') return to('link', 'children', own ?? raw);
      const prop = k.props.find((x) => x.name === said.prop) ?? (k.openProps ? { name: said.prop, values: [] } : undefined);
      // Of a type that could not be read, a person knows more than the code does.
      const value = prop && (own ?? fitValue('takes' in prop && !prop.takes?.includes('unknown') ? prop : { values: prop.values }, raw));
      return value === undefined ? to('nothing') : to('link', prop!.name, value);
    }
    // Only a person can say which prop a loose text belongs to.
    if (p.kind === 'layer') return to('nothing');
    const prop = k.props.find((x) => norm(x.name) === norm(p.name) && !taken.has(x.name));
    const value = prop && fitValue(prop, raw);
    if (prop && value !== undefined) return to('name', prop.name, value);
    // A variant can also be a flag of its own: State=Disabled is `disabled`. Only a yes-or-no prop is one.
    const isFlag = (x: Prop) => (x.values.length ? x.values.includes('true') : x.type === null);
    const flag = p.kind === 'variant' ? k.props.find((x) => norm(x.name) === norm(raw) && isFlag(x) && !taken.has(x.name)) : undefined;
    if (flag) return to('name', flag.name, 'true');
    if (p.kind === 'text' && k.acceptsChildren !== false && !children) {
      children = true;
      return to('name', 'children', raw);
    }
    return to('nothing');
  });
}

/** Below what {@link chosen} takes without asking. */
const UNSURE = 0.55;

/** Says that nothing special is set, or what a browser finds out by itself. */
const NEUTRAL_VALUE = new Set(['default', 'none', 'false', 'off', 'normal', 'rest', 'resting', 'enabled', 'idle', 'hover', 'hovered', 'pressed', 'focus', 'focused', '']);
const NEUTRAL_AXIS = new Set(['device', 'platform', 'breakpoint', 'viewport', 'theme', 'mode', 'colormode', 'colorscheme']);
/** Which parts are filled is seen from what is in them. */
const STRUCTURE = /\bslot\b|\binstance\b|\bicon\b|\bdeprecated\b/i;
const plainName = (s: string) => s.replace(/^(?:is|has|show|with)(?=[A-Z _-])/i, '').replace(/^[_\s-]+/, '');

/** Where the properties of an instance go in a custom element. What it cannot say about how it looks is `lost`. */
export function placeAttributes(properties: { name: string; kind: string; value: unknown }[], k: ComponentInfo, link?: ComponentLink): { props: Record<string, string>; styles: Record<string, string>; lost: string[] } {
  const props: Record<string, string> = {};
  const styles: Record<string, string> = {};
  const lost: string[] = [];
  const isFlag = (p: Prop) => p.values.includes('true');
  for (const p of properties) {
    if (p.kind !== 'variant' && p.kind !== 'boolean') continue;
    const raw = String(p.value);
    const said = link?.props.find((x) => x.figma === propKey(p));
    if (said) {
      const prop = k.props.find((x) => x.name === said.prop);
      const value = prop && (Object.hasOwn(said.values, raw) ? said.values[raw] : fitValue(prop, raw));
      if (prop && value !== undefined) props[prop.name] = value; else if (said.prop !== null) lost.push(`${p.name}=${raw}`);
      continue;
    }
    const mine = norm(plainName(p.name));
    const prop = k.props.find((x) => norm(plainName(x.name)) === mine && !(x.name in props));
    const value = prop && fitValue(prop, raw);
    if (prop && value !== undefined) { if (!isFlag(prop) || value === 'true') props[prop.name] = value; continue; }
    // Underline=false is `no-underline`, State=Disabled is `disabled`.
    const no = k.props.find((x) => isFlag(x) && /^no-/.test(x.name) && norm(x.name.slice(3)) === mine);
    if (no) { if (readings(raw).some((r) => r.toLowerCase() === 'false')) props[no.name] = 'true'; continue; }
    if (p.kind === 'boolean') continue;
    const flag = k.props.find((x) => isFlag(x) && readings(raw).some((r) => norm(x.name) === norm(r)));
    if (flag) { props[flag.name] = 'true'; continue; }
    // A colour of its own goes to the variable that the element paints itself with.
    const hook = /^#[0-9a-f]{3,8}$/i.test(raw) ? k.element?.hooks.find((h) => /-(bg|background|fill|color)$/.test(h.name)) : undefined;
    if (hook) { styles[hook.name] = raw; continue; }
    if (readings(raw).some((r) => NEUTRAL_VALUE.has(r.toLowerCase())) || NEUTRAL_AXIS.has(p.name.toLowerCase().replace(/[^a-z]/g, '')) || STRUCTURE.test(p.name)) continue;
    lost.push(`${p.name}=${raw}`);
  }
  for (const [name, v] of Object.entries(link?.defaults ?? {})) if (!(name in props) && k.props.some((x) => x.name === name)) props[name] = v;
  return { props: Object.fromEntries(k.props.flatMap((p) => (p.name in props ? [[p.name, props[p.name]!]] : []))), styles, lost };
}
/** The attribute that picks a glyph, for an element that stands for all icons. */
export const glyphOf = (k: ComponentInfo): Prop | undefined => (k.element && /^(icon|glyph|symbol)$/.test(k.element.base) ? k.props.find((p) => /^(name|icon|glyph|symbol)$/.test(p.name) && p.values.length > 0) : undefined);
/** A custom element of a design system. Its name in Figma is its tag's: anything less is only a hint. What goes inside is decided where the layers are known. */
function evaluateElement(node: FigmaInstance, k: ComponentInfo, link?: ComponentLink): ComponentCandidate {
  const c = node.component;
  const figmaName = c?.componentSetName ?? c?.componentName ?? node.name;
  const known = k.element!.used && node.library !== false;
  const glyph = glyphOf(k);
  const named = glyph?.values.find((v) => v.toLowerCase() === figmaName.trim().toLowerCase().replace(/[\s_/]+/g, '-'));
  if (glyph && named && !link) {
    return {
      component: k.name, file: k.file, score: known ? 1 : UNSURE, source: 'inferred', mappedProps: { [glyph.name]: named }, unmappedProps: [], content: null, problem: null, element: k.element!.package, styles: {},
      reasons: [`"${named}" is one of the icons of ${k.element!.package}`], usage: `<${k.name} ${glyph.name}="${named}"></${k.name}>`,
    };
  }
  const alike = similarity(words(figmaName), words(k.element!.base));
  const same = norm(figmaName) === norm(k.element!.base);
  const variants = (c?.properties ?? []).filter((p) => p.kind === 'variant');
  const { props, styles, lost } = placeAttributes(c?.properties ?? [], k, link);
  const fits = variants.length ? 1 - lost.length / variants.length : 1;
  const score = same ? 0.65 + 0.3 * fits + (k.usages > 0 ? 0.05 : 0) : alike * 0.55;
  const reasons = link ? ['linked by hand'] : [`name "${figmaName}" vs "${k.name}": ${Math.round((same ? 1 : alike) * 100)}%`];
  if (!link && same) {
    reasons.push(`it is an element of ${k.element!.package}${k.usages ? `, used ${k.usages} times in the project` : ''}`);
    if (node.library === false) reasons.push('the design file has this component of its own, so it may only share the name');
    if (!k.element!.used) reasons.push(`the project does not use ${k.element!.package} yet`);
  }
  const attrs = Object.entries(props).map(([n, v]) => (v === 'true' ? ` ${n}` : ` ${n}=${JSON.stringify(v)}`)).join('');
  return {
    component: k.name, file: k.file, score: link ? 1 : Math.round(Math.min(known ? 1 : UNSURE, score) * 100) / 100, source: link ? 'manual' : 'inferred', mappedProps: props, unmappedProps: lost, content: null,
    problem: lost.length ? `it has no way to say ${lost.join(', ')}` : null, reasons, usage: `<${k.name}${attrs}></${k.name}>`, element: k.element!.package, styles,
  };
}

function evaluate(node: FigmaInstance, k: ComponentInfo, link?: ComponentLink): ComponentCandidate {
  if (k.element) return evaluateElement(node, k, link);
  const c = node.component;
  const figmaName = c?.componentSetName ?? c?.componentName ?? node.name;
  // "Button/Primary" names the component first and its variant after it. "Card/Header" is a part of a card, not a card.
  const [first, ...rest] = figmaName.split('/');
  const isVariant = rest.length > 0 && k.props.some((p) => p.values.some((v) => norm(v) === norm(rest.join('/'))));
  const name = similarity(words(isVariant || !rest.length ? first! : figmaName), words(k.name));
  const all = c?.properties ?? [];
  const mappedProps: Record<string, string> = {};
  const unmappedProps: string[] = [];
  // Texts that have a place, or were left out on purpose.
  const placed = new Set<string>();
  let children: string | undefined;
  let hits = 0;
  placeProps(node, k, link).forEach((p, i) => {
    const { name: own, kind } = all[i]!;
    if (p.by === 'nothing') {
      if (p.raw !== 'false' && (kind !== 'layer' || link?.props.some((x) => x.figma === p.figma))) unmappedProps.push(`${own}=${p.raw}`);
      return;
    }
    if (p.prop === 'children') children = p.value!;
    else if (p.prop !== null) mappedProps[p.prop] = p.value!;
    // That a text is the children is a guess, unless someone said so.
    hits += p.prop === 'children' && p.by === 'name' ? 0.5 : 1;
    if (kind === 'text' || kind === 'layer') placed.add(p.raw);
  });
  for (const [prop, v] of Object.entries(link?.defaults ?? {})) if (!(prop in mappedProps) && (k.openProps || k.props.some((p) => p.name === prop))) mappedProps[prop] = v;

  // Where nothing says whether a prop is needed, a person's word is enough and a guess is not.
  const missing = k.props.filter((p) => (link ? p.optional === false : !p.optional) && !(p.name in mappedProps)).map((p) => p.name);
  const loose = node.texts?.filter((t) => !placed.has(t)) ?? [];
  // A single text in a component that takes children is its label.
  const content = children ?? (loose.length === 1 && k.acceptsChildren !== false ? loose.shift()! : null);
  const problem = missing.length ? `its required ${missing.join(', ')} could not be told from the design`
    : loose.length ? `not all of its text could be passed to it (${loose.slice(0, 3).map((t) => JSON.stringify(t.length > 40 ? `${t.slice(0, 40)}…` : t)).join(', ')})` : null;

  const counted = all.filter((p) => p.kind !== 'layer');
  const props = counted.length ? Math.min(1, hits / counted.length) : 0;
  const full = name * (counted.length ? 0.65 : 0.9) + (name > 0 ? props * 0.3 : 0) + (name > 0 && k.usages > 0 ? 0.05 : 0);
  // Half a name is a hint: an Image Placeholder is not an Image, however well the rest fits.
  const score = name < 0.6 ? Math.min(full, UNSURE) : full;
  const attrs = Object.entries(mappedProps).map(([n, v]) => (v === 'true' ? ` ${n}` : v === 'false' ? ` ${n}={false}` : isNumber(k, n, v) ? ` ${n}={${v}}` : ` ${n}=${JSON.stringify(v)}`)).join('');
  const reasons = link ? ['linked by hand'] : [`name "${figmaName}" vs "${k.name}": ${Math.round(name * 100)}%`];
  if (counted.length && !link) reasons.push(`${Object.keys(mappedProps).length} of ${counted.length} properties have a matching prop`);
  if (children !== undefined && !link) reasons.push('its text property is assumed to be the children');
  if (k.usages) reasons.push(`used ${k.usages} times in the project`);
  return {
    component: k.name, file: k.file, score: link ? 1 : Math.round(Math.min(1, score) * 100) / 100, source: link ? 'manual' : 'inferred', mappedProps, unmappedProps, content, problem, reasons,
    usage: content !== null ? `<${k.name}${attrs}>${content}</${k.name}>` : `<${k.name}${attrs} />`,
  };
}

/** Ranks project components for a Figma instance. A ranking, not a decision: see {@link chosen}. */
export function matchComponent(node: FigmaInstance, components: ComponentInfo[], link?: ComponentLink): ComponentCandidate[] {
  const linked = link?.component ? components.find((k) => k.name === link.component && k.file === link.file) : undefined;
  const others = components.filter((k) => k !== linked).map((k) => evaluate(node, k)).filter((x) => x.score >= 0.3).sort((a, b) => b.score - a.score).slice(0, 5);
  return linked ? [evaluate(node, linked, link), ...others] : others;
}
/** The candidate that leaves no doubt. A link decides alone: if its component is gone, nothing takes its place unasked. */
export function chosen(candidates: ComponentCandidate[], link?: ComponentLink): ComponentCandidate | null {
  if (candidates[0]?.source === 'manual') return candidates[0];
  if (link) return null;
  const clear = (list: ComponentCandidate[]) => { const [a, b] = list; return a && a.score >= 0.6 && a.score - (b?.score ?? 0) >= 0.1 ? a : null; };
  // What the project wrote for itself, often around an element of its design system, goes before that element.
  const mine = candidates.filter((c) => !c.element);
  const own = clear(mine);
  const element = clear(candidates.filter((c) => c.element));
  if (!element) return own;
  // One that shares the name but not the variants says less than the element that has them all.
  if (!mine[0] || element.score - mine[0].score >= 0.1) return element;
  return own?.problem && !element.problem ? element : own;
}

export interface TokenMatch {
  figma: { id: string; name: string | null; value: unknown; uses: number };
  /**
   * `matched`: name and value agree. `conflict`: the name agrees but the value does not.
   * `ambiguous`: only the value agrees, which does not make it the same token.
   */
  status: 'matched' | 'conflict' | 'ambiguous' | 'unmatched' | 'unresolved';
  token: ProjectToken | null;
  candidates: ProjectToken[];
}

const NOISE = new Set(['color', 'colors', 'theme']);

/** Matches Figma variables to project tokens. Equal values alone are never enough. */
export function matchTokens(report: TokensReport, tokens: ProjectToken[]): TokenMatch[] {
  const pool = tokens.filter((t) => t.active);
  const key = (s: string) => words(s).filter((w) => !NOISE.has(w));
  return report.usedVariables.map((v): TokenMatch => {
    const figma = { id: v.id, name: v.name, value: v.value, uses: v.uses };
    if (v.name === null || v.value === null) return { figma, status: 'unresolved', token: null, candidates: [] };
    const value = typeof v.value === 'number' ? `${v.value}px` : String(v.value);
    const mine = key(v.name);
    const named = pool.map((t) => ({ t, s: similarity(mine, key(t.name)) })).filter((x) => x.s >= 0.5).sort((a, b) => b.s - a.s);
    const equal = pool.filter((t) => t.value === value);
    const both = named.find((x) => x.t.value === value);
    if (both) return { figma, status: 'matched', token: both.t, candidates: [] };
    if (named[0]?.s === 1) return { figma, status: 'conflict', token: null, candidates: [named[0].t, ...equal].slice(0, 5) };
    if (equal.length) return { figma, status: 'ambiguous', token: null, candidates: equal.slice(0, 5) };
    return { figma, status: 'unmatched', token: null, candidates: named.map((x) => x.t).slice(0, 3) };
  });
}
