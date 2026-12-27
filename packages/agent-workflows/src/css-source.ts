/** Reads and edits CSS in place, leaving formatting and comments alone. */

export interface CssRule { selector: string; /** Inside `@media` and the like. */ nested: boolean; bodyStart: number; bodyEnd: number }
export interface Declaration { prop: string; value: string; start: number; end: number }

/** Skips a comment or string starting at `i`, and returns where it ends. */
function skip(s: string, i: number): number {
  if (s.startsWith('/*', i)) { const e = s.indexOf('*/', i + 2); return e < 0 ? s.length : e + 2; }
  const q = s[i];
  if (q === '"' || q === "'") { let j = i + 1; while (j < s.length && s[j] !== q) j += s[j] === '\\' ? 2 : 1; return j + 1; }
  return i;
}

export function rulesIn(s: string, from = 0, to = s.length): CssRule[] {
  const out: CssRule[] = [];
  const open: { selector: string; bodyStart: number }[] = [];
  let start = from;
  for (let i = from; i < to;) {
    const j = skip(s, i);
    if (j !== i) { i = j; continue; }
    if (s[i] === '{') { open.push({ selector: s.slice(start, i).replace(/\/\*[\s\S]*?\*\//g, '').trim(), bodyStart: i + 1 }); start = i + 1; }
    else if (s[i] === '}') { const r = open.pop(); if (r && !r.selector.startsWith('@')) out.push({ ...r, bodyEnd: i, nested: open.length > 0 }); start = i + 1; }
    else if (s[i] === ';') start = i + 1;
    i++;
  }
  return out;
}

export function declarationsIn(s: string, r: CssRule): Declaration[] {
  const out: Declaration[] = [];
  let start = r.bodyStart;
  let depth = 0;
  const take = (end: number) => {
    const text = s.slice(start, end);
    const m = /^((?:\s|\/\*[\s\S]*?\*\/)*)([\w-]+)\s*:\s*([\s\S]*?)\s*$/.exec(text);
    if (m) out.push({ prop: m[2]!.toLowerCase(), value: m[3]!, start: start + m[1]!.length, end });
    start = end + 1;
  };
  for (let i = r.bodyStart; i < r.bodyEnd;) {
    const j = skip(s, i);
    if (j !== i) { i = j; continue; }
    if (s[i] === '(') depth++;
    else if (s[i] === ')') depth--;
    else if (s[i] === '{') return out; // Nested rules are left alone.
    else if (s[i] === ';' && depth === 0) take(i);
    i++;
  }
  take(r.bodyEnd);
  return out;
}

/** Declarations that set the same thing as `prop`, and would fight with it. */
const RIVALS: Record<string, RegExp> = {
  padding: /^padding(-|$)/, margin: /^margin(-|$)/, gap: /^(row-|column-)?gap$/, 'border-radius': /^border(-\w+-\w+)?-radius$/,
  'border-width': /^border(-(top|right|bottom|left))?(-width)?$/, 'border-color': /^border(-(top|right|bottom|left))?-color$/, 'border-style': /^border(-(top|right|bottom|left))?-style$/,
};
export const rivals = (prop: string, other: string) => (RIVALS[prop] ?? new RegExp(`^${prop}$`)).test(other);

/** Sets or (with `null`) removes declarations of one rule. */
export function editRule(s: string, r: CssRule, set: Record<string, string | null>): string {
  const all = declarationsIn(s, r);
  const cuts: { start: number; end: number; text: string }[] = [];
  const add: string[] = [];
  for (const [prop, value] of Object.entries(set)) {
    const found = all.filter((d) => rivals(prop, d.prop));
    const same = found.filter((d) => d.prop === prop).at(-1);
    // Replacing in place is only right when nothing later in the rule overrides it.
    const keep = value !== null && same !== undefined && found.at(-1) === same ? same : null;
    for (const d of found) {
      if (d === keep) { cuts.push({ start: d.start, end: d.end, text: `${prop}: ${value}` }); continue; }
      let start = d.start;
      while (start > r.bodyStart && /[ \t]/.test(s[start - 1]!)) start--;
      let end = d.end;
      if (s[end] === ';') end++;
      if (s[end] === '\n' && s[start - 1] === '\n') end++;
      cuts.push({ start, end, text: '' });
    }
    if (value !== null && !keep) add.push(`${prop}: ${value};`);
  }
  let out = s;
  if (add.length) {
    const body = s.slice(r.bodyStart, r.bodyEnd);
    const indent = /\n([ \t]+)\S/.exec(body)?.[1];
    const closing = /\n([ \t]*)$/.exec(body)?.[1] ?? '';
    const used = body.trimEnd();
    const last = used && !used.endsWith(';') && !used.endsWith('*/') ? ';' : '';
    const text = indent === undefined && !body.includes('\n') ? `${last} ${add.join(' ')} ` : `${last}\n${add.map((a) => `${indent ?? '  '}${a}`).join('\n')}\n${closing}`;
    cuts.push({ start: r.bodyStart + used.length, end: r.bodyEnd, text });
  }
  for (const c of cuts.sort((a, b) => b.start - a.start || b.end - a.end)) out = out.slice(0, c.start) + c.text + out.slice(c.end);
  return out;
}
