const rgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 });
const solid = (hex: string) => [{ type: 'SOLID', blendMode: 'NORMAL', color: rgb(hex) }];
// The frame sits away from the canvas origin, so absolute and local coordinates differ.
const OX = 1000;
const OY = 500;
const box = (x: number, y: number, width: number, height: number) => ({
  absoluteBoundingBox: { x: OX + x, y: OY + y, width, height }, size: { x: width, y: height },
});
const at = (x: number, y: number) => ({ relativeTransform: [[1, 0, x], [0, 1, y]] });
const text = (fontSize: number, fontWeight: number, lineHeightPx: number, align = 'LEFT') => ({
  fontFamily: 'Inter', fontWeight, fontSize, lineHeightPx, lineHeightUnit: 'PIXELS', letterSpacing: 0,
  textAlignHorizontal: align, textAlignVertical: 'TOP', textAutoResize: 'HEIGHT',
});
const fillWidth = { layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'HUG' };

export const card = {
  id: '10:1', name: 'Product card', type: 'FRAME', ...box(0, 0, 360, 352), ...at(1000, 500), clipsContent: true,
  layoutMode: 'VERTICAL', itemSpacing: 16, paddingTop: 24, paddingRight: 24, paddingBottom: 24, paddingLeft: 24,
  layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG', fills: solid('#FFFFFF'),
  children: [
    { id: '10:2', name: 'Picture', type: 'RECTANGLE', ...box(24, 24, 312, 160), ...at(24, 24), cornerRadius: 12, fills: solid('#D1D5DB') },
    { id: '10:3', name: 'Title', type: 'TEXT', ...box(24, 200, 312, 28), ...at(24, 200), ...fillWidth, characters: 'Running shoe', style: text(20, 700, 28),
      fills: [{ type: 'SOLID', color: rgb('#111827'), boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:1:1' } } }] },
    { id: '10:4', name: 'Description', type: 'TEXT', ...box(24, 244, 312, 20), ...at(24, 244), ...fillWidth, characters: 'Light, quick and made to last', style: text(14, 400, 20), fills: solid('#6B7280') },
    { id: '10:5', name: 'Button', type: 'INSTANCE', componentId: '20:1', ...box(24, 280, 312, 48), ...at(24, 280), layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'FIXED',
      primaryAxisAlignItems: 'CENTER', counterAxisAlignItems: 'CENTER', paddingLeft: 16, paddingRight: 16, paddingTop: 12, paddingBottom: 12, cornerRadius: 8, fills: solid('#2563EB'),
      componentProperties: { Variant: { type: 'VARIANT', value: 'Primary' }, Size: { type: 'VARIANT', value: 'Large' }, 'Label#5:0': { type: 'TEXT', value: 'Add to cart' } },
      children: [{ id: 'I10:5;20:2', name: 'Label', type: 'TEXT', ...box(40, 292, 280, 24), ...at(16, 12), layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'HUG', characters: 'Add to cart', style: text(16, 700, 24, 'CENTER'), fills: solid('#FFFFFF') }] },
    { id: '10:7', name: 'Badge', type: 'FRAME', layoutPositioning: 'ABSOLUTE', ...box(260, 36, 64, 24), ...at(260, 36), cornerRadius: 12, fills: solid('#DC2626'), children: [] },
  ],
};
const components = { '20:1': { key: 'cmp', name: 'Variant=Primary, Size=Large', description: '', componentSetId: '20:0', remote: false } };
const componentSets = { '20:0': { key: 'set', name: 'Button', description: '' } };

export const file = { name: 'Shop', lastModified: '2026-01-02T03:04:05Z', version: '42', role: 'viewer', editorType: 'figma', schemaVersion: 0 };
/** The page the card is on: also a frame in a section, a hidden one and a loose text. */
export const canvas = {
  id: '9:1', name: 'Shop page', type: 'CANVAS', backgroundColor: rgb('#FFFFFF'), children: [
    card,
    { id: '9:2', name: 'States', type: 'SECTION', ...box(500, 0, 500, 500), children: [{ id: '9:3', name: 'Card, sold out', type: 'FRAME', ...box(520, 20, 360, 352), children: [] }] },
    { id: '9:4', name: 'Old card', type: 'FRAME', visible: false, ...box(1200, 0, 360, 352), children: [{ id: '9:5', name: 'Nothing', type: 'FRAME', children: [] }] },
  ],
};
export const nodesResponse = (ids: string[]) => ({
  ...file, nodes: Object.fromEntries(ids.map((id) => [id, id === card.id || id === canvas.id ? { document: id === card.id ? card : canvas, components, componentSets, styles: {}, schemaVersion: 0 } : null])),
});
export const fileResponse = {
  ...file, components, componentSets, styles: {},
  document: { id: '0:0', name: 'Document', type: 'DOCUMENT', children: [{ id: '0:1', name: 'Page 1', type: 'CANVAS', backgroundColor: rgb('#FFFFFF'), children: [{ ...card, children: undefined }] }] },
};
export const variablesResponse = {
  status: 200, error: false,
  meta: {
    variables: { 'VariableID:1:1': { id: 'VariableID:1:1', name: 'text/strong', key: 'k', variableCollectionId: 'C:1', resolvedType: 'COLOR', valuesByMode: { '1:0': rgb('#111827') }, remote: false } },
    variableCollections: { 'C:1': { id: 'C:1', name: 'Theme', defaultModeId: '1:0', modes: [{ modeId: '1:0', name: 'Light' }] } },
  },
};
