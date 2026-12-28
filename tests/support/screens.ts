import { on, to, variants } from '../../fixtures/prototype/design.ts';

type Any = Record<string, unknown>;
const white = [{ type: 'SOLID', blendMode: 'NORMAL', color: { r: 1, g: 1, b: 1, a: 1 } }];
const dark = [{ type: 'SOLID', blendMode: 'NORMAL', color: { r: 0.07, g: 0.09, b: 0.15, a: 1 } }];
const label = (id: string, x: number, y: number, width: number, characters: string, interactions: object[]) => ({
  id, name: characters, type: 'TEXT', absoluteBoundingBox: { x, y, width, height: 24 }, size: { x: width, y: 24 }, characters, fills: dark, interactions, layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG',
  style: { fontFamily: 'Inter', fontWeight: 700, fontSize: 16, lineHeightPx: 24, lineHeightUnit: 'PIXELS', letterSpacing: 0, textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'WIDTH_AND_HEIGHT' },
});
/** The screens of the prototype with something on them, to go on from there. */
export const screens: Record<string, object> = {
  ...variants,
  '70:1': { ...(variants['70:1'] as Any), fills: [{ type: 'SOLID', blendMode: 'NORMAL', color: { r: 0.94, g: 0.98, b: 0.95, a: 1 } }], children: [label('70:11', 3016, 16, 40, 'Back', [on('ON_CLICK', { type: 'BACK' })]), label('70:12', 3016, 56, 60, 'To menu', [on('ON_CLICK', to('70:2', 'OVERLAY'))])] },
  '70:2': { ...(variants['70:2'] as Any), fills: white, children: [label('70:21', 3416, 16, 48, 'Close', [on('ON_CLICK', { type: 'CLOSE' })])] },
};
