import type { TokensReport } from '@pixelforge/core-client';
import type { DesignNode } from '@pixelforge/shared-types';
import type { ComponentInfo } from './components.ts';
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

export interface ComponentCandidate {
  component: string;
  file: string;
  score: number;
  /** `manual` mappings were confirmed by a person and always come first. */
  source: 'manual' | 'inferred';
  usage: string;
  mappedProps: Record<string, string>;
  /** Figma properties with no counterpart in the component. */
  unmappedProps: string[];
  reasons: string[];
}

/** Ranks project components for a Figma instance. A ranking, not a decision. */
export function matchComponent(node: DesignNode, components: ComponentInfo[], manual?: Record<string, unknown>): ComponentCandidate[] {
  const c = node.component;
  const figmaName = c?.componentSetName ?? c?.componentName ?? node.name;
  // "Button/Primary" names the component first and its variant after it.
  const target = words(figmaName.split('/')[0] ?? figmaName);
  const figmaProps = c?.properties ?? [];
  const candidates = components.map((k): ComponentCandidate => {
    const name = similarity(target, words(k.name));
    const mappedProps: Record<string, string> = {};
    const unmappedProps: string[] = [];
    let children: string | undefined;
    let hits = 0;
    for (const p of figmaProps) {
      const prop = k.props.find((x) => norm(x.name) === norm(p.name));
      const raw = String(p.value);
      const isBool = raw === 'true' || raw === 'false';
      const value = prop?.values.length ? prop.values.find((v) => norm(v) === norm(raw)) : prop ? raw : undefined;
      // A variant can also be a flag of its own: State=Disabled is `disabled`.
      const flag = p.kind === 'variant' ? k.props.find((x) => norm(x.name) === norm(raw)) : undefined;
      if (prop && value !== undefined) { mappedProps[prop.name] = value; hits++; }
      else if (flag) { mappedProps[flag.name] = 'true'; hits++; }
      else if (p.kind === 'text' && k.acceptsChildren !== false && children === undefined) { children = raw; hits += 0.5; }
      else if (!(isBool && raw === 'false')) unmappedProps.push(`${p.name}=${raw}`);
    }
    const props = figmaProps.length ? hits / figmaProps.length : 0;
    const score = name * (figmaProps.length ? 0.65 : 0.9) + (name > 0 ? props * 0.3 : 0) + (name > 0 && k.usages > 0 ? 0.05 : 0);
    const attrs = Object.entries(mappedProps).map(([n, v]) => (v === 'true' ? ` ${n}` : v === 'false' ? ` ${n}={false}` : ` ${n}=${JSON.stringify(v)}`)).join('');
    const reasons = [`name "${figmaName}" vs "${k.name}": ${Math.round(name * 100)}%`];
    if (figmaProps.length) reasons.push(`${Object.keys(mappedProps).length} of ${figmaProps.length} properties have a matching prop`);
    if (children !== undefined) reasons.push('its text property is assumed to be the children');
    if (k.usages) reasons.push(`used ${k.usages} times in the project`);
    return {
      component: k.name, file: k.file, score: Math.round(Math.min(1, score) * 100) / 100, source: 'inferred', mappedProps, unmappedProps, reasons,
      usage: children !== undefined ? `<${k.name}${attrs}>${children}</${k.name}>` : `<${k.name}${attrs} />`,
    };
  }).filter((x) => x.score >= 0.3).sort((a, b) => b.score - a.score).slice(0, 5);
  if (manual) {
    const same = candidates.find((x) => x.component === manual['component'] && x.file === manual['file']);
    const rest = candidates.filter((x) => x !== same);
    return [{ mappedProps: {}, unmappedProps: [], ...same, component: String(manual['component']), file: String(manual['file']), usage: String(manual['usage'] ?? same?.usage ?? `<${String(manual['component'])} />`), score: 1, source: 'manual', reasons: ['mapped by hand'] }, ...rest];
  }
  return candidates;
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

const BASE_SCOPE = /^(:root|html|@theme|theme|@layer base :root)/;
const NOISE = new Set(['color', 'colors', 'theme']);

/** Matches Figma variables to project tokens. Equal values alone are never enough. */
export function matchTokens(report: TokensReport, tokens: ProjectToken[]): TokenMatch[] {
  const pool = tokens.filter((t) => BASE_SCOPE.test(t.scope));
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
