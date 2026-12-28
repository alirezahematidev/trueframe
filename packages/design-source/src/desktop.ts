/**
 * Reads what the Figma desktop app says about a node that REST does not: the names of variables
 * (REST needs an Enterprise plan for those), and notes.
 *
 * REST says which variable is on a property, but only by its ID. The app's code for the same node
 * names a variable on the same property. A name is only used if every place agrees and the value
 * is the one the node really has; anything else stays unnamed, with the reason.
 */
export type Json = Record<string, unknown>;
export interface CodeElement { id: string; name: string | null; classes: string; annotation: string | null }

const TAG = /<[A-Za-z][\w.]*((?:\s+[\w:-]+(?:=(?:"[^"]*"|\{(?:[^{}]|\{[^{}]*\})*\}))?)+)\s*\/?>/g;
const ATTRIBUTE = /([\w:-]+)=(?:"([^"]*)"|\{((?:[^{}]|\{[^{}]*\})*)\})/g;
const entity = (s: string) => s.replace(/&(quot|amp|lt|gt|#39|apos);/g, (_, e: string) => ({ quot: '"', amp: '&', lt: '<', gt: '>', '#39': "'", apos: "'" })[e]!);

/** The elements of the code that stand for a node of the design. */
export function readCode(code: string): CodeElement[] {
  const out: CodeElement[] = [];
  for (const [, attributes = ''] of code.matchAll(TAG)) {
    const a = new Map<string, string>();
    for (const [, k = '', text, expression = ''] of attributes.matchAll(ATTRIBUTE)) {
      // `{className || "…"}` holds one text. With several, it is unknown which one applies.
      const texts = text === undefined ? [...expression.matchAll(/"((?:[^"\\]|\\.)*)"|`((?:[^`\\$]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? '') : [text];
      if (texts.length === 1) a.set(k, entity(texts[0]!));
    }
    const id = a.get('data-node-id');
    if (!id) continue;
    const note = [...a].find(([k]) => /^data-(?:[\w-]+-)?annotations?$/.test(k))?.[1].trim();
    out.push({ id, name: a.get('data-name') ?? null, classes: a.get('className') ?? '', annotation: note || null });
  }
  return out;
}

/** Whether the file open in the app is the one that was asked for. IDs repeat across files; IDs with the same names do not. */
export function sameFile(root: Json, elements: CodeElement[]): boolean {
  const names = new Map<string, string>();
  each(root, (n) => names.set(String(n['id']), String(n['name'] ?? '')));
  const shared = elements.filter((e) => e.name !== null && names.has(e.id));
  // Line breaks and quotes are written differently in an attribute.
  const plain = (s: string) => s.replace(/[\s"'`\\]+/g, ' ').trim();
  const agree = shared.filter((e) => plain(names.get(e.id)!) === plain(e.name!)).length;
  return shared.length > 0 && agree / shared.length >= 0.9;
}

export function each(n: Json, visit: (n: Json) => void): void {
  visit(n);
  for (const c of (n['children'] as Json[] | undefined) ?? []) each(c, visit);
}

interface Use { id: string; value: unknown }
type Side = 'Top' | 'Right' | 'Bottom' | 'Left';
const SIDES: Side[] = ['Top', 'Right', 'Bottom', 'Left'];
const CORNERS = ['TOP_LEFT', 'TOP_RIGHT', 'BOTTOM_RIGHT', 'BOTTOM_LEFT'] as const;

const alias = (v: unknown): string | null => { const a = (Array.isArray(v) ? v[0] : v) as Json | undefined; return a?.['type'] === 'VARIABLE_ALIAS' ? String(a['id']) : null; };
/** The variables REST reports on a node, by the property they are on, with the value they have there. */
function usesOf(n: Json): Map<string, Use[]> {
  const out = new Map<string, Use[]>();
  const add = (property: string, bound: unknown, value: unknown) => { const id = alias(bound); if (id) out.set(property, [...(out.get(property) ?? []), { id, value }]); };
  const b = (n['boundVariables'] ?? {}) as Record<string, Json | Json[] | undefined>;
  const style = (n['style'] ?? {}) as Json;
  for (const slot of ['fills', 'strokes'] as const) {
    for (const [i, p] of ((n[slot] as Json[] | undefined) ?? []).entries()) {
      if (p['visible'] === false || p['type'] !== 'SOLID') continue;
      const color = p['color'] as Json | undefined;
      add(slot, (p['boundVariables'] as Json | undefined)?.['color'] ?? (b[slot] as Json[] | undefined)?.[i], color && { ...color, a: Number(color['a'] ?? 1) * Number(p['opacity'] ?? 1) });
    }
    for (const p of (n[slot] as Json[] | undefined) ?? []) for (const s of (p['gradientStops'] as Json[] | undefined) ?? []) if (p['visible'] !== false) add('stops', (s['boundVariables'] as Json | undefined)?.['color'], s['color']);
  }
  const corners = (b['rectangleCornerRadii'] ?? {}) as Json;
  for (const [i, c] of CORNERS.entries()) add(`corner${i}`, corners[`RECTANGLE_${c}_CORNER_RADIUS`] ?? b['cornerRadius'], (n['rectangleCornerRadii'] as number[] | undefined)?.[i] ?? n['cornerRadius'] ?? 0);
  const widths = (b['individualStrokeWeights'] ?? {}) as Json;
  for (const s of SIDES) {
    add(`padding${s}`, b[`padding${s}`], n[`padding${s}`] ?? 0);
    add(`stroke${s}`, widths[`BORDER_${s.toUpperCase()}_WEIGHT`] ?? b['strokeWeight'], (n['individualStrokeWeights'] as Json | undefined)?.[s.toLowerCase()] ?? n['strokeWeight']);
  }
  const size = (b['size'] ?? {}) as Json, real = n['size'] as Json | undefined, box = n['absoluteBoundingBox'] as Json | undefined;
  add('width', size['x'], real?.['x'] ?? box?.['width']);
  add('height', size['y'], real?.['y'] ?? box?.['height']);
  for (const k of ['itemSpacing', 'counterAxisSpacing', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight']) add(k, b[k], n[k] ?? (k === 'itemSpacing' ? 0 : undefined));
  // A variable holds a percentage; the node holds the share.
  add('opacity', b['opacity'], Number(n['opacity'] ?? 1) * 100);
  for (const k of ['fontSize', 'fontFamily', 'fontWeight', 'letterSpacing']) add(k, b[k], style[k]);
  add('lineHeight', b['lineHeight'], style['lineHeightPx']);
  return out;
}

const sides = (p: string, s: string) => (({ '': SIDES, x: ['Left', 'Right'], y: ['Top', 'Bottom'], t: ['Top'], r: ['Right'], b: ['Bottom'], l: ['Left'] }) as Record<string, Side[]>)[s]?.map((x) => p + x) ?? [];
const corners = (s: string) => (({ '': [0, 1, 2, 3], t: [0, 1], r: [1, 2], b: [2, 3], l: [0, 3], tl: [0], tr: [1], br: [2], bl: [3] }) as Record<string, number[]>)[s]?.map((i) => `corner${i}`) ?? [];
/** The properties a Tailwind class sets, in the words of `usesOf`. */
function propertiesOf(utility: string, type: string): string[] {
  const m = (re: RegExp) => re.exec(utility);
  let x: RegExpExecArray | null;
  if (utility === 'bg') return ['fills'];
  if (utility === 'text') return type === 'length' ? ['fontSize'] : ['fills'];
  if (utility === 'font') return type === 'family-name' ? ['fontFamily'] : ['fontWeight'];
  if (utility === 'leading') return ['lineHeight'];
  if (utility === 'tracking') return ['letterSpacing'];
  if (utility === 'opacity') return ['opacity'];
  if (utility === 'size') return ['width', 'height'];
  if (utility === 'w' || utility === 'h') return [utility === 'w' ? 'width' : 'height'];
  if (utility === 'gap') return ['itemSpacing', 'counterAxisSpacing'];
  if ((x = m(/^(min|max)-([wh])$/))) return [`${x[1]}${x[2] === 'w' ? 'Width' : 'Height'}`];
  if ((x = m(/^p([xytrbl]?)$/))) return sides('padding', x[1]!);
  if ((x = m(/^rounded(?:-([a-z]{1,2}))?$/))) return corners(x[1] ?? '');
  if ((x = m(/^border(?:-([xytrbl]))?$/))) return type === 'length' ? sides('stroke', x[1] ?? '') : ['strokes'];
  return [];
}

const NAMED: Record<string, string> = { white: '#ffffff', black: '#000000', transparent: '#00000000' };
/** Whether what the code gives as a fallback is the value the node has. `null` when the two cannot be compared. */
export function equal(value: unknown, fallback: string): boolean | null {
  const f = fallback.trim().replace(/^['"]|['"]$/g, '');
  if (typeof value === 'number') { const n = /^(-?[\d.]+)(?:px|%)?$/.exec(f); return n ? Math.abs(Number(n[1]) - value) < 0.051 : null; }
  if (typeof value === 'string') return f.split(/[:,]/)[0]!.trim().toLowerCase() === value.toLowerCase();
  const c = value as { r: number; g: number; b: number; a?: number } | undefined;
  if (!c || typeof c !== 'object') return null;
  let h = (NAMED[f.toLowerCase()] ?? f).toLowerCase();
  if (/^#[0-9a-f]{3,4}$/.test(h)) h = `#${[...h.slice(1)].map((x) => x + x).join('')}`;
  const rgb = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/.exec(h);
  const fn = /^rgba?\(([\d.]+)[,_ ]+([\d.]+)[,_ ]+([\d.]+)(?:[,_/ ]+([\d.]+))?\)$/.exec(h);
  const parts = rgb ? [1, 2, 3, 4].map((i) => (rgb[i] === undefined ? 1 : parseInt(rgb[i], 16) / 255)) : fn ? [1, 2, 3].map((i) => Number(fn[i]) / 255).concat(Number(fn[4] ?? 1)) : null;
  return parts && [c.r, c.g, c.b, c.a ?? 1].every((x, i) => Math.abs(x - parts[i]!) < 0.006);
}

/** How the app writes the name of a variable in code. */
const inCode = (name: string) => (/^var\(--(.+)\)$/.exec(name)?.[1] ?? name).toLowerCase().replace(/[\s_]+/g, '-');

/** Every variable that the code names on a node, with the properties it is on. */
export function namesIn(e: CodeElement): { properties: string[]; css: string; fallback: string }[] {
  const out: { properties: string[]; css: string; fallback: string }[] = [];
  for (const c of e.classes.split(/\s+/)) {
    const m = /^(?:[\w-]+:)*?([a-z-]+)-\[(?:([a-z-]+):)?var\(--((?:\\.|[^,)\\])+)(?:,(.*))?\)\]$/.exec(c);
    // A class that computes with a variable does not have its value.
    if (m && !m[4]?.includes('var(')) out.push({ properties: propertiesOf(m[1]!, m[2] ?? ''), css: m[3]!.replace(/\\(.)/g, '$1'), fallback: m[4] ?? '' });
  }
  return out;
}

export interface Named { name: string; type: 'COLOR' | 'FLOAT' | 'STRING'; /** Undefined when it differs between places, so that a mode must be at work. */ value: unknown; css: string }
export interface Naming { named: Map<string, Named>; unnamed: Map<string, string> }
export interface Uses { value: unknown; differs: boolean; nodes: Set<string>; count: number }

/** Every variable in a tree, with its value and the nodes it is on. */
export function variablesIn(root: Json): Map<string, Uses> {
  const out = new Map<string, Uses>();
  const at = (id: string) => out.get(id) ?? out.set(id, { value: undefined, differs: false, nodes: new Set(), count: 0 }).get(id)!;
  each(root, (n) => {
    for (const uses of usesOf(n).values()) for (const u of uses) {
      const v = at(u.id);
      if (u.value === undefined) continue;
      if (v.value === undefined) v.value = u.value; else if (!alike(v.value, u.value)) v.differs = true;
    }
    // Also where the code never shows them, such as gradients and shadows.
    const { children: _, ...own } = n;
    const walk = (x: unknown): void => {
      if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === 'object') { const id = alias(x); if (id) { const v = at(id); v.nodes.add(String(n['id'])); v.count++; } else Object.values(x).forEach(walk); }
    };
    walk(own);
  });
  return out;
}
const alike = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 0.01;
  if (a && b && typeof a === 'object' && typeof b === 'object') return Object.keys({ ...a, ...b }).every((k) => alike((a as Json)[k], (b as Json)[k]));
  return a === b;
};
const typeOf = (v: unknown): Named['type'] => (typeof v === 'number' ? 'FLOAT' : typeof v === 'string' ? 'STRING' : 'COLOR');

/** Names the variables of a tree from the app's code for it. `defs` is what the app lists as name and value. */
export function nameVariables(root: Json, elements: CodeElement[], defs: Record<string, unknown>): Naming {
  const all = variablesIn(root);
  const seen = visibleIn(root);
  const full = new Map<string, string[]>();
  for (const name of Object.keys(defs)) full.set(inCode(name), [...(full.get(inCode(name)) ?? []), name]);
  const votes = new Map<string, { names: Map<string, number>; wrong: number }>();
  const nodes = new Map<string, Json>();
  each(root, (n) => nodes.set(String(n['id']), n));
  for (const e of elements) {
    const n = nodes.get(e.id);
    if (!n) continue;
    const uses = usesOf(n);
    for (const c of namesIn(e)) for (const p of c.properties) {
      const ids = uses.get(p) ?? [];
      // Two paints and one name do not say which one it is.
      if (new Set(ids.map((u) => u.id)).size !== 1) continue;
      const { id } = ids[0]!;
      // CSS wants the share again.
      const value = p === 'opacity' && !c.fallback.endsWith('%') ? (ids[0]!.value as number) / 100 : ids[0]!.value;
      const v = votes.get(id) ?? votes.set(id, { names: new Map(), wrong: 0 }).get(id)!;
      if (c.fallback && equal(value, c.fallback) === false) v.wrong++; else v.names.set(c.css, (v.names.get(c.css) ?? 0) + 1);
    }
  }
  const out: Naming = { named: new Map(), unnamed: new Map() };
  const taken = new Map<string, string>();
  for (const [id, use] of all) {
    const v = votes.get(id);
    const [css, second] = [...(v?.names.keys() ?? [])];
    if (!v || (!css && !v.wrong)) { out.unnamed.set(id, seen.has(id) ? 'the Figma desktop app does not name it in a place where it can be told apart' : 'it is only on hidden layers, which the Figma desktop app does not describe'); continue; }
    if (!css) { out.unnamed.set(id, 'its value in the Figma desktop app is not the one in this version of the file'); continue; }
    if (second) { out.unnamed.set(id, `the Figma desktop app names it both ${css} and ${second}`); continue; }
    const names = full.get(css.toLowerCase()) ?? [];
    if (names.length > 1) { out.unnamed.set(id, `the Figma desktop app writes ${names.join(' and ')} the same way`); continue; }
    const name = names[0] ?? css;
    const other = taken.get(name);
    if (other) {
      out.named.delete(other);
      for (const x of [id, other]) out.unnamed.set(x, `the Figma desktop app has two variables called ${name} here`);
      continue;
    }
    taken.set(name, id);
    out.named.set(id, { name, css, type: typeOf(use.value), value: use.differs ? undefined : use.value });
  }
  return out;
}

/** The app's list of a node's variables as names. A text style or gradient is in it too, but is no variable. */
const plainDefs = (defs: Record<string, unknown>): [string, string][] => Object.entries(defs).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '' && !/^(Font|Effect)\(/.test(e[1]));

/** The variables on what can be seen of a tree. The app lists no others. */
function visibleIn(n: Json, out = new Set<string>()): Set<string> {
  if (n['visible'] === false) return out;
  const { children, ...own } = n;
  for (const id of variablesIn(own).keys()) out.add(id);
  for (const c of (children as Json[] | undefined) ?? []) visibleIn(c, out);
  return out;
}

/**
 * Names what is left by elimination. The app lists the variables of a node by name and value. If as
 * many names are left over as variables are without one, they are the same variables; and where one
 * name and one variable are alone with their value, they belong together. Anything less is not proof.
 */
export function nameByLists(root: Json, naming: Naming, lists: Map<string, Record<string, unknown>>): void {
  const all = variablesIn(root);
  const parts: { ids: string[]; defs: [string, string][] }[] = [];
  each(root, (n) => { const l = lists.get(String(n['id'])); if (l) parts.push({ ids: [...visibleIn(n)], defs: plainDefs(l) }); });
  for (let again = true; again;) {
    again = false;
    const known = new Set([...naming.named.values()].flatMap((n) => [n.name, n.css]));
    for (const { ids, defs } of parts) {
      const open = ids.filter((id) => !naming.named.has(id));
      const free = defs.filter(([name]) => !known.has(name) && !known.has(inCode(name)));
      if (!open.length || open.length !== free.length) continue;
      const fits = (id: string) => free.filter(([, v]) => { const use = all.get(id)!; return use.value === undefined || use.differs || (typeOf(use.value) === typeOf(valueOf(v)) && equal(use.value, v) === true); });
      const wanted = new Map(open.map((id) => [id, fits(id)]));
      for (const [id, names] of wanted) {
        const rivals = [...wanted].filter(([other, n]) => other !== id && n.some(([x]) => x === names[0]?.[0])).length;
        if (names.length !== 1 || rivals) {
          if (names.length > 1 && all.get(id)!.value !== undefined) naming.unnamed.set(id, `the Figma desktop app lists ${names.length} variables with this value here: ${names.slice(0, 4).map(([x]) => x).join(', ')}${names.length > 4 ? '…' : ''}`);
          continue;
        }
        const [name, value] = names[0]!;
        const use = all.get(id)!;
        naming.named.set(id, { name, css: inCode(name), type: use.value === undefined ? typeOf(valueOf(value)) : typeOf(use.value), value: use.differs ? undefined : use.value ?? valueOf(value) });
        naming.unnamed.delete(id);
        known.add(name);
        again = true;
      }
    }
  }
}
function valueOf(s: string): unknown {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(s);
  if (m) return { r: parseInt(m[1]!, 16) / 255, g: parseInt(m[2]!, 16) / 255, b: parseInt(m[3]!, 16) / 255, a: m[4] ? parseInt(m[4], 16) / 255 : 1 };
  return Number.isFinite(Number(s)) ? Number(s) : s;
}

/** The node whose own list would name the most of what is left. The app takes no layers inside an instance. */
export function worthAsking(root: Json, naming: Naming, asked: ReadonlySet<string>): string | null {
  const all = variablesIn(root);
  let best: { id: string; names: number; size: number } | null = null;
  const visit = (n: Json) => {
    if (n['visible'] === false) return;
    const id = String(n['id']);
    const open = [...visibleIn(n)].filter((v) => !naming.named.has(v));
    // One that is alone with its value among those left in this part.
    const alone = open.filter((v) => !open.some((o) => o !== v && alike(all.get(o)!.value, all.get(v)!.value))).length;
    if (alone && /^\d+:\d+$/.test(id) && !asked.has(id) && (!best || alone > best.names || (alone === best.names && open.length < best.size))) best = { id, names: alone, size: open.length };
    if (open.length) for (const c of (n['children'] as Json[] | undefined) ?? []) visit(c);
  };
  visit(root);
  return (best as { id: string } | null)?.id ?? null;
}

/** In the shape of REST's answer about variables. What the app cannot tell, its collection and mode, has no name. */
export function asVariables({ named, unnamed }: Naming): Json {
  const color = (v: unknown) => (v && typeof v === 'object' ? { a: 1, ...v } : v);
  return {
    meta: {
      variables: Object.fromEntries([...named].map(([id, v]) => [id, {
        id, name: v.name, variableCollectionId: 'unknown', resolvedType: v.type, valuesByMode: v.value === undefined ? {} : { unknown: color(v.value) },
        codeSyntax: /^var\(--/.test(v.name) ? { WEB: v.name } : {},
      }])),
      variableCollections: { unknown: { id: 'unknown', name: '', defaultModeId: 'unknown', modes: [{ modeId: 'unknown', name: '' }] } },
      pixelforgeUnnamed: Object.fromEntries(unnamed),
    },
  };
}
