/** Builds nodes in the shape of Figma's REST API from sizes and positions relative to the parent. */
type Matrix = [[number, number, number], [number, number, number]];
type Json = Record<string, unknown>;
export interface Spec extends Json { id: string; name: string; type: string; at: [x: number, y: number, width: number, height: number]; /** Clockwise degrees around the top left corner of `at`. */ turn?: number; children?: Spec[] }

export const rgb = (hex: string, a = 1) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a });
export const solid = (hex: string, opacity?: number) => [{ type: 'SOLID', blendMode: 'NORMAL', color: rgb(hex), ...(opacity === undefined ? {} : { opacity }) }];
export const gradient = (type: string, handles: [number, number][], stops: [string, number][]) => [{ type: `GRADIENT_${type}`, blendMode: 'NORMAL', gradientHandlePositions: handles.map(([x, y]) => ({ x, y })), gradientStops: stops.map(([c, position]) => ({ color: rgb(c), position })) }];
export const image = (scaleMode: string, more: Json = {}) => [{ type: 'IMAGE', blendMode: 'NORMAL', scaleMode, imageRef: 'photo', ...more }];
export const type = (fontSize: number, fontWeight: number, lineHeightPx: number, more: Json = {}) => ({
  fontFamily: 'Inter', fontWeight, fontSize, lineHeightPx, lineHeightUnit: 'PIXELS', letterSpacing: 0, textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'HEIGHT', ...more,
});
export const row = (itemSpacing: number, padding: [number, number, number, number], more: Json = {}) => ({ layoutMode: 'HORIZONTAL', itemSpacing, paddingTop: padding[0], paddingRight: padding[1], paddingBottom: padding[2], paddingLeft: padding[3], ...more });
export const column = (...a: Parameters<typeof row>) => ({ ...row(...a), layoutMode: 'VERTICAL' });
export const sizing = (h: 'FILL' | 'HUG' | 'FIXED', v: 'FILL' | 'HUG' | 'FIXED') => ({ layoutSizingHorizontal: h, layoutSizingVertical: v });

const times = (a: Matrix, b: Matrix): Matrix => [0, 1].map((i) => [0, 1, 2].map((j) => a[i]![0]! * b[0]![j]! + a[i]![1]! * b[1]![j]! + (j === 2 ? a[i]![2]! : 0))) as Matrix;
/** `inFrame` is the way from the nearest frame: Figma measures the contents of a group from there, not from the group. */
export function build(spec: Spec, parent: Matrix = [[1, 0, 700], [0, 1, 300]], isRoot = true, inFrame: Matrix = [[1, 0, 0], [0, 1, 0]]): Json {
  const { at: [x, y, w, h], turn = 0, children, ...rest } = spec;
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const local: Matrix = [[c, -s, x], [s, c, y]];
  const world = times(parent, local);
  const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([p, q]) => [world[0][0] * p! + world[0][1] * q! + world[0][2], world[1][0] * p! + world[1][1] * q! + world[1][2]]);
  const [xs, ys] = [corners.map((p) => p[0]!), corners.map((p) => p[1]!)];
  const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  return { ...rest, size: { x: w, y: h }, relativeTransform: isRoot ? [[1, 0, 700], [0, 1, 300]] : times(inFrame, local), absoluteBoundingBox: box, ...(children ? { children: children.map((k) => build(k, world, false, spec.type === 'GROUP' ? times(inFrame, local) : undefined)) } : {}) };
}
