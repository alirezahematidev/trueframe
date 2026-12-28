import { afterAll, beforeAll, beforeEach, afterEach, expect, test, vi } from 'vitest';
import { join } from 'node:path';
import { Play, reversed, type Shown } from '../apps/dashboard/src/play.ts';
import { frame, PROTOTYPE_URL, prototypeNodes } from '../fixtures/prototype/design.ts';
import { createPlatform, loadConfig, play as scenesOf, type Platform } from '../packages/platform/src/index.ts';
import type { Scene } from '../packages/shared-types/src/index.ts';
import { screens } from './support/screens.ts';
import { mockFigma, tempDir } from './support/servers.ts';

let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
let p: Platform;
/** What the server gives, read once. */
const known = new Map<string, Scene>();
beforeAll(async () => {
  dir = tempDir();
  figma = await mockFigma();
  figma.state.nodes = prototypeNodes({ variants: screens });
  p = createPlatform(loadConfig({ FIGMA_TOKEN: 'secret', PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_DATA: join(dir.path, 'data') }, dir.path));
  const d = await p.open(PROTOTYPE_URL);
  for (const s of (await scenesOf(p, d.id, [frame.id, ...Object.keys(screens)])).scenes) known.set(s.id, s);
});
afterAll(async () => { await p?.close(); await figma?.close(); dir?.remove(); });
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const asked: string[][] = [];
const start = async (o: { moving?: boolean; without?: string[] } = {}) => {
  asked.length = 0;
  const play = new Play('50:1', async (ids) => {
    asked.push(ids);
    const there = ids.filter((id) => known.has(id) && !o.without?.includes(id));
    return { scenes: there.map((id) => structuredClone(known.get(id)!)), missing: ids.filter((id) => !there.includes(id)).map((id) => ({ id, reason: 'Figma did not give this layer' })) };
  });
  await play.start();
  await vi.advanceTimersByTimeAsync(0);
  play.pace(1, o.moving ?? false);
  return { play, top: () => play.get().stack.at(-1)!, shows: (id: string) => { const s = play.get().slots[`${play.get().stack[0]!.key}/${id}`]; return s?.press ?? s?.hover ?? s?.base; } };
};
const click = (play: Play, l: Shown, x: number, y: number) => { play.move(l.key, x, y); play.down(l.key, x, y); play.up(l.key, x, y); };
const said = (play: Play) => play.get().message?.text;

test('hover and press last as long as the pointer does, and come back in the right order', async () => {
  const { play, top, shows } = await start();
  const l = top();
  // What can come next was fetched before anybody asked, together.
  expect(asked[0]).toEqual(['50:1']);
  expect(asked[1]!.toSorted()).toEqual(['60:2', '60:3', '61:2', '70:1', '70:2']);
  expect(play.move(l.key, 200, 200)).toBe(false);
  expect(play.move(l.key, 60, 40)).toBe(true);
  expect(shows('50:2')).toBe('60:2');
  expect(said(play)).toBe('While hovering, “Buy” changes to “State=Hover” (smart animate, 200 ms)');
  play.down(l.key, 60, 40);
  expect(shows('50:2')).toBe('60:3');
  play.up(l.key, 60, 40);
  expect(shows('50:2')).toBe('60:2');
  play.move(l.key, 200, 200);
  expect(shows('50:2')).toBeUndefined();
  // Pressed, and let go somewhere else.
  play.move(l.key, 60, 40); play.down(l.key, 60, 40); play.move(l.key, 200, 200); play.up(l.key, 200, 200);
  expect(shows('50:2')).toBeUndefined();
  play.move(l.key, 60, 40); play.down(l.key, 60, 40); play.cancel();
  expect(shows('50:2')).toBeUndefined();
});

test('a click changes a variant for good, and the variant’s own click changes it back', async () => {
  const { play, top, shows } = await start();
  const l = top();
  click(play, l, 40, 100);
  expect(shows('50:3')).toBe('61:2');
  // The new one is wider, and all of it can be clicked.
  click(play, l, 110, 100);
  expect(shows('50:3')).toBe('61:1');
  click(play, l, 40, 100);
  expect(shows('50:3')).toBe('61:2');
  // The other instance is not touched by any of this.
  expect(shows('50:2')).toBeUndefined();
  expect(play.live(l).filter((h) => h.name === 'Save' || h.name === 'State=Saved')).toMatchObject([{ rect: { x: 16, y: 80, width: 104, height: 48 } }]);
});

test('an instance with a look of its own loses it while it is changed, and that is said', async () => {
  const slot = known.get('50:1')!.slots.find((s) => s.id === '50:2')!;
  slot.own = true;
  try {
    const { play, top } = await start();
    play.move(top().key, 60, 40);
    expect(said(play)).toBe('While hovering, “Buy” changes to “State=Hover” (smart animate, 200 ms). Shown with the text and theme of the component, not with its own');
    click(play, top(), 40, 100);
    expect(said(play)).not.toContain('of the component');
  } finally { slot.own = false; }
});

test('screens and overlays are gone to and come back from', async () => {
  const { play, top } = await start();
  const first = top();
  click(play, first, 40, 100);
  click(play, first, 40, 195);
  expect(top().scene).toBe('70:1');
  expect(play.get().gone).toMatchObject({ stack: [{ scene: '50:1' }], over: false });
  play.arrived();
  expect(play.canGoBack).toBe(true);
  // On that screen: a menu on top, closed by its own button, then back.
  click(play, top(), 40, 65);
  expect(play.get().stack.map((s) => s.scene)).toEqual(['70:1', '70:2']);
  expect(top().at).toEqual({ x: 80, y: 50 });
  click(play, top(), 30, 20);
  expect(play.get().stack.map((s) => s.scene)).toEqual(['70:1']);
  click(play, top(), 30, 20);
  expect(top()).toBe(first);
  play.arrived();
  expect(play.canGoBack).toBe(false);
  // What was changed there still is.
  expect(play.get().slots[`${first.key}/50:3`]?.base).toBe('61:2');
  // A click beside an overlay closes it, and one beside everything shows what reacts.
  click(play, first, 30, 275);
  expect(play.get().stack).toHaveLength(2);
  click(play, first, 290, 470);
  expect(play.get().stack).toHaveLength(1);
  click(play, first, 290, 470);
  expect(play.get().hint).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(play.get().hint).toBe(false);
  play.restart();
  expect(play.get()).toMatchObject({ stack: [{ scene: '50:1' }], slots: {} });
});

test('links are named and not opened, places are scrolled to, and what is not played is said', async () => {
  const { play, top } = await start();
  const l = top();
  click(play, l, 40, 155);
  expect(play.get().message).toMatchObject({ url: 'https://example.com/docs?a=1&b=2' });
  click(play, l, 40, 235);
  expect(play.get().scroll).toMatchObject({ to: { x: 16, y: 344 } });
  click(play, l, 40, 395);
  expect(play.get().message).toEqual({ text: 'On click, “Unsafe” opens javascript:alert(document.cookie)', tone: 'warn' });
  click(play, l, 40, 435);
  expect(play.get().message).toEqual({ text: 'On click, “Later” sets a variable. That is not played here.', tone: 'warn' });
  // With the keyboard, the same.
  play.press(l.key, play.live(l).find((h) => h.name === 'Cart link')!.key);
  expect(top().scene).toBe('70:1');
  expect(play.notes()).toEqual(expect.arrayContaining([expect.stringContaining('cross-fade'), expect.stringContaining('centred')]));
});

test('time runs only while it may, once each time a screen is shown, and as slow as chosen', async () => {
  const still = await start();
  await vi.advanceTimersByTimeAsync(5000);
  expect(still.top().scene).toBe('50:1');
  still.play.pace(0.5, true);
  await vi.advanceTimersByTimeAsync(1500);
  expect(still.top().scene).toBe('50:1');
  await vi.advanceTimersByTimeAsync(200);
  expect(still.top().scene).toBe('70:1');
  still.play.back();
  still.play.stop();
  await vi.advanceTimersByTimeAsync(5000);
  expect(still.top().scene).toBe('50:1');

  // One that stays on its screen does not do it again and again.
  const later = known.get('50:1')!.hotspots.find((h) => h.name === 'Later')!.interactions.find((i) => i.trigger === 'delay')!;
  const kind = later.actions[0]!.kind;
  later.actions[0]!.kind = 'overlay';
  try {
    const { play } = await start({ moving: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(play.get().stack.map((s) => s.scene)).toEqual(['50:1', '70:1']);
    play.stop();
  } finally { later.actions[0]!.kind = kind; }
});

test('what Figma does not give is asked for once more, and then said', async () => {
  const { play, top, shows } = await start({ without: ['70:1', '60:2'] });
  click(play, top(), 40, 195);
  expect(play.get().waiting).toBe('Cart');
  await vi.advanceTimersByTimeAsync(0);
  expect(play.get()).toMatchObject({ waiting: null, message: { tone: 'warn', text: expect.stringContaining('Figma did not give this layer') } });
  expect(top().scene).toBe('50:1');
  play.move(top().key, 60, 40);
  expect(shows('50:2')).toBeUndefined();
  expect(said(play)).toContain('Figma did not give this layer');
});

test('going back runs a transition the other way', () => {
  const easing = { kind: 'ease_out', css: 'ease-out', exact: true };
  expect(reversed({ kind: 'slide_in', direction: 'left', durationMs: 300, easing })).toMatchObject({ kind: 'slide_out', direction: 'right' });
  expect(reversed({ kind: 'dissolve', durationMs: 300, easing })).toEqual({ kind: 'dissolve', durationMs: 300, easing });
  expect(reversed(null)).toBeNull();
});
