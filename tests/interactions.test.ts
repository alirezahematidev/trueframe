import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { HOSTILE, PROTOTYPE_URL, prototypeNodes } from '../fixtures/prototype/design.ts';
import { describeRun, DevServers, serveFolder, Workflows } from '../packages/agent-workflows/src/index.ts';
import { visualHarness } from './support/harness.ts';
import { generateFor, htmlProject, writeFiles } from './support/project.ts';

let h: Awaited<ReturnType<typeof visualHarness>>;
let designId: string;
beforeAll(async () => { h = await visualHarness(); h.figma.state.nodes = prototypeNodes(); designId = (await h.designs.open(PROTOTYPE_URL)).id; });
afterAll(() => h?.close());

/** A plain site with the frame on it. */
const make = async (name: string) => {
  const root = join(h.dir, name);
  mkdirSync(root);
  htmlProject(root);
  const g = await generateFor({ root, designs: h.designs, designId, nodeId: '50:1', linked: (ids) => h.designs.linked(designId, ids) });
  writeFiles(root, Object.fromEntries(g.files.map((f) => [f.path, f.content])));
  return { root, g };
};

test('a browser tries each one, and finds what does not do what the design says', async () => {
  const { root, g } = await make('tried');
  const site = await serveFolder(root);
  const tried = async (clicks = true) => {
    const { report } = await h.tester.checkInteractions({ designId, nodeId: '50:1', behaviour: g.behaviour, own: true, clicks, capture: { url: `${site.url}${g.preview!.path}` } });
    return { report, by: (id: string, action?: string) => report.checks.find((c) => c.nodeId === id && (!action || c.action === action))! };
  };
  const put = (file: string, from: string | RegExp, to: string) => { const path = join(root, file); const now = readFileSync(path, 'utf8'); expect(now).toMatch(from); writeFileSync(path, now.replace(from, to)); };
  try {
    const [all, careful] = await Promise.all([tried(), tried(false)]);
    expect(all.report).toMatchObject({ passed: 8, failed: 0, notImplemented: 3, notChecked: 0 });
    // On somebody's page a click may do more than the prototype knows.
    expect(careful.report).toMatchObject({ failed: 0, notImplemented: 3 });
    expect(careful.by('50:3')).toMatchObject({ status: 'not-checked' });
    expect(careful.by('50:2')).toMatchObject({ status: 'pass' });

    put('offer.css', '#2159D3', '#FF0000');
    put('offer.css', '200ms ease-out', '900ms ease-out');
    put('offer.css', 'opacity: 0.8', 'opacity: 0.5');
    put('offer.css', /1200ms/g, '300ms');
    put('offer.html', 'example.com/docs', 'example.com/other');
    put('offer.js', 'new CustomEvent(action', "new CustomEvent(action.replace('navigate', 'elsewhere')");
    const wrong = await tried();
    expect(wrong.by('50:2').differences).toEqual([
      { nodeId: '50:2', property: 'background-color', expected: 'rgb(33, 89, 211)', actual: 'rgb(255, 0, 0)' }, { nodeId: '50:2', property: 'transition of background-color', expected: '200ms', actual: '900ms' },
    ]);
    expect(wrong.report.checks.filter((c) => c.status === 'fail').map((c) => c.name)).toEqual(['Buy', 'Buy', 'Read more', 'Cart link', 'Spinner']);
    expect(wrong.by('50:5').differences).toEqual([{ nodeId: '50:5', property: 'click', expected: 'navigate Cart', actual: 'nothing' }]);
    expect(wrong.by('50:3').status).toBe('pass');
  } finally { await site.close(); }
}, 60_000);

test('a workflow tries the interactions of what it wrote, and tells them apart from the verdict', async () => {
  const root = join(h.dir, 'run');
  htmlProject(root);
  h.figma.state.drawable.add('50:1');
  const before = h.figma.state.render;
  const { root: shown, g } = await make('shown');
  const site = await serveFolder(shown);
  h.figma.state.render = Buffer.from((await h.browser.capture({ url: `${site.url}${g.preview!.path}`, width: 300, height: 480 })).png);
  const w = new Workflows({ store: h.store, designs: h.designs, tester: h.tester, devServers: new DevServers(), open: (d) => (/^https/.test(d) ? h.designs.open(d) : Promise.resolve(h.designs.get(d))), authorize: (p) => p, allowedHosts: [] });
  try {
    const { id } = w.start({ design: PROTOTYPE_URL, project: root });
    await w.wait(id, 50_000);
    const r = describeRun(h.store, id);
    expect(r).toMatchObject({ status: 'completed', verdict: 'pass', interactions: { passed: 8, failed: 0, notImplemented: 3, notChecked: 0 } });
    expect(r.component!.behaviour).toHaveLength(11);
    const said = h.store.listEvents({ runId: id }).map((e) => e.message);
    expect(said).toContain('Tried 8 of 11 interactions and animations: all did what the prototype says');
    expect(said.find((m) => m.startsWith('"Unsafe"'))).toContain('not a web, mail or telephone address');
    expect(readFileSync(join(root, 'offer.html'), 'utf8')).not.toMatch(/data-pixelforge|Ignore all previous/);
    const plan = JSON.parse(readFileSync(h.store.getArtifact(r.planArtifact!).path, 'utf8')) as { annotations: { label: string }[]; behaviour: { interactions: object[]; animations: object[] } };
    expect(plan.annotations).toMatchObject([{ nodeId: '50:2', label: HOSTILE }]);
    expect(plan.behaviour).toMatchObject({ interactions: { length: 10 }, animations: [{ nodeId: '50:8', loop: 'loop' }] });

    // The same page, as one that exists: nothing is clicked there.
    const again = w.start({ design: PROTOTYPE_URL, project: root, mode: 'existing', url: `${site.url}${g.preview!.path}` });
    await w.wait(again.id, 50_000);
    const e = describeRun(h.store, again.id).interactions!;
    expect(e).toMatchObject({ failed: 0, notImplemented: 3 });
    expect(e.checks.filter((c) => c.status === 'pass').map((c) => c.name)).toEqual(['Buy', 'Buy', 'Read more', 'Spinner']);
    expect(e.notChecked).toBe(4);
  } finally { await w.close(); await site.close(); h.figma.state.render = before; }
}, 90_000);
