import { parseSync } from 'oxc-parser';
import type { ProjectFiles } from './files.ts';

export interface Prop { name: string; optional: boolean; /** Allowed values, when the type is a union of literals. */ values: string[]; type: string | null }
export interface ComponentInfo {
  name: string;
  file: string;
  exportKind: 'named' | 'default';
  props: Prop[];
  /** Accepts children (or slots). `null` when that could not be told. */
  acceptsChildren: boolean | null;
  /** How often its tag appears in the project. */
  usages: number;
}

// The parser's tree is walked generically; only a few node types matter here.
type Ast = { type: string; [k: string]: unknown };
const isAst = (v: unknown): v is Ast => typeof v === 'object' && v !== null && typeof (v as Ast).type === 'string';
function walk(n: unknown, visit: (n: Ast) => boolean | void): void {
  if (Array.isArray(n)) { for (const c of n) walk(c, visit); return; }
  if (!isAst(n) || visit(n) === false) return;
  for (const [k, v] of Object.entries(n)) if (k !== 'type' && typeof v === 'object') walk(v, visit);
}
const nameOf = (n: unknown): string | undefined => {
  if (!isAst(n)) return undefined;
  if (n.type === 'Identifier' || n.type === 'JSXIdentifier') return n['name'] as string;
  if (n.type === 'Literal') return String(n['value']);
  return undefined;
};
const hasJsx = (n: unknown) => { let y = false; walk(n, (x) => { if (x.type === 'JSXElement' || x.type === 'JSXFragment') y = true; return !y; }); return y; };

interface Scope { types: Map<string, Ast>; variants: Map<string, Map<string, string[]>>; source: string }

function literalValues(t: unknown, s: Scope, depth = 0): string[] {
  if (!isAst(t) || depth > 5) return [];
  if (t.type === 'TSLiteralType') { const v = nameOf(t['literal']); return v === undefined ? [] : [v]; }
  if (t.type === 'TSBooleanKeyword') return ['true', 'false'];
  if (t.type === 'TSUnionType') {
    const parts = (t['types'] as unknown[]).filter((x) => !(isAst(x) && (x.type === 'TSUndefinedKeyword' || x.type === 'TSNullKeyword')));
    const all = parts.map((x) => literalValues(x, s, depth + 1));
    return all.every((v) => v.length) ? all.flat() : [];
  }
  if (t.type === 'TSTypeReference') { const d = s.types.get(nameOf(t['typeName']) ?? ''); return d?.type === 'TSTypeAliasDeclaration' ? literalValues(d['typeAnnotation'], s, depth + 1) : []; }
  return [];
}

function propsOfType(t: unknown, s: Scope, out: Map<string, Prop>, depth = 0): void {
  if (!isAst(t) || depth > 6) return;
  const members = (list: unknown[]) => {
    for (const m of list) {
      if (!isAst(m) || (m.type !== 'TSPropertySignature' && m.type !== 'TSMethodSignature')) continue;
      const name = nameOf(m['key']);
      const ann = isAst(m['typeAnnotation']) ? (m['typeAnnotation'] as Ast)['typeAnnotation'] : undefined;
      if (name && !out.has(name)) {
        const text = isAst(ann) ? s.source.slice(ann['start'] as number, ann['end'] as number).replace(/\s+/g, ' ').slice(0, 120) : null;
        out.set(name, { name, optional: m['optional'] === true, values: literalValues(ann, s), type: text });
      }
    }
  };
  switch (t.type) {
    case 'TSTypeLiteral': members(t['members'] as unknown[]); break;
    case 'TSInterfaceDeclaration':
      members((t['body'] as Ast)['body'] as unknown[]);
      for (const e of (t['extends'] as Ast[] | undefined) ?? []) propsOfType({ type: 'TSTypeReference', typeName: e['expression'], typeArguments: e['typeArguments'] ?? e['typeParameters'] }, s, out, depth + 1);
      break;
    case 'TSTypeAliasDeclaration': propsOfType(t['typeAnnotation'], s, out, depth + 1); break;
    case 'TSIntersectionType': for (const x of t['types'] as unknown[]) propsOfType(x, s, out, depth + 1); break;
    case 'TSParenthesizedType': propsOfType(t['typeAnnotation'], s, out, depth + 1); break;
    case 'TSTypeReference': {
      const name = nameOf(t['typeName']);
      const args = (((t['typeArguments'] ?? t['typeParameters']) as Ast | undefined)?.['params'] as unknown[] | undefined) ?? [];
      if (name === 'VariantProps') {
        const q = args[0];
        const table = isAst(q) && q.type === 'TSTypeQuery' ? s.variants.get(nameOf(q['exprName']) ?? '') : undefined;
        for (const [k, values] of table ?? []) if (!out.has(k)) out.set(k, { name: k, optional: true, values, type: null });
      } else if (name && s.types.has(name)) propsOfType(s.types.get(name), s, out, depth + 1);
      else if (name === 'PropsWithChildren') {
        out.set('children', { name: 'children', optional: true, values: [], type: 'ReactNode' });
        propsOfType(args[0], s, out, depth + 1);
      } else if (['Readonly', 'Partial', 'Required', 'Omit', 'Pick'].includes(name ?? '')) propsOfType(args[0], s, out, depth + 1);
      break;
    }
  }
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

function scan(source: string, filename: string): { program: Ast; scope: Scope } | undefined {
  const { program, errors } = parseSync(filename, source);
  if (errors.some((e) => e.severity === 'Error') && !(program as unknown as { body: unknown[] }).body.length) return undefined;
  const scope: Scope = { types: new Map(), variants: new Map(), source };
  walk(program, (n) => {
    if (n.type === 'TSInterfaceDeclaration' || n.type === 'TSTypeAliasDeclaration') scope.types.set(nameOf(n['id']) ?? '', n);
    if (n.type === 'VariableDeclarator' && isAst(n['init'])) { const v = readVariants(n['init']); if (v) scope.variants.set(nameOf(n['id']) ?? '', v); }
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

function reactComponents(source: string, file: string): ComponentInfo[] {
  const parsed = scan(source, file);
  if (!parsed) return [];
  const { program, scope } = parsed;
  const locals = new Map<string, unknown>();
  const exported = new Map<string, 'named' | 'default'>();
  const declare = (d: unknown): string[] => {
    if (!isAst(d)) return [];
    if (d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') { const n = nameOf(d['id']); if (n) locals.set(n, d); return n ? [n] : []; }
    if (d.type === 'VariableDeclaration') return (d['declarations'] as Ast[]).flatMap((v) => { const n = nameOf(v['id']); if (n) locals.set(n, v['init']); return n ? [n] : []; });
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
    if (ann) propsOfType(ann['typeAnnotation'], scope, props);
    // forwardRef<Element, Props>
    for (const t of typeArgs) propsOfType(t, scope, props);
    let children: boolean | null = props.has('children') ? true : null;
    if (param?.type === 'ObjectPattern') {
      let rest = false;
      for (const pr of param['properties'] as Ast[]) {
        if (pr.type === 'RestElement') { rest = true; continue; }
        const n = nameOf(pr['key']);
        if (n && !props.has(n)) props.set(n, { name: n, optional: isAst(pr['value']) && (pr['value'] as Ast).type === 'AssignmentPattern', values: scope.variants.size ? [...scope.variants.values()].flatMap((v) => v.get(n) ?? []) : [], type: null });
        if (n === 'children') children = true;
      }
      if (children === null) children = rest ? null : false;
    } else if (!param && !styled) children = false;
    props.delete('children');
    out.push({ name, file, exportKind, props: [...props.values()], acceptsChildren: children, usages: 0 });
  }
  return out;
}

const pascal = (file: string) => {
  const parts = file.split('/');
  const base = parts.pop()!.replace(/\.\w+$/, '');
  return (/^index$/i.test(base) ? parts.pop() ?? base : base).replace(/(^|[-_.])(\w)/g, (_, _s, c: string) => c.toUpperCase());
};

function singleFileComponent(source: string, file: string): ComponentInfo[] {
  // Routes are pages, not components to reuse.
  if (/(^|\/)\+(page|layout|error)\.svelte$|(^|\/)pages\//.test(file)) return [];
  const script = [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  const parsed = script ? scan(script, 'script.ts') : undefined;
  const props = new Map<string, Prop>();
  if (parsed) {
    walk(parsed.program, (n) => {
      if (n.type === 'CallExpression' && nameOf(n['callee']) === 'defineProps') {
        const t = (n['typeArguments'] ?? n['typeParameters']) as Ast | undefined;
        if (t) propsOfType((t['params'] as unknown[])[0], parsed.scope, props);
        const arg = (n['arguments'] as unknown[])[0];
        if (isAst(arg) && arg.type === 'ArrayExpression') for (const e of arg['elements'] as unknown[]) { const k = nameOf(e); if (k) props.set(k, { name: k, optional: true, values: [], type: null }); }
        if (isAst(arg) && arg.type === 'ObjectExpression') for (const e of arg['properties'] as Ast[]) { const k = nameOf(e['key']); if (k) props.set(k, { name: k, optional: true, values: [], type: null }); }
      }
      // Svelte 5: let { a, b }: Props = $props()
      if (n.type === 'VariableDeclarator' && isAst(n['init']) && nameOf((n['init'] as Ast)['callee']) === '$props' && isAst(n['id'])) {
        const id = n['id'] as Ast;
        propsOfType((id['typeAnnotation'] as Ast | undefined)?.['typeAnnotation'], parsed.scope, props);
        for (const pr of (id['properties'] as Ast[] | undefined) ?? []) { const k = nameOf(pr['key']); if (k && !props.has(k)) props.set(k, { name: k, optional: isAst(pr['value']) && (pr['value'] as Ast).type === 'AssignmentPattern', values: [], type: null }); }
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
  return [{ name: pascal(file), file, exportKind: 'default', props: [...props.values()], acceptsChildren: children, usages: 0 }];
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
    out.push({ name: nameOf(n['id']) ?? pascal(file), file, exportKind: 'named', props, acceptsChildren: source.includes('<ng-content') ? true : null, usages: 0 });
  });
  return out;
}

export function findComponents(p: ProjectFiles): { components: ComponentInfo[]; unreadable: string[] } {
  const components: ComponentInfo[] = [];
  const unreadable: string[] = [];
  const code = p.matching(/\.([jt]sx?|vue|svelte|html)$/).filter((f) => !/\.(test|spec|stories|d)\.[jt]sx?$|(^|\/)__tests__\//.test(f));
  for (const f of code) {
    const src = p.read(f);
    try {
      if (/\.[jt]sx$/.test(f) || (f.endsWith('.js') && /<[A-Za-z]/.test(src) && /return\s*\(?\s*</.test(src))) components.push(...reactComponents(src, f));
      else if (/\.(vue|svelte)$/.test(f)) components.push(...singleFileComponent(src, f));
      else if (f.endsWith('.ts')) components.push(...angularComponents(src, f));
    } catch { unreadable.push(f); }
  }
  const tags = new Map<string, number>();
  const count = (t: string) => tags.set(t, (tags.get(t) ?? 0) + 1);
  for (const f of code) for (const m of p.read(f).matchAll(/<([A-Za-z][\w.-]*)/g)) count(m[1]!);
  const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  for (const c of components) {
    c.usages = tags.get(c.name) ?? 0;
    if (/\.vue$/.test(c.file)) c.usages += tags.get(kebab(c.name)) ?? 0;
    if (/\.ts$/.test(c.file)) c.usages += tags.get(/selector:\s*["'`]([\w-]+)/.exec(p.read(c.file))?.[1] ?? '') ?? 0;
  }
  return { components, unreadable };
}
