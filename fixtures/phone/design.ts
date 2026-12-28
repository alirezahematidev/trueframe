/** Screens as they are drawn in Figma to look like a phone: with its bars, its frame and its keyboard. Places are relative to what a layer is in. */
interface Layer { name: string; at: [number, number, number, number]; type?: string; fill?: string | null; text?: string; size?: number; kids?: Layer[]; [figma: string]: unknown }

const rgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 });
const solid = (hex: string) => [{ type: 'SOLID', blendMode: 'NORMAL', color: rgb(hex) }];
export const L = (name: string, at: Layer['at'], more: Partial<Layer> = {}): Layer => ({ name, at, ...more });
export const T = (text: string, at: Layer['at'], size = 15, more: Partial<Layer> = {}): Layer => ({ name: text, at, text, size, ...more });

/** As Figma's API sends it. */
export function figma(layer: Layer, id = '1:1', x = 4000, y = 700): Record<string, unknown> & { id: string; children?: object[] } {
  const { name, at: [left, top, width, height], type, fill, text, size = 15, kids, ...rest } = layer;
  let n = 0;
  const [ax, ay] = [x + left, y + top];
  const own = id.includes(':') ? id : `1:${id}`;
  return {
    id: own, name, type: type ?? (text !== undefined ? 'TEXT' : kids ? 'FRAME' : 'RECTANGLE'), absoluteBoundingBox: { x: ax, y: ay, width, height }, size: { x: width, y: height },
    fills: fill === null || (kids && fill === undefined) ? [] : solid(fill ?? '#111827'),
    ...(text !== undefined ? { characters: text, style: { fontFamily: 'Inter', fontWeight: 400, fontSize: size, lineHeightPx: height, lineHeightUnit: 'PIXELS', letterSpacing: 0, textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'WIDTH_AND_HEIGHT' } } : {}),
    ...(kids ? { children: kids.map((k) => figma(k, `${own}${String(++n).padStart(2, '0')}`, ax, ay)) } : {}),
    ...rest,
  };
}

const icons = (x: number, y: number, named = true): Layer[] => [L(named ? 'Cellular' : 'Vector', [x, y, 17, 11]), L(named ? 'Wifi' : 'Union', [x + 22, y, 15, 11]), L(named ? 'Battery' : 'Group', [x + 42, y, 25, 11])];
/** Found by its name, and by nothing else. */
export const namedBar = (w = 375): Layer => L('iOS Status Bar', [0, 0, w, 44], { kids: [] });
/** A bar whose name says nothing. */
export const bar = (o: { w?: number; name?: string; time?: string; named?: boolean; extra?: Layer[] } = {}): Layer => L(o.name ?? 'Frame 12', [0, 0, o.w ?? 375, 44], { kids: [T(o.time ?? '9:41', [21, 13, 30, 18]), ...icons((o.w ?? 375) - 82, 17, o.named), ...(o.extra ?? [])] });
/** The same without anything around it. */
export const looseBar = (named = false): Layer[] => [T('9:41', [21, 13, 30, 18]), ...icons(293, 17, named)];
export const homeLine = (w = 375, h = 812): Layer => L('Rectangle 4', [(w - 134) / 2, h - 13, 134, 5], { cornerRadius: 3 });
export const homeStrip = (w = 375, h = 812): Layer => L('Home Indicator', [0, h - 34, w, 34], { kids: [L('Line', [(w - 134) / 2, 21, 134, 5], { cornerRadius: 3 })] });
export const androidButtons = (w = 360, h = 800): Layer => L('Bottom', [0, h - 48, w, 48], { fill: '#FFFFFF', kids: [L('Polygon 1', [80, 16, 16, 16], { type: 'REGULAR_POLYGON' }), L('Ellipse 1', [172, 16, 16, 16], { type: 'ELLIPSE' }), L('Rectangle 2', [264, 17, 14, 14])] });
export const island = (w = 393): Layer => L('Rectangle 9', [(w - 126) / 2, 11, 126, 37], { fill: '#000000', cornerRadius: 19 });
const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
export const letterKeys = (w: number): Layer[] => ROWS.flatMap((r, y) => [...r].map((c, x) => L(`Key ${c}`, [4 + x * 37 + y * 14, 8 + y * 54, 32, 42], { fill: '#FFFFFF', cornerRadius: 5, kids: [T(c, [10, 10, 12, 22], 20)] })).filter(() => w > 0));
export const systemKeyboard = (w = 375, h = 812): Layer => L('Group 88', [0, h - 291, w, 291], { fill: '#D1D3D9', kids: [...letterKeys(w), T('123', [20, 182, 30, 20]), T('space', [160, 182, 45, 20]), T('return', [310, 182, 45, 20])] });

/** What is designed: a title, a picture and a button. */
export const content = (top = 44): Layer[] => [
  T('Your order', [16, top + 16, 80, 24], 16), L('Picture', [16, top + 56, 343, 200], { fill: '#2563EB', cornerRadius: 12 }), L('Note', [16, top + 272, 343, 80], { fill: '#F3F4F6', cornerRadius: 12 }),
];
export const screen = (kids: Layer[], more: Partial<Layer> = {}, size: [number, number] = [375, 812]): Layer => L('Order', [0, 0, ...size], { fill: '#FFFFFF', clipsContent: true, kids, ...more });
/** A phone with a screen on it, as mock-up files have it. */
export const mockup = (inner: Layer, o: { name?: string; body?: string; extra?: Layer[] } = {}): Layer => {
  const [, , w, h] = inner.at;
  return L(o.name ?? 'Presentation', [0, 0, w + 48, h + 48], { kids: [
    L(o.body ?? 'iPhone 15 bezel', [4, 0, w + 40, h + 48], { fill: '#111111', cornerRadius: 60 }), L('Rectangle 1', [0, 160, 4, 60], { fill: '#333333' }),
    { ...inner, at: [24, 24, w, h] }, ...(o.extra ?? []),
  ] });
};
export type { Layer };
