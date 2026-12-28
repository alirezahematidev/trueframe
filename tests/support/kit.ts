import { nodesResponse } from '../../fixtures/product-card/design.ts';
import { writeFiles } from './project.ts';

/** A design system of custom elements, as its package describes it. */
const attribute = (name: string, type: string) => ({ name, type: { text: type } });
const declare = (tagName: string, attributes: object[], slots: object[] = [], more: object = {}) => ({ path: `elements/${tagName.slice(5)}/index.js`, declarations: [{ tagName, attributes, slots, ...more }] });
const manifest = {
  schemaVersion: '1.0.0', modules: [
    declare('acme-button', [attribute('variant', '"primary" | "secondary"'), attribute('size', '"md" | "lg"'), attribute('disabled', 'boolean'), attribute('label', 'string')], [{ name: '', description: 'The label' }, { name: 'start', description: 'An `<acme-icon>` before the label' }]),
    declare('acme-icon', [attribute('name', '"cart" | "close"'), attribute('size', '"sm" | "md" | "lg"'), attribute('color', '"content/1" | "content/2" | "brand/1"')]),
    declare('acme-text', [attribute('variant', '"title-1" | "body-1" | "label-1"'), attribute('color', '"content/1" | "content/2" | "brand/1"')], [{ name: '', description: 'Text' }]),
    declare('acme-row', [attribute('padding-bottom', '"space-0" | "space-2" | "space-4"'), attribute('title-variant', '"title-1" | "body-1" | "label-1"')], [{ name: 'title', description: 'The title' }]),
  ],
};
const element = (name: string) => ({ [`node_modules/@acme/kit/elements/${name}/index.js`]: '' });

/** An app in a repository of several packages, which uses that design system and writes everything its own way. */
export function kitProject(root: string, extra: Record<string, string> = {}): void {
  writeFiles(root, {
    'package.json': JSON.stringify({ name: 'shop', private: true, dependencies: { next: '16', react: '19', tailwindcss: '4', '@acme/kit': '1' }, scripts: { dev: 'next dev apps/shop' } }),
    'node_modules/react/package.json': '{"version":"19.2.0"}',
    'node_modules/@acme/kit/package.json': JSON.stringify({ name: '@acme/kit', version: '1.0.0', customElements: 'custom-elements.json', exports: { './styles.css': './styles.css', './*': './elements/*/index.js' } }),
    'node_modules/@acme/kit/custom-elements.json': JSON.stringify(manifest),
    'node_modules/@acme/kit/styles.css': ':root { --acme-icon-size-sm: 16px; --acme-icon-size-md: 24px; --acme-icon-size-lg: 32px; --acme-color-content-1: #111827; --acme-color-content-2: #6B7280; --acme-color-brand-1: #2563EB; --acme-space-0: 0px; --acme-space-2: 8px; --acme-space-4: 16px; }',
    ...element('button'), ...element('icon'), ...element('text'), ...element('row'),
    'apps/shop/next.config.mjs': 'export default {};',
    'apps/shop/tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'preserve', baseUrl: '.', paths: { '@shop/*': ['./src/*'] } } }),
    'apps/shop/src/app/styles/global.css': '@import "tailwindcss";\n@import "@acme/kit/styles.css";\n@theme { --color-*: initial; --color-surface: #FFFFFF; --color-line: #D1D5DB; --spacing: 4px; }',
    'apps/shop/src/pages/_app.tsx': "import '@shop/app/styles/global.css';\n\nexport default function App({ Component, pageProps }) {\n  return <Component {...pageProps} />;\n}\n",
    'apps/shop/src/pages/index.tsx': "import { CartRow } from '@shop/domains/cart/components/cartRow';\n\nexport default function Home() {\n  return <CartRow />;\n}\n",
    'apps/shop/src/domains/cart/components/cartRow.tsx': "import '@acme/kit/button';\n\nexport function CartRow() {\n  return (\n    <div className='flex p-4 bg-surface'>\n      <acme-button variant='primary'>Pay</acme-button>\n    </div>\n  );\n}\n",
    'apps/shop/src/domains/cart/components/cartTotal.tsx': "import '@acme/kit/text';\n\nexport function CartTotal() {\n  return (\n    <acme-text className='border-line' variant='body-1'>Total</acme-text>\n  );\n}\n",
    'apps/shop/src/domains/search/components/searchBox.tsx': "export function SearchBox() {\n  return <input className='bg-surface' />;\n}\n",
    ...extra,
  });
}

const rgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 });
const solid = (hex: string) => [{ type: 'SOLID', blendMode: 'NORMAL', color: rgb(hex) }];
const box = (x: number, y: number, width: number, height: number, px = 0, py = 0) => ({ absoluteBoundingBox: { x, y, width, height }, size: { x: width, y: height }, relativeTransform: [[1, 0, x - px], [0, 1, y - py]] });
const type = (fontSize: number, fontWeight: number, lineHeightPx: number, fontFamily = 'Inter') => ({ fontFamily, fontWeight, fontSize, lineHeightPx, lineHeightUnit: 'PIXELS', letterSpacing: 0, textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'WIDTH_AND_HEIGHT' });
const hug = { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' };
const variant = (value: string) => ({ type: 'VARIANT', value });
const glyph = (id: string, componentId: string, name: string, x: number, y: number, size: number, px: number, py: number, hex: string) => ({
  id, name, type: 'INSTANCE', componentId, ...box(x, y, size, size, px, py), layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED', fills: [],
  children: [{ id: `I${id};30:2`, name: 'Shape', type: 'VECTOR', ...box(x + 2, y + 2, size - 4, size - 4, x, y), fills: solid(hex) }],
});

/** A screen of a phone: its status bar, a row that was changed after it was set up, a header, and a button that is switched off. */
export const cartScreen = {
  id: '10:1', name: 'Cart summary', type: 'FRAME', ...box(0, 0, 360, 352), clipsContent: true, layoutMode: 'VERTICAL', itemSpacing: 0, layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED', fills: solid('#FFFFFF'),
  children: [
    { id: '11:1', name: 'iOS Status Bar', type: 'INSTANCE', componentId: '31:1', ...box(0, 0, 360, 44), layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'FIXED', fills: [],
      children: [{ id: 'I11:1;31:2', name: 'Time', type: 'TEXT', ...box(24, 14, 40, 18), characters: '9:41', style: type(15, 600, 18, 'SF Pro Text'), fills: solid('#000000') }] },
    { id: '11:2', name: 'Header', type: 'FRAME', ...box(0, 44, 360, 56, 0, 0), layoutMode: 'HORIZONTAL', itemSpacing: 8, paddingLeft: 16, paddingRight: 16, paddingTop: 16, paddingBottom: 16, counterAxisAlignItems: 'CENTER', layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'HUG', fills: [], strokes: solid('#D1D5DB'), individualStrokeWeights: { top: 0, right: 0, bottom: 1, left: 0 }, strokeWeight: 1, strokeAlign: 'INSIDE',
      children: [
        glyph('11:3', '30:1', 'cart', 16, 60, 24, 0, 44, '#2563EB'),
        { id: '11:4', name: 'Heading', type: 'TEXT', ...box(48, 58, 90, 28, 0, 44), ...hug, characters: 'Your cart', style: type(20, 700, 28), styles: { text: 'S:1' }, fills: solid('#111827') },
      ] },
    { id: '11:6', name: 'Row', type: 'INSTANCE', componentId: '33:1', ...box(0, 100, 360, 40), layoutMode: 'VERTICAL', paddingBottom: 16, layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'HUG', fills: [], componentProperties: {},
      children: [{ id: 'I11:6;33:2', name: 'title', type: 'INSTANCE', componentId: '34:1', ...box(0, 100, 80, 24, 0, 100), layoutMode: 'VERTICAL', ...hug, fills: [], componentProperties: { 'Text Style': variant('Label 1') },
        children: [{ id: 'I11:6;33:2;34:2', name: 'title', type: 'TEXT', ...box(0, 100, 80, 24, 0, 100), ...hug, characters: 'Two things', style: type(16, 400, 24), styles: { text: 'S:2' }, fills: solid('#111827') }] }] },
    { id: '11:5', name: 'Button', type: 'INSTANCE', componentId: '32:1', ...box(0, 140, 360, 48), layoutMode: 'HORIZONTAL', itemSpacing: 8, primaryAxisAlignItems: 'CENTER', counterAxisAlignItems: 'CENTER', layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'FIXED', cornerRadius: 8, fills: solid('#2563EB'),
      componentProperties: { Variant: variant('Primary'), Size: variant('lg (48)'), State: variant('Disabled') },
      children: [
        glyph('I11:5;32:3', '30:3', 'close', 120, 156, 16, 0, 140, '#FFFFFF'),
        { id: 'I11:5;32:2', name: 'Label', type: 'TEXT', ...box(144, 152, 70, 24, 0, 140), ...hug, characters: 'Check out', style: type(16, 700, 24), fills: solid('#FFFFFF') },
      ] },
  ],
};
const set = (id: string, name: string) => ({ [id]: { key: `set-${id}`, name, description: '' } });
const component = (id: string, name: string, componentSetId?: string) => ({ [id]: { key: `key-${id}`, name, description: '', remote: true, ...(componentSetId ? { componentSetId } : {}) } });
export const cartResponse = (screen: object = cartScreen) => ({
  ...nodesResponse([]), nodes: { '10:1': {
    document: screen, schemaVersion: 0, styles: { 'S:1': { key: 's1', name: 'type/title-1 (20,28)', styleType: 'TEXT', description: '' }, 'S:2': { key: 's2', name: 'type/body-1', styleType: 'TEXT', description: '' } },
    components: { ...component('30:1', 'cart'), ...component('30:3', 'close'), ...component('31:1', 'iOS Status Bar'), ...component('32:1', 'Variant=Primary, Size=lg (48), State=Disabled', '32:0'), ...component('33:1', 'Row'), ...component('34:1', 'Text Style=Label 1', '34:0') },
    componentSets: { ...set('32:0', 'Button'), ...set('34:0', 'Text Slot/Title') },
  } },
});
