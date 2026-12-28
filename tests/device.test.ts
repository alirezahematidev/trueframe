import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { androidButtons, bar, content, figma, homeLine, homeStrip, island, L, letterKeys, looseBar, mockup, namedBar, screen, systemKeyboard, T, type Layer } from '../fixtures/phone/design.ts';
import { CoreClient } from '../packages/core-client/src/index.ts';
import type { Device } from '../packages/shared-types/src/index.ts';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { tempDir } from './support/servers.ts';

let core: CoreClient;
let dir: ReturnType<typeof tempDir>;
let n = 0;
beforeAll(() => { core = new CoreClient(); dir = tempDir(); });
afterAll(() => { core.close(); dir.remove(); });

/** What is recognised in a frame, by the names of its layers. */
async function look(layer: Layer, by = core): Promise<Device & { said: string[]; names: (ids: Iterable<string>) => Promise<string[]> }> {
  const document = figma(layer);
  const id = `d${n++}`;
  const path = join(dir.path, `${id}.json`);
  writeFileSync(path, JSON.stringify({ name: 'File', lastModified: '2026-01-01', version: '1', nodes: { '1:1': { document, components: {}, componentSets: {}, styles: {} } } }));
  await by.buildGraph({ graphId: id, responsePath: path });
  const g = by.graph(id);
  const d = await g.device('1:1');
  return { ...d, said: d.parts.map((p) => `${p.kind}: ${p.nodeIds.length === 1 ? p.name : `${p.nodeIds.length} layers`}`), names: async (ids) => Promise.all([...ids].map(async (x) => (await g.node(x)).name)) };
}
const parts = async (...kids: Layer[]) => (await look(screen(kids))).said;

describe.concurrent('what a phone draws by itself is recognised', () => {
  test('by its name', async () => {
    const d = await look(screen([namedBar(), ...content(), homeStrip()]));
    expect(d.said).toEqual(['status-bar: iOS Status Bar', 'home-indicator: Home Indicator']);
    expect([d.top, d.bottom]).toEqual([44, 34]);
    expect(d.parts[0]!.why).toBe('its name, "iOS Status Bar"');
  });
  test('by a clock with its icons, whatever they are called', async () => {
    const d = await look(screen([bar(), ...content()]));
    expect(d.said).toEqual(['status-bar: Frame 12']);
    expect(d.parts[0]!).toMatchObject({ why: 'a clock beside signs for the network and the battery', reach: 44, confidence: 0.9 });
    // Without names that say so, it is less certain.
    expect((await look(screen([bar({ named: false }), ...content()]))).parts[0]!).toMatchObject({ kind: 'status-bar', confidence: 0.75 });
  });
  test.each(['09:41', '9:41 AM', '۹:۴۱', '12.30'])('with the time written as %s', async (time) => { expect(await parts(bar({ time }))).toEqual(['status-bar: Frame 12']); });
  test('with the network and the charge in words', async () => {
    expect(await parts(bar({ extra: [T('5G', [250, 13, 20, 18]), T('87%', [270, 13, 20, 18])] }))).toEqual(['status-bar: Frame 12']);
  });
  test('also deep inside a header of the design, which stays', async () => {
    const d = await look(screen([L('Header', [0, 0, 375, 100], { kids: [bar({ name: 'Top' }), L('App bar', [0, 44, 375, 56], { kids: [T('Orders', [16, 16, 50, 24])] })] }), ...content(100)]));
    expect(d.said).toEqual(['status-bar: Top']);
    expect(await d.names(d.nodeIds)).not.toContain('App bar');
  });
  test('also when nobody grouped the clock and the icons', async () => {
    const d = await look(screen([...looseBar(), ...content()]));
    expect(d.said).toEqual(['status-bar: 4 layers']);
    expect(await d.names(d.nodeIds)).toEqual(['9:41', 'Vector', 'Union', 'Group']);
  });
  test('the line at the lower edge, alone or in a bar of the design', async () => {
    expect(await parts(...content(), homeLine())).toEqual(['home-indicator: Rectangle 4']);
    const d = await look(screen([...content(), L('Tab bar', [0, 729, 375, 83], { kids: [L('Home icon', [40, 14, 24, 24]), L('Cart icon', [180, 14, 24, 24]), L('Me icon', [310, 14, 24, 24]), L('Rectangle', [120.5, 70, 134, 5], { cornerRadius: 3 })] })]));
    expect(d.said).toEqual(['home-indicator: Rectangle']);
    expect(await d.names(d.nodeIds)).toEqual(['Rectangle']);
  });
  test("Android's bars", async () => {
    const d = await look(screen([bar({ w: 360, time: '12:30' }), androidButtons()], {}, [360, 800]));
    expect(d.said).toEqual(['status-bar: Frame 12', 'navigation-buttons: Bottom']);
    expect(d.bottom).toBe(48);
  });
  test('the camera, the keyboard and the bar of a browser', async () => {
    expect((await look(screen([island(), ...content()], {}, [393, 852]))).said).toEqual(['camera: Rectangle 9']);
    const typing = await look(screen([...content(), systemKeyboard()]));
    expect([typing.said, typing.bottom]).toEqual([['keyboard: Group 88'], 291]);
    const web = await look(screen([L('Safari / Address bar', [0, 44, 375, 50], { kids: [T('shop.example', [140, 16, 90, 18])] }), bar(), ...content(94)]));
    expect([web.said.toSorted(), web.top]).toEqual([['browser-bar: Safari / Address bar', 'status-bar: Frame 12'], 94]);
  });
  test("a window's bar over a page for a large screen", async () => {
    const dots = ['#FF5F57', '#FEBC2E', '#28C840'].map((fill, i) => L('Ellipse', [16 + i * 20, 14, 12, 12], { type: 'ELLIPSE', fill }));
    const d = await look(L('Landing', [0, 0, 1280, 840], { fill: '#FFFFFF', kids: [L('Frame 3', [0, 0, 1280, 40], { fill: '#E5E7EB', kids: [...dots, T('https://shop.example/cart', [540, 10, 200, 20])] }), T('Welcome', [80, 120, 200, 48], 40)] }));
    expect([d.said, d.top]).toEqual([['browser-bar: Frame 3'], 40]);
  });
  test('the outline of a phone laid over the screen', async () => {
    expect(await parts(...content(), L('iPhone bezel', [0, 0, 375, 812], { fill: null, strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }], strokeWeight: 8, strokeAlign: 'INSIDE', cornerRadius: 40 }))).toEqual(['device-frame: iPhone bezel']);
  });
  test('round corners as large as the glass, on a screen only', async () => {
    expect((await look(screen(content(), { cornerRadius: 40 }))).corners).toEqual([40, 40, 40, 40]);
    // A sheet and a card have theirs for themselves.
    expect((await look(screen(content(), { rectangleCornerRadii: [24, 24, 0, 0] }))).corners).toBeNull();
    expect((await look(screen(content(), { cornerRadius: 24 }, [343, 400]))).corners).toBeNull();
  });
});

describe.concurrent('what only resembles it belongs to the design', () => {
  test.each<[string, Layer[]]>([
    ['a bar with the state of an order', [L('Order status bar', [0, 0, 375, 44], { kids: [T('Delivered', [16, 12, 60, 20])] })]],
    ['a header with a title and icons', [L('Header', [0, 0, 375, 56], { kids: [L('Back', [16, 16, 24, 24]), T('Inbox', [160, 16, 50, 24]), L('Search', [335, 16, 24, 24])] })]],
    ['the hour of an event with buttons beside it', [L('Event', [0, 0, 375, 56], { kids: [T('18:30', [16, 16, 50, 24]), L('Share', [295, 16, 24, 24]), L('Like', [335, 16, 24, 24])] })]],
    ['a clock further down', [L('Row', [0, 300, 375, 44], { kids: [T('9:41', [16, 12, 30, 20]), L('Battery', [340, 16, 25, 11]), L('Wifi', [315, 16, 15, 11])] })]],
    ['a clock beside small icons that do something', [L('Row', [0, 0, 375, 44], { kids: [T('9:41', [16, 12, 30, 20]), L('Battery', [340, 16, 25, 11], { interactions: [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'BACK' }] }] }), L('Wifi', [315, 16, 15, 11])] })]],
    ["the app's own bar with three icons", [L('Navigation bar', [0, 756, 375, 56], { kids: [L('Home', [60, 16, 24, 24]), L('Search', [175, 16, 24, 24]), L('Profile', [290, 16, 24, 24])] })]],
    ['a bar called home, with a word in it', [L('Home bar', [0, 772, 375, 40], { kids: [T('Home', [160, 10, 40, 20])] })]],
    ['a progress line higher up', [L('Progress', [120, 760, 134, 5], { cornerRadius: 3 })]],
    ['keys for a PIN', [L('Keypad', [0, 512, 375, 300], { kids: [...'1234567890'].map((d, i) => T(d, [60 + (i % 3) * 110, 20 + Math.floor(i / 3) * 70, 20, 30], 24)) })]],
    ['the letters of a word game', [L('Keyboard', [0, 512, 375, 300], { kids: [...letterKeys(375), T('ENTER', [10, 180, 50, 20])] })]],
    ['a dark pill with a word', [L('Tag', [120, 11, 126, 37], { fill: '#000000', cornerRadius: 19, kids: [T('Sale', [40, 8, 40, 20])] })]],
    ['a header that shows where to browse', [L('Browse header', [0, 0, 375, 56], { kids: [T('Browse', [16, 16, 60, 24])] })]],
  ])('%s', async (_, kids) => { expect(await parts(...kids)).toEqual([]); });
  test('a page of a kiosk that is built with its bar, where the project says so', async () => {
    const own = new CoreClient();
    own.buildsDevice = () => true;
    try { expect(await look(mockup(screen([bar(), ...content()], { cornerRadius: 40 })), own)).toMatchObject({ screenId: '1:1', mockup: null, parts: [], corners: null }); } finally { own.close(); }
  });
});

describe.concurrent('a phone around the screen', () => {
  const inside = async (l: Layer) => { const d = await look(l); return { ...d, screen: (await d.names([d.screenId]))[0] }; };
  test('is not the design; the screen on it is', async () => {
    const d = await inside(mockup(screen([bar(), ...content()], { cornerRadius: 40 })));
    expect(d.screen).toBe('Order');
    expect(d.mockup).toMatchObject({ nodeId: '1:1', name: 'Presentation', confidence: 0.95 });
    expect(d.mockup!.why).toContain('"iPhone 15 bezel" is around it');
    expect([d.said, d.top, d.corners]).toEqual([['status-bar: Frame 12'], 44, [40, 40, 40, 40]]);
  });
  test('also without a status bar, if the layers say what they are', async () => {
    expect((await inside(mockup(screen(content())))).screen).toBe('Order');
    expect((await inside(mockup(screen(content()), { name: 'iPhone mockup', body: 'Rectangle 3' }))).screen).toBe('Order');
    // Nothing says that this is a phone.
    expect((await inside(mockup(screen(content()), { body: 'Rectangle 3' }))).screen).toBe('Presentation');
  });
  test('also when more layers of its size are around the screen', async () => {
    const wrapped = L('Mask group', [0, 0, 375, 812], { type: 'GROUP', kids: [screen([bar(), ...content()])] });
    const d = await inside(L('Board', [0, 0, 600, 1000], { fill: '#EEF2FF', kids: [{ ...mockup(wrapped, { name: 'Device' }), at: [88, 70, 423, 860] }] }));
    expect(d.screen).toBe('Order');
  });
  test.each<[string, Layer]>([
    ['a screen with a box in it', screen([L('Panel', [16, 16, 343, 780], { kids: content(0) })], { name: 'Phone frame' })],
    ['a screen that has its bar at its own edge', screen([bar(), L('Card', [20, 60, 335, 700], { kids: [bar({ w: 335 }), ...content()] })])],
  ])('is not seen in %s', async (_, l) => { const d = await inside(l); expect([d.screenId, d.mockup]).toEqual(['1:1', null]); });
  test('is left to a person where there are several, or other things beside it', async () => {
    const one = mockup(screen([bar(), ...content()]));
    const two = await inside(L('Flow', [0, 0, 900, 860], { kids: [one, { ...one, at: [450, 0, one.at[2], one.at[3]] }] }));
    expect([two.screenId, two.screens.map((s) => s.name)]).toEqual(['1:1', ['Order', 'Order']]);
    const landing = await inside(L('Landing', [0, 0, 1280, 900], { kids: [T('Shop from your phone', [80, 200, 500, 60], 48), { ...one, at: [760, 20, one.at[2], one.at[3]] }] }));
    expect([landing.screenId, landing.mockup, landing.screens.length, landing.parts]).toEqual(['1:1', null, 1, []]);
  });
});
