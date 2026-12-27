import { posix } from 'node:path';
import type { GraphClient, TokensReport } from '@pixelforge/core-client';
import { matchComponent, matchTokens, type ComponentInfo, type ProjectFiles, type ProjectProfile, type ProjectToken } from '@pixelforge/project-analyzer';
import { PixelForgeError, type DesignNode } from '@pixelforge/shared-types';
import { emit, importPath, type Dialect, type EmittedFile, type Styling } from './emit.ts';
import { kebab, pascal } from './names.ts';
import { assetsNeeded, buildTree, loadNodes, type AssetFile, type AssetNeed, type Decision, type ElementNode } from './tree.ts';

export type { Decision, AssetNeed, AssetFile, Css, ElementNode } from './tree.ts';
export type { Dialect, Styling, EmittedFile } from './emit.ts';
export { buildTree, loadNodes, splitLayers } from './tree.ts';
export { tailwindClass } from './styles.ts';
export { emit } from './emit.ts';
export { kebab, pascal } from './names.ts';

export interface GenerateInput {
  graph: GraphClient;
  nodeId: string;
  files: ProjectFiles;
  profile: ProjectProfile;
  components: ComponentInfo[];
  tokens: ProjectToken[];
  tokenReport: TokensReport;
  mappings: Map<string, Record<string, unknown>>;
  /** Exports the files the page needs. `ext` and size come from the bytes, not from a guess. */
  exportAssets: (needs: AssetNeed[]) => Promise<Map<string, { artifactId: string; ext: string; width: number | null; height: number | null }>>;
  name?: string | undefined;
  directory?: string | undefined;
  styling?: Styling | undefined;
  /** `data-pixelforge-node` attributes, which let comparisons name the wrong element. */
  tagNodes?: boolean | undefined;
}
export interface Generated {
  component: string;
  componentFile: string;
  dialect: Dialect;
  styling: Styling;
  files: EmittedFile[];
  assets: { path: string; artifactId: string; reference: string }[];
  /** Files that show the component by itself. Not part of the result; remove them afterwards. */
  preview: { files: EmittedFile[]; path: string } | null;
  rootSelector: string;
  reused: { nodeId: string; component: string; file: string; props: Record<string, string> }[];
  decisions: Decision[];
  notes: string[];
}

const DIALECTS: Record<string, Dialect> = { React: 'react', 'Next.js': 'react', Remix: 'react', Vue: 'vue', Nuxt: 'vue', Svelte: 'svelte', SvelteKit: 'svelte', HTML: 'html' };
const keyOf = (n: DesignNode) => n.component?.componentSetId ?? n.component?.componentId ?? n.id;

/** Follows the styling a project already uses. */
export function chooseStyling(profile: ProjectProfile, dialect: Dialect): { styling: Styling; reason: string } {
  const has = (re: RegExp) => profile.styling.find((s) => re.test(s.value));
  if (dialect === 'html') return { styling: 'css', reason: 'plain HTML' };
  const tailwind = has(/^Tailwind/);
  if (tailwind) return { styling: 'tailwind', reason: `the project uses ${tailwind.value}` };
  if (dialect !== 'react') return { styling: 'css', reason: 'scoped styles belong in the component file here' };
  const mod = has(/^CSS Modules/);
  if (mod) return { styling: 'css-modules', reason: `the project uses CSS Modules (${mod.evidence})` };
  const other = has(/styled-components|Emotion|vanilla-extract|UnoCSS|Panda/);
  if (other) return { styling: 'css-modules', reason: `the project uses ${other.value}, which is not generated; CSS Modules were used instead` };
  return has(/Plain CSS|CSS variables|Sass/) && profile.framework?.name !== 'Next.js' ? { styling: 'css', reason: 'the project uses plain stylesheets' } : { styling: 'css-modules', reason: 'the project has no styling convention yet' };
}

export async function generate(o: GenerateInput): Promise<Generated> {
  const { graph, profile, files } = o;
  const dialect = DIALECTS[profile.framework?.name ?? ''];
  if (!dialect) throw new PixelForgeError('framework_not_supported', `Code generation does not support ${profile.framework?.name ?? 'an unknown framework'}`, `Supported: ${Object.keys(DIALECTS).join(', ')}. Write the code from design_get_normalized_tree instead.`);
  const nodes = await loadNodes(graph, o.nodeId);
  const root = nodes.get(o.nodeId)!;
  const typescript = profile.language.value === 'typescript';
  const chosen = o.styling ? { styling: o.styling, reason: 'requested' } : chooseStyling(profile, dialect);
  if (chosen.styling === 'tailwind' && !profile.styling.some((s) => s.value.startsWith('Tailwind'))) throw new PixelForgeError('styling_not_available', 'The project does not use Tailwind CSS');
  const styling = dialect !== 'react' && chosen.styling === 'css-modules' ? 'css' : chosen.styling;
  const decisions: Decision[] = [{ nodeId: root.id, choice: `styling: ${styling}`, reason: chosen.reason, confidence: 0.9 }];
  const notes: string[] = [];

  // Existing components replace instances only where the match leaves no doubt.
  const reuse = new Map<string, NonNullable<ElementNode['component']>>();
  for (const n of nodes.values()) {
    if (n.nodeType !== 'INSTANCE' || !n.effectiveVisible || n.id === root.id) continue;
    const [a, b] = matchComponent(n, o.components, o.mappings.get(keyOf(n)));
    if (!a || !(a.source === 'manual' || (a.score >= 0.6 && a.score - (b?.score ?? 0) >= 0.1))) continue;
    const info = o.components.find((c) => c.name === a.component && c.file === a.file);
    const missing = info?.props.filter((p) => !p.optional && !(p.name in a.mappedProps) && p.name !== 'children') ?? [];
    if (missing.length) { notes.push(`${n.id}: ${a.component} fits, but its required ${missing.map((p) => p.name).join(', ')} could not be told from the design, so the markup was generated instead.`); continue; }
    if (dialect === 'react' && info?.exportKind === 'default') { notes.push(`${n.id}: ${a.component} is a default export; its import was left to you and the markup was generated instead.`); continue; }
    const texts = [...nodes.values()].filter((t) => t.typography && t.effectiveVisible && isInside(t, n.id, nodes));
    const content = info?.acceptsChildren === false || texts.length !== 1 ? null : texts[0]!.typography!.characters;
    if (texts.length > 1 || (texts.length === 1 && content === null && !Object.values(a.mappedProps).includes(texts[0]!.typography!.characters))) { notes.push(`${n.id}: ${a.component} fits, but not all of its text could be passed to it, so the markup was generated instead.`); continue; }
    reuse.set(n.id, { name: a.component, file: a.file, props: a.mappedProps, content });
    decisions.push({ nodeId: n.id, choice: `<${a.component}>`, reason: a.reasons.join('; '), confidence: a.score });
  }

  const matched = matchTokens(o.tokenReport, o.tokens).filter((t) => t.status === 'matched' && t.token?.name.startsWith('--') && t.token.value);
  const tokens = new Map(matched.map((t) => [t.figma.id, { variable: t.token!.name, value: t.token!.value! }]));

  const component = pascal(o.name ?? root.name, 'Frame');
  const block = kebab(o.name ?? root.name, 'frame');
  const dir = o.directory ?? profile.directories.components[0] ?? (dialect === 'html' ? '' : profile.framework?.name === 'SvelteKit' ? 'src/lib/components' : profile.framework?.name === 'Nuxt' && files.has('app') ? 'app/components' : files.has('src') ? 'src/components' : 'components');
  const publicDir = profile.framework?.name === 'SvelteKit' ? 'static' : 'public';
  const assetDir = dialect === 'html' ? posix.join(dir, 'assets', block) : posix.join(publicDir, 'images', block);
  const needs = assetsNeeded(nodes, root.id, new Set(reuse.keys()));
  const exported = needs.length ? await o.exportAssets(needs) : new Map<string, never>();
  const taken = new Map<string, string>();
  const assets: Generated['assets'] = [];
  const urls = new Map<string, AssetFile>();
  for (const need of needs) {
    const e = exported.get(need.reference);
    if (!e) continue;
    let file = '';
    for (let i = 1; !file || (taken.has(file) && taken.get(file) !== e.artifactId); i++) file = `${kebab(need.name, need.kind === 'image' ? 'image' : 'icon')}${i > 1 ? `-${i}` : ''}.${e.ext}`;
    if (!taken.has(file)) assets.push({ path: posix.join(assetDir, file), artifactId: e.artifactId, reference: need.reference });
    taken.set(file, e.artifactId);
    urls.set(need.reference, { url: dialect === 'html' ? `./assets/${block}/${file}` : `/images/${block}/${file}`, width: e.width, height: e.height });
  }

  const tree = await buildTree({ graph, rootId: root.id, assets: urls, reuse, tokens, documentDirection: profile.direction?.value }, nodes);
  const written = [...nodes.values()].filter((n) => n.effectiveVisible).map((n) => n.typography?.characters ?? '').join(' ');
  const language = pageLanguage(written);
  if (dialect === 'html' && language.lang !== 'en') decisions.push({ nodeId: root.id, choice: `lang="${language.lang}"`, reason: 'recognised by its letters', confidence: 0.7 });
  const links = dialect === 'html' ? projectStylesheets(files, dir, `${block}.html`) : [];
  if (links.length) decisions.push({ nodeId: root.id, choice: `also loads ${links.join(', ')}`, reason: "the project's pages load it, and it may hold fonts and variables", confidence: 0.7 });
  const out = emit({ root: tree.root, name: component, block, dir, dialect, styling, typescript, tagNodes: o.tagNodes ?? true, language, links });
  const preview = previewFor(profile, files, dialect, component, out.componentFile, typescript, language);
  if (!preview) notes.push('No preview page can be made for this project; show the component on one of its pages to compare it.');
  return {
    component, componentFile: out.componentFile, dialect, styling, files: out.files, assets, preview, rootSelector: `[data-pixelforge-node~="${root.id}"]`,
    reused: [...reuse].map(([nodeId, r]) => ({ nodeId, component: r.name, file: r.file, props: r.props })), decisions: [...decisions, ...tree.decisions], notes: [...notes, ...tree.notes],
  };
}
/** What the project's main page loads, as seen from `dir`. */
function projectStylesheets(files: ProjectFiles, dir: string, self: string): string[] {
  const pages = files.matching(/\.html?$/).filter((f) => posix.basename(f) !== self);
  const main = pages.find((f) => f === 'index.html') ?? pages.find((f) => !f.includes('/'));
  if (!main) return [];
  return [...files.read(main).matchAll(/<link\b[^>]*>/g)].flatMap(([tag]) => {
    const href = /\bhref="([^"]+)"/.exec(tag)?.[1];
    if (!href || !/\brel="stylesheet"/.test(tag)) return [];
    if (/^(https?:)?\/\/|^\//.test(href)) return [href];
    const file = posix.join(posix.dirname(main), href);
    return posix.basename(file) === self.replace(/html$/, 'css') || !files.has(file) ? [] : [importPath(dir, file)];
  });
}
/** Only the letters are known. Persian uses four that Arabic does not. */
function pageLanguage(text: string): { lang: string; dir: string } {
  if (/[\u0590-\u05ff]/.test(text)) return { lang: 'he', dir: 'rtl' };
  if (/[\u0600-\u06ff]/.test(text)) return { lang: /[\u067e\u0686\u0698\u06af\u06cc\u06a9]/.test(text) ? 'fa' : 'ar', dir: 'rtl' };
  return { lang: 'en', dir: 'ltr' };
}
function isInside(n: DesignNode, ancestor: string, nodes: Map<string, DesignNode>): boolean {
  for (let p = n.parentId; p; p = nodes.get(p)?.parentId ?? null) if (p === ancestor) return true;
  return false;
}

export const PREVIEW_DIR = 'pixelforge-preview';
/** A page with only the component on it, using the project's global styles and fonts. */
function previewFor(profile: ProjectProfile, files: ProjectFiles, dialect: Dialect, name: string, file: string, typescript: boolean, l: { lang: string; dir: string }): Generated['preview'] {
  const framework = profile.framework?.name;
  if (dialect === 'html') return { files: [], path: `/${file}` };
  const bare = (f: string) => f.replace(/\.[jt]sx?$/, '');
  if (framework === 'Next.js') {
    const app = ['src/app', 'app'].find((d) => files.has(d));
    if (app) return { path: `/${PREVIEW_DIR}`, files: [{ path: `${app}/${PREVIEW_DIR}/page.${typescript ? 'tsx' : 'jsx'}`, content: `import { ${name} } from '${bare(importPath(`${app}/${PREVIEW_DIR}`, file))}';\n\nexport default function Preview() {\n  return <${name} />;\n}\n` }] };
    const pages = ['src/pages', 'pages'].find((d) => files.has(d)) ?? 'pages';
    return { path: `/${PREVIEW_DIR}`, files: [{ path: `${pages}/${PREVIEW_DIR}.${typescript ? 'tsx' : 'jsx'}`, content: `import { ${name} } from '${bare(importPath(pages, file))}';\n\nexport default function Preview() {\n  return <${name} />;\n}\n` }] };
  }
  if (framework === 'Nuxt') {
    // Without this element Nuxt shows app.vue only, and no page.
    const root = ['app/app.vue', 'app.vue'].find((f) => files.has(f));
    if (root && !/<(NuxtPage|nuxt-page)\b/.test(files.read(root)) && !files.matching(/(^|\/)layouts\/.*\.vue$/).some((f) => /<(NuxtPage|nuxt-page)\b/.test(files.read(f)))) return null;
    const pages = files.has('app/pages') || files.has('app/app.vue') ? 'app/pages' : 'pages';
    return { path: `/${PREVIEW_DIR}`, files: [{ path: `${pages}/${PREVIEW_DIR}.vue`, content: `<script setup>\nimport ${name} from '${importPath(pages, file)}';\n</script>\n\n<template>\n  <${name} />\n</template>\n` }] };
  }
  if (framework === 'SvelteKit') {
    const dir = `src/routes/${PREVIEW_DIR}`;
    return { path: `/${PREVIEW_DIR}`, files: [{ path: `${dir}/+page.svelte`, content: `<script>\n  import ${name} from '${importPath(dir, file)}';\n</script>\n\n<${name} />\n` }] };
  }
  if (!profile.buildTools.some((b) => b.value === 'vite')) return null;
  // The same global stylesheets as the real entry, so that fonts and variables are there.
  const entry = /<script\b[^>]*\bsrc="\/?([^"]+)"/.exec(files.read('index.html'))?.[1];
  const css = entry ? [...files.read(entry).matchAll(/^\s*import\s+["']([^"']+\.(?:css|scss|sass|less)|@fontsource[^"']*)["']/gm)].map((m) => (m[1]!.startsWith('.') ? importPath(PREVIEW_DIR, posix.join(posix.dirname(entry), m[1]!)) : m[1]!)) : [];
  const main = `main.${dialect === 'react' ? (typescript ? 'tsx' : 'jsx') : typescript ? 'ts' : 'js'}`;
  const from = importPath(PREVIEW_DIR, file);
  const mount = {
    react: `import { createRoot } from 'react-dom/client';\nimport { ${name} } from '${bare(from)}';\n\ncreateRoot(document.getElementById('preview')${typescript ? '!' : ''}).render(<${name} />);\n`,
    vue: `import { createApp } from 'vue';\nimport ${name} from '${from}';\n\ncreateApp(${name}).mount('#preview');\n`,
    svelte: `import { mount } from 'svelte';\nimport ${name} from '${from}';\n\nmount(${name}, { target: document.getElementById('preview')${typescript ? '!' : ''} });\n`,
  }[dialect as 'react' | 'vue' | 'svelte'];
  const links = [...files.read('index.html').matchAll(/<link\b[^>]*rel="(?:stylesheet|preconnect)"[^>]*>/g)].map((m) => `  ${m[0]}\n`).join('');
  return {
    path: `/${PREVIEW_DIR}/index.html`,
    files: [
      { path: `${PREVIEW_DIR}/index.html`, content: `<!doctype html>\n<html lang="${l.lang}" dir="${l.dir}">\n<head>\n  <meta charset="utf-8">\n${links}  <title>PixelForge preview</title>\n</head>\n<body style="margin: 0; display: block">\n  <div id="preview"></div>\n  <script type="module" src="./${main}"></script>\n</body>\n</html>\n` },
      { path: `${PREVIEW_DIR}/${main}`, content: css.map((c) => `import '${c}';\n`).join('') + mount },
    ],
  };
}
