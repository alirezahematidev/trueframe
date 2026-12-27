import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { page } from '../fixtures/product-card/page.ts';
import { brief, visualHarness } from './support/harness.ts';

let h: Awaited<ReturnType<typeof visualHarness>>;
beforeAll(async () => { h = await visualHarness(); });
afterAll(() => h.close());

describe.concurrent('a faithful page', () => {
  test.each([true, false])('passes with no findings (tagged: %s)', async (tagged) => {
    const r = await h.check({ tagged });
    expect(brief(r.findings)).toEqual([]);
    expect(r.verdict.status).toBe('pass');
    expect(r.image.exact.differentPixels).toBe(0);
    expect(r.mapping.unmapped).toEqual([]);
    expect(r.accuracy.typography).toMatchObject({ value: 1 });
    expect(r.capture).toMatchObject({ stable: true, consoleErrors: [], failedRequests: [] });
  });
});

describe.concurrent('each seeded defect is named, located and nothing else is', () => {
  test.each<[string, Parameters<typeof page>[0], string[]]>([
    ['colour', { css: 'h2 { color: #DC2626 }' }, ['10:3 color color']],
    ['background', { css: 'button { background: #1D4ED8 }' }, ['10:5 background background-color']],
    ['radius', { css: '.pic { border-radius: 0 }' }, ['10:2 radius border-radius']],
    ['font size', { css: 'p { font-size: 13px }' }, ['10:4 typography font-size']],
    ['font weight', { css: 'h2 { font-weight: 400 }' }, ['10:3 typography font-weight']],
    ['font family', { css: 'h2 { font-family: monospace }' }, ['10:3 font font-family']],
    ['missing font file', { boldFont: 'missing', css: 'p { font-family: Inter, Inter }' }, ['10:3 font font-family', 'I10:5;20:2 font font-family']],
    ['text', { title: 'Walking shoe' }, ['10:3 text-content text']],
    ['position', { css: '.badge { left: 240px }' }, ['10:7 position position']],
    ['shadow', { css: '.badge { box-shadow: 0 2px 6px #0008 }' }, ['10:7 shadow box-shadow']],
    ['border', { css: '.pic { border: 2px solid #000 }' }, ['10:2 border border-width']],
    ['opacity', { css: 'button { opacity: .5 }' }, ['10:5 opacity opacity']],
  ])('%s', async (_, o, want) => {
    const r = await h.check({ tagged: true, ...o });
    expect(brief(r.findings).sort()).toEqual(want.sort());
    expect(r.verdict.status).toBe('fail');
    expect(r.findings[0]?.visiblePercent).toBeGreaterThan(0);
  });

  test('a wrong gap is blamed on the gap, not on every element below it', async () => {
    const r = await h.check({ tagged: true, css: '.card { gap: 12px }' });
    const f = brief(r.findings);
    expect(f).toContain('10:1 gap gap');
    expect(r.findings.find((x) => x.category === 'gap')).toMatchObject({ expected: 16, actual: 12 });
    expect(f).not.toContain('I10:5;20:2 position position');
  });

  test('missing and extra content without tags', async () => {
    const r = await h.check({ omitDescription: true, extra: '<i style="position:absolute;left:30px;top:30px">Sale!</i>' });
    expect(brief(r.findings)).toEqual(expect.arrayContaining(['10:4 missing-element text', 'null extra-element text']));
  });

  test('sideways overflow', async () => {
    const r = await h.check({ tagged: true, extra: '</div><div style="width:500px;height:1px">' });
    expect(r.findings).toContainEqual(expect.objectContaining({ category: 'overflow', property: 'width', actual: 500 }));
  });
});

