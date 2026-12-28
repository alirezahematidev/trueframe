import { posix } from 'node:path';
import { fileName } from './names.ts';
import { importFrom, type Conventions, type TailwindTheme } from '@pixelforge/project-analyzer';
import type { ElementNode, Reuse } from './tree.ts';
import { assignClasses, moduleName, stylesheet } from './styles.ts';
import { stateClasses, tailwindClasses } from './tailwind.ts';
import type { Act } from './tree.ts';

export type Dialect = 'react' | 'vue' | 'svelte' | 'html';
export type Styling = 'css-modules' | 'css' | 'tailwind';
export interface EmitInput { root: ElementNode; name: string; block: string; dir: string; dialect: Dialect; styling: Styling; typescript: boolean; tagNodes: boolean; /** Stylesheets of the project, for plain HTML pages. */ links?: string[]; language: { lang: string; dir: string };
  /** How the project writes its components. */
  conventions?: Conventions | undefined; theme?: TailwindTheme | null | undefined;
  /** `class` instead of `className` on custom elements, which React needed before version 19. */
  plainClass?: boolean | undefined;
  /** Next.js draws on the server unless a file says that it reacts to people. */
  client?: boolean | undefined;
  /** Svelte 5 has another notation for state and events. */
  runes?: boolean | undefined;
}
export const PLAIN: Conventions = { quote: "'", attributeQuote: '"', semicolons: true, indent: '  ', exportKind: 'named', layout: 'file', fileCase: 'pascal', aliases: [] };
export interface EmittedFile { path: string; content: string }
/** What the component tells the page around it, by the name of the prop. */
export const EVENTS = { navigate: { prop: 'onNavigate', value: 'to' }, open: { prop: 'onOpen', value: 'what' }, close: { prop: 'onClose', value: null } } as const;
type Event = keyof typeof EVENTS;

/** Text of a design inside of code: whatever it contains, it stays one string in every language here. */
const literal = (s: string, q: string) => `${q}${s.replace(/[^\p{L}\p{N} .,:;!?()/_-]/gu, (c) => [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join(''))}${q}`;

const html = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const attribute = (s: string) => html(s).replaceAll('"', '&quot;');
/** Design text is untrusted: whatever it contains must stay text in the target language. */
function textIn(dialect: Dialect, s: string): string {
  if (dialect === 'react') return /[{}<>&\n]|^\s|\s$|\s\s/.test(s) ? `{${JSON.stringify(s).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')}}` : s;
  const t = html(s);
  if (dialect === 'svelte') return t.replace(/[{}]/g, (c) => (c === '{' ? '&#123;' : '&#125;'));
  // Vue has no escape for {{ }}, but splitting the braces keeps them from pairing.
  if (dialect === 'vue') return t.replaceAll('{', '&#123;').replaceAll('}', '&#125;');
  return t;
}
function attrIn(dialect: Dialect, k: string, v: string, quote: '"' | "'" = '"'): string {
  if (dialect === 'react') return /["&\\\n{}<>]/.test(v) || v.includes(quote) ? `${k}={${JSON.stringify(v)}}` : `${k}=${quote}${v}${quote}`;
  return `${k}="${dialect === 'svelte' ? attribute(v).replaceAll('{', '&#123;').replaceAll('}', '&#125;') : attribute(v)}"`;
}

/** Names the layer an element was made from, so that a comparison can tell which one is wrong. */
export const MARKER = 'data-pixelforge-node';
/** The same source without those names, which are only needed until the comparison is done. */
export const withoutMarkers = (source: string): string => source.replace(new RegExp(`\\s+${MARKER}=(?:"[^"]*"|'[^']*')`, 'g'), '');

export function importPath(fromDir: string, file: string): string {
  const rel = posix.relative(fromDir, file);
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/** For a plain page, which has no framework to do it. */
const CLICKS = `// What a click does is in data-click. "navigate", "open" and "close" are events on the document, for the site to act on.
for (const element of document.querySelectorAll('[data-click]')) {
  element.addEventListener('click', () => {
    for (const [action, value = null] of JSON.parse(element.dataset.click)) {
      if (action === 'back') history.back();
      else if (action === 'toggle' || action === 'set') {
        const owner = element.closest('[data-on]');
        const on = String(action === 'set' || owner.dataset.on !== 'true');
        owner.dataset.on = on;
        if (element.hasAttribute('aria-pressed')) element.setAttribute('aria-pressed', on);
      } else element.dispatchEvent(new CustomEvent(action, { bubbles: true, detail: value }));
    }
  });
}
`;

export function emit(o: EmitInput): { files: EmittedFile[]; componentFile: string; events: Event[] } {
  const { dialect, styling } = o;
  const c = o.conventions ?? PLAIN;
  const [q, end] = [c.quote, c.semicolons || dialect !== 'react' ? ';' : ''];
  const attr = (k: string, v: string) => attrIn(dialect, k, v, c.attributeQuote);
  const base = fileName(o.name, c.fileCase);
  const folder = dialect === 'react' && c.layout !== 'file' ? posix.join(o.dir, base) : o.dir;
  const { classOf, rules, states } = assignClasses(o.root);
  const all: ElementNode[] = [];
  const collect = (e: ElementNode) => { all.push(e); for (const c of e.children) if (typeof c === 'object') collect(c); };
  collect(o.root);
  const acts = all.flatMap((e) => e.acts ?? []);
  const events = (Object.keys(EVENTS) as Event[]).filter((k) => acts.some((a) => a.kind === 'call' && a.event === k));
  const flags = [...new Set(all.flatMap((e) => e.switches ?? []))];
  const setter = (s: string) => `set${s[0]!.toUpperCase()}${s.slice(1)}`;
  const scoped = dialect === 'vue' || dialect === 'svelte';
  const cssName = (n: string) => (scoped ? n : styling === 'css' ? `${o.block}__${n}` : moduleName(n));
  const imports = new Map<string, { name: string; as: string; file: string; isDefault: boolean }>();
  /** What defines the custom elements in use. */
  const elements = new Set<string>();
  // Two files may each have a Card, and the new component may be called like one it uses.
  const localName = (c: Reuse) => {
    const id = `${c.file}#${c.name}`;
    const known = imports.get(id);
    if (known) return known.as;
    const used = new Set([o.name, ...[...imports.values()].map((i) => i.as)]);
    let as = c.name;
    for (let i = 2; used.has(as); i++) as = `${c.name}${i}`;
    imports.set(id, { name: c.name, as, file: c.file, isDefault: c.isDefault });
    return as;
  };

  const classAttr = (e: ElementNode): string | null => {
    if (!classOf.has(e)) return null;
    const key = dialect === 'react' && !(e.component?.element && o.plainClass) ? 'className' : 'class';
    if (styling === 'tailwind') {
      const own = tailwindClasses(e.css, o.theme ?? null, e.tag);
      const group = groups.get(e);
      const list = [...(group ? [group] : []), ...own, ...(e.states ?? []).flatMap((s) => stateClasses(s.css, o.theme ?? null, s.of ? `group-${WHEN[s.when]}${groups.get(s.of)!.slice(5)}` : WHEN[s.when]))];
      if (!e.keyframes) return list.length ? attr(key, list.join(' ')) : null;
      // Keyframes have no class of their own in Tailwind, so they are in a small stylesheet next to it.
      const name = cssName(classOf.get(e)!);
      return dialect === 'react' ? `${key}={\`\${styles.${name}}${list.map((x) => ` ${x}`).join('')}\`}` : attr(key, [name, ...list].join(' '));
    }
    const name = cssName(classOf.get(e)!);
    return dialect === 'react' && styling === 'css-modules' ? `${key}={styles.${name}}` : attr(key, name);
  };
  /** What a click does, as the language of the project writes it. */
  const handler = (list: Act[]): string => {
    const inMarkup = dialect === 'react' ? q : "'";
    const said = list.flatMap((a) => {
      if (a.kind === 'back') return ['history.back()'];
      if (a.kind === 'toggle') return [dialect === 'react' ? `${setter(a.state)}(${a.once ? 'true' : `!${a.state}`})` : `${a.state} = ${a.once ? 'true' : `!${a.state}`}`];
      if (a.kind !== 'call') return [];
      const value = a.value === null ? '' : literal(a.value, inMarkup);
      return [dialect === 'vue' ? `$emit('${a.event}'${value ? `, ${value}` : ''})` : `${EVENTS[a.event].prop}?.(${value})`];
    });
    if (dialect === 'vue') return said.map((s) => (s === 'history.back()' ? 'back()' : s)).join('; ');
    return `() => ${said.length === 1 ? (/ = /.test(said[0]!) ? `(${said[0]})` : said[0]) : `{ ${said.join('; ')}; }`}`;
  };
  const reactions = (e: ElementNode): string[] => {
    const out: string[] = [];
    const list = (e.acts ?? []).filter((a) => a.kind !== 'link' && a.kind !== 'scroll');
    const toggle = list.find((a) => a.kind === 'toggle' && !a.once) as Extract<Act, { kind: 'toggle' }> | undefined;
    const bound = (k: string, name: string) => (dialect === 'react' || dialect === 'svelte' ? `${k}={${name}}` : dialect === 'vue' ? `:${k}="${name}"` : `${k}="false"`);
    if (e.switches) out.push(bound('data-on', e.switches));
    if (toggle && e.tag === 'button') out.push(bound('aria-pressed', toggle.state));
    if (!list.length) return out;
    if (dialect === 'html') return [...out, attr('data-click', JSON.stringify(list.map((a) => (a.kind === 'toggle' ? [a.once ? 'set' : 'toggle'] : a.kind === 'call' ? [a.event, a.value] : [a.kind]))))];
    const code = handler(list);
    return [...out, dialect === 'react' ? `onClick={${code}}` : dialect === 'vue' ? `@click="${code}"` : `${o.runes === false ? 'on:click' : 'onclick'}={${code}}`];
  };
  const WHEN = { hover: 'hover', active: 'active', on: 'data-[on=true]' } as const;
  /** Elements that others look to for their state. Where one is inside another, each needs a name. */
  const groups = new Map<ElementNode, string>();
  if (styling === 'tailwind') {
    const anchors = new Set(all.flatMap((e) => (e.states ?? []).flatMap((s) => s.of ?? [])));
    const within = (e: ElementNode, seen: ElementNode[]): void => { const own = anchors.has(e) ? [...seen, e] : seen; if (own.length > 1 && own !== seen) for (const g of own) groups.set(g, `group/${classOf.get(g)!}`); for (const c of e.children) if (typeof c === 'object') within(c, own); };
    for (const a of anchors) groups.set(a, 'group');
    within(o.root, []);
  }

  const print = (e: ElementNode | string, depth: number): string => {
    const pad = c.indent.repeat(depth);
    if (typeof e === 'string') return pad + textIn(dialect, e);
    const tag = e.ids.length && o.tagNodes ? attr(MARKER, e.ids.join(' ')) : null;
    const kit = e.component?.element;
    if (kit) elements.add(e.component!.file);
    if (e.component && !kit) {
      const c = e.component;
      const name = localName(c);
      const props = Object.entries(c.props).map(([k, v]) => {
        if (v === 'true') return k;
        if (c.numbers.includes(k)) return dialect === 'vue' ? `:${k}="${v}"` : `${k}={${v}}`;
        if (v === 'false') return dialect === 'vue' ? `:${k}="false"` : `${k}={false}`;
        return attr(k, v);
      });
      const open = [name, classAttr(e), ...props, ...reactions(e), tag].filter(Boolean).join(' ');
      return c.content === null ? `${pad}<${open} />` : `${pad}<${open}>${textIn(dialect, c.content)}</${name}>`;
    }
    const attrs = [classAttr(e), ...Object.entries(e.attrs).map(([k, v]) => (kit && v === 'true' ? k : attr(k === 'for' && dialect === 'react' ? 'htmlFor' : k, v))), ...reactions(e), tag].filter(Boolean).join(' ');
    const open = `<${e.tag}${attrs ? ` ${attrs}` : ''}`;
    if (e.tag === 'img') return `${pad}${open}${dialect === 'html' ? '>' : ' />'}`;
    // A custom element is never closed by itself in HTML, so it is not written that way anywhere.
    if (!e.children.length) return dialect === 'react' && !kit ? `${pad}${open} />` : `${pad}${open}></${e.tag}>`;
    // Text stays on one line with its tags: line breaks around it would become spaces.
    if (e.children.some((c) => typeof c === 'string')) return `${pad}${open}>${e.children.map((c) => print(c, 0)).join('')}</${e.tag}>`;
    return `${pad}${open}>\n${e.children.map((c) => print(c, depth + 1)).join('\n')}\n${pad}</${e.tag}>`;
  };

  const moving = rules.filter((r) => r.keyframes);
  const css = styling !== 'tailwind' ? stylesheet(rules, cssName, states) : moving.length ? stylesheet(moving.map((r) => ({ ...r, css: {} })), cssName) : null;
  const componentImports = () => [...[...elements].sort().map((f) => `import ${q}${f}${q}${end}`), ...[...imports.values()].map((i) => {
    const file = importFrom(c, folder, i.file);
    if (dialect !== 'react') return `import ${i.as} from ${q}${file}${q}${end}`;
    return `import ${i.isDefault ? i.as : `{ ${i.as === i.name ? i.name : `${i.name} as ${i.as}`} }`} from ${q}${file.replace(/\.[jt]sx?$/, '').replace(/\/index$/, '')}${q}${end}`;
  })];
  const at = (f: string) => posix.join(folder, f);

  if (dialect === 'react') {
    const body = print(o.root, 2);
    const file = at(`${c.layout === 'index' ? 'index' : base}.${o.typescript ? 'tsx' : 'jsx'}`);
    const modules = styling !== 'css';
    const sheet = modules ? `${base}.module.css` : `${base}.css`;
    const head = [...(flags.length ? [`import { useState } from ${q}react${q}${end}`] : []), ...componentImports(), ...(css ? [modules ? `import styles from ${q}./${sheet}${q}${end}` : `import ${q}./${sheet}${q}${end}`] : [])];
    const reacts = flags.length > 0 || acts.some((a) => a.kind !== 'link' && a.kind !== 'scroll');
    const props = events.map((k) => EVENTS[k]);
    const types = o.typescript && props.length ? `interface ${o.name}Props {\n${props.map((p) => `${c.indent}${p.prop}?: (${p.value ? `${p.value}: string` : ''}) => void${end}`).join('\n')}\n}\n\n` : '';
    const given = props.length ? `{ ${props.map((p) => p.prop).join(', ')} }${o.typescript ? `: ${o.name}Props` : ''}` : '';
    const source = `${reacts && o.client ? `${q}use client${q}${end}\n\n` : ''}${head.length ? `${head.join('\n')}\n\n` : ''}${types}export ${c.exportKind === 'default' ? 'default ' : ''}function ${o.name}(${given}) {\n${flags.map((s) => `${c.indent}const [${s}, ${setter(s)}] = useState(false)${end}\n`).join('')}${flags.length ? '\n' : ''}${c.indent}return (\n${body}\n${c.indent})${end}\n}\n`;
    return { componentFile: file, events, files: [{ path: file, content: source }, ...(css ? [{ path: at(sheet), content: css }] : [])] };
  }
  if (dialect === 'vue') {
    const body = print(o.root, 1);
    const back = acts.some((a) => a.kind === 'back') ? [`const back = () => history.back()${end}`] : [];
    const script = [...(flags.length ? [`import { ref } from ${q}vue${q}${end}`] : []), ...componentImports(), ...(events.length ? ['', `defineEmits([${events.map((e) => `${q}${e}${q}`).join(', ')}])${end}`] : []), ...(flags.length || back.length ? [''] : []), ...flags.map((s) => `const ${s} = ref(false)${end}`), ...back].filter((l, i) => l || i > 0);
    const source = `${script.length ? `<script setup${o.typescript ? ' lang="ts"' : ''}>\n${script.join('\n')}\n</script>\n\n` : ''}<template>\n${body}\n</template>\n${css ? `\n<style scoped>\n${css}</style>\n` : ''}`;
    return { componentFile: at(`${base}.vue`), events, files: [{ path: at(`${base}.vue`), content: source }] };
  }
  if (dialect === 'svelte') {
    const body = print(o.root, 0);
    const props = events.map((k) => EVENTS[k]);
    const type = (p: (typeof props)[number]) => `(${p.value ? `${p.value}: string` : ''}) => void`;
    const given = !props.length ? [] : o.runes === false ? props.map((p) => `export let ${p.prop}${o.typescript ? `: (${type(p)}) | undefined` : ''} = undefined;`)
      : [`let { ${props.map((p) => p.prop).join(', ')} }${o.typescript ? `: { ${props.map((p) => `${p.prop}?: ${type(p)}`).join('; ')} }` : ''} = $props();`];
    const script = [...componentImports(), ...given, ...flags.map((s) => `let ${s} = ${o.runes === false ? 'false' : '$state(false)'};`)];
    const source = `${script.length ? `<script${o.typescript ? ' lang="ts"' : ''}>\n${script.map((l) => `  ${l}`).join('\n')}\n</script>\n\n` : ''}${body}\n${css ? `\n<style>\n${css.replace(/^(?=.)/gm, '  ')}</style>\n` : ''}`;
    return { componentFile: at(`${base}.svelte`), events, files: [{ path: at(`${base}.svelte`), content: source }] };
  }
  const file = at(`${o.block}.html`);
  const clicks = acts.some((a) => a.kind !== 'link' && a.kind !== 'scroll');
  const source = `<!doctype html>\n<html lang="${o.language.lang}" dir="${o.language.dir}">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>${html(o.name)}</title>\n${(o.links ?? []).map((l) => `  <link rel="stylesheet" href="${attribute(l)}">\n`).join('')}  <link rel="stylesheet" href="./${o.block}.css">\n${clicks ? `  <script src="./${o.block}.js" defer></script>\n` : ''}</head>\n<body>\n${print(o.root, 1)}\n</body>\n</html>\n`;
  return { componentFile: file, events, files: [{ path: file, content: source }, { path: at(`${o.block}.css`), content: `body {\n  margin: 0;\n}\n\n${css}` }, ...(clicks ? [{ path: at(`${o.block}.js`), content: CLICKS }] : [])] };
}
