import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { page } from '../fixtures/product-card/page.ts';
import { visualHarness } from './support/harness.ts';

let h: Awaited<ReturnType<typeof visualHarness>>;
beforeAll(async () => { h = await visualHarness(); });
afterAll(() => h.close());

test('iterations record improvement, and a fix that breaks something else', async () => {
  const s = h.store.createSession({});
  const first = await h.check({ tagged: true, css: 'h2 { color: red } .pic { border-radius: 0 }' }, s.id);
  expect(first).toMatchObject({ iteration: 1, progress: null });
  const second = await h.check({ tagged: true, css: '.pic { border-radius: 0 }' }, s.id);
  expect(second.progress).toMatchObject({ outcome: 'improved', resolved: ['10:3|color|color'], introduced: [] });
  const third = await h.check({ tagged: true, css: 'button { background: black }' }, s.id);
  expect(third.progress).toMatchObject({ outcome: 'mixed', resolved: ['10:2|radius|border-radius'], introduced: ['10:5|background|background-color'] });
  expect(third.progress?.worseRegions.map((r) => r.nodeId)).toContain('10:5');
  expect(h.store.listIterations(s.id)).toHaveLength(3);
  expect(new Set(h.store.listArtifacts(s.id).map((a) => a.kind))).toEqual(new Set(['reference', 'screenshot', 'heatmap', 'overlay', 'difference', 'report']));
});

test('regression runs use only approved baselines', async () => {
  h.app.pages['/base'] = page();
  h.app.pages['/changed'] = page({ css: 'button { background: green }' });
  const at = (p: string) => ({ url: h.app.url + p, width: 360, height: 352 });
  const b = await h.tester.proposeBaseline('card', at('/base'));
  expect((await h.tester.runRegression('card', at('/base'))).status).toBe('no-baseline');
  h.store.approveBaseline(b.id);
  expect((await h.tester.runRegression('card', at('/base'))).status).toBe('pass');
  expect((await h.tester.runRegression('card', at('/changed'))).status).toBe('fail');
  expect(h.store.approvedBaseline('card', b.environment)?.id).toBe(b.id);
});

describe('capture', () => {
  test('an animated clock and page settle to one image', async () => {
    h.app.pages['/moving'] = `<style>@keyframes k { to { transform: translateX(200px) } } b { display: inline-block; animation: k 1s infinite }</style><b>x</b><i></i><script>document.querySelector('i').textContent = Date.now()</script>`;
    const shots = await Promise.all([0, 1].map(() => h.browser.capture({ url: `${h.app.url}/moving`, width: 300, height: 100 })));
    expect(shots[0]?.stable).toBe(true);
    expect(Buffer.compare(shots[0]!.png, shots[1]!.png)).toBe(0);
  });
  test('an element can be captured at 2x', async () => {
    const c = await h.browser.capture({ url: `${h.app.url}/truth`, width: 800, height: 600, deviceScaleFactor: 2, rootSelector: '.pic' });
    const a = h.store.addArtifact({ data: c.png, mime: 'image/png', kind: 'screenshot' });
    expect(await h.core.imageInfo(a.path)).toMatchObject({ width: 624, height: 320 });
    expect(c.elements[0]).toMatchObject({ rect: { x: 0, y: 0, width: 312, height: 160 } });
  });
  test("Next.js's badge and its error dialog are not part of the page, and an error is told in words", async () => {
    const portal = (inside: string) => `<!doctype html><body style="margin:0;background:#fff"><nextjs-portal></nextjs-portal><script>document.querySelector('nextjs-portal').attachShadow({ mode: 'open' }).innerHTML = '${inside}'</script>`;
    const box = '<div style="position:fixed;inset:0;background:#000"';
    Object.assign(h.app.pages, { '/plain': '<!doctype html><body style="margin:0;background:#fff">', '/badge': portal(`${box}></div>`), '/dialog': portal(`${box} data-nextjs-dialog><b id="nextjs__container_errors_label">Runtime Error</b><i id="nextjs__container_errors_desc">No network</i></div>`) });
    const [plain, badge, dialog] = await Promise.all(['plain', 'badge', 'dialog'].map((p) => h.browser.capture({ url: `${h.app.url}/${p}`, width: 40, height: 40 })));
    expect(Buffer.from(badge!.png).equals(plain!.png)).toBe(true);
    expect(badge!.warnings).toEqual([expect.stringContaining('badge was hidden')]);
    expect(Buffer.from(dialog!.png).equals(plain!.png)).toBe(true);
    expect(dialog!.warnings).toEqual([expect.stringContaining('(Runtime Error: No network)')]);
  });
  test('refuses to leave this machine', async () => {
    await expect(h.browser.capture({ url: 'https://example.com', width: 10, height: 10 })).rejects.toMatchObject({ code: 'blocked_url' });
    await expect(h.browser.capture({ url: 'file:///etc/passwd', width: 10, height: 10 })).rejects.toMatchObject({ code: 'blocked_url' });
  });
  test('a missing page is an error, not a white screenshot', async () => {
    await expect(h.browser.capture({ url: `${h.app.url}/nope`, width: 10, height: 10 })).rejects.toMatchObject({ code: 'page_load_failed' });
  });
});
