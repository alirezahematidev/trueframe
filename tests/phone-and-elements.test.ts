import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { page } from '../fixtures/product-card/page.ts';
import { brief, visualHarness } from './support/harness.ts';

const solid = (r: number, g: number, b: number) => [{ type: 'SOLID', blendMode: 'NORMAL', color: { r, g, b, a: 1 } }];
const box = (x: number, y: number, width: number, height: number) => ({ absoluteBoundingBox: { x: 1000 + x, y: 500 + y, width, height }, size: { x: width, y: height }, relativeTransform: [[1, 0, x], [0, 1, y]] });
const BAR = '<div style="position:absolute;left:0;top:0;width:360px;height:20px;background:#000"></div>';

let h: Awaited<ReturnType<typeof visualHarness>>;
let designId: string;
let n = 0;
/** The badge is drawn as the shape of an icon: a colour behind a mask. */
const MASK = '.badge { mask-image: linear-gradient(#000, #000) }';
/** Compares any markup, not only what the options of the card can say. */
const compare = async (html: string) => {
  const path = `/own${n++}`;
  h.app.pages[path] = html;
  return (await h.tester.compareFrame({ designId, nodeId: '10:1', capture: { url: h.app.url + path } })).report;
};
beforeAll(async () => {
  // The badge is an icon here: a shape without a background of its own.
  h = await visualHarness({ truth: { extra: BAR, css: MASK }, design: (card) => {
    const badge = card.children.find((c) => c.id === '10:7')! as unknown as Record<string, unknown>;
    const { fills } = badge;
    Object.assign(badge, { type: 'FRAME', fills: [], children: [{ id: '10:8', name: 'Shape', type: 'RECTANGLE', ...box(260, 36, 64, 24), cornerRadius: 12, fills }] });
    (card.children as unknown[]).push({ id: '10:9', name: 'iOS Status Bar', type: 'FRAME', layoutPositioning: 'ABSOLUTE', ...box(0, 0, 360, 20), fills: solid(0, 0, 0), children: [] });
    return card;
  } });
  designId = (await h.designs.open('https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1')).id;
});
afterAll(() => h.close());

describe.concurrent('the bar that the phone draws', () => {
  test('is not missed, and the page is told how much room it takes', async () => {
    const r = await h.check({ tagged: true, css: `${MASK} .card { padding-top: calc(4px + env(safe-area-inset-top, 0px)) }` });
    expect(brief(r.findings)).toEqual([]);
    expect(r.verdict.status).toBe('pass');
    expect(r.notes.join('\n')).toMatch(/status bar in the design is drawn by the phone.*20px at the top/);
  });
  test('hides no mistake below it', async () => {
    const r = await h.check({ tagged: true, css: `${MASK} h2 { color: #DC2626 }` });
    expect(brief(r.findings)).toEqual(['10:3 color color']);
    expect(r.verdict.status).toBe('fail');
  });
});

describe.concurrent('what only looks like a difference', () => {
  test('shadows that paint nothing', async () => {
    const r = await h.check({ tagged: true, css: `${MASK} .pic { box-shadow: 0 0 #0000, 0 0 0 0 rgba(0, 0, 0, 0) }` });
    expect(brief(r.findings)).toEqual([]);
    // Tailwind writes its colours like this.
    const of = async (a: number) => brief((await h.check({ tagged: true, css: `${MASK} .pic { box-shadow: 0 0 #0000, 0 6px 20px oklab(0 0 0 / ${a}) }` })).findings);
    expect(await of(0)).toEqual([]);
    expect(await of(0.1)).toContainEqual(expect.stringContaining('shadow box-shadow'));
  });
  test('the colour behind a mask is the colour of the shape', async () => {
    const r = await h.check({ tagged: true, css: MASK });
    expect(brief(r.findings)).toEqual([]);
    expect(brief((await h.check({ tagged: true })).findings)).toEqual(['10:7 background background-color']);
  });
});

describe.concurrent('a custom element', () => {
  const button = (inner: string, css = '') => page({ tagged: true, css: `x-button { display: block; } x-button > div { display: flex; align-items: center; height: 48px; padding: 12px 16px; border-radius: 8px; background: #2563EB; } x-button b { flex: 1; text-align: center; font: 700 16px/24px Inter; color: #fff; } ${MASK} ${css}` })
    .replace(/<button[^>]*>[\s\S]*<\/button>/, `<x-button data-pixelforge-node="10:5">${inner}</x-button>`);
  test('is not blamed for painting on a layer of its own, and its label is found', async () => {
    const r = await compare(button('<div><b>Add to cart</b></div>'));
    expect(brief(r.findings)).toEqual([]);
    expect(r.mapping.unmapped.map((u) => u.id)).toEqual(['10:8']);
    expect(r.verdict.status).toBe('pass');
    expect(r.notes.join('\n')).toContain('x-button draws itself');
  });
  test('that says or shows something else is still found out', async () => {
    const r = await compare(button('<div><b>Buy it now</b></div>', 'x-button { width: 200px }'));
    expect(brief(r.findings)).toEqual(expect.arrayContaining(['10:5 width width']));
    expect(r.verdict.status).toBe('fail');
    expect(r.findings.some((f) => f.nodeId === 'I10:5;20:2')).toBe(true);
  });
  test('whose colour is wrong does not pass, even though no style is compared', async () => {
    const r = await compare(button('<div><b>Add to cart</b></div>', 'x-button > div { background: #1D4ED8 }'));
    expect(r.verdict.status).toBe('fail');
  });
});
