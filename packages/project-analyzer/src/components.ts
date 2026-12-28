import { parseSync } from 'oxc-parser';
import { packageElements, type ElementApi } from './elements.ts';
import type { ProjectFiles } from './files.ts';
import { importResolver } from './imports.ts';
import { appFolder } from './inspect.ts';

export interface Prop {
  name: string;
  /** `null` when no type says so. */
  optional: boolean | null;
  /** Allowed values, when the type is a union of literals. */
  values: string[];
  type: string | null;
  /** What it takes besides those: `string`, `number`, `boolean`, `node`, or something that cannot be written as text. `null` when no type says so. */
  takes?: string[] | null;
}
export interface ComponentInfo {
  name: string;
  file: string;
  exportKind: 'named' | 'default';
  props: Prop[];
  /** Takes more props than these, of a type that could not be read, such as a library's or the browser's own. */
  openProps: boolean;
  /** Accepts children (or slots). `null` when that could not be told. */
  acceptsChildren: boolean | null;
  /** How often its tag appears in the project. */
  usages: number;
  /** Set for a custom element of a package. Its `file` is then what to import. */
  element?: ElementApi;
}

// The parser's tree is walked generically; only a few node types matter here.
type Ast = { type: string; [k: string]: unknown };
const isAst = (v: unknown): v is Ast => typeof v === 'object' && v !== null && typeof (v as Ast).type === 'string';
function walk(n: unknown, visit: (n: Ast) => boolean | void): void {
  if (Array.isArray(n)) { for (const c of n) walk(c, visit); return; }
  if (!isAst(n) || visit(n) === false) return;
  for (const [k, v] of Object.entries(n)) if (k !== 'type' && typeof v === 'object') walk(v, visit);
}
/** What of a props type could not be read: nothing, only what the browser and React define (all optional), or more. */
type Unread = 0 | 1 | 2;
const most = (a: Unread, b: Unread): Unread => (a > b ? a : b);
const nameOf = (n: unknown): string | undefined => {
  if (!isAst(n)) return undefined;
  if (n.type === 'Identifier' || n.type === 'JSXIdentifier') return n['name'] as string;
  if (n.type === 'Literal') return String(n['value']);
  return undefined;
};
const hasJsx = (n: unknown) => { let y = false; walk(n, (x) => { if (x.type === 'JSXElement' || x.type === 'JSXFragment') y = true; return !y; }); return y; };

interface Scope {
  types: Map<string, Ast>;
  variants: Map<string, Map<string, string[]>>;
  /** Functions and values at the top of the file, which may be components that others take their props from. */
  values: Map<string, Ast>;
  /** Objects and lists of a file that types are made from. `values` only where they are `as const`. */
  consts: Map<string, { keys: string[]; values: string[] }>;
  source: string;
  /** Names that come from another file. */
  imports: Map<string, { from: string; name: string }>;
  /** `export { Props as ButtonProps }`: what others call it, and what it is called here. */
  renamed: Map<string, string>;
  /** `export * from` */
  all: string[];
  /** The scope of a file of this project that an import names. */
  other: (from: string) => Scope | undefined;
}
/** Looks a name up where it is defined, through imports and re-exports, with the scope it is written in. */
function lookup<T>(s: Scope, name: string, of: (s: Scope) => Map<string, T>, depth = 0): { found: T; scope: Scope } | undefined {
  const own = of(s).get(name);
  if (own !== undefined) return { found: own, scope: s };
  if (depth > 5) return undefined;
  const here = s.renamed.get(name);
  if (here) return lookup(s, here, of, depth + 1);
  const i = s.imports.get(name);
  const there = i && s.other(i.from);
  if (there) return lookup(there, i.name, of, depth + 1);
  for (const from of s.all) {
    const next = s.other(from);
    const hit = next && lookup(next, name, of, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}
const typeOf = (s: Scope, name: string | undefined) => (name ? lookup(s, name, (x) => x.types) : undefined);

function literalValues(t: unknown, s: Scope, depth = 0): string[] {
  if (!isAst(t) || depth > 5) return [];
  if (t.type === 'TSLiteralType') { const v = nameOf(t['literal']); return v === undefined ? [] : [v]; }
  if (t.type === 'TSBooleanKeyword') return ['true', 'false'];
  if (t.type === 'TSParenthesizedType') return literalValues(t['typeAnnotation'], s, depth + 1);
  // keyof typeof SIZES, (typeof SIZES)[keyof typeof SIZES] and (typeof LIST)[number]
  const constant = (q: unknown): ReturnType<Scope['consts']['get']> => (isAst(q) && q.type === 'TSParenthesizedType' ? constant(q['typeAnnotation']) : isAst(q) && q.type === 'TSTypeQuery' ? lookup(s, nameOf(q['exprName']) ?? '', (x) => x.consts)?.found : undefined);
  if (t.type === 'TSTypeOperator' && t['operator'] === 'keyof') return constant(t['typeAnnotation'])?.keys ?? [];
  if (t.type === 'TSIndexedAccessType') {
    const index = t['indexType'];
    return isAst(index) && (index.type === 'TSNumberKeyword' || index.type === 'TSTypeOperator') ? constant(t['objectType'])?.values ?? [] : [];
  }
  if (t.type === 'TSUnionType') {
    const parts = (t['types'] as unknown[]).filter((x) => !(isAst(x) && (x.type === 'TSUndefinedKeyword' || x.type === 'TSNullKeyword')));
    const all = parts.map((x) => literalValues(x, s, depth + 1));
    return all.every((v) => v.length) ? all.flat() : [];
  }
  if (t.type === 'TSTypeReference') { const d = typeOf(s, nameOf(t['typeName'])); return d?.found.type === 'TSTypeAliasDeclaration' ? literalValues(d.found['typeAnnotation'], d.scope, depth + 1) : []; }
  return [];
}

/** What a prop of this type can be given. Text for a prop that takes an object would not compile. */
function takesOf(t: unknown, s: Scope, depth = 0): string[] {
  if (!isAst(t) || depth > 5) return ['unknown'];
  switch (t.type) {
    case 'TSStringKeyword': case 'TSTemplateLiteralType': return ['string'];
    case 'TSNumberKeyword': return ['number'];
    case 'TSBooleanKeyword': return ['boolean'];
    case 'TSAnyKeyword': case 'TSUnknownKeyword': return ['string', 'number', 'boolean'];
    case 'TSUndefinedKeyword': case 'TSNullKeyword': case 'TSNeverKeyword': return [];
    case 'TSParenthesizedType': return takesOf(t['typeAnnotation'], s, depth + 1);
    case 'TSLiteralType': return [isAst(t['literal']) && typeof t['literal']['value'] === 'number' ? 'one number' : 'one value'];
    case 'TSUnionType': return [...new Set((t['types'] as unknown[]).flatMap((x) => takesOf(x, s, depth + 1)))];
    // `string & {}` keeps suggestions while taking any text.
    case 'TSIntersectionType': { const all = (t['types'] as unknown[]).flatMap((x) => takesOf(x, s, depth + 1)); return all.includes('string') ? ['string'] : ['object']; }
    case 'TSTypeReference': {
      const name = isAst(t['typeName']) ? typeText(t['typeName'], s).replace(/^(React|JSX|Vue)\./, '') : '';
      const known = typeOf(s, nameOf(t['typeName']));
      if (known?.found.type === 'TSTypeAliasDeclaration') return takesOf(known.found['typeAnnotation'], known.scope, depth + 1);
      if (known) return ['object'];
      return ['ReactNode', 'ReactChild', 'VNodeChild'].includes(name) ? ['node'] : ['unknown'];
    }
    case 'TSTypeLiteral': case 'TSArrayType': case 'TSTupleType': case 'TSFunctionType': case 'TSObjectKeyword': return ['object'];
    default: return ['unknown'];
  }
}

// `React.ButtonHTMLAttributes`, `ComponentProps<'button'>` and the like
const BUILT_IN = /^(React|JSX)\.|^(\w*HTMLAttributes|HTMLProps|SVGProps|SVGAttributes|DOMAttributes|AriaAttributes|ComponentProps(With(out)?Ref)?|RefAttributes)$/;
const typeText = (n: unknown, s: Scope) => (isAst(n) ? s.source.slice(n['start'] as number, n['end'] as number) : '');
function propsOfType(t: unknown, s: Scope, out: Map<string, Prop>, depth = 0): Unread {
  if (!isAst(t)) return 0;
  if (depth > 6) return 2;
  let open: Unread = 0;
  const members = (list: unknown[]) => {
    for (const m of list) {
      if (!isAst(m) || (m.type !== 'TSPropertySignature' && m.type !== 'TSMethodSignature')) continue;
      const name = nameOf(m['key']);
      const ann = isAst(m['typeAnnotation']) ? (m['typeAnnotation'] as Ast)['typeAnnotation'] : undefined;
      if (name && !out.has(name)) {
        const text = isAst(ann) ? s.source.slice(ann['start'] as number, ann['end'] as number).replace(/\s+/g, ' ').slice(0, 120) : null;
        out.set(name, { name, optional: m['optional'] === true, values: literalValues(ann, s), type: text, takes: isAst(ann) ? takesOf(ann, s) : m.type === 'TSMethodSignature' ? ['object'] : null });
      }
    }
  };
  switch (t.type) {
    case 'TSTypeLiteral': members(t['members'] as unknown[]); break;
    case 'TSInterfaceDeclaration':
      members((t['body'] as Ast)['body'] as unknown[]);
      for (const e of (t['extends'] as Ast[] | undefined) ?? []) open = most(open, propsOfType({ type: 'TSTypeReference', typeName: e['expression'], typeArguments: e['typeArguments'] ?? e['typeParameters'] }, s, out, depth + 1));
      break;
    case 'TSTypeAliasDeclaration': return propsOfType(t['typeAnnotation'], s, out, depth + 1);
    case 'TSIntersectionType': for (const x of t['types'] as unknown[]) open = most(open, propsOfType(x, s, out, depth + 1)); break;
    case 'TSUnionType': {
      // Either this or that: only what every part needs is needed.
      const parts = (t['types'] as unknown[]).map((x) => { const own = new Map<string, Prop>(); open = most(open, propsOfType(x, s, own, depth + 1)); return own; });
      for (const name of new Set(parts.flatMap((x) => [...x.keys()]))) {
        if (out.has(name)) continue;
        const said = parts.map((x) => x.get(name)).filter((x) => x !== undefined && !(x.takes?.length === 0)) as Prop[];
        if (!said[0]) continue;
        const every = said.every((x) => x.values.length > 0);
        out.set(name, { ...said[0], optional: said.length < parts.length || said.some((x) => x.optional !== false), values: every ? [...new Set(said.flatMap((x) => x.values))] : [], takes: [...new Set(said.flatMap((x) => x.takes ?? ['unknown']))] });
      }
      break;
    }
    case 'TSParenthesizedType': return propsOfType(t['typeAnnotation'], s, out, depth + 1);
    case 'TSTypeReference': {
      const name = nameOf(t['typeName']);
      const known = typeOf(s, name);
      const args = (((t['typeArguments'] ?? t['typeParameters']) as Ast | undefined)?.['params'] as unknown[] | undefined) ?? [];
      if (name === 'VariantProps') {
        const q = args[0];
        const table = isAst(q) && q.type === 'TSTypeQuery' ? lookup(s, nameOf(q['exprName']) ?? '', (x) => x.variants)?.found : undefined;
        if (!table) return 2;
        for (const [k, values] of table) if (!out.has(k)) out.set(k, { name: k, optional: true, values, type: null });
      } else if (known) return propsOfType(known.found, known.scope, out, depth + 1);
      else if (name === 'PropsWithChildren') {
        out.set('children', { name: 'children', optional: true, values: [], type: 'ReactNode' });
        return propsOfType(args[0], s, out, depth + 1);
      } else if (/^(React\.)?ComponentProps(With(out)?Ref)?$/.test(typeText(t['typeName'], s)) && isAst(args[0]) && args[0].type === 'TSTypeQuery') {
        // What another component takes, which may be one of this project.
        const other = lookup(s, nameOf(args[0]['exprName']) ?? '', (x) => x.values);
        return other ? propsOfFunction(other.found, other.scope, out, depth + 1) : 2;
      } else return ['Readonly', 'Partial', 'Required', 'Omit', 'Pick'].includes(name ?? '') ? propsOfType(args[0], s, out, depth + 1) : BUILT_IN.test(typeText(t['typeName'], s)) ? 1 : 2;
      break;
    }
  }
  return open;
}

/** The props of a component that is written as a function, whatever is wrapped around it. */
function propsOfFunction(n: unknown, s: Scope, out: Map<string, Prop>, depth: number): Unread {
  const { fn, typeArgs } = unwrap(n);
  const ann = (fn?.['params'] as Ast[] | undefined)?.[0]?.['typeAnnotation'] as Ast | undefined;
  if (ann) return propsOfType(ann['typeAnnotation'], s, out, depth);
  const own = typeArgs.filter((t) => !/Element$/.test(nameOf(isAst(t) && t['typeName']) ?? ''));
  return own.length ? own.map((t) => propsOfType(t, s, out, depth)).reduce(most) : 2;
}

/** `cva(base, { variants: { size: { sm: ..., lg: ... } } })` */
function readVariants(call: Ast): Map<string, string[]> | undefined {
  if (call.type !== 'CallExpression' || !['cva', 'tv'].includes(nameOf(call['callee']) ?? '')) return undefined;
  const entries = (o: unknown) => (isAst(o) && o.type === 'ObjectExpression' ? (o['properties'] as Ast[]).filter((p) => p.type === 'Property') : []);
  for (const arg of call['arguments'] as unknown[]) {
    const v = entries(arg).find((p) => nameOf(p['key']) === 'variants');
    if (v) return new Map(entries(v['value']).map((p) => [nameOf(p['key']) ?? '', entries(p['value']).map((x) => nameOf(x['key']) ?? '')]));
  }
  return undefined;
}

function scan(source: string, filename: string, other: Scope['other'] = () => undefined): { program: Ast; scope: Scope } | undefined {
  const { program, errors } = parseSync(filename, source);
  if (errors.some((e) => e.severity === 'Error') && !(program as unknown as { body: unknown[] }).body.length) return undefined;
  const scope: Scope = { types: new Map(), variants: new Map(), values: new Map(), consts: new Map(), source, imports: new Map(), renamed: new Map(), all: [], other };
  for (const st of (program as unknown as { body: Ast[] }).body) {
    const d = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st['declaration'] : st;
    if (isAst(d)) {
      if (d.type === 'FunctionDeclaration' && nameOf(d['id'])) scope.values.set(nameOf(d['id'])!, d);
      if (d.type === 'VariableDeclaration') for (const v of d['declarations'] as Ast[]) if (nameOf(v['id']) && isAst(v['init'])) scope.values.set(nameOf(v['id'])!, v['init']);
      if (st.type === 'ExportDefaultDeclaration') { const n = nameOf(d) ?? nameOf(d['id']); if (n) scope.renamed.set('default', n); else scope.values.set('default', d); }
    }
    const from = nameOf(st['source']);
    if (from === undefined) {
      if (st.type === 'ExportNamedDeclaration') for (const sp of (st['specifiers'] as Ast[] | undefined) ?? []) {
        const [local, name] = [nameOf(sp['local']), nameOf(sp['exported'])];
        if (local && name && local !== name) scope.renamed.set(name, local);
      }
      continue;
    }
    if (st.type === 'ExportAllDeclaration') scope.all.push(from);
    // import { A as B } and export { A as B }: here it is B, there it is A.
    for (const sp of (st['specifiers'] as Ast[] | undefined) ?? []) {
      const [here, there] = st.type === 'ImportDeclaration' ? [nameOf(sp['local']), sp.type === 'ImportDefaultSpecifier' ? 'default' : nameOf(sp['imported'])] : [nameOf(sp['exported']), nameOf(sp['local'])];
      if (here && there) scope.imports.set(here, { from, name: there });
    }
  }
  walk(program, (n) => {
    if (n.type === 'TSInterfaceDeclaration' || n.type === 'TSTypeAliasDeclaration') scope.types.set(nameOf(n['id']) ?? '', n);
    if (n.type === 'VariableDeclarator' && isAst(n['init'])) { const v = readVariants(n['init']); if (v) scope.variants.set(nameOf(n['id']) ?? '', v); const c = readConstant(n['init']); if (c) scope.consts.set(nameOf(n['id']) ?? '', c); }
  });
  return { program: program as unknown as Ast, scope };
}

/** Unwraps forwardRef, memo and similar to the function inside. */
function unwrap(n: unknown): { fn: Ast | undefined; typeArgs: unknown[] } {
  let typeArgs: unknown[] = [];
  let cur = n;
  while (isAst(cur) && cur.type === 'CallExpression') {
    const t = (cur['typeArguments'] ?? cur['typeParameters']) as Ast | undefined;
    if (t && !typeArgs.length) typeArgs = t['params'] as unknown[];
    cur = (cur['arguments'] as unknown[])[0];
  }
  return { fn: isAst(cur) && /Function/.test(cur.type) ? cur : undefined, typeArgs };
}

/** The keys and values of a plain object or list. Nothing if a part of it is only known when it runs. */
function readConstant(init: Ast): { keys: string[]; values: string[] } | undefined {
  let [n, fixed]: [unknown, boolean] = [init, false];
  while (isAst(n) && (n.type === 'TSAsExpression' || n.type === 'TSSatisfiesExpression')) {
    const as = n['typeAnnotation'];
    fixed ||= n.type === 'TSAsExpression' && isAst(as) && as.type === 'TSTypeReference' && nameOf(as['typeName']) === 'const';
    n = n['expression'];
  }
  if (!isAst(n)) return undefined;
  const literals = (list: unknown[]) => (fixed && list.every((x) => isAst(x) && x.type === 'Literal') ? list.map((x) => nameOf(x)!) : []);
  if (n.type === 'ArrayExpression') return { keys: [], values: literals(n['elements'] as unknown[]) };
  if (n.type !== 'ObjectExpression') return undefined;
  const all = n['properties'] as Ast[];
  if (!all.every((p) => p.type === 'Property' && !p['computed'])) return undefined;
  return { keys: all.map((p) => nameOf(p['key'])!), values: literals(all.map((p) => p['value'])) };
}

type Scan = (file: string) => ReturnType<typeof scan>;
function reactComponents(source: string, file: string, scanned: Scan): ComponentInfo[] {
  const parsed = scanned(file);
  if (!parsed) return [];
  const { program, scope } = parsed;
  const locals = new Map<string, unknown>();
  // const Card: React.FC<CardProps> = ...
  const annotated = new Map<string, unknown>();
  const exported = new Map<string, 'named' | 'default'>();
  const declare = (d: unknown): string[] => {
    if (!isAst(d)) return [];
    if (d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') { const n = nameOf(d['id']); if (n) locals.set(n, d); return n ? [n] : []; }
    if (d.type === 'VariableDeclaration') return (d['declarations'] as Ast[]).flatMap((v) => { const n = nameOf(v['id']); if (n) { locals.set(n, v['init']); annotated.set(n, ((v['id'] as Ast)['typeAnnotation'] as Ast | undefined)?.['typeAnnotation']); } return n ? [n] : []; });
    return [];
  };
  for (const st of program['body'] as Ast[]) {
    if (st.type === 'ExportNamedDeclaration') {
      for (const n of declare(st['declaration'])) exported.set(n, 'named');
      if (!st['source']) for (const sp of (st['specifiers'] as Ast[] | undefined) ?? []) exported.set(nameOf(sp['local']) ?? '', nameOf(sp['exported']) === 'default' ? 'default' : 'named');
    } else if (st.type === 'ExportDefaultDeclaration') {
      const d = st['declaration'];
      const n = declare(d)[0] ?? nameOf(d) ?? (isAst(d) && d.type === 'CallExpression' ? nameOf((d['arguments'] as unknown[])[0]) : undefined);
      if (n) exported.set(n, 'default');
      else {
        const base = file.split('/').pop()!.replace(/\.\w+$/, '');
        const name = (base === 'index' ? file.split('/').at(-2) ?? base : base).replace(/(^|[-_.])(\w)/g, (_, _s, c: string) => c.toUpperCase());
        locals.set(name, d);
        exported.set(name, 'default');
      }
    } else declare(st);
  }
  const out: ComponentInfo[] = [];
  for (const [name, exportKind] of exported) {
    if (!/^[A-Z]/.test(name)) continue;
    const { fn, typeArgs } = unwrap(locals.get(name));
    const styled = !fn && isAst(locals.get(name)) && /^styled[.(]/.test(source.slice((locals.get(name) as Ast)['start'] as number, (locals.get(name) as Ast)['end'] as number));
    if (!styled && (!fn || !hasJsx(fn['body']))) continue;
    const props = new Map<string, Prop>();
    const param = (fn?.['params'] as Ast[] | undefined)?.[0];
    const ann = param?.['typeAnnotation'] as Ast | undefined;
    const fc = annotated.get(name);
    if (isAst(fc) && /^(React\.)?(FC|VFC|FunctionComponent|VoidFunctionComponent)$/.test(typeText(fc['typeName'], scope))) typeArgs.push(...((fc['typeArguments'] as Ast | undefined)?.['params'] as unknown[] | undefined ?? []));
    const typed = !!ann || typeArgs.length > 0;
    let open: Unread = ann ? propsOfType(ann['typeAnnotation'], scope, props) : !typed && (styled || (!!param && param.type !== 'ObjectPattern')) ? 2 : 0;
    // forwardRef<Element, Props>
    for (const t of typeArgs) if (!/Element$/.test(nameOf(isAst(t) && t['typeName']) ?? '')) open = most(open, propsOfType(t, scope, props));
    let children: boolean | null = props.has('children') ? true : null;
    if (param?.type === 'ObjectPattern') {
      let rest = false;
      for (const pr of param['properties'] as Ast[]) {
        if (pr.type === 'RestElement') { rest = true; if (!typed) open = 2; continue; }
        const n = nameOf(pr['key']);
        if (n && !props.has(n)) props.set(n, { name: n, optional: (isAst(pr['value']) && (pr['value'] as Ast).type === 'AssignmentPattern') || (typed && open === 1) ? true : null, values: scope.variants.size ? [...scope.variants.values()].flatMap((v) => v.get(n) ?? []) : [], type: null });
        if (n === 'children') children = true;
      }
      if (children === null) children = rest ? null : false;
    } else if (!param && !styled) children = false;
    props.delete('children');
    out.push({ name, file, exportKind, props: [...props.values()], openProps: open > 0, acceptsChildren: children, usages: 0 });
  }
  return out;
}

const pascal = (file: string) => {
  const parts = file.split('/');
  const base = parts.pop()!.replace(/\.\w+$/, '');
  return (/^index$/i.test(base) ? parts.pop() ?? base : base).replace(/(^|[-_.])(\w)/g, (_, _s, c: string) => c.toUpperCase());
};

function singleFileComponent(source: string, file: string, other: Scope['other']): ComponentInfo[] {
  // Routes are pages, not components to reuse.
  if (/(^|\/)\+(page|layout|error)\.svelte$|(^|\/)pages\//.test(file)) return [];
  const script = [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  const parsed = script ? scan(script, 'script.ts', other) : undefined;
  const props = new Map<string, Prop>();
  let open: Unread = 0;
  if (parsed) {
    walk(parsed.program, (n) => {
      if (n.type === 'CallExpression' && nameOf(n['callee']) === 'defineProps') {
        const t = (n['typeArguments'] ?? n['typeParameters']) as Ast | undefined;
        if (t) open = most(open, propsOfType((t['params'] as unknown[])[0], parsed.scope, props));
        const arg = (n['arguments'] as unknown[])[0];
        if (isAst(arg) && arg.type === 'ArrayExpression') for (const e of arg['elements'] as unknown[]) { const k = nameOf(e); if (k) props.set(k, { name: k, optional: true, values: [], type: null }); }
        if (isAst(arg) && arg.type === 'ObjectExpression') for (const e of arg['properties'] as Ast[]) { const k = nameOf(e['key']); if (k) props.set(k, { name: k, optional: true, values: [], type: null }); }
      }
      // Svelte 5: let { a, b }: Props = $props()
      if (n.type === 'VariableDeclarator' && isAst(n['init']) && nameOf((n['init'] as Ast)['callee']) === '$props' && isAst(n['id'])) {
        const id = n['id'] as Ast;
        open = most(open, propsOfType((id['typeAnnotation'] as Ast | undefined)?.['typeAnnotation'], parsed.scope, props));
        for (const pr of (id['properties'] as Ast[] | undefined) ?? []) { const k = nameOf(pr['key']); if (k && !props.has(k)) props.set(k, { name: k, optional: isAst(pr['value']) && (pr['value'] as Ast).type === 'AssignmentPattern' ? true : null, values: [], type: null }); }
      }
    });
    // Svelte 4: export let size: 'sm' | 'lg' = 'sm'
    if (file.endsWith('.svelte')) for (const st of parsed.program['body'] as Ast[]) {
      if (st.type !== 'ExportNamedDeclaration' || !isAst(st['declaration'])) continue;
      for (const d of ((st['declaration'] as Ast)['declarations'] as Ast[] | undefined) ?? []) {
        const k = nameOf(d['id']);
        const t = ((d['id'] as Ast)['typeAnnotation'] as Ast | undefined)?.['typeAnnotation'];
        if (k) props.set(k, { name: k, optional: d['init'] !== null, values: literalValues(t, parsed.scope), type: null });
      }
    }
  }
  const children = props.delete('children') || /<slot\b|{@render\s+children/.test(source);
  return [{ name: pascal(file), file, exportKind: 'default', props: [...props.values()], openProps: open > 0, acceptsChildren: children, usages: 0 }];
}

function angularComponents(source: string, file: string): ComponentInfo[] {
  if (!source.includes('@Component')) return [];
  const parsed = scan(source, file);
  const out: ComponentInfo[] = [];
  if (parsed) walk(parsed.program, (n) => {
    if (n.type !== 'ClassDeclaration' || !((n['decorators'] as Ast[] | undefined) ?? []).some((d) => isAst(d['expression']) && nameOf((d['expression'] as Ast)['callee']) === 'Component')) return;
    const props: Prop[] = [];
    for (const m of (n['body'] as Ast)['body'] as Ast[]) {
      const k = nameOf(m['key']);
      if (m.type !== 'PropertyDefinition' || !k) continue;
      const deco = ((m['decorators'] as Ast[] | undefined) ?? []).some((d) => nameOf(isAst(d['expression']) && (d['expression'] as Ast).type === 'CallExpression' ? (d['expression'] as Ast)['callee'] : d['expression']) === 'Input');
      const init = m['value'];
      const callee = isAst(init) && init.type === 'CallExpression' ? init['callee'] : undefined;
      const signal = nameOf(callee) === 'input' || (isAst(callee) && callee.type === 'MemberExpression' && nameOf(callee['object']) === 'input');
      if (!deco && !signal) continue;
      const t = signal ? (((init as Ast)['typeArguments'] as Ast | undefined)?.['params'] as unknown[] | undefined)?.[0] : (m['typeAnnotation'] as Ast | undefined)?.['typeAnnotation'];
      props.push({ name: k, optional: true, values: literalValues(t, parsed.scope), type: null });
    }
    out.push({ name: nameOf(n['id']) ?? pascal(file), file, exportKind: 'named', props, openProps: false, acceptsChildren: source.includes('<ng-content') ? true : null, usages: 0 });
  });
  return out;
}

/** Components of a project, and the custom elements of the packages it depends on. `home` is the folder of its app. */
export function findComponents(p: ProjectFiles, home = appFolder(p)): { components: ComponentInfo[]; unreadable: string[] } {
  const components: ComponentInfo[] = [];
  const unreadable: string[] = [];
  const resolve = importResolver(p);
  const scans = new Map<string, ReturnType<typeof scan>>();
  const otherOf = (from: string): Scope['other'] => (source) => {
    const file = resolve(from, source);
    if (!file || !/\.[jt]sx?$/.test(file)) return undefined;
    // A file with a mistake in it only hides the types it holds.
    try { return scanned(file)?.scope; } catch { return undefined; }
  };
  const scanned: Scan = (file) => {
    if (!scans.has(file)) scans.set(file, scan(p.read(file), file, otherOf(file)));
    return scans.get(file);
  };
  const code = p.matching(/\.([jt]sx?|vue|svelte|html)$/).filter((f) => !/\.(test|spec|stories|d)\.[jt]sx?$|(^|\/)__tests__\//.test(f));
  for (const f of code) {
    const src = p.read(f);
    try {
      if (/\.[jt]sx$/.test(f) || (f.endsWith('.js') && /<[A-Za-z]/.test(src) && /return\s*\(?\s*</.test(src))) components.push(...reactComponents(src, f, scanned));
      else if (/\.(vue|svelte)$/.test(f)) components.push(...singleFileComponent(src, f, otherOf(f)));
      else if (f.endsWith('.ts')) components.push(...angularComponents(src, f));
    } catch { unreadable.push(f); }
  }
  components.push(...packageElements(p, home));
  const tags = new Map<string, number>();
  const count = (t: string) => tags.set(t, (tags.get(t) ?? 0) + 1);
  for (const f of code) for (const m of p.read(f).matchAll(/<([A-Za-z][\w.-]*)/g)) count(m[1]!);
  const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  for (const c of components) {
    c.usages = tags.get(c.name) ?? 0;
    if (/\.vue$/.test(c.file)) c.usages += tags.get(kebab(c.name)) ?? 0;
    if (!c.element && /\.ts$/.test(c.file)) c.usages += tags.get(/selector:\s*["'`]([\w-]+)/.exec(p.read(c.file))?.[1] ?? '') ?? 0;
  }
  const used = new Set(components.filter((c) => c.element && c.usages > 0).map((c) => c.element!.package));
  for (const c of components) if (c.element) c.element.used = used.has(c.element.package);
  return { components, unreadable };
}
