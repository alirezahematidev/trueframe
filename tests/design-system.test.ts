import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createPlan } from '../packages/agent-workflows/src/index.ts';
import type { ElementNode, Generated } from '../packages/code-generator/src/index.ts';
import { dropIdle } from '../packages/code-generator/src/natural.ts';
import { findComponents, findTokens, inspectProject, ProjectFiles } from '../packages/project-analyzer/src/index.ts';
import { visualHarness } from './support/harness.ts';
import { cartResponse, cartScreen, kitProject } from './support/kit.ts';
import { generateFor } from './support/project.ts';
import { tempDir } from './support/servers.ts';

// A project with a design system of its own: what is written has to look as if someone of the project wrote it.
let h: Awaited<ReturnType<typeof visualHarness>>;
let designId: string;
let root: string;
let g: Generated;
let code: string;
const dirs: ReturnType<typeof tempDir>[] = [];
const project = (extra: Record<string, string> = {}) => { const d = tempDir(); dirs.push(d); kitProject(d.path, extra); return d.path; };
const make = (path: string, o = {}) => generateFor({ root: path, designs: h.designs, designId, nodeId: '10:1', ...o });
/** The whole opening tag of the element that stands for a node. */
const tag = (id: string, from = code) => from.split('\n').find((l) => l.includes(`data-pixelforge-node='${id}'`))?.trim() ?? '';
beforeAll(async () => {
  h = await visualHarness({ response: () => cartResponse() });
  designId = (await h.designs.open('https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1')).id;
  root = project();
  g = await make(root);
  code = g.files[0]!.content;
});
afterAll(async () => { await h.close(); dirs.forEach((d) => d.remove()); });

describe('where and how it is written', () => {
  test('next to the components about the same thing, named and quoted as they are', () => {
    expect(g.files.map((f) => f.path)).toEqual(['apps/shop/src/domains/cart/components/cartSummary.tsx']);
    expect(code).toContain('export function CartSummary() {');
    expect(code).not.toContain('"');
    expect(g.styling).toBe('tailwind');
  });
  test('the page that shows it belongs to the app, not to the repository', () => {
    expect(g.preview).toMatchObject({ path: '/pixelforge-preview', files: [{ path: 'apps/shop/src/pages/pixelforge-preview.tsx' }] });
  });
  test('a folder that was asked for wins, and is imported by the short name of the project', async () => {
    const other = await make(root, { directory: 'apps/shop/src/domains/search/components' });
    expect(other.files[0]!.path).toBe('apps/shop/src/domains/search/components/cartSummary.tsx');
  });
});

describe('the design system is used', () => {
  test('its elements, each loaded once and in the way of the project', () => {
    expect(code.match(/^import .*$/gm)).toEqual(["import '@acme/kit/button';", "import '@acme/kit/icon';", "import '@acme/kit/row';"]);
    expect(code).not.toMatch(/<button|<svg|<img/);
    expect(g.reused.map((r) => [r.nodeId, r.component])).toEqual(expect.arrayContaining([['11:3', 'acme-icon'], ['11:5', 'acme-button'], ['11:6', 'acme-row']]));
  });
  test('variants, states and slots are said as the element wants them', () => {
    expect(tag('11:5')).toMatch(/^<acme-button className='[^']*' variant='primary' size='lg' disabled /);
    expect(code).toMatch(/<acme-icon slot='start' name='close'[^>]*><\/acme-icon>\s*<span>Check out<\/span>/);
    expect(code).toContain("<span slot='title'>Two things</span>");
  });
  test('sizes, colours and distances are said with its own names', () => {
    expect(tag('11:3')).toContain("name='cart' size='md' color='brand/1'");
    expect(tag('11:6')).toContain("padding-bottom='space-4'");
  });
  test('what the design draws wins over what a part of it was once set to', () => {
    expect(tag('11:6')).toContain("title-variant='body-1'");
    expect(code).not.toContain('label-1');
  });
  test('and so are the colours of the project; one that it does not have stays exact and is reported', () => {
    expect(tag('10:1')).toMatch(/\bbg-surface\b/);
    expect(tag('11:2')).toMatch(/\bborder-line\b/);
    expect(tag('11:4')).toContain('text-[#111827]');
    expect(g.decisions.map((d) => d.choice)).toContain('text-[#111827]');
  });
  test('an element without a stylesheet of values keeps the exact ones', async () => {
    const own = await make(project({ 'node_modules/@acme/kit/styles.css': '' }));
    expect(tag('11:3', own.files[0]!.content)).toMatch(/size-6[^']*' name='cart' /);
    expect(own.files[0]!.content).not.toContain("size='md'");
  });
  test('a type that the design system does not list is never made up', async () => {
    const screen = structuredClone(cartScreen);
    const button = screen.children.find((c) => c.id === '11:5') as unknown as { componentProperties: Record<string, { type: string; value: string }> };
    button.componentProperties['Variant'] = { type: 'VARIANT', value: 'Ghost' };
    const own = await visualHarness({ response: () => cartResponse(screen) });
    try {
      const d = await own.designs.open('https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1');
      const x = await generateFor({ root, designs: own.designs, designId: d.id, nodeId: '10:1' });
      expect(x.files[0]!.content).not.toMatch(/variant='[Gg]host'/);
      expect([...x.notes, ...x.decisions.map((c) => c.reason)].join('\n')).toMatch(/Ghost/);
    } finally { await own.close(); }
  });
});

describe('the parts that the phone draws', () => {
  test('are left out, and their room is kept', () => {
    expect(code).not.toContain('9:41');
    expect(tag('11:1')).toContain('h-[env(safe-area-inset-top)]');
    expect(g.safeArea).toEqual({ top: 44, bottom: 0, nodeIds: ['11:1'] });
  });
  test('are no work in the plan either', async () => {
    const files = new ProjectFiles(root);
    const graph = await h.designs.graph(designId);
    const plan = await createPlan({ design: h.designs.get(designId), graph, nodeId: '10:1', files, profile: inspectProject(files), components: findComponents(files).components, tokens: findTokens(files), links: new Map() });
    const said = JSON.stringify({ components: plan.components, fonts: plan.fonts });
    expect(said).not.toMatch(/Status Bar|SF Pro/);
    expect(plan.components.map((c) => c.figmaComponent)).toEqual(expect.arrayContaining(['Button', 'Row']));
    expect(JSON.stringify(plan)).toContain('apps/shop/src/domains/cart/components');
  });
});

test('the same design and project always give the same code', async () => {
  expect((await make(root)).files).toEqual(g.files);
});

test('empty boxes that only fill up the end of a line are not written', () => {
  const box = (css: Record<string, string>, ...children: (ElementNode | string)[]): ElementNode => ({ ids: [], tag: 'div', name: 'box', css, attrs: {}, children });
  const spacer = () => box({ flex: '1 1 0', 'min-width': '0' }, box({ display: 'flex', flex: '1 1 0', gap: '4px' }));
  const row = (...children: ElementNode[]) => box({ display: 'flex', width: '100%' }, ...children);
  const [end, middle] = [row(box({ width: '24px' }, 'a'), spacer()), row(box({ width: '24px' }, 'a'), spacer(), box({ width: '24px' }, 'b'))];
  dropIdle(end);
  dropIdle(middle);
  expect(end.children).toHaveLength(1);
  // Here it keeps the two apart.
  expect(middle.children).toHaveLength(3);
});
