import { build, column, gradient, image, rgb, row, sizing, solid, type, type Spec } from './figma.ts';

export interface Case {
  name: string;
  /** What this case is meant to catch. */
  about: string;
  node: Record<string, unknown>;
  components?: Record<string, unknown>;
  componentSets?: Record<string, unknown>;
  variables?: { variables: Record<string, unknown>; variableCollections: Record<string, unknown> };
  /** SVG that Figma would export, by node ID. */
  vectors?: Record<string, string>;
  /** Body of a page that draws the design by other means than the generator: placed by hand, not laid out. */
  truth: string;
  /** CSS that must be derived for a node. */
  expect: Record<string, Record<string, string>>;
  dir?: 'rtl';
}
const frame = (w: number, h: number, more: Partial<Spec> & { children: Spec[] }): Record<string, unknown> => build({ id: '1:1', name: 'Benchmark', type: 'FRAME', at: [0, 0, w, h], clipsContent: true, fills: solid('#FFFFFF'), ...sizing('FIXED', 'FIXED'), ...more });
const text = (id: string, name: string, characters: string, at: Spec['at'], style: Record<string, unknown>, color: string, more: Record<string, unknown> = {}): Spec => ({ id, name, type: 'TEXT', at, characters, style, fills: solid(color), ...more });
/** A box placed by hand. */
const div = (x: number, y: number, w: number, h: number, css: string, inner = '') => `<div style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;${css}">${inner}</div>`;
const words = (x: number, y: number, w: number, size: number, weight: number, line: number, color: string, t: string, css = '') => div(x, y, w, line, `font:${weight} ${size}px/${line}px Inter;color:${color};${css}`, t);

const star = '<svg width="48" height="48" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" clip-rule="evenodd" d="M24 3l6 13 14 2-10 10 2 15-12-7-12 7 2-15L4 18l14-2 6-13zm0 14a8 8 0 100 16 8 8 0 000-16z" fill="url(#g)"/><path d="M20 25l3 3 6-7" stroke="#0F172A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><defs><linearGradient id="g" x1="4" y1="3" x2="44" y2="43" gradientUnits="userSpaceOnUse"><stop stop-color="#F59E0B"/><stop offset="1" stop-color="#EF4444"/></linearGradient></defs></svg>';
const masked = '<svg width="120" height="120" viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg"><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="120"><circle cx="60" cy="60" r="60" fill="#fff"/></mask><g mask="url(#m)"><rect width="120" height="120" fill="#0EA5E9"/><rect y="70" width="120" height="50" fill="#14532D"/></g></svg>';

const item = (n: number, x: number, title: string, value: string): Spec => ({
  id: `2:${n}`, name: `Stat ${n}`, type: 'FRAME', at: [x, 0, 128, 76], ...column(4, [12, 12, 12, 12]), ...sizing('FILL', 'HUG'), cornerRadius: 8, fills: solid('#F1F5F9'), strokes: solid('#CBD5E1'), strokeWeight: 1, strokeAlign: 'INSIDE',
  children: [text(`2:${n}1`, 'Title', title, [12, 12, 104, 16], type(12, 400, 16), '#64748B', sizing('FILL', 'HUG')), text(`2:${n}2`, 'Value', value, [12, 32, 104, 32], type(24, 700, 32), '#0F172A', sizing('FILL', 'HUG'))],
});
const avatar = (n: number, color: string): Spec => ({ id: `12:${n}`, name: `Avatar ${n}`, type: 'FRAME', at: [(n - 1) * 32, 0, 48, 48], ...sizing('FIXED', 'FIXED'), cornerRadius: 24, fills: solid(color), strokes: solid('#FFFFFF'), strokeWeight: 3, strokeAlign: 'INSIDE', children: [] });

export const cases: Case[] = [
  {
    name: 'nested-auto-layout', about: 'Rows in columns in rows, with space-between, hugging, filling and inside strokes.',
    node: frame(320, 220, {
      ...column(16, [20, 20, 20, 20]), children: [
        { id: '2:1', name: 'Header', type: 'FRAME', at: [20, 20, 280, 40], ...row(12, [0, 0, 0, 0], { primaryAxisAlignItems: 'SPACE_BETWEEN', counterAxisAlignItems: 'CENTER' }), ...sizing('FILL', 'HUG'), children: [
          { id: '2:2', name: 'Person', type: 'FRAME', at: [0, 0, 172, 40], ...row(12, [0, 0, 0, 0], { counterAxisAlignItems: 'CENTER' }), ...sizing('HUG', 'HUG'), children: [
            { id: '2:3', name: 'Avatar', type: 'ELLIPSE', at: [0, 0, 40, 40], ...sizing('FIXED', 'FIXED'), fills: solid('#7C3AED') },
            { id: '2:4', name: 'Names', type: 'FRAME', at: [52, 2, 120, 36], ...column(0, [0, 0, 0, 0]), ...sizing('FIXED', 'HUG'), children: [text('2:5', 'Name', 'Ada Lovelace', [0, 0, 120, 20], type(14, 700, 20), '#0F172A', sizing('FILL', 'HUG')), text('2:6', 'Role', 'Analyst', [0, 20, 120, 16], type(12, 400, 16), '#64748B', sizing('FILL', 'HUG'))] }] },
          { id: '2:7', name: 'Status', type: 'FRAME', at: [256, 8, 24, 24], ...sizing('FIXED', 'FIXED'), cornerRadius: 6, fills: solid('#22C55E'), children: [] }] },
        { id: '2:8', name: 'Stats', type: 'FRAME', at: [20, 76, 280, 76], ...row(24, [0, 0, 0, 0]), ...sizing('FILL', 'HUG'), children: [item(30, 0, 'Notes', '128'), item(40, 152, 'Tables', '7')] },
        { id: '2:9', name: 'Bar', type: 'FRAME', at: [20, 168, 280, 32], ...row(0, [0, 0, 0, 0]), ...sizing('FILL', 'FILL'), cornerRadius: 16, clipsContent: true, fills: solid('#E2E8F0'), children: [{ id: '2:10', name: 'Done', type: 'RECTANGLE', at: [0, 0, 180, 32], ...sizing('FIXED', 'FILL'), fills: solid('#7C3AED') }] },
      ],
    }),
    truth: div(20, 20, 40, 40, 'border-radius:50%;background:#7C3AED') + words(72, 22, 120, 14, 700, 20, '#0F172A', 'Ada Lovelace') + words(72, 42, 120, 12, 400, 16, '#64748B', 'Analyst') + div(276, 28, 24, 24, 'border-radius:6px;background:#22C55E')
      + div(20, 76, 128, 76, 'box-sizing:border-box;border-radius:8px;background:#F1F5F9;border:1px solid #CBD5E1') + div(172, 76, 128, 76, 'box-sizing:border-box;border-radius:8px;background:#F1F5F9;border:1px solid #CBD5E1')
      + words(32, 88, 104, 12, 400, 16, '#64748B', 'Notes') + words(32, 108, 104, 24, 700, 32, '#0F172A', '128') + words(184, 88, 104, 12, 400, 16, '#64748B', 'Tables') + words(184, 108, 104, 24, 700, 32, '#0F172A', '7')
      + div(20, 168, 280, 32, 'border-radius:16px;background:#E2E8F0;overflow:hidden', div(0, 0, 180, 32, 'background:#7C3AED')),
    expect: { '2:1': { 'justify-content': 'space-between', 'align-items': 'center' }, '2:8': { display: 'flex', gap: '24px' }, '2:30': { padding: '12px', 'border-radius': '8px' }, '2:5': { 'font-size': '14px', 'font-weight': '700' } },
  },
  {
    name: 'mixed-typography', about: 'One text with several weights, sizes, colours, underlines and letter spacings.',
    node: frame(320, 140, { children: [
      { ...text('3:1', 'Price', 'From $49 per month', [20, 20, 280, 40], type(16, 400, 40), '#334155'), characterStyleOverrides: [0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 2, 2, 2, 2, 2], styleOverrideTable: { 1: { fontWeight: 700, fontSize: 32, fills: solid('#DB2777') }, 2: { textDecoration: 'UNDERLINE' } } },
      text('3:2', 'Label', 'Billed yearly', [20, 72, 280, 16], type(12, 700, 16, { letterSpacing: 1.2, textCase: 'UPPER' }), '#64748B'),
      text('3:3', 'Note', 'Centred, two lines of it, wrapping where the box ends', [20, 96, 200, 36], type(13, 400, 18, { textAlignHorizontal: 'CENTER' }), '#0F172A'),
    ] }),
    truth: div(20, 20, 280, 40, 'font:400 16px/40px Inter;color:#334155;white-space:pre', 'From <b style="font-size:32px;color:#DB2777">$49</b> per <u>month</u>') + words(20, 72, 280, 12, 700, 16, '#64748B', 'BILLED YEARLY', 'letter-spacing:1.2px') + div(20, 96, 200, 36, 'font:400 13px/18px Inter;color:#0F172A;text-align:center', 'Centred, two lines of it, wrapping where the box ends'),
    expect: { '3:2': { 'letter-spacing': '1.2px', 'text-transform': 'uppercase' }, '3:3': { 'text-align': 'center' } },
  },
  {
    name: 'rotated', about: 'A turned shape, and a turned group whose contents turn with it.',
    node: frame(320, 200, { children: [
      { id: '4:1', name: 'Card', type: 'RECTANGLE', at: [60, 40, 80, 80], turn: 20, cornerRadius: 12, fills: solid('#F97316') },
      { id: '4:2', name: 'Ribbon', type: 'FRAME', at: [170, 90, 130, 36], turn: -12, fills: solid('#1D4ED8'), cornerRadius: 6, children: [text('4:3', 'Text', 'New arrival', [12, 8, 106, 20], type(14, 700, 20), '#FFFFFF'), { id: '4:4', name: 'Dot', type: 'RECTANGLE', at: [110, 12, 12, 12], fills: solid('#FACC15') }] },
    ] }),
    truth: div(60, 40, 80, 80, 'border-radius:12px;background:#F97316;transform-origin:0 0;transform:rotate(20deg)') + div(170, 90, 130, 36, 'border-radius:6px;background:#1D4ED8;transform-origin:0 0;transform:rotate(-12deg)', words(12, 8, 106, 14, 700, 20, '#fff', 'New arrival') + div(110, 12, 12, 12, 'background:#FACC15')),
    expect: { '4:1': { transform: 'rotate(20deg)', width: '80px' }, '4:2': { transform: 'rotate(-12deg)' } },
  },
  {
    name: 'gradients', about: 'Linear at an angle and with three stops, radial, angular, and layered over a colour.',
    node: frame(320, 200, { children: [
      { id: '5:1', name: 'Linear', type: 'RECTANGLE', at: [20, 20, 130, 70], fills: gradient('LINEAR', [[0, 0], [1, 1], [-0.5, 0.5]], [['#6366F1', 0], ['#EC4899', 1]]) },
      { id: '5:2', name: 'Stops', type: 'RECTANGLE', at: [170, 20, 130, 70], fills: gradient('LINEAR', [[0.5, 0], [0.5, 1], [0, 0]], [['#FDE68A', 0], ['#F59E0B', 0.3], ['#7C2D12', 1]]) },
      { id: '5:3', name: 'Radial', type: 'RECTANGLE', at: [20, 110, 130, 70], fills: gradient('RADIAL', [[0.5, 0.5], [1, 0.5], [0.5, 1]], [['#FFFFFF', 0], ['#0EA5E9', 1]]) },
      { id: '5:4', name: 'Angular', type: 'RECTANGLE', at: [170, 110, 130, 70], fills: gradient('ANGULAR', [[0.5, 0.5], [1, 0.5], [0.5, 1]], [['#22C55E', 0], ['#0F172A', 1]]) },
    ] }),
    // The diagonal runs corner to corner, so its lines of equal colour are not at right angles to it.
    truth: div(20, 20, 130, 70, '', '<svg width="130" height="70" style="display:block"><defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#6366F1"/><stop offset="1" stop-color="#EC4899"/></linearGradient></defs><rect width="130" height="70" fill="url(#a)"/></svg>')
      + div(170, 20, 130, 70, 'background:linear-gradient(#FDE68A,#F59E0B 30%,#7C2D12)') + div(20, 110, 130, 70, 'background:radial-gradient(65px 35px at 50% 50%,#fff,#0EA5E9)') + div(170, 110, 70, 70, 'background:conic-gradient(from 90deg,#22C55E,#0F172A);transform-origin:0 0;transform:scaleX(calc(130/70))'),
    expect: { '5:2': { 'background-image': 'linear-gradient(180deg, #FDE68A 0%, #F59E0B 30%, #7C2D12 100%)' } },
  },
  {
    name: 'masks', about: 'A picture cut to a circle by a mask, which only an export can reproduce.',
    node: frame(320, 160, { children: [
      { id: '6:1', name: 'Portrait', type: 'GROUP', at: [20, 20, 120, 120], children: [{ id: '6:2', name: 'Mask', type: 'ELLIPSE', at: [0, 0, 120, 120], isMask: true, maskType: 'ALPHA', fills: solid('#D9D9D9') }, { id: '6:3', name: 'Sky', type: 'RECTANGLE', at: [0, 0, 120, 120], fills: solid('#0EA5E9') }, { id: '6:4', name: 'Ground', type: 'RECTANGLE', at: [0, 70, 120, 50], fills: solid('#14532D') }] },
      text('6:5', 'Caption', 'Behind a mask', [160, 70, 140, 20], type(14, 400, 20), '#0F172A'),
    ] }),
    vectors: { '6:1': masked },
    truth: div(20, 20, 120, 120, 'border-radius:50%;overflow:hidden;background:#0EA5E9', div(0, 70, 120, 50, 'background:#14532D')) + words(160, 70, 140, 14, 400, 20, '#0F172A', 'Behind a mask'),
    expect: { '6:5': { color: '#0F172A' } },
  },
  {
    name: 'nested-components', about: 'An instance inside an instance, each with its own properties and overrides.',
    node: frame(320, 120, { ...column(0, [24, 24, 24, 24]), children: [{ id: '7:1', name: 'Toolbar', type: 'INSTANCE', componentId: '70:1', at: [24, 24, 272, 72], ...row(12, [16, 16, 16, 16]), ...sizing('FILL', 'HUG'), cornerRadius: 12, fills: solid('#0F172A'), componentProperties: { Tone: { type: 'VARIANT', value: 'Dark' } }, children: [
      { id: 'I7:1;70:2', name: 'Button', type: 'INSTANCE', componentId: '71:1', at: [16, 16, 100, 40], ...row(0, [10, 16, 10, 16]), ...sizing('FIXED', 'HUG'), cornerRadius: 8, fills: solid('#22C55E'), componentProperties: { 'Label#1:0': { type: 'TEXT', value: 'Save' }, State: { type: 'VARIANT', value: 'Default' } }, children: [text('I7:1;70:2;71:2', 'Label', 'Save', [16, 10, 68, 20], type(14, 700, 20, { textAlignHorizontal: 'CENTER' }), '#052E16', sizing('FILL', 'HUG'))] },
      { id: 'I7:1;70:3', name: 'Button', type: 'INSTANCE', componentId: '71:3', at: [128, 16, 100, 40], ...row(0, [10, 16, 10, 16]), ...sizing('FIXED', 'HUG'), cornerRadius: 8, fills: solid('#334155'), componentProperties: { 'Label#1:0': { type: 'TEXT', value: 'Cancel' }, State: { type: 'VARIANT', value: 'Quiet' } }, children: [text('I7:1;70:3;71:4', 'Label', 'Cancel', [16, 10, 68, 20], type(14, 700, 20, { textAlignHorizontal: 'CENTER' }), '#F8FAFC', sizing('FILL', 'HUG'))] }] }] }),
    components: { '70:1': { key: 'k1', name: 'Tone=Dark', description: '', componentSetId: '70:0', remote: false }, '71:1': { key: 'k2', name: 'State=Default', description: '', componentSetId: '71:0', remote: false }, '71:3': { key: 'k3', name: 'State=Quiet', description: '', componentSetId: '71:0', remote: false } },
    componentSets: { '70:0': { key: 's1', name: 'Toolbar', description: '' }, '71:0': { key: 's2', name: 'Button', description: '' } },
    truth: div(24, 24, 272, 72, 'border-radius:12px;background:#0F172A') + div(40, 40, 100, 40, 'border-radius:8px;background:#22C55E') + div(152, 40, 100, 40, 'border-radius:8px;background:#334155') + words(56, 50, 68, 14, 700, 20, '#052E16', 'Save', 'text-align:center') + words(168, 50, 68, 14, 700, 20, '#F8FAFC', 'Cancel', 'text-align:center'),
    expect: { 'I7:1;70:3': { 'background-color': '#334155', padding: '10px 16px' } },
  },
  {
    name: 'variable-aliases', about: 'Colours and spacing bound to variables that point to other variables.',
    node: frame(320, 100, { ...row(16, [24, 24, 24, 24]), boundVariables: { itemSpacing: { type: 'VARIABLE_ALIAS', id: 'V:3' } }, children: [
      { id: '8:1', name: 'Primary', type: 'FRAME', at: [24, 24, 128, 52], ...sizing('FILL', 'FILL'), fills: [{ ...solid('#BE123C')[0]!, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:1' } } }], children: [] },
      { id: '8:2', name: 'Second', type: 'FRAME', at: [168, 24, 128, 52], ...sizing('FILL', 'FILL'), fills: solid('#E11D48'), children: [] }] }),
    variables: {
      variables: {
        'V:1': { id: 'V:1', name: 'action/background', key: 'a', variableCollectionId: 'C:1', resolvedType: 'COLOR', valuesByMode: { l: { type: 'VARIABLE_ALIAS', id: 'V:2' } }, remote: false }, 'V:2': { id: 'V:2', name: 'rose/700', key: 'b', variableCollectionId: 'C:2', resolvedType: 'COLOR', valuesByMode: { x: rgb('#BE123C') }, remote: false },
        'V:3': { id: 'V:3', name: 'space/gap', key: 'c', variableCollectionId: 'C:1', resolvedType: 'FLOAT', valuesByMode: { l: { type: 'VARIABLE_ALIAS', id: 'V:4' } }, remote: false }, 'V:4': { id: 'V:4', name: 'size/16', key: 'd', variableCollectionId: 'C:2', resolvedType: 'FLOAT', valuesByMode: { x: 16 }, remote: false },
      },
      variableCollections: { 'C:1': { id: 'C:1', name: 'Semantic', defaultModeId: 'l', modes: [{ modeId: 'l', name: 'Light' }] }, 'C:2': { id: 'C:2', name: 'Primitive', defaultModeId: 'x', modes: [{ modeId: 'x', name: 'Value' }] } },
    },
    truth: div(24, 24, 128, 52, 'background:#BE123C') + div(168, 24, 128, 52, 'background:#E11D48'),
    expect: { '8:1': { 'background-color': '#BE123C' }, '1:1': { gap: '16px' } },
  },
  {
    name: 'image-cropping', about: 'The same picture filling, fitting, cropped by hand and tiled.',
    node: frame(320, 240, { children: [
      { id: '9:1', name: 'Fill', type: 'RECTANGLE', at: [20, 20, 130, 90], cornerRadius: 10, fills: image('FILL') }, { id: '9:2', name: 'Fit', type: 'RECTANGLE', at: [170, 20, 130, 90], fills: [...solid('#1E293B'), ...image('FIT')] },
      { id: '9:3', name: 'Crop', type: 'RECTANGLE', at: [20, 130, 130, 90], fills: image('STRETCH', { imageTransform: [[0.5, 0, 0.25], [0, 0.6, 0.3]] }) }, { id: '9:4', name: 'Tile', type: 'RECTANGLE', at: [170, 130, 130, 90], fills: image('TILE', { scalingFactor: 0.25 }) },
    ] }),
    truth: div(20, 20, 130, 90, 'border-radius:10px;background:url(/photo.png) center/cover') + div(170, 20, 130, 90, 'background:#1E293B', '<img src="/photo.png" style="position:absolute;left:0;top:12.5px;width:130px;height:65px">')
      + div(20, 130, 130, 90, 'overflow:hidden', '<img src="/photo.png" style="position:absolute;left:-65px;top:-45px;width:260px;height:150px">') + div(170, 130, 130, 90, 'background:url(/photo.png) 0 0/50px 25px'),
    expect: { '9:1': { 'border-radius': '10px' } },
  },
  {
    name: 'rtl', about: 'Persian text and a row that is read from right to left.', dir: 'rtl',
    node: frame(320, 140, { ...column(12, [20, 20, 20, 20], { counterAxisAlignItems: 'MAX' }), children: [
      text('10:1', 'Title', 'نمایشگاه تصاویر', [20, 20, 280, 32], type(20, 700, 32, { fontFamily: 'Vazirmatn', textAlignHorizontal: 'RIGHT' }), '#0F172A', sizing('FILL', 'HUG')),
      { id: '10:2', name: 'Row', type: 'FRAME', at: [20, 64, 280, 56], ...row(12, [12, 12, 12, 12], { counterAxisAlignItems: 'CENTER' }), ...sizing('FILL', 'HUG'), cornerRadius: 10, fills: solid('#F1F5F9'), children: [
        text('10:3', 'Detail', 'دوازده تصویر تازه', [12, 16, 212, 24], type(14, 400, 24, { fontFamily: 'Vazirmatn', textAlignHorizontal: 'RIGHT' }), '#475569', sizing('FILL', 'HUG')), { id: '10:4', name: 'Mark', type: 'RECTANGLE', at: [236, 12, 32, 32], ...sizing('FIXED', 'FIXED'), cornerRadius: 8, fills: solid('#0D9488') }] },
    ] }),
    truth: div(20, 20, 280, 32, 'font:700 20px/32px Vazirmatn;color:#0F172A;direction:rtl;text-align:right', 'نمایشگاه تصاویر') + div(20, 64, 280, 56, 'border-radius:10px;background:#F1F5F9') + div(32, 80, 212, 24, 'font:400 14px/24px Vazirmatn;color:#475569;direction:rtl;text-align:right', 'دوازده تصویر تازه') + div(256, 76, 32, 32, 'border-radius:8px;background:#0D9488'),
    expect: { '10:3': { direction: 'rtl' } },
  },
  {
    name: 'shadows-and-blur', about: 'Drop shadows with spread, inner shadows, a blurred layer and a blurred background.',
    node: frame(320, 200, { children: [
      { id: '11:1', name: 'Raised', type: 'RECTANGLE', at: [30, 24, 110, 64], cornerRadius: 12, fills: solid('#FFFFFF'), effects: [{ type: 'DROP_SHADOW', visible: true, color: rgb('#0F172A', 0.25), offset: { x: 0, y: 8 }, radius: 20, spread: -2, blendMode: 'NORMAL' }, { type: 'DROP_SHADOW', visible: true, color: rgb('#0F172A', 0.1), offset: { x: 0, y: 1 }, radius: 3, blendMode: 'NORMAL' }] },
      { id: '11:2', name: 'Sunken', type: 'RECTANGLE', at: [180, 24, 110, 64], cornerRadius: 12, fills: solid('#E2E8F0'), effects: [{ type: 'INNER_SHADOW', visible: true, color: rgb('#0F172A', 0.3), offset: { x: 0, y: 3 }, radius: 6, blendMode: 'NORMAL' }] },
      { id: '11:3', name: 'Glow', type: 'ELLIPSE', at: [50, 120, 60, 60], fills: solid('#A855F7'), effects: [{ type: 'LAYER_BLUR', visible: true, radius: 16 }] },
      { id: '11:4', name: 'Stripe', type: 'RECTANGLE', at: [180, 140, 110, 12], fills: solid('#DC2626') },
      { id: '11:5', name: 'Glass', type: 'RECTANGLE', at: [200, 116, 70, 64], cornerRadius: 10, fills: solid('#FFFFFF', 0.4), effects: [{ type: 'BACKGROUND_BLUR', visible: true, radius: 12 }] },
    ] }),
    // Figma's blur radius is twice the standard deviation that CSS filters take.
    truth: div(30, 24, 110, 64, 'border-radius:12px;background:#fff;box-shadow:0 1px 3px rgb(15 23 42/.1),0 8px 20px -2px rgb(15 23 42/.25)') + div(180, 24, 110, 64, 'border-radius:12px;background:#E2E8F0;box-shadow:inset 0 3px 6px rgb(15 23 42/.3)') + div(50, 120, 60, 60, 'border-radius:50%;background:#A855F7;filter:blur(8px)') + div(180, 140, 110, 12, 'background:#DC2626') + div(200, 116, 70, 64, 'border-radius:10px;background:rgb(255 255 255/.4);backdrop-filter:blur(6px)'),
    expect: { '11:3': { filter: 'blur(8px)' }, '11:5': { 'backdrop-filter': 'blur(6px)' } },
  },
  {
    name: 'overlapping', about: 'Negative spacing, a reversed stack, a badge outside the flow and a translucent group.',
    node: frame(320, 180, { children: [
      { id: '12:10', name: 'Avatars', type: 'FRAME', at: [20, 20, 112, 48], ...row(-16, [0, 0, 0, 0]), ...sizing('HUG', 'HUG'), children: [avatar(1, '#F43F5E'), avatar(2, '#3B82F6'), avatar(3, '#10B981')] },
      { id: '12:20', name: 'Reversed', type: 'FRAME', at: [180, 20, 112, 48], ...row(-16, [0, 0, 0, 0], { itemReverseZIndex: true }), ...sizing('HUG', 'HUG'), children: [avatar(1, '#F43F5E'), avatar(2, '#3B82F6'), avatar(3, '#10B981')].map((a) => ({ ...a, id: a.id.replace('12:', '12:2') })) },
      { id: '12:30', name: 'Card', type: 'FRAME', at: [20, 92, 180, 68], ...column(0, [16, 16, 16, 16]), ...sizing('FIXED', 'FIXED'), cornerRadius: 10, fills: solid('#FEF3C7'), children: [text('12:31', 'Text', 'Three people', [16, 16, 148, 20], type(14, 400, 20), '#78350F', sizing('FILL', 'HUG')), { id: '12:32', name: 'Count', type: 'FRAME', layoutPositioning: 'ABSOLUTE', at: [164, -10, 28, 28], cornerRadius: 14, fills: solid('#DC2626'), children: [] }] },
      { id: '12:40', name: 'Faded', type: 'GROUP', at: [220, 92, 80, 68], opacity: 0.5, children: [{ id: '12:41', name: 'A', type: 'RECTANGLE', at: [0, 0, 50, 50], fills: solid('#1D4ED8') }, { id: '12:42', name: 'B', type: 'RECTANGLE', at: [30, 18, 50, 50], fills: solid('#FACC15') }] },
    ] }),
    truth: [['#F43F5E', 0], ['#3B82F6', 32], ['#10B981', 64]].map(([c, x]) => div(20 + Number(x), 20, 48, 48, `box-sizing:border-box;border:3px solid #fff;border-radius:50%;background:${c}`)).join('') + [['#10B981', 64], ['#3B82F6', 32], ['#F43F5E', 0]].map(([c, x]) => div(180 + Number(x), 20, 48, 48, `box-sizing:border-box;border:3px solid #fff;border-radius:50%;background:${c}`)).join('')
      + div(20, 92, 180, 68, 'border-radius:10px;background:#FEF3C7') + words(36, 108, 148, 14, 400, 20, '#78350F', 'Three people') + div(184, 82, 28, 28, 'border-radius:50%;background:#DC2626') + div(220, 92, 80, 68, 'opacity:.5', div(0, 0, 50, 50, 'background:#1D4ED8') + div(30, 18, 50, 50, 'background:#FACC15')),
    expect: { '12:40': { opacity: '0.5' }, '12:32': { position: 'absolute' } },
  },
  {
    name: 'complex-icons', about: 'Icons with holes, strokes and gradients, as exported by Figma.',
    node: frame(320, 100, { ...row(24, [26, 24, 26, 24], { counterAxisAlignItems: 'CENTER' }), children: [
      { id: '13:1', name: 'icon/star', type: 'FRAME', at: [24, 26, 48, 48], ...sizing('FIXED', 'FIXED'), children: [{ id: '13:2', name: 'Shape', type: 'BOOLEAN_OPERATION', booleanOperation: 'SUBTRACT', at: [4, 3, 40, 40], fills: gradient('LINEAR', [[0, 0], [1, 1], [0, 1]], [['#F59E0B', 0], ['#EF4444', 1]]), children: [{ id: '13:3', name: 'Star', type: 'STAR', at: [4, 3, 40, 40], fills: solid('#000000') }, { id: '13:4', name: 'Hole', type: 'ELLIPSE', at: [16, 17, 16, 16], fills: solid('#000000') }] }, { id: '13:5', name: 'Tick', type: 'VECTOR', at: [20, 21, 9, 7], strokes: solid('#0F172A'), strokeWeight: 2 }] },
      text('13:6', 'Label', 'Verified seller', [96, 40, 200, 20], type(14, 700, 20), '#0F172A', sizing('FILL', 'HUG')),
    ] }),
    vectors: { '13:1': star },
    truth: div(24, 26, 48, 48, '', star.replaceAll('#g', '#h').replace('id="g"', 'id="h"')) + words(96, 40, 200, 14, 700, 20, '#0F172A', 'Verified seller'),
    expect: { '13:6': { 'font-weight': '700' } },
  },
];

/** One page and the two frames it was designed for. Not generated: a frame cannot say how a layout adapts. */
export const responsive = {
  name: 'responsive', about: 'One page against a phone frame and a tablet frame, and widths in between that no frame covers.',
  frames: [320, 640].map((w, i) => {
    const wide = w === 640;
    const cards = [0, 1].map((k): Spec => ({ id: `1${i}:${k + 2}`, name: `Card ${k + 1}`, type: 'FRAME', at: wide ? [24 + k * 304, 68, 288, 80] : [16, 60 + k * 92, 288, 80], cornerRadius: 10, fills: solid(k ? '#FDE68A' : '#BFDBFE'), children: [text(`1${i}:${k + 6}`, 'Text', k ? 'Evening' : 'Morning', [16, 30, 256, 20], type(14, 400, 20), '#0F172A')] }));
    return { width: w, height: wide ? 172 : 248, node: build({ id: `1${i}:1`, name: wide ? 'Tablet' : 'Phone', type: 'FRAME', at: [0, 0, w, wide ? 172 : 248], fills: solid('#FFFFFF'), children: [text(`1${i}:9`, 'Title', 'Today', [wide ? 24 : 16, wide ? 24 : 16, 200, 28], type(20, 700, 28), '#0F172A'), ...cards] }),
      truth: words(wide ? 24 : 16, wide ? 24 : 16, 200, 20, 700, 28, '#0F172A', 'Today') + [0, 1].map((k) => { const [x, y] = wide ? [24 + k * 304, 68] : [16, 60 + k * 92]; return div(x!, y!, 288, 80, `border-radius:10px;background:${k ? '#FDE68A' : '#BFDBFE'}`) + words(x! + 16, y! + 30, 256, 14, 400, 20, '#0F172A', k ? 'Evening' : 'Morning'); }).join('') };
  }),
  css: '*{box-sizing:border-box;margin:0}main{padding:16px}h1{font:700 20px/28px Inter;color:#0F172A}ul{list-style:none;padding:0;margin-top:16px;display:grid;gap:12px}li{height:80px;border-radius:10px;background:#BFDBFE;padding:30px 16px;font:400 14px/20px Inter;color:#0F172A}li+li{background:#FDE68A}@media(min-width:600px){main{padding:24px}ul{grid-template-columns:1fr 1fr;gap:16px}}',
  body: '<main><h1>Today</h1><ul><li>Morning</li><li>Evening</li></ul></main>',
};
