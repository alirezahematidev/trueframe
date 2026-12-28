import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { TokensReport } from '../packages/core-client/src/index.ts';
import { asLinks, authorizeProject, chosen, cssValue, figmaKey, findComponents, findTokens, inspectProject, matchComponent, matchTokens, ProjectFiles } from '../packages/project-analyzer/src/index.ts';
import type { DesignNode } from '../packages/shared-types/src/index.ts';
import { tempDir } from './support/servers.ts';

let dir: ReturnType<typeof tempDir>;
beforeEach(() => { dir = tempDir(); });
afterEach(() => dir.remove());
function project(files: Record<string, string | object>): ProjectFiles {
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir.path, f)), { recursive: true });
    writeFileSync(join(dir.path, f), typeof c === 'string' ? c : JSON.stringify(c));
  }
  return new ProjectFiles(dir.path);
}

const BUTTON = `import { cva, type VariantProps } from 'class-variance-authority';
const buttonVariants = cva('base', { variants: { variant: { primary: 'a', destructive: 'b' }, size: { sm: 'x', lg: 'y' } } });
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> { loading?: boolean }
const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, loading, ...props }, ref) => <button ref={ref} {...props} />);
export { Button, buttonVariants };`;

test('a Next.js, Tailwind v4 and shadcn project', () => {
  const p = project({
    'package.json': { name: 'shop', packageManager: 'pnpm@9.0.0', scripts: { dev: 'next dev' }, dependencies: { next: '^15.0.0', react: '19', 'lucide-react': '1' }, devDependencies: { typescript: '5', tailwindcss: '4', vitest: '3', prettier: '3' } },
    'tsconfig.json': '{ // comment\n "compilerOptions": { "paths": { "@/*": ["./src/*"], }, }, }',
    'components.json': {},
    'src/app/layout.tsx': `import { Vazirmatn } from "next/font/google";\nexport default function RootLayout({ children }: { children: React.ReactNode }) { return <html lang="fa" dir="rtl"><body>{children}</body></html>; }`,
    'src/app/page.tsx': `import { Button } from '@/components/ui/button';\nexport default function Page() { return <main><Button /><Button /></main>; }`,
    'src/app/globals.css': '@import "tailwindcss";\n:root { --primary: oklch(0.546 0.245 262.881); --radius: 0.5rem; }\n.dark { --primary: #fff; }\n@theme inline { --color-primary: var(--primary); --breakpoint-md: 48rem; }',
    'src/components/ui/button.tsx': BUTTON,
    'node_modules/next/package.json': { version: '15.3.1' },
  });
  expect(inspectProject(p)).toMatchObject({
    framework: { name: 'Next.js', version: '15.3.1', versionSource: 'installed' }, language: { value: 'typescript' }, packageManager: { value: 'pnpm' },
    routing: { value: 'App Router', evidence: 'src/app/page.tsx' }, importAliases: { '@/*': ['./src/*'] }, direction: { value: 'rtl', evidence: 'src/app/layout.tsx' },
    fonts: [{ value: 'Vazirmatn' }], breakpoints: { value: { md: '48rem' } }, testing: [{ value: 'vitest' }], formatting: [{ value: 'prettier' }],
    directories: { components: ['src/components'] },
  });
  expect(inspectProject(p).styling[0]?.value).toContain('v4');
  const button = findComponents(p).components.find((c) => c.name === 'Button')!;
  // What the browser defines is optional, whatever the component takes out of it.
  expect(button.props.filter((x) => !x.optional)).toEqual([]);
  expect(button).toMatchObject({ file: 'src/components/ui/button.tsx', usages: 2, exportKind: 'named', acceptsChildren: null });
  expect(Object.fromEntries(button.props.map((x) => [x.name, x.values]))).toMatchObject({ variant: ['primary', 'destructive'], size: ['sm', 'lg'], loading: ['true', 'false'] });
  const tokens = findTokens(p);
  // Tailwind's blue-600, as published in hex.
  expect(tokens.find((t) => t.name === '--color-primary')?.value).toBe('#155DFC');
  expect(tokens.find((t) => t.name === '--radius')?.value).toBe('8px');
});

test.each<[string, Record<string, string | object>, string, object]>([
  ['Vue', { 'package.json': { dependencies: { vue: '3' } }, 'src/components/AppButton.vue': `<script setup lang="ts">defineProps<{ size: 'sm' | 'lg'; label?: string }>()</script><template><button><slot /></button></template>` }, 'AppButton', { acceptsChildren: true, props: [{ name: 'size', values: ['sm', 'lg'], optional: false }, { name: 'label', optional: true }] }],
  ['Svelte', { 'package.json': { dependencies: { svelte: '5' } }, 'src/lib/Badge.svelte': `<script lang="ts">let { tone = 'info', children }: { tone?: 'info' | 'warn'; children: any } = $props();</script><b>{@render children()}</b>` }, 'Badge', { acceptsChildren: true, props: [{ name: 'tone', values: ['info', 'warn'] }] }],
  ['Angular', { 'package.json': { dependencies: { '@angular/core': '19' } }, 'src/app/chip.component.ts': `@Component({ selector: 'app-chip', template: '<ng-content />' }) export class ChipComponent { @Input() color: 'red' | 'blue' = 'red'; size = input<'sm' | 'lg'>('sm'); other = 1; }`, 'src/app/x.html': '<app-chip></app-chip>' }, 'ChipComponent', { usages: 1, props: [{ name: 'color', values: ['red', 'blue'] }, { name: 'size', values: ['sm', 'lg'] }] }],
  ['React', { 'package.json': { dependencies: { react: '18' } }, 'src/Card.jsx': `export default function Card({ title, children }) { return <div>{title}{children}</div>; }`, 'src/util.js': 'export const NotAComponent = () => 1;' }, 'Card', { acceptsChildren: true, exportKind: 'default', props: [{ name: 'title' }] }],
])('%s components and props', (framework, files, name, want) => {
  const p = project(files);
  expect(inspectProject(p).framework?.name).toBe(framework);
  const { components } = findComponents(p);
  expect(components.map((c) => c.name)).toEqual([name]);
  expect(components[0]).toMatchObject(want);
});

test('one app below a root that lists its dependencies', () => {
  const files = {
    'package.json': { dependencies: { next: '16', react: '19' } }, 'tsconfig.base.json': { compilerOptions: { paths: { '@tools/*': ['./tools/*'] } } },
    'docs/guide.html': '<html dir="ltr"></html>', 'apps/web/next.config.mjs': '',
    'apps/web/tsconfig.json': { extends: '../../tsconfig.base.json', compilerOptions: { paths: { '@web/*': ['./src/*'] } } },
    'apps/web/src/pages/_document.tsx': 'export default () => <Html lang="fa" dir="rtl"><Main /></Html>;', 'apps/web/src/pages/index.tsx': 'export default function Home() { return <p />; }',
  };
  expect(inspectProject(project(files))).toMatchObject({
    routing: { value: 'Pages Router', evidence: 'apps/web/src/pages/_document.tsx' }, direction: { value: 'rtl', evidence: 'apps/web/src/pages/_document.tsx' },
    importAliases: { '@web/*': ['./apps/web/src/*'], '@tools/*': ['./tools/*'] },
  });
  // With two apps it is not known which one is meant.
  expect(inspectProject(project({ ...files, 'apps/admin/next.config.mjs': '' })).routing).toBeNull();
});

test('plain HTML, and a broken file does not stop the scan', () => {
  const p = project({ 'index.html': '<html dir="ltr"><link href="https://fonts.googleapis.com/css2?family=Open+Sans:wght@400&display=swap"><style>@font-face { font-family: "Local One"; src: url(x) } :root { --ink: #123456 }</style></html>', 'a.jsx': 'export const X = ( => <', 'b.jsx': 'export const Ok = () => <i/>' });
  expect(inspectProject(p)).toMatchObject({ framework: { name: 'HTML' }, fonts: [{ value: 'Local One' }, { value: 'Open Sans' }], direction: { value: 'ltr' } });
  expect(findTokens(p)).toMatchObject([{ name: '--ink', value: '#123456', file: 'index.html' }]);
  expect(findComponents(p).components.map((c) => c.name)).toEqual(['Ok']);
});

test('css values', () => {
  expect(['#abc', 'rgb(37 99 235 / 50%)', 'hsl(0, 100%, 50%)', '222.2 47.4% 11.2%', '1.5rem', '0', 'calc(1px + 2px)', '2em'].map(cssValue))
    .toEqual(['#AABBCC', '#2563EB80', '#FF0000', '#0F172A', '24px', '0px', null, null]);
});

test('only allowed folders can be read, links included', () => {
  const other = tempDir();
  symlinkSync(other.path, join(dir.path, 'link'));
  expect(authorizeProject(dir.path, [dir.path])).toBeTruthy();
  expect(() => authorizeProject(join(dir.path, 'link'), [dir.path])).toThrow('outside the allowed');
  expect(() => authorizeProject(`${dir.path}/..`, [dir.path])).toThrow('outside the allowed');
  other.remove();
});

test('whether a prop is needed is only said where a type says it', () => {
  const p = project({
    'a.jsx': `export function A({ title, size = 'sm', ...rest }) { return <i />; }`,
    'b.tsx': `import type { Base } from './types';\nexport const B: React.FC<Base & { label: string; hint?: string }> = ({ label, hint, tone }) => <i />;`,
  });
  const [a, b] = ['A', 'B'].map((n) => findComponents(p).components.find((c) => c.name === n)!);
  const said = (c: typeof a) => Object.fromEntries(c!.props.map((x) => [x.name, x.optional]));
  expect([said(a), a!.openProps]).toEqual([{ title: null, size: true }, true]);
  expect([said(b), b!.openProps]).toEqual([{ label: false, hint: true, tone: null }, true]);
});

test('props are read from the file they are declared in', () => {
  const p = project({
    'tsconfig.json': '{ "references": [{ "path": "./apps/web/tsconfig.json" }] }',
    'apps/web/tsconfig.json': '{ "compilerOptions": { "baseUrl": "src", "paths": { "@/*": ["*"] } } }',
    'apps/web/src/kit/index.ts': `export * from './types'; export { buttonVariants as looks } from './looks';`,
    'apps/web/src/kit/types.ts': `type Tone = 'calm' | 'loud'; interface Props { tone: Tone; note?: string } export type { Props as Base };`,
    'apps/web/src/kit/looks.js': `export const buttonVariants = cva('', { variants: { size: { sm: '', lg: '' } } });`,
    'apps/web/src/Chip.tsx': `import type { Base as B } from '@/kit'; import { looks } from './kit/index.js'; import type { Far } from 'some-package';
type Tone = number;
export const Chip = (p: B & VariantProps<typeof looks>) => <i />;
export const Other = (p: B & Far) => <i />;`,
  });
  const [chip, other] = ['Chip', 'Other'].map((n) => findComponents(p).components.find((c) => c.name === n)!);
  // A type is read as its own file means it, whatever the same name is here.
  expect(chip).toMatchObject({ openProps: false, props: [{ name: 'tone', optional: false, values: ['calm', 'loud'] }, { name: 'note', optional: true }, { name: 'size', values: ['sm', 'lg'] }] });
  expect(other).toMatchObject({ openProps: true, props: [{ name: 'tone' }, { name: 'note' }] });
});

test('values are read from the objects and lists a type is made of', () => {
  const p = project({ 'a.tsx': `const SIZE = { large: 1, 'x-small': 2 } as const; const LOOK = { a: 'calm', b: 'loud' } as const; const LIST = ['one', 'two'] as const; const LOOSE = ['one']; const SPREAD = { ...SIZE, more: 1 };
type Size = keyof typeof SIZE;
export const A = (p: { size: Size; look?: (typeof LOOK)[keyof typeof LOOK]; step?: (typeof LIST)[number]; any?: (typeof LOOSE)[number]; most?: keyof typeof SPREAD }) => <i />;` });
  const values = Object.fromEntries(findComponents(p).components[0]!.props.map((x) => [x.name, x.values]));
  // Where not every value can be told, none is claimed.
  expect(values).toEqual({ size: ['large', 'x-small'], look: ['calm', 'loud'], step: ['one', 'two'], any: [], most: [] });
});

test('a changed project is seen as it is now, however soon it is read again', () => {
  const first = project({ 'a.ts': 'one', 'b.ts': 'same' });
  expect([first.read('a.ts'), first.read('b.ts')]).toEqual(['one', 'same']);
  writeFileSync(join(dir.path, 'a.ts'), 'two');
  writeFileSync(join(dir.path, 'c.ts'), 'new');
  const next = new ProjectFiles(dir.path, first);
  expect(next.files).toEqual(['a.ts', 'b.ts', 'c.ts']);
  expect(next.files.map((f) => next.read(f))).toEqual(['two', 'same', 'new']);
});

describe('matching', () => {
  const node = (name: string, props: [string, string, string][]) => ({ id: '1:1', name, component: { componentSetName: name, properties: props.map(([n, kind, value]) => ({ name: n, kind, value, id: null })) } }) as unknown as DesignNode;
  const components = () => findComponents(project({ 'button.tsx': BUTTON, 'icon.tsx': 'export const IconButton = () => <button/>;', 'card.tsx': 'export const Card = () => <div/>;' })).components;

  test('a component is ranked with the props it needs', () => {
    const [best, ...rest] = matchComponent(node('Button', [['Type', 'variant', 'Primary'], ['Size', 'variant', 'Large'], ['Label', 'text', 'Buy'], ['Icon', 'boolean', 'true']]), components());
    expect(best).toMatchObject({ component: 'Button', usage: '<Button variant="primary" size="lg">Buy</Button>', unmappedProps: ['Icon=true'] });
    expect(rest.every((c) => c.score < best!.score)).toBe(true);
  });
  test('a variant becomes a flag only where the prop is one', () => {
    const [c] = findComponents(project({ 'a.tsx': 'export const Tile = (p: { disabled?: boolean; image?: Picture }) => <i />;' })).components;
    const as = (state: string) => matchComponent(node('Tile', [['State', 'variant', state]]), [c!])[0];
    expect(as('Disabled')?.mappedProps).toEqual({ disabled: 'true' });
    expect(as('Image')).toMatchObject({ mappedProps: {}, unmappedProps: ['State=Image'] });
  });
  test('nothing similar gives no match', () => expect(matchComponent(node('Stepper', [['Size', 'variant', 'Large']]), components())).toEqual([]));
  test('a mapping made by hand wins', () => {
    expect(matchComponent(node('Button', []), components(), { component: 'Card', file: 'card.tsx', figmaName: null, props: [], defaults: {} })[0]).toMatchObject({ component: 'Card', source: 'manual', score: 1 });
  });

  describe('a link', () => {
    const link = (v: Record<string, unknown>) => asLinks(new Map([['k', v]])).get('k')!;
    const PILL = `export interface PillProps { tone: 'brand' | 'plain'; text: string; cols?: 1 | 2; big?: boolean }
export default function Pill({ tone, text, cols, big }: PillProps) { return <b>{text}</b>; }`;
    const pill = () => findComponents(project({ 'pill.tsx': PILL, 'button.tsx': BUTTON })).components;
    const figma = node('Button', [['Type', 'variant', 'Primary'], ['Columns', 'variant', '2'], ['Icon', 'boolean', 'true'], ['Title', 'layer', 'Buy']]);

    test('takes properties, values and loose texts where the person said', () => {
      const l = link({ component: 'Pill', file: 'pill.tsx', props: [{ figma: 'Type', prop: 'tone', values: { Primary: 'brand' } }, { figma: 'Columns', prop: 'cols' }, { figma: 'Icon', prop: null }, { figma: 'layer:Title', prop: 'text' }], defaults: { big: 'true', tone: 'plain' } });
      const [best] = matchComponent({ ...figma, texts: ['Buy'] }, pill(), l);
      expect(best).toMatchObject({ component: 'Pill', source: 'manual', usage: '<Pill tone="brand" cols={2} text="Buy" big />', unmappedProps: [], problem: null });
    });
    test('says what would be lost', () => {
      const [best] = matchComponent({ ...figma, texts: ['Buy'] }, pill(), link({ component: 'Pill', file: 'pill.tsx' }));
      expect(best).toMatchObject({ problem: 'its required tone, text could not be told from the design', unmappedProps: ['Type=Primary', 'Columns=2', 'Icon=true'] });
      const l = link({ component: 'Pill', file: 'pill.tsx', defaults: { tone: 'plain', text: '' } });
      expect(matchComponent({ ...figma, texts: ['Buy'] }, pill(), l)[0]?.problem).toBe('not all of its text could be passed to it ("Buy")');
    });
    test('may use a prop of a type that could not be read, and no other', () => {
      const l = (component: string, file: string) => link({ component, file, props: [{ figma: 'Icon', prop: 'disabled' }] });
      expect(pill().map((c) => [c.name, c.openProps])).toEqual([['Button', true], ['Pill', false]]);
      expect(matchComponent(figma, pill(), l('Button', 'button.tsx'))[0]?.mappedProps).toMatchObject({ disabled: 'true' });
      expect(matchComponent(figma, pill(), l('Pill', 'pill.tsx'))[0]).toMatchObject({ mappedProps: {}, unmappedProps: expect.arrayContaining(['Icon=true']) });
    });
    test('decides alone: nothing takes the place of a component that is gone', () => {
      const plain = node('Button', [['Type', 'variant', 'Primary']]);
      expect(chosen(matchComponent(plain, pill()))?.component).toBe('Button');
      for (const l of [link({ component: null }), link({ component: 'Gone', file: 'gone.tsx' })]) expect(chosen(matchComponent(plain, pill(), l), l)).toBeNull();
    });
    test('belongs to the component, not to its place in one file', () => {
      const c = { componentId: '1:2', componentKey: 'abc', componentSetId: null, componentSetKey: null };
      expect(figmaKey({ id: '5:5', component: c }, 'A')).toBe(figmaKey({ id: '9:9', component: { ...c, componentId: '7:7' } }, 'B'));
      expect(figmaKey({ id: '5:5', component: { ...c, componentSetId: '1:1', componentSetKey: 'set' } }, 'A')).toBe('set');
      // Without a key, the same ID in another file is something else.
      expect(figmaKey({ id: '5:5', component: { ...c, componentKey: null } }, 'A')).not.toBe(figmaKey({ id: '5:5', component: { ...c, componentKey: null } }, 'B'));
    });
  });

  test('tokens need the name and the value to agree', () => {
    const tokens = findTokens(project({ 'a.css': ':root { --color-text-strong: #111827; --brand: #2563eb; --radius-card: 8px; } .dark { --danger: #f00 }' }));
    const used = (name: string | null, value: unknown) => ({ id: String(name), name, collection: null, mode: null, value, unresolvedReason: null, uses: 1, properties: [] });
    const r = matchTokens({ usedVariables: [used('text/strong', '#111827'), used('action/primary', '#2563EB'), used('radius/card', 12), used('danger', '#FF0000'), used(null, null)] } as unknown as TokensReport, tokens);
    expect(r.map((m) => [m.status, m.token?.name ?? m.candidates[0]?.name])).toEqual([
      ['matched', '--color-text-strong'], ['ambiguous', '--brand'], ['conflict', '--radius-card'], ['unmatched', undefined], ['unresolved', undefined],
    ]);
  });
});
