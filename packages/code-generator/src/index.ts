import { posix } from 'node:path';
import type { GraphClient, TokensReport } from '@pixelforge/core-client';
import {
  attributeScale, componentFolder, computeTokens, cssVariables, glyphOf, matchTokens, numericProps, packageStyles, pageFont, readConventions, rootAttributes, rootFontSize, tailwindTheme,
  type ComponentInfo, type ComponentLink, type Conventions, type ProjectFiles, type ProjectProfile, type ProjectToken, type TailwindTheme,
} from '@pixelforge/project-analyzer';
import { PixelForgeError, type Behaviour, type DesignNode, type Device } from '@pixelforge/shared-types';
import { applyBehaviour, planBehaviour, type BehaviourPlan, type FindLinked } from './behaviour.ts';
import { emit, EVENTS, importPath, type Dialect, type EmittedFile, type Styling } from './emit.ts';
import { kebab, pascal } from './names.ts';
import { colorNames } from './tailwind.ts';
import { frameComponents } from './reuse.ts';
import type { Scale } from './fill.ts';
import { sameFont, type SafeArea } from './natural.ts';
import type { ElementNode } from './tree.ts';
import { assetsNeeded, buildTree, loadNodes, type AssetFile, type AssetNeed, type AttributeValues, type Decision, type ElementStyles, type Reuse, type Tree } from './tree.ts';

export type { Decision, AssetNeed, AssetFile, Css, ElementNode, Tree } from './tree.ts';
export type { SafeArea } from './natural.ts';
export { buildScene, type SceneNeeds } from './scene.ts';
export { planBehaviour, type FindLinked, type LinkedLayer } from './behaviour.ts';
export type { Dialect, Styling, EmittedFile } from './emit.ts';
export { buildTree, loadNodes, splitLayers } from './tree.ts';
export { classesSetAny, classSets, splitClass, tailwindClass, tailwindClasses } from './tailwind.ts';
export { emit, MARKER, withoutMarkers } from './emit.ts';
export { fileName, kebab, pascal } from './names.ts';
export { describeInstance, frameComponents, type FrameComponent, type InstanceUse } from './reuse.ts';

export interface GenerateInput extends DesignContext {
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
  /** What a phone draws over the page by itself, where the design shows it. */
  safeArea: SafeArea | null;
  reused: { nodeId: string; component: string; file: string; props: Record<string, string> }[];
  decisions: Decision[];
  notes: string[];
  /** Each interaction and animation of the design, what became of it, and what the page must do for it to be there. */
  behaviour: Behaviour[];
}

const DIALECTS: Record<string, Dialect> = { React: 'react', 'Next.js': 'react', Remix: 'react', Vue: 'vue', Nuxt: 'vue', Svelte: 'svelte', SvelteKit: 'svelte', HTML: 'html' };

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

/** What of a project decides how a design is written there. */
export interface DesignContext {
  graph: GraphClient;
  nodeId: string;
  files: ProjectFiles;
  profile: ProjectProfile;
  components: ComponentInfo[];
  tokens: ProjectToken[];
  tokenReport: TokensReport;
  fileKey: string;
  /** Figma components a person linked to the project's own, by `figmaKey`. */
  links: Map<string, ComponentLink>;
  /** Instances whose component turned out not to fit, by node ID. */
  without?: ReadonlySet<string> | undefined;
  /** Finds the variants and screens that a prototype leads to. Without it, only what is in the frame is known. */
  linked?: FindLinked | undefined;
}
interface Prepared { behaviour: BehaviourPlan; nodes: Map<string, DesignNode>; device: Device; reuse: Map<string, Reuse>; tokens: Map<string, { variable: string; value: string }>; elements: ElementStyles; font: string | null; decisions: Decision[]; notes: string[] }

/** Reads what the values of an element's attributes stand for from the variables that its own package brings. */
export function kitScale(o: Pick<DesignContext, 'files' | 'profile' | 'tokens'>): Scale {
  const tokens = new Map<string, ProjectToken[]>();
  const known = new Map<string, Map<string, string>>();
  const styles = (name: string) => {
    let t = tokens.get(name);
    if (!t) {
      const own = packageStyles(o.files, o.profile.appRoot, [name]).flatMap((s) => cssVariables(s.css, s.file));
      tokens.set(name, t = own.length ? computeTokens(own, rootAttributes(o.files), rootFontSize(o.files)) : o.tokens);
    }
    return t;
  };
  return (c, prop, kind, prefer) => {
    const p = c.props.find((x) => x.name === prop && x.values.length);
    if (!p || !c.element) return null;
    const key = `${c.name} ${prop} ${kind}`;
    let values = known.get(key);
    if (!values) known.set(key, values = attributeScale(p.values, styles(c.element.package), kind, prefer));
    return values;
  };
}

/** What the values of the attributes for size, colour and text style stand for, read from the design system's own variables. */
function elementStyles(o: Pick<DesignContext, 'files' | 'profile' | 'components' | 'tokens'>): ElementStyles {
  const kit = o.components.filter((c) => c.element?.used);
  const icon = kit.find((c) => glyphOf(c));
  const text = kit.find((c) => /^(text|typography)$/.test(c.element!.base));
  if (!icon && !text) return {};
  const read = kitScale(o);
  const scale = (c: ComponentInfo, prop: string, kind: 'color' | 'length', prefer: string): AttributeValues | null => { const values = read(c, prop, kind, prefer); return values?.size ? { prop, values } : null; };
  const variant = text?.props.find((p) => /^(variant|typography|text-style|type|size)$/.test(p.name) && p.values.length);
  return {
    ...(icon ? { icon: { size: scale(icon, 'size', 'length', 'dimension icon size'), color: scale(icon, 'color', 'color', 'color mode ui'), sizeHook: icon.element!.hooks.find((h) => /-size$/.test(h.name))?.name ?? null } } : {}),
    ...(text && variant ? { text: { name: text.name, file: text.file, variant, color: scale(text, 'color', 'color', 'color mode ui') } } : {}),
  };
}

async function prepare(o: DesignContext): Promise<Prepared> {
  const { graph, profile, files } = o;
  const [nodes, device] = await Promise.all([loadNodes(graph, o.nodeId), graph.device(o.nodeId)]);
  const decisions: Decision[] = [];
  const notes: string[] = [];
  const react = DIALECTS[profile.framework?.name ?? ''] === 'react';
  // Existing components replace instances only where the match leaves no doubt and nothing would be lost.
  const reuse = new Map<string, Reuse>();
  for (const g of frameComponents({ nodes, rootId: o.nodeId, device, fileKey: o.fileKey, components: o.components, links: o.links, rtl: profile.direction?.value === 'rtl', scale: kitScale(o) })) {
    const own = g.instances.filter((x) => !x.covered);
    if (g.broken && own.length) notes.push(`"${g.name}" is linked to ${g.link!.component} in ${g.link!.file}, which is not in the project any more. Its markup was generated instead; link it again.`);
    for (const { nodeId, use, fill } of own) {
      if (!use) continue;
      if (use.problem) { notes.push(`${nodeId}: ${use.component} fits, but ${use.problem}, so the markup was generated instead.`); continue; }
      if (o.without?.has(nodeId)) { notes.push(`${nodeId}: ${use.component} was tried, but the project's type check refused it, so the markup was generated instead.`); continue; }
      const info = o.components.find((c) => c.name === use.component && c.file === use.file)!;
      const element = info.element && fill ? {
        contents: fill.contents, wrap: fill.wrap, styles: use.styles ?? {}, glyph: !!glyphOf(info),
        label: /button|fab/.test(info.element.base) ? info.props.find((p) => /^((aria|action|accessible)-)?label$/.test(p.name))?.name ?? null : null,
      } : undefined;
      reuse.set(nodeId, {
        name: use.component, file: use.file, isDefault: info.exportKind === 'default', props: use.mappedProps, numbers: numericProps(info, use.mappedProps), content: use.content,
        takesClass: react ? info.props.some((p) => p.name === 'className') || (info.openProps && !info.element) : profile.framework?.name === 'Vue' || profile.framework?.name === 'Nuxt' || info.props.some((p) => p.name === 'class'), ...(element ? { element } : {}),
        takesClick: !!info.element || (react ? info.props.some((p) => p.name === 'onClick') || !!info.openProps : profile.framework?.name === 'Vue' || profile.framework?.name === 'Nuxt' || info.props.some((p) => /^on:?click$/i.test(p.name))),
      });
      decisions.push({ nodeId, choice: `<${use.component}>`, reason: use.reasons.join('; '), confidence: use.score });
      if (use.unmappedProps.length) notes.push(`${nodeId}: ${use.component} has no prop for ${use.unmappedProps.join(', ')}.`);
    }
  }
  const tokens = boundTokens(o.tokenReport, o.tokens);

  const families = [...new Set([...nodes.values()].filter((n) => n.effectiveVisible && !device.nodeIds.has(n.id)).map((n) => n.typography?.base.fontFamily).filter((f): f is string => !!f))];
  const page = pageFont(files, o.tokens);
  let font = page;
  if (page && families.length && !families.some((f) => sameFont(f, page))) {
    const has = families.find((f) => profile.fonts.some((x) => sameFont(x.value, f)));
    // Asking for a font that is not there gives whatever the browser falls back to, which is neither the design nor the project.
    if (!has && families.length === 1) { font = families[0]!; notes.push(`The design uses ${families[0]}, which the project does not have. The text keeps the project's own font, ${page}.`); }
  }
  return { nodes, device, reuse, tokens, elements: elementStyles(o), font, decisions, notes, behaviour: await planBehaviour({ nodes, device, reuse, linked: o.linked }) };
}
/** The project's variable for each of the design's, where the two are certainly the same. */
const boundTokens = (report: TokensReport, tokens: ProjectToken[]): Prepared['tokens'] =>
  new Map(matchTokens(report, tokens).filter((t) => t.status === 'matched' && t.token?.name.startsWith('--') && t.token.value).map((t) => [t.figma.id, { variable: t.token!.name, value: t.token!.value! }]));
const treeOf = (o: DesignContext, p: Prepared, assets: Map<string, AssetFile>): Promise<Tree> =>
  buildTree({ graph: o.graph, rootId: o.nodeId, assets, reuse: p.reuse, tokens: p.tokens, elements: p.elements, documentDirection: o.profile.direction?.value, pageFont: p.font, acts: p.behaviour.acts }, p.nodes);
/** The elements a design becomes in a project, without the files of its pictures. What is written is compared with this. */
export async function designTree(o: DesignContext): Promise<Tree> { return treeOf(o, await prepare(o), new Map()); }
const behaviourIn = (o: DesignContext, p: Prepared, tree: Tree, pictures: (needs: AssetNeed[]) => Promise<Map<string, AssetFile>>) => applyBehaviour({
  root: tree.root, nodes: p.nodes, device: p.device, plan: p.behaviour, reuse: p.reuse, pictures,
  tree: { documentDirection: o.profile.direction?.value, pageFont: p.font },
  // A variant may use variables that the frame itself does not.
  tokensOf: async (graph, id) => new Map([...p.tokens, ...boundTokens(await graph.tokens(id), o.tokens)]),
});
/** What the prototype and the animations of a design ask of a page that somebody else wrote. */
export async function expectedBehaviour(o: DesignContext): Promise<Behaviour[]> {
  const p = await prepare({ ...o, components: [], links: new Map() });
  return p.behaviour.list.length || [...p.nodes.values()].some((n) => n.motion) ? (await behaviourIn(o, p, await treeOf(o, p, new Map()), async () => new Map())).list : [];
}

export async function generate(o: GenerateInput): Promise<Generated> {
  const { profile, files } = o;
  const dialect = DIALECTS[profile.framework?.name ?? ''];
  if (!dialect) throw new PixelForgeError('framework_not_supported', `Code generation does not support ${profile.framework?.name ?? 'an unknown framework'}`, `Supported: ${Object.keys(DIALECTS).join(', ')}. Write the code from design_get_normalized_tree instead.`);
  const typescript = profile.language.value === 'typescript';
  const chosen = o.styling ? { styling: o.styling, reason: 'requested' } : chooseStyling(profile, dialect);
  if (chosen.styling === 'tailwind' && !profile.styling.some((s) => s.value.startsWith('Tailwind'))) throw new PixelForgeError('styling_not_available', 'The project does not use Tailwind CSS');
  const styling = dialect !== 'react' && chosen.styling === 'css-modules' ? 'css' : chosen.styling;
  const prepared = await prepare(o);
  const { nodes, reuse, device } = prepared;
  const root = nodes.get(o.nodeId)!;
  const decisions: Decision[] = [{ nodeId: root.id, choice: `styling: ${styling}`, reason: chosen.reason, confidence: 0.9 }, ...prepared.decisions];
  const notes = [...prepared.notes];

  const component = pascal(o.name ?? root.name, 'Frame');
  const block = kebab(o.name ?? root.name, 'frame');
  const { dir, reason } = targetFolder(o, dialect, [o.name ?? '', root.name]);
  if (reason) decisions.push({ nodeId: root.id, choice: `written to ${dir || 'the project folder'}`, reason, confidence: 0.6 });
  const conventions = readConventions(files, profile, o.components, dir);
  const theme = styling === 'tailwind' ? tailwindTheme(files, profile, o.tokens) : null;
  const inApp = (path: string) => posix.join(profile.appRoot, path);
  const publicDir = inApp(profile.framework?.name === 'SvelteKit' ? 'static' : 'public');
  const assetDir = dialect === 'html' ? posix.join(dir, 'assets', block) : posix.join(publicDir, 'images', block);
  const taken = new Map<string, string>();
  const assets: Generated['assets'] = [];
  const urls = new Map<string, AssetFile>();
  const fetchFiles = async (all: AssetNeed[]): Promise<Map<string, AssetFile>> => {
    const needs = all.filter((n) => !urls.has(n.reference));
    const exported = needs.length ? await o.exportAssets(needs) : new Map<string, never>();
    for (const need of needs) {
      const e = exported.get(need.reference);
      if (!e) continue;
      let file = '';
      for (let i = 1; !file || (taken.has(file) && taken.get(file) !== e.artifactId); i++) file = `${kebab(need.name, need.kind === 'image' ? 'image' : 'icon')}${i > 1 ? `-${i}` : ''}.${e.ext}`;
      if (!taken.has(file)) assets.push({ path: posix.join(assetDir, file), artifactId: e.artifactId, reference: need.reference });
      taken.set(file, e.artifactId);
      urls.set(need.reference, { url: dialect === 'html' ? `./assets/${block}/${file}` : `/images/${block}/${file}`, width: e.width, height: e.height });
    }
    return urls;
  };
  await fetchFiles(assetsNeeded(nodes, root.id, reuse, device));

  const tree = await treeOf(o, prepared, urls);
  const { list: behaviour, notes: about } = await behaviourIn(o, prepared, tree, fetchFiles);
  notes.push(...about);
  const written = [...nodes.values()].filter((n) => n.effectiveVisible && !device.nodeIds.has(n.id)).map((n) => n.typography?.characters ?? '').join(' ');
  const language = pageLanguage(written);
  if (dialect === 'html' && language.lang !== 'en') decisions.push({ nodeId: root.id, choice: `lang="${language.lang}"`, reason: 'recognised by its letters', confidence: 0.7 });
  const links = dialect === 'html' ? projectStylesheets(files, dir, `${block}.html`) : [];
  if (links.length) decisions.push({ nodeId: root.id, choice: `also loads ${links.join(', ')}`, reason: "the project's pages load it, and it may hold fonts and variables", confidence: 0.7 });
  if (theme) decisions.push(...colorDecisions(tree, theme));
  const major = (name: string, usual: number) => parseInt(((files.json(`node_modules/${name}/package.json`) as { version?: string } | undefined)?.version ?? String(usual)).replace(/^\D+/, ''), 10);
  const [react, svelte] = [major('react', 19), major('svelte', 5)];
  const out = emit({ root: tree.root, name: component, block, dir, dialect, styling, typescript, tagNodes: o.tagNodes ?? true, language, links, conventions, theme, plainClass: react < 19, client: profile.framework?.name === 'Next.js', runes: svelte >= 5 });
  const preview = previewFor(profile, files, dialect, component, out.componentFile, typescript, language, conventions, out.events.map((e) => ({ name: e, ...EVENTS[e] })));
  if (!preview) notes.push('No preview page can be made for this project; show the component on one of its pages to compare it.');
  return {
    component, componentFile: out.componentFile, dialect, styling, files: out.files, assets, preview, rootSelector: `[data-pixelforge-node~="${root.id}"]`, safeArea: tree.safeArea,
    reused: [...reuse].map(([nodeId, r]) => ({ nodeId, component: r.name, file: r.file, props: r.props })), decisions: [...decisions, ...tree.decisions], notes: [...new Set([...notes, ...tree.notes])], behaviour,
  };
}
/** Where a new component goes, and why. */
export function targetFolder(o: Pick<GenerateInput, 'directory' | 'profile' | 'files' | 'components'>, dialect: Dialect, names: string[]): { dir: string; reason: string | null } {
  const { profile, files } = o;
  if (o.directory !== undefined) return { dir: o.directory, reason: null };
  if (dialect === 'html') return { dir: profile.directories.components[0] ?? '', reason: null };
  const found = componentFolder(profile, o.components, names);
  if (found) return found;
  const inApp = (path: string) => posix.join(profile.appRoot, path);
  const usual = profile.framework?.name === 'SvelteKit' ? 'src/lib/components' : profile.framework?.name === 'Nuxt' && files.has(inApp('app')) ? 'app/components' : files.has(inApp('src')) ? 'src/components' : 'components';
  return { dir: inApp(usual), reason: 'the project has no components yet' };
}
/** Several names of a theme can stand for one colour. Which was taken, and what else it could have been. */
function colorDecisions(tree: Tree, theme: TailwindTheme): Decision[] {
  const out = new Map<string, Decision>();
  const visit = (e: ElementNode) => {
    for (const [prop, prefix] of [['background-color', 'bg'], ['color', 'text'], ['border-color', 'border']] as const) {
      const hex = e.css[prop];
      if (!hex?.startsWith('#') || out.has(`${prefix}${hex}`)) continue;
      const names = colorNames(theme, prefix, hex.length === 9 ? hex.slice(0, 7) : hex);
      const nodeId = e.ids[0] ?? tree.root.ids[0]!;
      if (names.length > 1) out.set(`${prefix}${hex}`, { nodeId, choice: `${prefix}-${names[0]}`, reason: `the design only says ${hex}; ${theme.uses.get(`${prefix}-${names[0]}`) ? 'the project uses this name for it most' : 'it is the shortest name for it'}, and ${names.slice(1, 5).join(', ')} mean the same`, confidence: 0.6 });
      else if (!names.length) out.set(`${prefix}${hex}`, { nodeId, choice: `${prefix}-[${hex}]`, reason: 'no colour of the project has exactly this value', confidence: 0.8 });
    }
    for (const c of e.children) if (typeof c === 'object') visit(c);
  };
  visit(tree.root);
  return [...out.values()];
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
export const PREVIEW_DIR = 'pixelforge-preview';
/** A page with only the component on it, using the project's global styles and fonts. */
function previewFor(profile: ProjectProfile, files: ProjectFiles, dialect: Dialect, name: string, file: string, typescript: boolean, l: { lang: string; dir: string }, c: Conventions, events: { name: string; prop: string; value: string | null }[] = []): Generated['preview'] {
  const framework = profile.framework?.name;
  if (dialect === 'html') return { files: [], path: `/${file}` };
  // The page notes what the component tells it, so that a check can see it.
  const told = events.map((e) => ({ ...e, code: `(${e.value ? `${e.value}${typescript ? ': string' : ''}` : ''}) => { document.body.dataset.pixelforge = ${e.value ? `\`${e.name} \${${e.value}}\`` : `'${e.name}'`}; }` }));
  const asProps = told.map((e) => ` ${e.prop}={${e.code}}`).join('');
  const asObject = told.map((e) => `${e.prop}: ${e.code}`).join(', ');
  const client = events.length ? `'use client';\n\n` : '';
  const bare = (f: string) => f.replace(/\.[jt]sx?$/, '').replace(/\/index$/, '');
  const named = c.exportKind === 'default' ? name : `{ ${name} }`;
  const home = profile.appRoot ? `${profile.appRoot}/` : '';
  const inApp = (dirs: string[]) => dirs.map((d) => home + d);
  if (framework === 'Next.js') {
    // A folder called app is only the router's if it holds pages.
    const app = inApp(['src/app', 'app']).find((d) => files.files.some((f) => f.startsWith(`${d}/`) && /\/(page|layout)\.[jt]sx?$/.test(f)));
    if (app) return { path: `/${PREVIEW_DIR}`, files: [{ path: `${app}/${PREVIEW_DIR}/page.${typescript ? 'tsx' : 'jsx'}`, content: `${client}import ${named} from '${bare(importPath(`${app}/${PREVIEW_DIR}`, file))}';\n\nexport default function Preview() {\n  return <${name}${asProps} />;\n}\n` }] };
    const pages = inApp(['src/pages', 'pages']).find((d) => files.has(d)) ?? `${home}${files.has(`${home}src`) ? 'src/' : ''}pages`;
    return { path: `/${PREVIEW_DIR}`, files: [{ path: `${pages}/${PREVIEW_DIR}.${typescript ? 'tsx' : 'jsx'}`, content: `import ${named} from '${bare(importPath(pages, file))}';\n\nexport default function Preview() {\n  return <${name}${asProps} />;\n}\n` }] };
  }
  if (framework === 'Nuxt') {
    // Without this element Nuxt shows app.vue only, and no page.
    const root = inApp(['app/app.vue', 'app.vue']).find((f) => files.has(f));
    if (root && !/<(NuxtPage|nuxt-page)\b/.test(files.read(root)) && !files.matching(/(^|\/)layouts\/.*\.vue$/).some((f) => /<(NuxtPage|nuxt-page)\b/.test(files.read(f)))) return null;
    const pages = home + (files.has(`${home}app/pages`) || files.has(`${home}app/app.vue`) ? 'app/pages' : 'pages');
    return { path: `/${PREVIEW_DIR}`, files: [{ path: `${pages}/${PREVIEW_DIR}.vue`, content: `<script setup${typescript && told.length ? ' lang="ts"' : ''}>\nimport ${name} from '${importPath(pages, file)}';\n${told.map((e) => `const ${e.name} = ${e.code};\n`).join('')}</script>\n\n<template>\n  <${name}${told.map((e) => ` @${e.name}="${e.name}"`).join('')} />\n</template>\n` }] };
  }
  if (framework === 'SvelteKit') {
    const dir = `${home}src/routes/${PREVIEW_DIR}`;
    return { path: `/${PREVIEW_DIR}`, files: [{ path: `${dir}/+page.svelte`, content: `<script${typescript && told.length ? ' lang="ts"' : ''}>\n  import ${name} from '${importPath(dir, file)}';\n</script>\n\n<${name}${asProps} />\n` }] };
  }
  if (!profile.buildTools.some((b) => b.value === 'vite')) return null;
  // The same global stylesheets as the real entry, so that fonts and variables are there.
  const index = files.read(`${home}index.html`);
  const folder = home + PREVIEW_DIR;
  const script = /<script\b[^>]*\bsrc="\/?([^"]+)"/.exec(index)?.[1];
  const entry = script && home + script;
  const css = entry ? [...files.read(entry).matchAll(/^\s*import\s+["']([^"']+\.(?:css|scss|sass|less)|@fontsource[^"']*)["']/gm)].map((m) => (m[1]!.startsWith('.') ? importPath(folder, posix.join(posix.dirname(entry), m[1]!)) : m[1]!)) : [];
  const main = `main.${dialect === 'react' ? (typescript ? 'tsx' : 'jsx') : typescript ? 'ts' : 'js'}`;
  const from = importPath(folder, file);
  const mount = {
    react: `import { createRoot } from 'react-dom/client';\nimport ${named} from '${bare(from)}';\n\ncreateRoot(document.getElementById('preview')${typescript ? '!' : ''}).render(<${name}${asProps} />);\n`,
    vue: `import { createApp } from 'vue';\nimport ${name} from '${from}';\n\ncreateApp(${name}${told.length ? `, { ${asObject} }` : ''}).mount('#preview');\n`,
    svelte: `import { mount } from 'svelte';\nimport ${name} from '${from}';\n\nmount(${name}, { target: document.getElementById('preview')${typescript ? '!' : ''}${told.length ? `, props: { ${asObject} }` : ''} });\n`,
  }[dialect as 'react' | 'vue' | 'svelte'];
  const links = [...index.matchAll(/<link\b[^>]*rel="(?:stylesheet|preconnect)"[^>]*>/g)].map((m) => `  ${m[0]}\n`).join('');
  return {
    path: `/${PREVIEW_DIR}/index.html`,
    files: [
      { path: `${folder}/index.html`, content: `<!doctype html>\n<html lang="${l.lang}" dir="${l.dir}">\n<head>\n  <meta charset="utf-8">\n${links}  <title>PixelForge preview</title>\n</head>\n<body style="margin: 0; display: block">\n  <div id="preview"></div>\n  <script type="module" src="./${main}"></script>\n</body>\n</html>\n` },
      { path: `${folder}/${main}`, content: css.map((c) => `import '${c}';\n`).join('') + mount },
    ],
  };
}
