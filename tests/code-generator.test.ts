import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { applyChanges, serveFolder } from '../packages/agent-workflows/src/index.ts';
import { emit, tailwindClass, type ElementNode } from '../packages/code-generator/src/index.ts';
import { figmaKey } from '../packages/project-analyzer/src/index.ts';
import { visualHarness } from './support/harness.ts';
import { generateFor, htmlProject, writeFiles } from './support/project.ts';
import { tempDir } from './support/servers.ts';

let h: Awaited<ReturnType<typeof visualHarness>>;
let designId: string;
const dirs: ReturnType<typeof tempDir>[] = [];
const temp = () => { const d = tempDir(); dirs.push(d); return d.path; };
beforeAll(async () => { h = await visualHarness(); designId = (await h.designs.open('https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1')).id; });
afterAll(async () => { await h.close(); dirs.forEach((d) => d.remove()); });
const make = (root: string, o = {}) => generateFor({ root, designs: h.designs, designId, nodeId: '10:1', ...o });

test('a generated page passes the comparison with the design', async () => {
  const root = temp();
  htmlProject(root);
  const g = await make(root);
  applyChanges(h.store, root, g.files);
  const site = await serveFolder(root);
  const { report } = await h.tester.compareFrame({ designId, nodeId: '10:1', capture: { url: site.url + g.preview!.path } });
  await site.close();
  expect(report.findings.map((f) => `${f.nodeId} ${f.property} ${f.expected} ${f.actual}`)).toEqual([]);
  expect(report.verdict.status).toBe('pass');
  expect(report.mapping.unmapped).toEqual([]);
  expect(g.files.map((f) => f.path)).toEqual(['product-card.html', 'product-card.css']);
});

const react = { 'package.json': '{"dependencies":{"react":"19","vite":"8"}}', 'index.html': '<div id="root"></div><script type="module" src="/src/main.jsx"></script>', 'src/main.jsx': "import './site.css';", 'src/site.css': ':root { --text-strong: #111827; }' };
describe('it follows the project', () => {
  test('React with CSS Modules, a token and an existing component', async () => {
    const root = temp();
    writeFiles(root, { ...react, 'src/components/Button.jsx': 'export function Button({ variant, size, children }) { return <button className={variant + size}>{children}</button>; }', 'src/components/Other.module.css': '.a {}', 'src/components/Other.jsx': "import s from './Other.module.css'; export const Other = () => <i className={s.a} />;" });
    const g = await make(root);
    const [code, css] = g.files.map((f) => f.content);
    expect(g).toMatchObject({ componentFile: 'src/components/ProductCard.jsx', styling: 'css-modules', reused: [{ component: 'Button', props: { variant: 'Primary', size: 'Large' } }] });
    expect(code).toContain("import { Button } from './Button';");
    expect(code).toMatch(/<Button .*variant="Primary".*>Add to cart<\/Button>/);
    expect(code).toContain('<h2 className={styles.title} data-pixelforge-node="10:3">Running shoe</h2>');
    expect(css).toContain('color: var(--text-strong);');
    expect(g.preview?.files.map((f) => f.path)).toEqual(['pixelforge-preview/index.html', 'pixelforge-preview/main.jsx']);
    expect(g.preview?.files[1]?.content).toContain("import '../src/site.css';");
  });
  test('Tailwind, Vue and Svelte each get their own form', async () => {
    const [tw, vue, svelte] = [temp(), temp(), temp()];
    writeFiles(tw, { ...react, 'package.json': '{"dependencies":{"react":"19","vite":"8","tailwindcss":"4"}}', 'src/site.css': '@import "tailwindcss";' });
    writeFiles(vue, { 'package.json': '{"dependencies":{"vue":"3","vite":"8"}}', 'src/components/A.vue': '<template><i/></template>' });
    writeFiles(svelte, { 'package.json': '{"dependencies":{"svelte":"5","vite":"8"}}', 'src/components/A.svelte': '<i></i>' });
    const [a, b, c] = await Promise.all([make(tw), make(vue), make(svelte)]);
    expect(a.files).toHaveLength(1);
    expect(a.files[0]?.content).toMatch(/className="[^"]*bg-\[#111827\]|text-\[#111827\]/);
    expect(b.files[0]).toMatchObject({ path: 'src/components/ProductCard.vue', content: expect.stringMatching(/<template>[\s\S]*<style scoped>/) });
    expect(c.files[0]).toMatchObject({ path: 'src/components/ProductCard.svelte', content: expect.stringMatching(/<h2 class="title"[\s\S]*<style>/) });
  });
  describe('a component linked by hand', () => {
    const files = { ...react, 'src/components/Cta.jsx': 'export default function Cta({ look, wide, label }) { return <button className={look}>{label}</button>; }' };
    const link = async (v: object) => {
      const graph = await h.designs.graph(designId);
      return new Map([[figmaKey(await graph.node('10:5'), 'FILE'), { component: 'Cta', file: 'src/components/Cta.jsx', figmaName: 'Button', props: [], defaults: {}, ...v }]]);
    };
    test('is used under any name, with its own props', async () => {
      const root = temp();
      writeFiles(root, files);
      const props = [{ figma: 'Variant', prop: 'look', values: { Primary: 'solid' } }, { figma: 'Size', prop: null, values: {} }, { figma: 'Label', prop: 'label', values: {} }];
      const g = await make(root, { links: await link({ props, defaults: { wide: 'true' } }) });
      expect(g.files[0]?.content).toContain('import Cta from "./Cta";');
      expect(g.files[0]?.content).toMatch(/data-pixelforge-node="10:5">\s*<Cta label="Add to cart" look="solid" wide \/>/);
      expect(g.notes.join()).not.toContain('Cta');
      // The new component may have the same name.
      const same = await make(root, { name: 'Cta', directory: 'src/pages', links: await link({ props, defaults: {} }) });
      expect(same.files[0]?.content).toMatch(/import Cta2 from "..\/components\/Cta";[\s\S]*export default function Cta\(\)[\s\S]*<Cta2 /);
    });
    test('that is gone is reported, and nothing else is put in its place', async () => {
      const root = temp();
      writeFiles(root, { ...react, 'src/components/Button.jsx': 'export function Button({ variant, size, children }) { return <button>{children}</button>; }' });
      const g = await make(root, { links: await link({}) });
      expect(g.reused).toEqual([]);
      expect(g.files[0]?.content).toContain('Add to cart');
      expect(g.notes.join()).toContain('"Button" is linked to Cta in src/components/Cta.jsx, which is not in the project any more');
      expect((await make(root, { links: await link({ component: null, file: null }) })).reused).toEqual([]);
    });
  });
  test('an unsupported framework is refused, not guessed', async () => {
    const root = temp();
    writeFiles(root, { 'package.json': '{"dependencies":{"@angular/core":"20"}}' });
    await expect(make(root)).rejects.toMatchObject({ code: 'framework_not_supported' });
  });
});

test.each(['react', 'vue', 'svelte', 'html'] as const)('text from a design cannot become %s code', (dialect) => {
  const evil = '</p><script>alert(1)</script>{alert(2)}{{ alert(3) }}"\'`${x}';
  const root: ElementNode = { ids: ['1:1" onload="x'], tag: 'div', name: '*/ } body { x: y', css: { color: 'red' }, attrs: { 'aria-label': evil }, children: [{ ids: [], tag: 'p', name: 'p', css: {}, attrs: {}, children: [evil] }] };
  const out = emit({ root, name: 'X', block: 'x', dir: '', dialect, styling: 'css', typescript: false, tagNodes: true, language: { lang: 'en', dir: 'ltr' } }).files.map((f) => f.content).join('\n');
  // React strings and Vue's static attributes are not evaluated, whatever they hold.
  const outsideStrings = dialect === 'react' ? out.replace(/"(\\.|[^"\\])*"/g, '""') : dialect === 'vue' ? out.replace(/="[^"]*"/g, '=""') : out;
  expect(outsideStrings).not.toContain('<script>alert');
  if (dialect !== 'html') expect(outsideStrings).not.toMatch(/\{\s*alert/);
  expect(outsideStrings).not.toContain('body { x');
  expect(out).not.toContain('" onload="x');
});

test('Tailwind classes keep exact values', () => {
  expect(tailwindClass('padding', '24px')).toBe('p-[24px]');
  expect(tailwindClass('box-shadow', '0 1px 2px #0000004d')).toBe('[box-shadow:0_1px_2px_#0000004d]');
  expect(tailwindClass('color', 'var(--ink)')).toBe('text-[color:var(--ink)]');
  expect(tailwindClass('margin', '0')).toBe('m-0');
  expect(tailwindClass('top', 'calc(env(safe-area-inset-top) + 72px)')).toBe('[top:calc(env(safe-area-inset-top)_+_72px)]');
});
