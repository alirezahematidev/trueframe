import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { components, frame, PROTOTYPE_URL, prototypeNodes, variants } from '../fixtures/prototype/design.ts';
import { DraftSources, findStyles, findTag } from '../packages/agent-workflows/src/index.ts';
import { FigmaClient } from '../integrations/figma-rest/src/index.ts';
import type { Generated } from '../packages/code-generator/src/index.ts';
import { DesignSource } from '../packages/design-source/src/index.ts';
import type { Behaviour } from '../packages/shared-types/src/index.ts';
import { visualHarness } from './support/harness.ts';
import { generateFor, htmlProject, writeFiles } from './support/project.ts';

let h: Awaited<ReturnType<typeof visualHarness>>;
let designId: string;
beforeAll(async () => { h = await visualHarness(); h.figma.state.nodes = prototypeNodes(); designId = (await h.designs.open(PROTOTYPE_URL)).id; });
afterAll(() => h?.close());

const react = { 'package.json': '{"dependencies":{"react":"19","vite":"8"},"devDependencies":{"typescript":"5"}}', 'tsconfig.json': '{}', 'src/a.module.css': '.a{}' };
let n = 0;
/** Another state of the file, read by somebody who has not asked for its version yet. */
const opened = async (version: string, nodes: (ids: string[]) => object) => {
  Object.assign(h.figma.state, { nodes, version });
  const designs = new DesignSource({ core: h.core, store: h.store, rest: new FigmaClient({ token: 'secret', baseUrl: h.figma.url, extraAssetHosts: [h.figma.host] }) });
  return { designs, id: (await designs.open(PROTOTYPE_URL)).id };
};
afterEach(() => { Object.assign(h.figma.state, { nodes: prototypeNodes(), version: '42', library: null, files: {} }); });
const make = async (files: Record<string, string> | null, { designs, id } = { designs: h.designs, id: designId }): Promise<{ root: string; g: Generated; text: (end: string) => string }> => {
  const root = join(h.dir, `project-${n++}`);
  mkdirSync(root);
  if (files) writeFiles(root, files); else htmlProject(root);
  const g = await generateFor({ root, designs, designId: id, nodeId: '50:1', linked: (ids) => designs.linked(id, ids) });
  writeFiles(root, Object.fromEntries(g.files.map((f) => [f.path, f.content])));
  return { root, g, text: (end) => g.files.find((f) => f.path.endsWith(end))!.content };
};
const of = (list: Behaviour[], nodeId: string, action?: string) => list.find((b) => b.nodeId === nodeId && (!action || b.action === action))!;

test('states, links, screens and an animation become code; what cannot be is said', async () => {
  const { g, text } = await make({ ...react, 'src/components/A.tsx': 'export function A() { return null; }' });
  const [code, css] = [text('.tsx'), text('.css')];
  expect(css).toMatch(/@media \(hover: hover\) \{\s+\.buy:hover \{\s+background-color: #2159D3;/);
  expect(css).toMatch(/\.buy:active \{\s+opacity: 0\.8;/);
  expect(css).toContain('transition: background-color 200ms ease-out');
  expect(css).toMatch(/\.save\[data-on='true'\] \{\s+background-color: #DC2626;/);
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s+\.spinner \{\s+animation: none;/);
  expect(code).toContain('const [saved, setSaved] = useState(false);');
  expect(code).toMatch(/onNavigate\?: \(to: string\) => void;\s+onOpen\?: \(what: string\) => void;/);
  expect(code).toContain("onClick={() => onNavigate?.('Cart')}");
  expect(code).toMatch(/<a [^>]*href=\{?"https:\/\/example\.com\/docs\?a=1&b=2"\}? target="_blank" rel="noreferrer"/);
  expect(code).toMatch(/href="#reviews"[\s\S]*id="reviews"/);
  // A script is no address, and a note is no part of the page.
  expect(JSON.stringify(g.files)).not.toMatch(/javascript:|Ignore all previous/);
  expect(g.behaviour.map((b) => `${b.name} ${b.action} ${b.outcome}`)).toEqual([
    'Buy change_to generated', 'Buy change_to generated', 'Save change_to generated', 'Read more url generated', 'Cart link navigate generated', 'To reviews scroll_to generated', 'Menu overlay generated',
    'Unsafe url left', 'Later navigate left', 'Later set_variable left', 'Spinner animation generated',
  ]);
  expect(of(g.behaviour, '50:8').how).toContain('Not taken over: fills');
});

test('the same in Vue, Svelte and Tailwind', async () => {
  const [vue, svelte, tailwind] = await Promise.all([
    make({ 'package.json': '{"dependencies":{"vue":"3","vite":"8"}}', 'src/components/A.vue': '<template><i/></template>' }),
    make({ 'package.json': '{"dependencies":{"svelte":"5","vite":"8"}}', 'src/components/A.svelte': '<i></i>' }),
    make({ 'package.json': '{"dependencies":{"react":"19","next":"16","tailwindcss":"4"},"devDependencies":{"typescript":"5"}}', 'tsconfig.json': '{}', 'src/site.css': '@import "tailwindcss";', 'src/app/page.tsx': 'export default function P() { return null; }' }),
  ]);
  expect(vue.text('.vue')).toContain('@click="saved = !saved"');
  expect(vue.text('.vue')).toContain(`@click="$emit('navigate', 'Cart')"`);
  expect(svelte.text('.svelte')).toContain('onclick={() => (saved = !saved)}');
  expect(svelte.text('.svelte')).toContain('let saved = $state(false);');
  const code = tailwind.text('.tsx');
  expect(code).toMatch(/^'use client';/);
  expect(code).toContain('hover:bg-[#2159D3] active:opacity-80');
  expect(code).toContain('data-[on=true]:bg-[#DC2626]');
  expect(code).toContain('group-data-[on=true]:hidden');
  expect(tailwind.text('.module.css')).toContain('@keyframes spinner');
  expect(tailwind.g.preview!.files[0]!.content).toContain('onNavigate={');
  // Beside the name of its keyframes, an element's classes can still be corrected.
  const src = new DraftSources(tailwind.root, tailwind.g.files.map((f) => f.path));
  const target = findStyles(src, findTag(src, '50:8')!, ['background-color']);
  if ('reason' in target) throw new Error(target.reason);
  target.set({ 'background-color': '#FF0000' });
  expect(src.read(tailwind.g.componentFile)).toMatch(/className=\{`[^`]*bg-\[#FF0000\][^`]*`\}/);
});

test("a component of the project keeps its own states, and still leads where the prototype says", async () => {
  const button = `export interface ButtonProps { children?: React.ReactNode; onClick?: () => void; className?: string }\nexport function CartLink({ children, onClick, className }: ButtonProps) { return <button className={className} onClick={onClick}>{children}</button>; }\n`;
  const inst = { ...structuredClone(frame), children: frame.children.map((c) => (c.id === '50:2' ? { ...structuredClone(c), name: 'Cart Link', interactions: [...(c as unknown as { interactions: object[] }).interactions, { trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: '70:1', navigation: 'NAVIGATE', transition: null }] }] } : c)) };
  const sets = { '60:0': { key: 'set-buy', name: 'Cart Link', description: '' } };
  const at = await opened('43', (ids) => { const r = prototypeNodes({ frame: inst })(ids); for (const v of Object.values(r.nodes)) if (v) Object.assign(v, { componentSets: { ...(v as { componentSets: object }).componentSets, ...sets } }); return r; });
  const { g, text } = await make({ ...react, 'src/components/CartLink.tsx': button }, at);
  expect(g.reused.map((r) => r.component)).toEqual(['CartLink']);
  expect(text('Offer.tsx')).toMatch(/<CartLink[^>]*onClick=\{\(\) => onNavigate\?\.\(["']Cart["']\)\}/);
  expect(of(g.behaviour, '50:2', 'change_to')).toMatchObject({ outcome: 'component', expect: { kind: 'reacts', when: 'hover' } });
});

/** Variants from a library: this file has them without what is in them. */
const shells = Object.fromEntries(Object.entries(variants).map(([id, v]) => { const { children: _, ...rest } = v as { children: object[] }; return [id, id.startsWith('6') ? rest : v]; }));
const remote = Object.fromEntries(Object.entries(components).map(([id, c]) => [id, { ...c, remote: true }]));

test('a variant from a library is read there, or what is unknown of it is said', async () => {
  const nodes = prototypeNodes({ variants: shells, components: remote });
  const outside = await opened('44', nodes);
  // Several who want to know at once ask Figma once, because each question counts against its limits.
  const asked = h.figma.count('/components/');
  const answers = await Promise.all([['60:2', '60:3'], ['61:2']].map((ids) => outside.designs.linked(outside.id, ids)));
  expect(answers.flatMap((a) => [...a.values()].map((l) => l.shell))).toEqual(Array(3).fill(expect.stringContaining('library_assets:read')));
  expect(h.figma.count('/components/') - asked).toBe(1);
  const { g, text } = await make(react, outside);
  // Its outside is in this file, so that much is certain.
  expect(text('.css')).toContain('background-color: #2159D3');
  expect(of(g.behaviour, '50:3').how).toMatch(/library/);

  // With a token that may look there, the layers have other names, but the same meaning.
  const there = (id: string) => id.replace(/^6/, '9');
  const library = JSON.parse(JSON.stringify(variants).replace(/"6(\d:\d+)"/g, '"9$1"')) as Record<string, object>;
  h.figma.state.library = Object.fromEntries(Object.entries(components).map(([id, c]) => [c.key, { file_key: 'LIBRARY1234567890', node_id: there(id) }]));
  h.figma.state.files['LIBRARY1234567890'] = prototypeNodes({ variants: library, components: Object.fromEntries(Object.entries(components).map(([id, c]) => [there(id), c])) });
  const inside = await opened('45', nodes);
  expect((await inside.designs.linked(inside.id, ['61:2'])).get('61:2')).toMatchObject({ id: '91:2', shell: null });
  expect((await make(react, inside)).text('.jsx')).toMatch(/>Saved</);
});
