/** An invented sheet as designers hand them over: one tile in several states, labels under them, and a box of notes beside. */
const rgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 });
const solid = (hex: string) => [{ type: 'SOLID', blendMode: 'NORMAL', color: rgb(hex) }];
const box = (x: number, y: number, width: number, height: number) => ({ absoluteBoundingBox: { x, y, width, height }, size: { x: width, y: height } });
const text = (id: string, characters: string, at: [number, number, number, number], [fontSize, fontWeight, lineHeightPx]: [number, number, number], color: string, o: object = {}) => ({
  id, name: characters, type: 'TEXT', ...box(...at), characters, fills: solid(color),
  style: { fontFamily: 'Inter', fontWeight, fontSize, lineHeightPx, lineHeightUnit: 'PIXELS', letterSpacing: 0, textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'WIDTH_AND_HEIGHT', ...o },
});

interface TileState { badge?: boolean; old?: boolean; heart?: boolean }
export const TILE = { width: 180, height: 268 };
export function tile(id: string, x: number, y: number, { badge = true, old = true, heart = true }: TileState = {}) {
  const at = (dx: number, dy: number, w: number, h: number): [number, number, number, number] => [x + dx, y + dy, w, h];
  return {
    id, name: 'Listing tile', type: 'INSTANCE', componentId: '50:1', ...box(x, y, TILE.width, TILE.height), fills: solid('#FFFFFF'), clipsContent: true,
    componentProperties: { Badge: { type: 'BOOLEAN', value: badge }, 'Old price': { type: 'BOOLEAN', value: old } },
    children: [
      { id: `${id}1`, name: 'Photo', type: 'RECTANGLE', ...box(...at(0, 0, 180, 180)), fills: [{ type: 'IMAGE', blendMode: 'NORMAL', scaleMode: 'FILL', imageRef: 'photo' }] },
      ...(badge ? [{ id: `${id}2`, name: 'Badge', type: 'FRAME', ...box(...at(8, 8, 40, 16)), cornerRadius: 4, fills: solid('#B91C1C'), children: [text(`${id}3`, 'NEW', at(16, 10, 24, 12), [10, 700, 12], '#FFFFFF')] }] : []),
      ...(heart ? [{ id: `${id}4`, name: 'icon/heart', type: 'INSTANCE', componentId: '50:9', ...box(...at(152, 8, 20, 20)), fills: [], children: [{ id: `${id}5`, name: 'Vector', type: 'VECTOR', ...box(...at(154, 11, 16, 14)), fills: solid('#111827') }] }] : []),
      text(`${id}6`, 'A sample title that runs over two lines', at(8, 188, 164, 36), [12, 400, 18], '#374151', { textAutoResize: 'HEIGHT' }),
      text(`${id}7`, '$ 00.00', at(8, 232, 60, 20), [14, 700, 20], '#111827'),
      ...(old ? [text(`${id}8`, '$ 99.00', at(76, 233, 44, 18), [12, 400, 18], '#9CA3AF'), { id: `${id}9`, name: 'Line', type: 'LINE', ...box(...at(76, 242, 44, 0)), strokes: solid('#9CA3AF'), strokeWeight: 1, fills: [] }] : []),
    ],
  };
}
const NOTE = 'For developers: the listing tile is used in the search results. A tile shows at most three tags, then "+N". The heart pops once when it is pressed.';
export const sheet = {
  id: '40:1', name: 'Listing tile / handover', type: 'SECTION', ...box(0, 0, 1600, 1200), fills: solid('#444444'),
  children: [
    { id: '40:2', name: 'Frame 12', type: 'FRAME', ...box(100, 100, 800, 420), fills: solid('#FFFFFF'), children: [
      text('40:3', '1 · States of the tile', [130, 120, 200, 28], [22, 700, 28], '#111827'),
      tile('41:1', 130, 180), tile('41:2', 350, 180, { badge: false }), tile('41:3', 570, 180, { badge: false, old: false }),
      text('40:4', 'Default', [190, 460, 60, 16], [12, 400, 16], '#111827'), text('40:5', 'Without a badge', [390, 460, 100, 16], [12, 400, 16], '#111827'), text('40:6', 'Full price', [630, 460, 60, 16], [12, 400, 16], '#111827'),
    ] },
    { id: '40:7', name: 'Frame 13', type: 'FRAME', ...box(940, 100, 300, 160), fills: solid('#FFFFFF'), children: [text('40:8', 'For devs', [960, 110, 60, 16], [12, 700, 16], '#2563EB'), text('40:9', NOTE, [960, 134, 260, 100], [12, 400, 18], '#111827', { textAutoResize: 'HEIGHT' })] },
  ],
};
export const screen = { id: '42:1', name: 'Search', type: 'FRAME', ...box(3000, 0, 390, 844), fills: solid('#FFFFFF'), children: [tile('43:1', 3010, 100)] };
/** A row of a page. Names stand under these too, but they are what the page shows and no states of one thing. */
export const row = { id: '44:1', name: 'Categories', type: 'FRAME', ...box(3500, 0, 390, 120), fills: solid('#FFFFFF'), children: ['Chairs', 'Tables', 'Lamps'].flatMap((name, i) => [
  { id: `44:${i + 2}`, name: 'Round picture', type: 'INSTANCE', componentId: '50:8', ...box(3510 + i * 100, 10, 72, 72), fills: solid('#EEEEEE'), componentProperties: { Picture: { type: 'INSTANCE_SWAP', value: `9:${i}` } }, children: [] },
  text(`44:${i + 6}`, name, [3510 + i * 100, 88, 72, 16], [12, 400, 16], '#111827'),
]) };
const components = { '50:8': { key: 'round', name: 'Round picture', description: '', remote: false }, '50:1': { key: 'tile', name: 'Badge=true', description: '', componentSetId: '50:0', remote: false }, '50:9': { key: 'heart', name: 'icon/heart', description: '', remote: false } };
const componentSets = { '50:0': { key: 'tiles', name: 'Listing tile', description: '' } };
const all: Record<string, object> = { [sheet.id]: sheet, [screen.id]: screen, [row.id]: row };
export const nodesResponse = (ids: string[]) => ({ name: 'Market', lastModified: '2026-01-02T03:04:05Z', version: '42', role: 'viewer', editorType: 'figma', schemaVersion: 0, nodes: Object.fromEntries(ids.map((id) => [id, all[id] ? { document: all[id], components, componentSets, styles: {}, schemaVersion: 0 } : null])) });
