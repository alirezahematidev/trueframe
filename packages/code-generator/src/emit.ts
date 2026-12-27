import { posix } from 'node:path';
import type { ElementNode } from './tree.ts';
import { assignClasses, moduleName, sorted, stylesheet, tailwindClass } from './styles.ts';

export type Dialect = 'react' | 'vue' | 'svelte' | 'html';
export type Styling = 'css-modules' | 'css' | 'tailwind';
export interface EmitInput { root: ElementNode; name: string; block: string; dir: string; dialect: Dialect; styling: Styling; typescript: boolean; tagNodes: boolean; /** Stylesheets of the project, for plain HTML pages. */ links?: string[]; language: { lang: string; dir: string } }
export interface EmittedFile { path: string; content: string }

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
function attrIn(dialect: Dialect, k: string, v: string): string {
  if (dialect === 'react') return /["&\\\n{}<>]/.test(v) ? `${k}={${JSON.stringify(v)}}` : `${k}="${v}"`;
  return `${k}="${dialect === 'svelte' ? attribute(v).replaceAll('{', '&#123;').replaceAll('}', '&#125;') : attribute(v)}"`;
}

export function importPath(fromDir: string, file: string): string {
  const rel = posix.relative(fromDir, file);
  return rel.startsWith('.') ? rel : `./${rel}`;
}

export function emit(o: EmitInput): { files: EmittedFile[]; componentFile: string } {
  const { dialect, styling } = o;
  const { classOf, rules } = assignClasses(o.root);
  const scoped = dialect === 'vue' || dialect === 'svelte';
  const cssName = (n: string) => (styling === 'css-modules' && !scoped ? moduleName(n) : scoped ? n : `${o.block}__${n}`);
  const imports = new Map<string, { name: string; file: string }>();

  const classAttr = (e: ElementNode): string | null => {
    if (!Object.keys(e.css).length) return null;
    if (styling === 'tailwind') return attrIn(dialect, dialect === 'react' ? 'className' : 'class', sorted(e.css).map(([k, v]) => tailwindClass(k, v)).join(' '));
    const name = cssName(classOf.get(e)!);
    if (dialect === 'react') return styling === 'css-modules' ? `className={styles.${name}}` : `className="${name}"`;
    return `class="${name}"`;
  };
  const print = (e: ElementNode | string, depth: number): string => {
    const pad = '  '.repeat(depth);
    if (typeof e === 'string') return pad + textIn(dialect, e);
    const tag = e.ids.length && o.tagNodes ? attrIn(dialect, 'data-pixelforge-node', e.ids.join(' ')) : null;
    if (e.component) {
      const c = e.component;
      imports.set(`${c.file}#${c.name}`, { name: c.name, file: c.file });
      const props = Object.entries(c.props).map(([k, v]) => {
        if (v === 'true') return k;
        if (v === 'false') return dialect === 'vue' ? `:${k}="false"` : `${k}={false}`;
        return attrIn(dialect, k, v);
      });
      const open = [c.name, ...props, tag].filter(Boolean).join(' ');
      return c.content === null ? `${pad}<${open} />` : `${pad}<${open}>${textIn(dialect, c.content)}</${c.name}>`;
    }
    const attrs = [classAttr(e), ...Object.entries(e.attrs).map(([k, v]) => attrIn(dialect, k, v)), tag].filter(Boolean).join(' ');
    const open = `<${e.tag}${attrs ? ` ${attrs}` : ''}`;
    if (e.tag === 'img') return `${pad}${open}${dialect === 'html' ? '>' : ' />'}`;
    if (!e.children.length) return dialect === 'react' ? `${pad}${open} />` : `${pad}${open}></${e.tag}>`;
    // Text stays on one line with its tags: line breaks around it would become spaces.
    if (e.children.some((c) => typeof c === 'string')) return `${pad}${open}>${e.children.map((c) => print(c, 0)).join('')}</${e.tag}>`;
    return `${pad}${open}>\n${e.children.map((c) => print(c, depth + 1)).join('\n')}\n${pad}</${e.tag}>`;
  };

  const css = styling === 'tailwind' ? null : stylesheet(rules, cssName);
  const componentImports = () => [...imports.values()].map((i) => {
    const file = importPath(o.dir, i.file);
    if (dialect !== 'react') return `import ${i.name} from '${file}';`;
    return `import { ${i.name} } from '${file.replace(/\.[jt]sx?$/, '').replace(/\/index$/, '')}';`;
  });
  const at = (f: string) => posix.join(o.dir, f);

  if (dialect === 'react') {
    const body = print(o.root, 2);
    const file = at(`${o.name}.${o.typescript ? 'tsx' : 'jsx'}`);
    const sheet = styling === 'css-modules' ? `${o.name}.module.css` : `${o.name}.css`;
    const head = [...componentImports(), ...(css ? [styling === 'css-modules' ? `import styles from './${sheet}';` : `import './${sheet}';`] : [])];
    const source = `${head.length ? `${head.join('\n')}\n\n` : ''}export function ${o.name}() {\n  return (\n${body}\n  );\n}\n`;
    return { componentFile: file, files: [{ path: file, content: source }, ...(css ? [{ path: at(sheet), content: css }] : [])] };
  }
  if (dialect === 'vue') {
    const body = print(o.root, 1);
    const script = componentImports();
    const source = `${script.length ? `<script setup${o.typescript ? ' lang="ts"' : ''}>\n${script.join('\n')}\n</script>\n\n` : ''}<template>\n${body}\n</template>\n${css ? `\n<style scoped>\n${css}</style>\n` : ''}`;
    return { componentFile: at(`${o.name}.vue`), files: [{ path: at(`${o.name}.vue`), content: source }] };
  }
  if (dialect === 'svelte') {
    const body = print(o.root, 0);
    const script = componentImports();
    const source = `${script.length ? `<script${o.typescript ? ' lang="ts"' : ''}>\n${script.map((l) => `  ${l}`).join('\n')}\n</script>\n\n` : ''}${body}\n${css ? `\n<style>\n${css.replace(/^(?=.)/gm, '  ')}</style>\n` : ''}`;
    return { componentFile: at(`${o.name}.svelte`), files: [{ path: at(`${o.name}.svelte`), content: source }] };
  }
  const file = at(`${o.block}.html`);
  const source = `<!doctype html>\n<html lang="${o.language.lang}" dir="${o.language.dir}">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>${html(o.name)}</title>\n${(o.links ?? []).map((l) => `  <link rel="stylesheet" href="${attribute(l)}">\n`).join('')}  <link rel="stylesheet" href="./${o.block}.css">\n</head>\n<body>\n${print(o.root, 1)}\n</body>\n</html>\n`;
  return { componentFile: file, files: [{ path: file, content: source }, { path: at(`${o.block}.css`), content: `body {\n  margin: 0;\n}\n\n${css}` }] };
}
