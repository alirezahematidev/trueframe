import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { brief, visualHarness } from './support/harness.ts';
import { pixels } from './support/pixels.ts';

// A picture with lines and shapes, so that another one differs in structure too, not only in colour.
const svg = (hue: number, step: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="624" height="320" viewBox="0 0 624 320"><rect width="624" height="320" fill="hsl(${hue} 60% 70%)"/>${Array.from({ length: Math.ceil(624 / step) }, (_, i) => `<rect x="${i * step}" y="${(i * 37) % 200}" width="${step / 2}" height="90" fill="hsl(${(hue + i * 20) % 360} 70% 40%)"/>`).join('')}</svg>`)}`;
const [designs, real] = [svg(210, 80), svg(20, 46)];
const css = '.pic { overflow: hidden } .pic img { display: block; width: 100%; height: 100%; object-fit: cover }';
const img = (src: string, more = '') => ({ css: css + more, picture: `<img alt="" src="${src}">` });

let h: Awaited<ReturnType<typeof visualHarness>>;
let plain: typeof h;
const GRAY = [0xC3, 0xC7, 0xCE];
const kept = (id: string) => pixels(h.store.getArtifact(id).path);
beforeAll(async () => {
  [h, plain] = await Promise.all([
    visualHarness({ truth: img(designs), design: (c) => ({ ...c, children: c.children.map((n) => (n.id === '10:2' ? { ...n, fills: [{ type: 'IMAGE', scaleMode: 'FILL', imageRef: 'photo' }] } : n)) }) }),
    visualHarness(),
  ]);
});
afterAll(async () => { await h.close(); await plain.close(); });

describe.concurrent('a picture in the design that stands for another', () => {
  test('is judged by place, size and shape, and the report says what was not judged', async () => {
    const r = await h.check({ tagged: true, ...img(real) });
    expect(brief(r.findings)).toEqual([]);
    expect(r.verdict.status).toBe('pass');
    expect(r.accuracy.assets).toEqual({ value: 1, passed: 1, checked: 1 });
    expect(r.pictures).toMatchObject({ rule: 'placeholder', items: [{ nodeId: '10:2', status: 'different', covered: true, drawn: false, stretched: false }] });
    // The same gray in both, and the badge on top of it still there. What was there before is kept.
    const [design, page, before] = [r.artifacts.reference, r.artifacts.actual, r.artifacts.originals!.actual].map(kept);
    expect([design!.at(200, 100), page!.at(200, 100)]).toEqual([GRAY, GRAY]);
    expect(before!.at(200, 100)).not.toEqual(GRAY);
    expect([design!.at(292, 48), page!.at(292, 48)]).toEqual([[0xDC, 0x26, 0x26], [0xDC, 0x26, 0x26]]);
    // 312 by 160 of 360 by 352, less the badge on top of it, which is still compared.
    expect(r.pictures!.ignoredPercent).toBeGreaterThan(37);
    expect(r.pictures!.ignoredPercent).toBeLessThan(39.5);
    expect(r.pictures!.whole!.visibleDifferencePercent).toBeGreaterThan(30);
    expect(r.notes.join()).toMatch(/One picture was covered with the same gray in both \(Picture\).*3[789]\.\d% of the frame/);
    expect(r.image.regions.find((x) => x.id === '10:2')).toMatchObject({ overThresholdPercent: expect.any(Number) });
    expect(r.image.regions.find((x) => x.id === '10:7')!.ignoredPercent).toBeLessThan(25);
  });
  test('is judged by its pixels when the rule is exact', async () => {
    const r = await h.check({ tagged: true, ...img(real) }, undefined, 'exact');
    expect(brief(r.findings)).toEqual(['10:2 asset image']);
    expect(r).toMatchObject({ verdict: { status: 'fail' }, pictures: { rule: 'exact', items: [], ignoredPercent: 0, whole: null } });
    expect(r.artifacts.originals).toBeUndefined();
  });
  test('is covered too when the page shows the same one, so that every comparison is made the same way', async () => {
    const r = await h.check({ tagged: true, ...img(designs) });
    expect(r).toMatchObject({ verdict: { status: 'pass' }, pictures: { items: [{ status: 'same', covered: true }] } });
    expect(r.pictures!.ignoredPercent).toBeGreaterThan(37);
    expect(r.pictures!.whole!.visibleDifferencePercent).toBeLessThan(0.1);
  });
  test('is found without tags too', async () => {
    const r = await h.check(img(real));
    expect(r).toMatchObject({ verdict: { status: 'pass' }, pictures: { items: [{ status: 'different' }] } });
  });

  test.each<[string, Parameters<typeof h.check>[0], string]>([
    ['nothing in its place', {}, '10:2 asset image'],
    ['a file that does not load', img('/gone.png'), '10:2 asset image'],
    ['a picture out of proportion', img(real, '.pic img { object-fit: fill; } .card { gap: 16px }').css ? { css: `${css} .pic img { object-fit: fill }`, picture: `<img alt="" src="${real.replace('width%3D%22624%22%20height%3D%22320%22', 'width%3D%22320%22%20height%3D%22320%22')}">` } : {}, '10:2 asset object-fit'],
    ['square corners', img(real, '.pic { border-radius: 0 }'), '10:2 radius border-radius'],
    ['the wrong height', img(real, '.pic { height: 140px }'), '10:2 height height'],
    ['a wrong colour on top of it', img(real, '.badge { background: #16A34A }'), '10:7 background background-color'],
    ['a wrong text below it', { ...img(real), title: 'Walking shoe' }, '10:3 text-content text'],
  ])('does not hide %s', async (_, o, want) => {
    const r = await h.check({ tagged: true, ...o });
    expect(brief(r.findings)).toContain(want);
    expect(r.verdict.status).toBe('fail');
  });

  test('corners cut by nobody show in the pixels, even if no style was checked', async () => {
    // The wrapper is round but does not clip, so the picture has square corners.
    const r = await h.check({ tagged: true, ...img(real, '.pic { overflow: visible }') });
    expect(r.image.mismatchRegionTotal).toBe(4);
    expect(r.findings.filter((f) => f.category === 'unexplained')).not.toEqual([]);
  });
});

test('the little drawing in a placeholder is a part of it, and is covered with it', async () => {
  const mountain = { id: '10:20', name: 'Mountain', type: 'RECTANGLE', fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }] };
  const own = await visualHarness({ design: (c) => ({ ...c, children: c.children.map((n) => { const { x, y } = n.absoluteBoundingBox; return n.id === '10:2' ? { ...n, type: 'FRAME', children: [{ ...mountain, absoluteBoundingBox: { x: x + 120, y: y + 50, width: 60, height: 50 } }] } : n; }) }) });
  try {
    const r = await own.check({ tagged: true, ...img(real) });
    expect(r.pictures!.items).toMatchObject([{ nodeId: '10:2', drawn: true, covered: true }]);
    const at = (id: string) => pixels(own.store.getArtifact(id).path).at(20 + 150, 20 + 75);
    expect([at(r.artifacts.reference), at(r.artifacts.actual)]).toEqual([GRAY, GRAY]);
    expect(r.verdict.status).toBe('pass');
  } finally { await own.close(); }
}, 30_000);

test('a plain box in the design may be a picture on the page', async () => {
  const r = await plain.check({ tagged: true, ...img(real) });
  expect(brief(r.findings)).toEqual([]);
  expect(r).toMatchObject({ verdict: { status: 'pass' }, pictures: { items: [{ nodeId: '10:2', status: 'different', drawn: true }] } });
  expect((await plain.check({ tagged: true, ...img(real) }, undefined, 'exact')).verdict.status).toBe('fail');
});
