import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, onTestFailed, test } from 'vitest';
import { startApi, type Api } from '../apps/api/src/server.ts';
import { page as card } from '../fixtures/product-card/page.ts';
import { bar, content, figma as asFigma, homeLine, mockup, screen } from '../fixtures/phone/design.ts';
import { frame, HOSTILE, on, PROTOTYPE_URL, prototypeNodes, to } from '../fixtures/prototype/design.ts';
import { serveFolder } from '../packages/agent-workflows/src/index.ts';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { AgentSeat, createPlatform, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { agentIn } from './support/agent.ts';
import { draw } from './support/draw.ts';
import { visualHarness } from './support/harness.ts';
import { LINK, market } from './support/market.ts';
import { htmlProject, writeFiles } from './support/project.ts';
import { screens } from './support/screens.ts';
import { mockApp, mockFigma, tempDir } from './support/servers.ts';

const design = 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1';
const SECRET = 'figd_test-token';
let dir: ReturnType<typeof tempDir>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
let p: Platform;
let api: Api;
let browser: Browser;
let page: Page;
const problems: string[] = [];
beforeAll(async () => {
  // Never the one of whoever runs the tests. Where one is needed, it is a program of the tests.
  process.env['TRUEFRAME_CLAUDE'] = 'off';
  dir = tempDir();
  // Vitest sets NODE_ENV to "test", which would build React's development version. People get the production one.
  for (const [mode, out] of [['production', 'dist'], ['development', 'dist-dev']] as const) execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', join(dir.path, out), '--logLevel', 'error'], { cwd: fileURLToPath(new URL('../apps/dashboard/', import.meta.url)), env: { ...process.env, NODE_ENV: mode } });
  htmlProject(join(dir.path, 'site'));
  writeFiles(join(dir.path, 'shop'), {
    'package.json': '{"name":"shop","dependencies":{"react":"19"}}',
    'src/Cta.tsx': `import type { CtaProps } from './types';\nexport default function Cta({ look, label, wide }: CtaProps) { return <button className={look}>{label}</button>; }`,
    'src/types.ts': `const LOOK = { solid: 1, ghost: 2 }; interface Props { look: keyof typeof LOOK; label: string; wide?: boolean } export type { Props as CtaProps };`,
  });
  figma = await mockFigma({ token: SECRET });
  const [app, runner] = [await mockApp({ '/truth': card() }), new BrowserRunner()];
  const shoot = (deviceScaleFactor: number) => runner.capture({ url: `${app.url}/truth`, width: 360, height: 352, deviceScaleFactor }).then((c) => Buffer.from(c.png));
  [figma.state.render, figma.state.render2] = [await shoot(1), await shoot(2)];
  await runner.close();
  await app.close();
  p = await createPlatform(loadConfig({ TRUEFRAME_DATA: join(dir.path, 'data'), TRUEFRAME_FIGMA_DESKTOP: 'off', TRUEFRAME_FIGMA_BASE_URL: figma.url, TRUEFRAME_PROJECT_ROOTS: dir.path }, dir.path, { root: join(dir.path, 'site') }));
  api = await startApi(p, { port: 0, dist: join(dir.path, 'dist') });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${m.text()} ${m.location().url}`); });
}, 60_000);
/** As the page for choosing one does. */
const open = async (name: string) => {
  const status = await page.evaluate((path) => fetch('/api/project', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) }).then((r) => r.status), join(dir.path, name));
  expect(status).toBe(200);
};
afterAll(async () => { await browser.close(); await api.close(); await p.close(); await figma.close(); dir.remove(); });


// Each has its own server and window.
describe.concurrent('on its own', () => {
test('what a file of the app asks for is shown, allowed by a person, and the agents of the app can be reconnected', async ({ expect, onTestFinished }) => {
  const [app, home] = [join(dir.path, 'asking'), join(dir.path, 'asking-home')];
  writeFiles(app, { 'package.json': '{"name":"asking"}', 'trueframe.config.json': '{"permissions":["write","run"],"maxIterations":4,"browser":{"name":"firefox"}}' });
  const config = loadConfig({ TRUEFRAME_HOME: home, TRUEFRAME_FIGMA_DESKTOP: 'off', TRUEFRAME_FIGMA_BASE_URL: figma.url, FIGMA_TOKEN: SECRET }, app, { adopt: true });
  const mine = createPlatform(config);
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const w = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  w.setDefaultTimeout(6000);
  const seat = new AgentSeat(home, { cwd: app, root: app, dataDir: config.dataDir, version: '1' });
  seat.set({ client: 'some-agent', state: 'ready', connectedAt: new Date().toISOString() });
  onTestFinished(async () => { seat.close(); await w.context().close(); await own.close(); await mine.close(); });
  await w.goto(own.loginUrl);
  await w.getByText('trueframe.config.json asks for more than Trueframe may do').waitFor();
  expect(await w.locator('.asks li').allInnerTexts()).toEqual(['Write files', 'Run scripts of the project']);
  expect([...config.permissions]).toEqual([]);
  await w.getByRole('button', { name: 'Allow all' }).click();
  await w.locator('.asks').waitFor({ state: 'detached' });
  expect([...config.permissions]).toEqual(['write', 'run']);

  await w.goto(`${own.url}/#/settings/comparison`);
  // The file fixes these; the rest can be changed and saved.
  expect(await w.getByRole('combobox', { name: 'Browser' }).or(w.getByRole('button', { name: 'Browser' })).first().isDisabled()).toBe(true);
  expect(await w.getByRole('spinbutton', { name: 'Corrections per workflow' }).inputValue()).toBe('4');
  await w.getByRole('spinbutton', { name: 'Structural similarity' }).fill('0.9');
  await w.getByRole('button', { name: 'Save settings' }).click();
  await w.getByText('Settings saved').waitFor();
  expect(config.settings).toMatchObject({ criteria: { minSsim: 0.9 }, maxIterations: 4, browser: { name: 'firefox' } });

  await w.goto(`${own.url}/#/settings/figma`);
  await w.getByText('Designs and pictures', { exact: true }).waitFor();
  await w.goto(`${own.url}/#/settings/agents`);
  await w.getByText('some-agent').waitFor();
  await w.getByRole('button', { name: 'Reconnect some-agent' }).click();
  await w.getByText('The agent reconnects').waitFor();
  expect(seat.asked()).toBe(true);
  // An agent that leaves disappears by itself.
  seat.close();
  await w.getByText('No agent works in this app right now.').waitFor();
}, 30_000);

test('a workflow, a design and a project are deleted after a question that says what goes and what stays', async ({ expect, onTestFinished }) => {
  const root = join(dir.path, 'gone');
  htmlProject(root);
  const mine = createPlatform(loadConfig({ TRUEFRAME_HOME: join(dir.path, 'gone-home'), TRUEFRAME_FIGMA_DESKTOP: 'off', TRUEFRAME_FIGMA_BASE_URL: figma.url, FIGMA_TOKEN: SECRET, TRUEFRAME_PERMISSIONS: 'write,run' }, root, { root }));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const w = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  w.setDefaultTimeout(8000);
  onTestFinished(async () => { await w.context().close(); await own.close(); await mine.close(); });
  const run = async (name: string) => JSON.parse(((await mine.tools.get('implementation_run_workflow')!.run({ project: root, design, name, waitSeconds: 50 })).content[0] as { text: string }).text) as { runId: string };
  const [first, second] = [await run('First'), await run('Second')];
  await w.goto(own.loginUrl);
  const row = (name: string) => w.locator('.runs .row').filter({ hasText: name });
  const dialog = w.getByRole('dialog');

  // With the keyboard: Cancel has the focus, and Escape changes nothing and gives it back.
  const bin = row('First').getByRole('button', { name: 'Delete this workflow' });
  await bin.focus();
  await w.keyboard.press('Enter');
  await dialog.locator('.fate').waitFor();
  expect(await dialog.getByRole('button', { name: 'Cancel' }).evaluate((e) => e === document.activeElement)).toBe(true);
  expect(await dialog.innerText()).toMatch(/“First”[^]*Deleted\s+Its log, plan and decisions, and 1 comparison with its pictures\.[^]*Stays\s+The code it wrote[^]*first\.html\s+first\.css/);
  await w.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  expect(await bin.evaluate((e) => e === document.activeElement)).toBe(true);
  expect(mine.store.listRuns()).toHaveLength(2);

  // From its own page, one leaves for the list. A window that still shows it says so.
  const other = await w.context().newPage();
  await other.goto(`${own.url}/#/runs/${first.runId}`);
  // What went well is folded away.
  await other.getByRole('button', { name: 'Log', exact: true }).click();
  await other.locator('.log').waitFor();
  await w.goto(`${own.url}/#/runs/${first.runId}`);
  await w.getByRole('button', { name: 'Delete this workflow' }).click();
  await dialog.getByRole('button', { name: 'Delete workflow' }).click();
  await w.getByText('The workflow was deleted').waitFor();
  await w.getByRole('heading', { name: 'Workflows' }).waitFor();
  await row('Second').waitFor();
  expect(await row('First').count()).toBe(0);
  await other.reload();
  await other.getByText('This workflow was deleted').waitFor();
  await other.close();

  // A design, with what was made from it.
  await w.goto(`${own.url}/#/design`);
  await w.getByRole('button', { name: 'Delete this design' }).click();
  await dialog.locator('.fate').waitFor();
  expect(await dialog.locator('.fate').innerText()).toMatch(/Stays[^]*Also 1 workflow made from it/);
  await dialog.getByRole('switch', { name: 'Also delete 1 workflow' }).click();
  expect(await dialog.locator('.fate').innerText()).toMatch(/Deleted[^]*and 1 workflow made from it[^]*Stays/);
  await dialog.getByRole('button', { name: 'Delete design' }).click();
  await w.getByText('The design was deleted').waitFor();
  await w.locator('.empty.start .list').waitFor({ state: 'detached' });
  expect(mine.store.listRuns().map((r) => r.id)).not.toContain(second.runId);

  // A project: only its place in the list, unless its data is chosen too.
  await w.goto(`${own.url}/#/project`);
  await w.getByRole('button', { name: 'Delete this project' }).click();
  await dialog.getByRole('button', { name: 'Take off the list' }).waitFor();
  await dialog.getByRole('radio', { name: /Delete its data too/ }).click();
  await dialog.getByRole('button', { name: 'Delete project and data' }).click();
  await w.getByText('The project and its data were deleted').waitFor();
  await w.getByRole('heading', { name: /project/i }).first().waitFor();
  expect([existsSync(join(root, '.trueframe')), existsSync(join(root, 'first.html')), existsSync(join(root, 'index.html'))]).toEqual([false, true, true]);
}, 60_000);

test('a component without a match is found by its looks on a page of the app', async ({ expect, onTestFinished }) => {
  // The mark React leaves on what it draws; tests/lookalike.test.ts uses React itself.
  const app = await mockApp({ '/shop': `<!doctype html><body style="margin:0;height:900px"><button style="margin:600px 0 0 20px;width:300px;height:48px;border:0;border-radius:8px;background:#2563EB;color:#fff;font:700 16px/24px sans-serif">Buy now</button><script>function Cta() {} document.querySelector('button').__reactFiber$x = { type: 'button', return: { type: Cta, tag: 0, memoizedProps: { look: 'solid', wide: true }, child: { type: 'button' }, return: { tag: 3 } } };</script>` });
  const w = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  w.setDefaultTimeout(8000);
  const mine = createPlatform(loadConfig({ TRUEFRAME_DATA: join(dir.path, 'looks'), TRUEFRAME_FIGMA_DESKTOP: 'off', TRUEFRAME_FIGMA_BASE_URL: figma.url, FIGMA_TOKEN: SECRET, TRUEFRAME_PROJECT_ROOTS: dir.path }, dir.path, { root: join(dir.path, 'shop') }));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  onTestFinished(async () => { await w.context().close(); await own.close(); await mine.close(); await app.close(); });
  await w.goto(own.loginUrl);
  await w.getByRole('heading', { name: 'Overview' }).waitFor();
  await w.goto(`${own.url}/#/links?d=${encodeURIComponent(design)}`);
  const look = w.getByRole('region', { name: 'Find by appearance' });
  await look.getByRole('button', { name: 'Search' }).click();
  await look.getByText('Enter the address of a page').waitFor();
  const address = look.getByRole('textbox', { name: 'Page of your app' });
  await address.fill(`${app.url.replace('http://', '')}/shop`);
  await address.press('Enter');
  await look.locator('.alikes li').waitFor();
  expect(await look.locator('.alikes').innerText()).toMatch(/Figma\s+Your app\s+Cta\s+src\/Cta\.tsx\s+Use\s+look=solid\s+wide=true\s+Same height, background, corners/);
  expect(await look.locator('.sides svg[role=img]').count()).toBe(2);
  expect(await w.locator('.parts a').innerText()).toContain('looks like Cta');
  const fields: number[][] = [];
  for (const width of [1440, 1024, 390]) {
    await w.setViewportSize({ width, height: 1000 });
    if (width === 390) await w.locator('.parts a').click();
    await look.waitFor();
    if (process.env['LOOK']) await w.screenshot({ path: `${process.env['LOOK']}/by-look-${width}.png`, fullPage: true });
    expect(await w.evaluate(() => [...document.querySelectorAll('.by-look *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' && !(e instanceof SVGElement) && !(e instanceof HTMLInputElement)).map((e) => e.outerHTML.slice(0, 100)))).toEqual([]);
    // A field scrolls an address that is longer than itself, and how long one is depends on the font of the machine. The field itself has to fit.
    fields.push(await address.evaluate((e) => { const [a, b] = [e.getBoundingClientRect(), e.closest('.by-look')!.getBoundingClientRect()]; return [Math.round(a.left - b.left), Math.round(b.right - a.right), Math.round(a.width)]; }));
  }
  // The field is inside of the panel at every width, and never as narrow as a short address.
  for (const [left, right, wide] of fields) expect([left! >= 0, right! >= 0, wide! >= 240]).toEqual([true, true, true]);
  // Chosen by a person, and still only a draft.
  await look.getByRole('button', { name: 'Use Cta' }).click();
  await look.waitFor({ state: 'detached' });
  expect(await w.getByRole('combobox', { name: 'Component in your project' }).inputValue()).toBe('Cta');
  await w.getByRole('button', { name: 'Save link' }).waitFor();
}, 30_000);

test('a prototype is played in the page: states, screens, overlays, time and the keyboard', async ({ expect, onTestFinished }) => {
  const shop = await mockFigma({ token: SECRET });
  const cart = frame.children.find((c) => c.id === '50:5')!;
  const pushed = { ...frame, children: frame.children.map((c) => (c === cart ? { ...cart, interactions: [on('ON_CLICK', to('70:1', 'NAVIGATE', { type: 'PUSH', direction: 'LEFT', duration: 0.3, easing: { type: 'LINEAR' } }))] } : c)) };
  shop.state.nodes = prototypeNodes({ frame: pushed, variants: screens });
  shop.state.pictures = await draw(browser, [frame, ...frame.children, ...Object.values(screens)]);
  const root = join(dir.path, 'played');
  htmlProject(root);
  const mine = createPlatform(loadConfig({ TRUEFRAME_HOME: join(dir.path, 'played-home'), TRUEFRAME_FIGMA_DESKTOP: 'off', TRUEFRAME_FIGMA_BASE_URL: shop.url, FIGMA_TOKEN: SECRET }, root, { root }));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const w = await (await browser.newContext({ viewport: { width: 1300, height: 900 }, reducedMotion: 'reduce' })).newPage();
  const eye = await browser.newPage();
  w.setDefaultTimeout(6000);
  const errors: string[] = [];
  w.on('pageerror', (e) => errors.push(String(e)));
  w.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  onTestFinished(async () => { await eye.close(); await w.context().close(); await own.close(); await mine.close(); await shop.close(); });
  const paper = w.locator('.view.play .paper');
  /** Both screens are shown in their own size here. */
  const at = async (x: number, y: number) => { const b = (await paper.boundingBox())!; expect([300, 360]).toContain(b.width); return [b.x + x, b.y + y] as const; };
  /** The colour that can really be seen there. */
  const pixel = async (x: number, y: number) => {
    const [px, py] = await at(x, y);
    const png = (await w.screenshot({ clip: { x: px, y: py, width: 1, height: 1 } })).toString('base64');
    return eye.evaluate(async (data) => { const i = new Image(); i.src = `data:image/png;base64,${data}`; await i.decode(); const c = document.createElement('canvas').getContext('2d')!; c.drawImage(i, 0, 0); return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)]; }, png);
  };
  const near = (a: number[], b: number[]) => { a.forEach((v, i) => { expect(Math.abs(v - b[i]!), `${a.join()} is not ${b.join()}`).toBeLessThanOrEqual(3); }); };
  const said = w.locator('.said p');
  const [BLUE, DARKER, GREY, RED, WHITE, MINT] = [[37, 99, 235], [33, 89, 211], [243, 244, 246], [220, 38, 38], [255, 255, 255], [240, 250, 242]];

  await w.goto(own.loginUrl);
  await w.getByRole('heading', { name: 'Overview' }).waitFor();
  await w.goto(`${own.url}/#/design?d=${encodeURIComponent(PROTOTYPE_URL)}`);
  // What designers wrote is shown as what it is: text.
  await w.locator('.inspector').getByText(HOSTILE).waitFor();
  expect(await w.locator('.inspector').innerText()).toMatch(/Prototype \(10\)[^]*While hovering: changes to “State=Hover” \(smart animate, 200 ms\)[^]*Animations \(1\)[^]*1200 ms, again and again/);
  expect(await w.locator('.inspector a[href^="javascript"]').count()).toBe(0);
  await w.getByRole('button', { name: 'Type' }).or(w.getByRole('combobox', { name: 'Type' })).first().click();
  await w.getByRole('option', { name: 'That move' }).click();
  expect(await w.locator('.layers li').allInnerTexts()).toEqual(['Spinner']);

  // Somebody who asked for less motion gets none until they want it.
  await w.locator('.inspector').getByRole('button', { name: 'Play it' }).first().click();
  await paper.locator('img').first().waitFor();
  await w.getByRole('button', { name: 'Let it move' }).waitFor();
  expect(await w.evaluate(() => document.getAnimations().filter((a) => (a.effect as KeyframeEffect).target?.closest('.paper')).length)).toBe(0);
  near(await pixel(22, 24), BLUE);
  await w.mouse.move(...await at(60, 40));
  await said.getByText('While hovering, “Buy” changes to “State=Hover”').waitFor();
  near(await pixel(22, 24), DARKER);
  await w.mouse.move(...await at(200, 200));
  near(await pixel(22, 24), BLUE);
  near(await pixel(22, 90), GREY);
  await w.mouse.click(...await at(40, 104));
  near(await pixel(22, 90), RED);
  // A link is offered, not followed. One that is no web address is not even offered.
  await w.mouse.click(...await at(40, 155));
  expect(await said.getByRole('link', { name: 'Open it' }).getAttribute('href')).toBe('https://example.com/docs?a=1&b=2');
  await w.mouse.click(...await at(40, 395));
  await said.getByText('javascript:alert').waitFor();
  expect(await said.getByRole('link').count()).toBe(0);
  // Beside everything: what reacts lights up for a moment.
  await w.mouse.click(...await at(280, 470));
  expect(await paper.locator('.spot.lit').count()).toBe(8);
  await paper.locator('.spot.lit').first().waitFor({ state: 'detached' });

  // With the keyboard: open the menu, close it, open it again and leave it with Escape.
  await paper.getByRole('button', { name: 'Menu: opens “Menu” on top' }).focus();
  await w.keyboard.press('Enter');
  await paper.getByRole('button', { name: 'Close: closes' }).focus();
  await w.keyboard.press('Enter');
  await paper.locator('.over').waitFor({ state: 'detached' });
  // The button is gone, and the keyboard stays in the prototype.
  await expect.poll(() => w.evaluate(() => document.activeElement?.className)).toBe('view play');
  await paper.getByRole('button', { name: 'Menu: opens' }).focus();
  await w.keyboard.press('Enter');
  await paper.locator('.over').waitFor();
  await w.keyboard.press('Escape');
  await paper.locator('.over').waitFor({ state: 'detached' });

  // Moving, and slowly. Held half way, a fade is exactly between the two.
  const half = (within: string) => w.evaluate((sel) => { const list = document.getAnimations().filter((a) => (a.effect as KeyframeEffect).target?.matches(sel)); for (const a of list) { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().duration) / 2; } return list.length; }, within);
  const go = (within: string) => w.evaluate((sel) => { for (const a of document.getAnimations()) if ((a.effect as KeyframeEffect).target?.matches(sel)) a.play(); }, within);
  await w.getByRole('button', { name: 'Speed' }).or(w.getByRole('combobox', { name: 'Speed' })).first().click();
  await w.getByRole('option', { name: 'Quarter speed' }).click();
  await w.getByRole('button', { name: 'Let it move' }).click();
  expect(await paper.locator('[data-node="50:8"]').evaluate((e) => e.getAnimations().map((a) => [a.playbackRate, a.effect!.getComputedTiming().duration, a.effect!.getComputedTiming().iterations]))).toEqual([[0.25, 1200, Infinity], [0.25, 1200, Infinity]]);
  await w.mouse.click(...await at(40, 104));
  expect(await half('.fading > .state')).toBe(2);
  near(await pixel(22, 90), [232, 141, 142]);
  await go('.fading > .state');
  await paper.locator('.fading').waitFor({ state: 'detached' });
  near(await pixel(22, 90), GREY);
  await w.mouse.click(...await at(40, 195));
  expect(await half('.screen')).toBe(2);
  near(await pixel(100, 300), WHITE);
  near(await pixel(280, 300), MINT);
  await go('.screen');
  // More than half a second is left at this speed, and a busy machine takes longer.
  await expect.poll(() => paper.locator('.screen').count(), { timeout: 5000 }).toBe(1);
  near(await pixel(100, 300), MINT);
  await w.getByRole('button', { name: 'Back', exact: true }).click();
  await expect.poll(async () => (await paper.locator('.screen').count()) === 1 && (await pixel(100, 300))[0], { timeout: 3000 }).toBe(255);
  // After its 0.8 seconds, four times as long, it goes on by itself.
  await said.getByText('After 800 ms, “Later” goes to “Cart”').waitFor();
  await expect.poll(() => pixel(100, 300), { timeout: 3000 }).toEqual(MINT);
  await w.getByRole('button', { name: 'Start again' }).click();
  await paper.locator('[data-node="50:8"]').waitFor();

  await w.setViewportSize({ width: 390, height: 800 });
  expect(await w.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect((await paper.boundingBox())!.width).toBeLessThanOrEqual(326);
  expect(errors).toEqual([]);
}, 30_000);

test('what only shows a design on a phone is marked, explained, and can be built after all', async ({ expect, onTestFinished }) => {
  const shop = await mockFigma({ token: SECRET });
  const phone = asFigma(mockup(screen([bar(), ...content(), homeLine()])), '900:1');
  shop.state.nodes = (ids) => ({ name: 'Phones', lastModified: '2026-01-01', version: '1', nodes: Object.fromEntries(ids.map((id) => [id, { document: phone, components: {}, componentSets: {}, styles: {} }])) });
  shop.state.pictures = await draw(browser, [phone]);
  const root = join(dir.path, 'phones');
  htmlProject(root);
  const mine = createPlatform(loadConfig({ TRUEFRAME_HOME: join(dir.path, 'phones-home'), TRUEFRAME_FIGMA_DESKTOP: 'off', TRUEFRAME_FIGMA_BASE_URL: shop.url, FIGMA_TOKEN: SECRET }, root, { root }));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const w = await (await browser.newContext({ viewport: { width: 1300, height: 900 }, reducedMotion: 'reduce' })).newPage();
  w.setDefaultTimeout(6000);
  const errors: string[] = [];
  w.on('pageerror', (e) => errors.push(String(e)));
  w.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  onTestFinished(async () => { await w.context().close(); await own.close(); await mine.close(); await shop.close(); });
  await w.goto(own.loginUrl);
  await w.getByRole('heading', { name: 'Overview' }).waitFor();
  const page = `${own.url}/#/design?d=${encodeURIComponent('https://www.figma.com/design/abcDEF1234567890/Phones?node-id=900-1')}`;
  await w.goto(page);
  const inspector = w.locator('.inspector');
  await inspector.getByText('Not built').waitFor();
  expect(await inspector.innerText()).toMatch(/Only the screen Order is built, not the device around it[^]*Frame 12: status bar\s+Recognised by a clock beside signs for the network and the battery\. The page keeps 44px at the top clear for it\.[^]*Rectangle 4: home indicator/);
  const filter = w.getByRole('combobox', { name: 'Type' });
  await filter.click();
  await w.getByRole('option', { name: 'Not built' }).click();
  expect(await w.locator('.layers li').allInnerTexts()).toEqual(['iPhone 15 bezel', 'Rectangle 1', 'Frame 12', '9:41', 'Cellular', 'Wifi', 'Battery', 'Rectangle 4']);
  await w.locator('.layers').getByText('Wifi').click();
  await inspector.getByText('Part of the status bar. The device draws it, not the page.').waitFor();
  await w.locator('.layers').getByText('iPhone 15 bezel').click();
  await inspector.getByText('It only shows the device around the screen').waitFor();
  await inspector.getByRole('button', { name: 'Order' }).click();
  await inspector.getByRole('heading', { name: 'Order' }).waitFor();
  expect(await inspector.getByText('Not built').count()).toBe(0);

  await w.goto(`${own.url}/#/settings/comparison`);
  await w.getByRole('combobox', { name: 'Status bars, phone frames and the like' }).click();
  await w.getByRole('option', { name: 'Build them too' }).click();
  await w.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => mine.config.settings.deviceParts).toBe('build');
  await w.goto(page);
  await w.locator('.layers').getByText('Wifi').click();
  await inspector.getByRole('heading', { name: 'Wifi' }).waitFor();
  expect(await inspector.getByText('Not built').count()).toBe(0);
  expect(errors).toEqual([]);
});

test('a comparison says what it did not judge', async ({ expect, onTestFinished }) => {
  const colour = (c: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="312" height="160"><rect width="312" height="160" fill="${c}"/><circle cx="80" cy="80" r="60" fill="black"/></svg>`)}`;
  const h = await visualHarness({
    truth: { css: '.pic { overflow: hidden } .pic img { display: block }', picture: `<img alt="" src="${colour('teal')}">` },
    design: (c) => ({ ...c, children: c.children.map((n) => (n.id === '10:2' ? { ...n, fills: [{ type: 'IMAGE', scaleMode: 'FILL', imageRef: 'photo' }] } : n)) }),
  });
  const mine = createPlatform(loadConfig({ TRUEFRAME_DATA: h.dir, TRUEFRAME_FIGMA_DESKTOP: 'off' }, dir.path, { root: join(dir.path, 'site') }));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const w = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  w.setDefaultTimeout(6000);
  onTestFinished(async () => { await w.context().close(); await own.close(); await mine.close(); await h.close(); });
  const session = h.store.createSession({ goal: 'x' });
  await h.check({ tagged: true, css: '.pic { overflow: hidden } .pic img { display: block }', picture: `<img alt="" src="${colour('orange')}">` }, session.id);
  const [report] = h.store.recentArtifacts('report', 1);
  await w.goto(own.loginUrl);
  await w.getByRole('heading', { name: 'Overview' }).waitFor();
  await w.goto(`${own.url}/#/compare/${report!.id}`);
  await w.getByText(/One picture is covered with the same gray in both, 3\d\.\d% of the frame/).waitFor();
  // What was covered can still be seen.
  const shown = () => w.locator('.stage img').evaluateAll((l) => l.map((i) => (i as HTMLImageElement).src).join());
  const covered = await shown();
  await w.getByRole('button', { name: 'Show what was covered' }).click();
  await expect.poll(shown).not.toBe(covered);
  expect(await w.locator('.shown li').innerText()).toMatch(/Picture\s*Other picture/i);
  // Nothing sticks out of the panel.
  expect(await w.locator('.shown li').evaluate((e) => [...e.children].every((c) => c.getBoundingClientRect().right <= e.getBoundingClientRect().right + 1 && c.scrollWidth <= c.clientWidth + 1))).toBe(true);
}, 30_000);

test.each(['dist', 'dist-dev'])('a browser that is slow to use its new cookie still gets in (%s)', async (dist) => {
  const own = await startApi(p, { port: 0, dist: join(dir.path, dist) });
  const slow = await (await browser.newContext()).newPage();
  try {
    const until = Date.now() + 3000;
    await slow.route('**/api/session', (r) => (Date.now() < until ? r.fulfill({ json: { signedIn: false } }) : r.continue()));
    let early = 0;
    slow.on('request', (r) => { if (r.url().endsWith('/api/overview') && Date.now() < until) early++; });
    await slow.goto(own.loginUrl);
    await slow.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 20_000 });
    expect(early).toBe(0);
  } finally { await slow.context().close(); await own.close(); }
}, 30_000);

test('it says when Trueframe stops, and when a new link is needed', async ({ expect }) => {
  const own = await startApi(p, { port: 0, dist: join(dir.path, 'dist') });
  const other = await (await browser.newContext()).newPage();
  await other.goto(own.loginUrl);
  await other.getByRole('heading', { name: 'Overview' }).waitFor();
  const port = Number(new URL(own.loginUrl).port);
  await own.close();
  await other.getByText('Trueframe is not answering').waitFor({ timeout: 10_000 });
  const again = await startApi(p, { port, dist: join(dir.path, 'dist') });
  await other.getByText('Trueframe was started again').waitFor({ timeout: 10_000 });
  await other.context().close();
  await again.close();
}, 40_000);

test('a project is chosen once, keeps its data in its own folder, and another can be opened', async ({ expect, onTestFinished }) => {
  const work = join(realpathSync(dir.path), 'work');
  const [large, second] = [join(work, 'clients/large'), join(work, 'clients/other')];
  for (const d of [join(large, 'src'), second, join(work, 'notes')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(large, 'package.json'), '{"name":"large","dependencies":{"react":"19"}}');
  const props = Array.from({ length: 25 }, (_, i) => `someProperty${i}?: 'first' | 'second' | 'third'`).join('; ');
  writeFileSync(join(large, 'src/All.tsx'), Array.from({ length: 150 }, (_, i) => `export function Part${i}(p: { ${props} }) { return <i />; }`).join('\n'));
  const home = join(dir.path, 'person');
  const mine = createPlatform(loadConfig({ TRUEFRAME_HOME: home, TRUEFRAME_FIGMA_DESKTOP: 'off' }, work, { adopt: true }));
  expect(mine.config.root).toBe(null);
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const w = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  w.setDefaultTimeout(6000);
  const wrong: string[] = [];
  w.on('pageerror', (e) => wrong.push(String(e)));
  onTestFinished(async () => { await w.context().close(); await own.close(); await mine.close(); });
  await w.goto(own.loginUrl);
  // Without a project, every page asks for one.
  for (const name of ['Overview', 'Workflows', 'Settings', 'Project']) {
    await w.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
    await w.getByRole('heading', { name: 'Choose your project' }).waitFor();
  }
  await w.getByRole('button', { name: 'Open', exact: true }).click();
  await w.getByText('Enter the folder of your project').waitFor();
  // The button inside the field leaves room around itself.
  await w.getByRole('button', { name: 'Browse…' }).hover();
  const [inner, outer] = [(await w.getByRole('button', { name: 'Browse…' }).boundingBox())!, (await w.locator('.field-box').boundingBox())!];
  expect([inner.y - outer.y, outer.y + outer.height - inner.y - inner.height, outer.x + outer.width - inner.x - inner.width].every((gap) => gap >= 4 && gap <= 6)).toBe(true);
  await w.getByRole('button', { name: 'Browse…' }).click();
  const box = w.getByRole('dialog', { name: 'Choose a folder' });
  // A path that does not exist says so and cannot be chosen.
  await box.getByLabel('Path').fill(join(work, 'nowhere'));
  await w.keyboard.press('Enter');
  await box.getByText('There is no folder').waitFor();
  expect(await box.getByRole('button', { name: /hoose/ }).last().isDisabled()).toBe(true);
  await box.getByLabel('Path').fill(work);
  await w.keyboard.press('Enter');
  await box.getByText('There is no package.json here').waitFor();
  await box.getByRole('button', { name: 'clients' }).click();
  await box.getByRole('button', { name: 'large project' }).waitFor();
  // From here with the keyboard: a letter finds the folder, Enter opens it.
  await w.keyboard.press('l');
  await w.keyboard.press('Enter');
  await box.getByRole('button', { name: 'Choose large' }).click();
  await w.getByRole('heading', { name: 'Components 150' }).waitFor();
  await w.getByText('The first 100 of 150').waitFor();
  await w.goto(`${own.url}/#/settings/storage`);
  await w.getByText(join(large, '.trueframe')).waitFor();
  expect(existsSync(join(large, '.trueframe/trueframe.db'))).toBe(true);

  // Nothing asks for it again.
  await w.goto(`${own.url}/#/runs/new`);
  await w.locator('.meta').getByRole('link', { name: 'large' }).waitFor();
  expect(await w.getByLabel('Project folder').count()).toBe(0);
  await w.goto(`${own.url}/#/links`);
  await w.getByRole('heading', { name: 'Component links', level: 1 }).waitFor();
  expect(await w.getByLabel('Project folder').count()).toBe(0);

  // In the settings nothing is saved until Save is pressed.
  await w.getByRole('link', { name: 'Settings' }).click();
  const { projectRoots } = await w.evaluate(() => fetch('/api/settings').then((r) => r.json()).then((x) => x.effective)) as { projectRoots: string[] };
  expect(projectRoots).toEqual([large]);
  await w.getByRole('button', { name: 'Add a folder…' }).click();
  await box.getByLabel('Path').fill(join(work, 'notes'));
  await w.keyboard.press('Enter');
  await box.getByRole('button', { name: 'Choose notes' }).click();
  await w.getByText('Unsaved changes').waitFor();
  await w.getByRole('button', { name: 'Save settings' }).click();
  await w.getByText('Unsaved changes').waitFor({ state: 'detached' });
  expect(readFileSync(join(large, '.trueframe/settings.json'), 'utf8')).toContain(join(work, 'notes'));

  // Another project has its own data and settings. The first one is a click away.
  await w.locator('.which').click();
  await w.getByRole('heading', { name: 'Change project' }).waitFor();
  await w.getByLabel('Project folder').fill(second);
  await w.keyboard.press('Enter');
  await w.locator('.which').getByText('clients/other').waitFor();
  await w.getByRole('heading', { name: 'Structure' }).waitFor();
  expect(existsSync(join(second, '.trueframe/trueframe.db'))).toBe(true);
  expect(await w.evaluate(() => fetch('/api/settings').then((r) => r.json()).then((x) => x.effective.projectRoots))).toEqual([second]);
  await w.locator('.which').click();
  await w.getByRole('button', { name: 'large' }).click();
  await w.getByRole('heading', { name: 'Components 150' }).waitFor();
  expect(wrong).toEqual([]);

  // Started outside of a project, the next dashboard and agents find the last one.
  expect(loadConfig({ TRUEFRAME_HOME: home }, work).root).toBe(large);
}, 60_000);

test('what an agent or an editor changes is shown without asking for it', async ({ expect, onTestFinished }) => {
  const [app, home] = [join(dir.path, 'lively'), join(dir.path, 'lively-home')];
  writeFiles(app, { 'package.json': '{"name":"lively","dependencies":{"react":"19"}}', 'src/Cta.tsx': 'export function Cta(p: { look: string }) { return <button />; }' });
  const env = { TRUEFRAME_HOME: home, TRUEFRAME_FIGMA_DESKTOP: 'off', TRUEFRAME_FIGMA_BASE_URL: figma.url, FIGMA_TOKEN: SECRET };
  const mine = createPlatform(loadConfig(env, app, { adopt: true }));
  // What an agent has: its own connection to the same data.
  const agent = createPlatform(loadConfig(env, app, { adopt: true }));
  const use = async (name: string, args: object) => { const x = await agent.tools.get(name)!.run(args); if (x.isError) throw new Error(JSON.stringify(x.content)); return JSON.parse((x.content[0] as { text: string }).text); };
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [w, links, overview, settings] = await Promise.all([1, 2, 3, 4].map(() => context.newPage())) as [Page, Page, Page, Page];
  onTestFinished(async () => { await context.close(); await own.close(); await agent.close(); await mine.close(); });
  for (const x of [w, links, overview, settings]) x.setDefaultTimeout(8000);
  await w.goto(own.loginUrl);
  await w.getByRole('heading', { name: 'Overview' }).waitFor();
  await w.goto(`${own.url}/#/project`);
  await w.getByRole('heading', { name: 'Components 1', exact: true }).waitFor();
  await w.getByRole('heading', { name: 'Component links 0' }).waitFor();
  await overview.goto(`${own.url}/#/`);
  await overview.getByRole('heading', { name: 'Overview' }).waitFor();
  expect(await overview.getByText('Figma documents').count()).toBe(0);
  await links.goto(`${own.url}/#/links?d=${encodeURIComponent(design)}`);
  await links.locator('.edit header').getByText('No match').waitFor();
  await overview.getByRole('button', { name: /Figma documents/ }).click();
  await overview.locator('.list').getByText('Product card').waitFor();
  await settings.goto(`${own.url}/#/settings/comparison`);
  const most = settings.getByRole('spinbutton', { name: 'Corrections per workflow' });
  await most.waitFor();
  expect(await most.isDisabled()).toBe(false);
  let asked = 0;
  for (const x of [w, links, overview, settings]) x.on('request', (q) => { if (q.url().includes('/api/')) asked++; });

  // Files of the project
  writeFileSync(join(app, 'src/Badge.tsx'), 'export const Badge = () => <i />;');
  await w.getByRole('heading', { name: 'Components 2' }).waitFor();
  await w.locator('.changed').getByText('Badge.tsx changed').waitFor();
  // Data
  const { items: [part] } = await use('project_match_components', { project: app, design }) as { items: { figmaKey: string }[] };
  await use('project_set_component_mapping', { project: app, figmaKey: part!.figmaKey, figmaName: 'Button', component: 'Cta', file: 'src/Cta.tsx', props: [], defaults: { look: 'solid' } });
  await links.locator('.edit header').getByText('Linked').waitFor();
  await w.getByRole('heading', { name: 'Component links 1' }).waitFor();
  // Both: a link whose component is gone
  writeFileSync(join(app, 'src/Cta.tsx'), 'export const Other = 1;');
  await links.getByText('which is not in the project any more').waitFor();
  await w.locator('.linked').getByText('Not in the project').waitFor();
  // Settings, but never what someone is typing
  writeFileSync(join(app, 'trueframe.config.json'), '{"maxIterations":7}');
  await expect.poll(() => most.isDisabled()).toBe(true);
  expect(await most.inputValue()).toBe('7');
  await settings.getByRole('spinbutton', { name: 'Edge similarity' }).fill('0.8');
  writeFileSync(join(app, 'trueframe.config.json'), '{"maxIterations":8}');
  await settings.waitForTimeout(1200);
  expect(await settings.getByRole('spinbutton', { name: 'Edge similarity' }).inputValue()).toBe('0.8');
  await settings.getByRole('button', { name: 'Discard' }).click();
  await expect.poll(() => most.inputValue()).toBe('8');

  // While nothing changes, nothing is asked: no page answers its own requests.
  await w.waitForTimeout(1500);
  asked = 0;
  await w.waitForTimeout(2500);
  expect(asked).toBe(0);
}, 60_000);

test('what an agent does with a design is watched while it does it', async ({ expect, onTestFinished }) => {
  const m = await market();
  const mine = createPlatform(loadConfig(m.env, m.shop, { root: m.shop }));
  // The agent has a process of its own. All they share is the data of the project.
  const other = createPlatform(loadConfig(m.env, m.shop));
  const seat = new AgentSeat(m.env.TRUEFRAME_HOME, { cwd: m.shop, root: m.shop, dataDir: mine.config.dataDir, version: '1' });
  seat.set({ client: 'claude-code', state: 'ready' });
  other.work.connect({ id: 'seat', owner: process.pid, client: () => 'claude-code' });
  const call = async (tool: string, args: object) => JSON.parse(((await other.work.call(tool, args, () => other.tools.get(tool)!.run(args))).content[0] as { text: string }).text);
  const says = (step: string, says: string, more: object = {}) => call('implementation_report_progress', { step, says, ...more });
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const w = await context.newPage();
  onTestFinished(async () => { await context.close(); seat.close(); await own.close(); await other.close(); await mine.close(); await m.close(); });
  w.setDefaultTimeout(15_000);
  const wrong: string[] = [];
  w.on('pageerror', (e) => wrong.push(String(e)));
  w.on('console', (x) => { if (x.type() === 'error') wrong.push(x.text()); });
  const fits = async () => { for (const width of [1280, 390]) { await w.setViewportSize({ width, height: 900 }); const [over, native] = await w.evaluate(() => [document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelectorAll('select, details, input[type=checkbox], input[type=radio], [title]').length]); if (over || native) wrong.push(`${over} px too wide, ${native} browser controls at ${width}`); } await w.setViewportSize({ width: 1280, height: 900 }); };

  await w.goto(own.loginUrl);
  await w.getByText('Claude Code is connected').waitFor();
  const { designId } = await call('design_read_link', { design: LINK });
  await w.getByRole('link', { name: 'Watch' }).click();
  await w.getByRole('heading', { name: 'Listing tile / handover' }).waitFor();
  await w.getByText('has not said yet what it understood').waitFor();
  expect(await w.locator('.work-rest li').allTextContents()).toEqual(['Default', 'Without a badge', 'Full price']);
  // From here on, nobody touches the page: it follows the agent. What Figma or an agent says is text, whatever is in it.
  await says('understood', 'The tile gets a heart. <img src=x onerror="throw 1">', { title: 'Heart on the tile' });
  await w.getByRole('heading', { name: 'Heart on the tile' }).waitFor();
  await w.locator('.work-about .work-said').getByText('<img src=x onerror').waitFor();
  await says('located', 'The search page draws it.', { files: ['src/features/search/tile/ListingTile.tsx'] });
  await w.locator('.work-chosen').getByText('ListingTile.tsx').waitFor();
  const file = join(m.shop, 'src/features/search/tile/ListingTile.tsx');
  writeFileSync(file, `${readFileSync(file, 'utf8')}// two\n`);
  writeFileSync(join(m.shop, 'src/features/search/tile/price.ts'), 'export const old = 1;\n');
  await w.locator('.work-changed .added').getByText('price.ts').waitFor();
  expect(await w.locator('.work-lines').allTextContents()).toEqual(['+1 −0', '+1 ']);

  m.pages['/wrong'] = { css: '.badge { background: #1D4ED8 !important }' };
  m.pages['/right'] = {};
  const check = (path: string) => call('visual_check_component', { design: designId, nodeId: '41:1', url: `${m.site.url}${path}`, component: 'ListingTile' });
  const answer = m.hold();
  const checking = check('/wrong');
  await w.locator('.work-now li').getByText('Default').waitFor();
  answer();
  await checking;
  const first = w.locator('.work-states > li').first();
  await first.getByText('1 difference').waitFor();
  expect(await first.locator('.work-diffs li:not(.head) > span').allTextContents()).toEqual(['Badge background', '#B91C1C', '#1D4ED8']);
  await w.getByText('2 not checked yet').waitFor();
  await w.getByText('Claude Code is thinking or writing code').waitFor();
  await fits();
  await w.getByRole('button', { name: 'Pictures of Default' }).click();
  await expect.poll(() => w.getByRole('dialog').locator('img').evaluateAll((l) => l.map((i) => (i as HTMLImageElement).naturalWidth > 0))).toEqual([true, true]);
  await w.keyboard.press('Escape');
  await check('/right');
  await first.getByText('matches', { exact: false }).waitFor();
  await first.getByText('1 → 0 open in 2 checks').waitFor();
  // A check says nothing about what is written after it.
  writeFileSync(file, `${readFileSync(file, 'utf8')}// three\n`);
  await first.getByText('Files changed since this check').waitFor();

  // "Done" is the word of the agent. What was measured stands beside it.
  await says('done', 'All of it is there.');
  await w.getByText('Claude Code says it is done, but 2 states were never checked, and 1 state changed after the last check').waitFor();
  await w.getByText('All of it is there.').first().waitFor();
  await fits();
  await w.goto(`${own.url}/#/`);
  await w.locator('.list').getByText('Heart on the tile').waitFor();
  expect(await w.locator('.ongoing').count()).toBe(0);
  await w.goto(`${own.url}/#/runs`);
  await w.getByRole('button', { name: 'Delete this workflow' }).click();
  await w.getByRole('dialog').getByText('Its log and what the agent said').waitFor();
  await w.getByRole('button', { name: 'Delete workflow' }).click();
  await w.getByText('Heart on the tile').first().waitFor({ state: 'detached' });
  expect(mine.store.listRuns()).toEqual([]);
  expect(readFileSync(file, 'utf8')).toContain('// three');
  expect(wrong).toEqual([]);
}, 60_000);

test('every difference is listed, and an agent can be sent to correct one or all of them', async ({ expect, onTestFinished }) => {
  const m = await market();
  const TILE = 'src/features/search/tile/ListingTile.tsx';
  const agent = agentIn(m.dir, TILE);
  const mine = createPlatform(loadConfig(m.env, m.shop, { root: m.shop }));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const w = await context.newPage();
  // Read when an agent is started. Nothing else in this file starts one.
  const env = { ...m.env, TRUEFRAME_CLAUDE: agent.program };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  onTestFinished(async () => { await context.close(); await own.close(); await mine.close(); await m.close(); for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  w.setDefaultTimeout(15_000);
  const wrong: string[] = [];
  w.on('pageerror', (e) => wrong.push(String(e)));
  w.on('console', (x) => { if (x.type() === 'error') wrong.push(x.text()); });
  const fits = async () => { for (const width of [1280, 390]) { await w.setViewportSize({ width, height: 900 }); const over = await w.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (over) wrong.push(`${over} px too wide at ${width}`); } await w.setViewportSize({ width: 1280, height: 900 }); };
  const css = 'b { font-weight: 400; } .badge { background: #2563EB; border-radius: 0; } .tile { padding-bottom: 4px; } p { color: #000; } .row { margin-top: 20px; } s { text-decoration: none; }';
  m.pages['/search'] = { wrapped: true, css };
  const { id } = mine.workflows.start({ design: LINK, project: m.shop, mode: 'existing', url: `${m.site.url}/search` });
  await mine.workflows.wait(id, 30_000);
  Object.assign(process.env, env);

  await w.goto(own.loginUrl);
  await w.getByRole('heading', { name: 'Overview' }).waitFor();
  await w.goto(`${own.url}/#/runs/${id}`);
  const part = w.locator('.found').first();
  const rows = part.locator('.work-diffs').first().locator('li:not(.head)');
  await part.waitFor();
  expect(await rows.count()).toBe(3);
  await part.getByRole('button', { name: /^Show all \d+$/ }).click();
  const all = Number((await part.locator('header .status').textContent())!.match(/\d+/)![0]);
  expect(all).toBeGreaterThan(4);
  expect(await rows.count()).toBe(all);
  expect(await rows.getByRole('button', { name: /^Fix / }).count()).toBe(all);
  await fits();

  // One. The first time it is said what is about to happen, and "no" starts nothing.
  agent.plan('fix');
  const badge = rows.filter({ hasText: '#2563EB' });
  await badge.getByRole('button').click();
  await w.getByRole('dialog').getByText('It changes files in your project').waitFor();
  await w.keyboard.press('Escape');
  expect(mine.fixes.list(`run:${id}`)).toEqual([]);
  await badge.getByRole('button').click();
  await w.getByRole('button', { name: 'Start fixing' }).click();
  await badge.getByText('fixing').waitFor();
  await w.locator('.fixing').getByText(`Changing ${TILE}`).waitFor();
  await fits();
  m.pages['/search'] = { wrapped: true, css: css.replace('background: #2563EB; ', '') };
  agent.go();
  await w.getByText('Claude Code is done: the difference is gone').waitFor();
  await badge.getByText('gone').waitFor();
  await fits();

  // All, without being asked again. It can be watched, and stopped where it is watched.
  agent.plan('fix');
  await w.getByRole('button', { name: /^Fix all \d+$/ }).click();
  await w.locator('.fixing').getByRole('link', { name: 'Watch' }).click();
  await w.getByRole('link', { name: 'Where it was found' }).waitFor();
  await w.locator('.fixing').getByRole('button', { name: 'Stop' }).click();
  await w.getByText('The fix was stopped').waitFor();
  await fits();
  await w.getByRole('link', { name: 'Where it was found' }).click();
  await part.waitFor();
  expect(await w.locator('.notice.warn', { hasText: 'The fix was stopped' }).count()).toBe(1);

  // Without an agent on this computer, the request can be taken to any other.
  process.env['TRUEFRAME_CLAUDE'] = 'off';
  await w.reload();
  await w.getByRole('button', { name: /^Fix all \d+$/ }).click();
  const request = w.getByRole('dialog');
  await request.getByText('Claude Code was not found').waitFor();
  expect(await request.locator('pre').textContent()).toContain('visual_check_component');
  await fits();
  expect(wrong).toEqual([]);
}, 90_000);

test('a link, a page and a few words are enough: each state is shown beside the element that was taken for it', async ({ expect, onTestFinished }) => {
  const m = await market();
  const mine = createPlatform(loadConfig(m.env, m.shop, { root: m.shop }));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // Another test has an agent at this time.
  await context.route('**/api/settings', async (x) => { const got = await x.fetch(); await x.fulfill({ response: got, json: { ...await got.json(), agent: null } }); });
  const w = await context.newPage();
  onTestFinished(async () => { await context.close(); await own.close(); await mine.close(); await m.close(); });
  w.setDefaultTimeout(15_000);
  const wrong: string[] = [];
  w.on('pageerror', (e) => wrong.push(String(e)));
  w.on('console', (x) => { if (x.type() === 'error') wrong.push(x.text()); });
  const fits = async () => { for (const width of [1280, 390]) { await w.setViewportSize({ width, height: 900 }); const [over, native] = await w.evaluate(() => [document.documentElement.scrollWidth - document.documentElement.clientWidth, document.querySelectorAll('select, details, input[type=checkbox], input[type=radio], [title]').length]); if (over || native) wrong.push(`${over} px too wide, ${native} browser controls at ${width}`); } await w.setViewportSize({ width: 1280, height: 900 }); };
  // The tiles stand inside of cells and links, with more on the page, and their prices have the wrong colour.
  m.pages['/search'] = { wrapped: true, css: 'b { color: #DC2626 !important }' };

  await w.goto(own.loginUrl);
  await w.getByRole('link', { name: 'New workflow' }).first().click();
  await w.getByText('Check a page that exists').click();
  await w.getByRole('combobox', { name: 'Figma link' }).fill(LINK);
  await w.keyboard.press('Escape');
  await w.getByLabel('Page address').fill(`${m.site.url}/search`);
  // Several lines, and no selector anywhere.
  const words = w.getByLabel('What to compare');
  await words.fill('The cards in the results.\nNothing else on the page');
  expect(await words.evaluate((e) => e.tagName === 'TEXTAREA' && e.scrollHeight <= e.clientHeight + 1)).toBe(true);
  await fits();
  // Nothing is written, so nothing has to be allowed first.
  expect(mine.config.permissions.has('write')).toBe(false);
  await w.getByRole('button', { name: 'Start' }).click();

  await w.locator('.found-list').waitFor();
  expect(await w.locator('h1').textContent()).toBe('Listing tile / handover');
  expect(await w.locator('.notice').first().textContent()).toMatch(/2 of 2 states on the page differ from the design.*1 other state of the design was not compared\./);
  expect(await w.locator('.found header strong').allTextContents()).toEqual(['Default', 'Full price']);
  expect(await w.locator('.found header .status').allTextContents()).toEqual(['1 difference', '1 difference']);
  expect(await w.locator('.found').first().locator('.work-diffs li:not(.head)').allTextContents()).toEqual(['$ 00.00 color#111827#DC2626Fix']);
  // Which element it was is said, and shown: the tile, not the cell around it.
  expect(await w.locator('.found').first().locator('p.soft').textContent()).toMatch(/\d+ of \d+ checks passed/);
  expect(await w.locator('.found-pair img').count()).toBe(4);
  const sizes = await w.locator('.found-pair').first().locator('img').evaluateAll(async (imgs) => Promise.all((imgs as HTMLImageElement[]).map(async (i) => { await i.decode(); return i.naturalWidth / i.naturalHeight; })));
  expect(Math.abs(sizes[1]! - 178 / 266)).toBeLessThan(0.01);
  // The rest is there for whoever wants to know.
  expect(await w.locator('.found-missing').count()).toBe(0);
  await w.getByRole('button', { name: /What was compared/ }).click();
  await w.getByRole('button', { name: /Not compared/ }).click();
  const about = await w.locator('.what').textContent();
  expect(about).toContain('A sheet that explains a component');
  expect(about).toContain('What it is made of. Nobody named an element.');
  expect(about).toContain('A phone, 390 px wide');
  // The words are shown as they were said, with what came of them.
  expect(about).toMatch(/The cards in the results\.\s*Nothing else on the page.*Nothing in the design is called by these words, so every state was looked for/s);
  expect(await w.locator('.card', { has: w.locator('.found-missing') }).textContent()).toMatch(/looks like "Default", "Full price".*Without a badge/);
  await fits();
  await w.locator('.found-pair').first().click();
  expect(await w.getByRole('dialog').textContent()).toContain('Compared with body > ul > li:nth-of-type(2) > a');
  await w.keyboard.press('Escape');
  await w.getByRole('dialog').waitFor({ state: 'detached' });

  // In the list it has a name and a verdict.
  await w.goto(`${own.url}/#/runs`);
  expect(await w.getByRole('row').nth(1).textContent()).toMatch(/Listing tile \/ handover.*Completed.*Fail/);
  await w.getByRole('link', { name: 'Listing tile / handover' }).click();
  // Once the page is corrected, the same is checked again.
  m.pages['/search'] = { wrapped: true };
  await w.getByRole('button', { name: 'Check again' }).click();
  await w.getByText('All 2 states on the page match the design').waitFor();
  expect(mine.store.listRuns()).toHaveLength(2);
  // "Change" leads back to the form with what was entered.
  await w.getByRole('link', { name: 'Change' }).click();
  expect(await w.getByLabel('Page address').inputValue()).toBe(`${m.site.url}/search`);
  expect(await w.getByLabel('What to compare').inputValue()).toContain('The cards in the results.');
  // Words that the design knows choose, and a state the page does not show is not replaced by another.
  await w.getByLabel('What to compare').fill('Only the one without a badge');
  await w.getByRole('button', { name: 'Start' }).click();
  await w.locator('.notice.bad').waitFor();
  expect(await w.locator('.notice.bad').textContent()).toMatch(/Nothing on .* looks like what "Listing tile \/ handover" shows.*another address/);
  expect(await w.locator('.what').textContent()).toContain('The design calls one state by “without”, “badge”');
  expect(await w.locator('.found-list').count()).toBe(0);
  await fits();
  expect(wrong).toEqual([]);
}, 90_000);
});

test('the form gives a link and a page to an agent, which is watched, and each comparison can be deleted', async ({ expect, onTestFinished }) => {
  const m = await market();
  const agent = agentIn(m.dir, 'src/features/search/tile/ListingTile.tsx');
  m.pages['/search'] = { css: '.badge { background: #2563EB; }' };
  const env = { ...m.env, TRUEFRAME_CLAUDE: agent.program };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  const mine = createPlatform(loadConfig(env, m.shop, { root: m.shop }));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const w = await context.newPage();
  onTestFinished(async () => { await context.close(); await own.close(); await mine.close(); await m.close(); for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  w.setDefaultTimeout(15_000);
  const wrong: string[] = [];
  w.on('pageerror', (e) => wrong.push(String(e)));
  w.on('console', (x) => { if (x.type() === 'error') wrong.push(x.text()); });
  const fits = async () => { for (const width of [1280, 620, 390]) { await w.setViewportSize({ width, height: 900 }); const over = await w.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (over) wrong.push(`${over} px too wide at ${width}`); } await w.setViewportSize({ width: 1280, height: 900 }); };
  const dialog = w.getByRole('dialog');

  await w.goto(own.loginUrl);
  await w.getByRole('heading', { name: 'Overview' }).waitFor();
  await w.goto(`${own.url}/#/runs/new`);
  await w.getByText('Check a page that exists').click();
  await w.getByRole('combobox', { name: 'Figma link' }).fill(LINK);
  await w.keyboard.press('Escape');
  await w.getByLabel('Page address').fill(`${m.site.url}/search`);
  await w.getByLabel('What to compare').fill('the tile on mobile');
  expect(await w.getByRole('switch', { name: 'Let Claude Code compare' }).getAttribute('aria-checked')).toBe('true');
  await fits();
  // It is said once what is about to happen, and "no" starts nothing.
  agent.plan('silent');
  await w.getByRole('button', { name: 'Start', exact: true }).click();
  await dialog.getByText('It changes no file').waitFor();
  await w.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  expect(mine.store.listRuns()).toEqual([]);
  await w.getByRole('button', { name: 'Start', exact: true }).click();
  await dialog.getByRole('button', { name: 'Start', exact: true }).click();
  await w.getByText('Claude Code is comparing the design with the page').waitFor();
  await w.getByText('claude-none, is not available').waitFor();
  await fits();
  agent.go();
  await w.getByText('1 of 1 comparison differs from the design').waitFor();
  await w.getByText('It differs in one colour.').first().waitFor();
  expect(await w.locator('.found-pair img').evaluateAll(async (l) => Promise.all((l as HTMLImageElement[]).map(async (i) => { await i.decode(); return i.naturalWidth > 0; })))).toEqual([true, true]);
  await fits();

  // The same again, without being asked again.
  const first = w.url();
  agent.plan('compare');
  agent.go();
  await w.getByRole('button', { name: 'Compare again' }).click();
  await expect.poll(() => w.url()).not.toBe(first);
  await w.getByText('The badge has another colour.').first().waitFor();

  // Deleted where it is shown, and in the list of all.
  await w.getByRole('button', { name: 'Delete this comparison' }).click();
  await dialog.getByRole('button', { name: 'Delete comparison' }).click();
  await w.getByText('Nothing could be compared').waitFor();
  await w.goto(`${own.url}/#/compare`);
  const bins = w.locator('.results').getByRole('button', { name: /^Delete/ });
  await expect.poll(() => bins.count()).toBe(1);
  await fits();
  await bins.click();
  await dialog.getByRole('button', { name: 'Delete comparison' }).click();
  await w.getByText('No comparison yet').waitFor();
  expect(mine.store.listRuns()).toHaveLength(2);
  expect(wrong).toEqual([]);
}, 90_000);

test('a whole session, from settings to a decision, without leaving the dashboard', async () => {
  const site = join(dir.path, 'site');
  onTestFailed(async () => { console.log(page.url(), problems, (await page.locator('body').innerText()).slice(0, 3000)); });
  await page.goto(api.loginUrl);
  await page.getByRole('heading', { name: 'Overview' }).waitFor();
  expect(page.url()).not.toContain('key=');

  // Settings
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('switch', { name: 'Write files' }).click();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect.poll(() => p.config.permissions.has('write')).toBe(true);
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Figma' }).click();
  await page.getByLabel('Figma token').fill(SECRET);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => p.config.figmaToken).toBe(SECRET);

  // Design: selecting a layer marks it in the picture, and the other way round.
  await page.getByRole('link', { name: 'Design', exact: true }).click();
  await page.getByLabel('Figma link').fill(design);
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.locator('.layers').getByRole('button', { name: /Running shoe|Title/ }).first().click();
  await page.locator('.box.selected').waitFor();
  expect(await page.locator('.inspector .sample').textContent()).toContain('Running shoe');
  const box = (await page.locator('.box.selected').boundingBox())!;
  await page.keyboard.press('Escape');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.locator('.layers [aria-current]').waitFor();
  expect(await page.locator('.inspector .sample').textContent()).toContain('Running shoe');

  // A workflow, watched live
  await page.getByRole('link', { name: 'Workflows' }).click();
  await page.getByRole('link', { name: 'New workflow' }).click();
  await page.getByLabel('Figma link').fill(design);
  // The code is corrected again below, which needs the names that tie it to the design.
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('switch', { name: /node names/ }).click();
  await page.getByRole('button', { name: 'Start' }).click();
  await page.locator('.log').getByText('Finished: pass').waitFor({ timeout: 15_000 });
  await page.locator('.top').getByText('completed').waitFor();
  expect(existsSync(join(site, 'product-card.html'))).toBe(true);

  // The comparison: pictures, both colours, findings and measures
  await page.getByRole('link', { name: 'Open comparison' }).click();
  await expect.poll(() => page.locator('.paper img').count()).toBe(5);
  await page.locator('.view').hover();
  await expect.poll(() => page.locator('.readout').textContent()).toMatch(/Figma #[0-9a-f]{6}\s*Browser #[0-9a-f]{6}/);
  await page.keyboard.press('3');
  expect(await page.getByRole('radio', { name: 'Heatmap' }).getAttribute('aria-checked')).toBe('true');
  await page.locator('.view').click();
  await page.locator('.box.dom').waitFor();
  await page.getByRole('tab', { name: 'Metrics' }).click();
  expect(await page.locator('.inspector').textContent()).toContain('Structural similarity');

  // Someone changed the text. Trueframe must ask before it changes it back.
  const file = join(site, 'product-card.html');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Running shoe', 'Walking boot'));
  const served = await serveFolder(site);
  await page.getByRole('link', { name: 'Workflows' }).click();
  await page.getByRole('link', { name: 'New workflow' }).click();
  await page.getByLabel('Figma link').fill(design);
  await page.getByRole('radio', { name: 'Check a page that exists' }).click();
  await page.getByLabel('Page address').fill(`${served.url}/product-card.html`);
  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByRole('heading', { name: /Your decision is needed/ }).waitFor({ timeout: 15_000 });
  expect(readFileSync(file, 'utf8')).toContain('Walking boot');
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('.top').getByText('completed').waitFor({ timeout: 15_000 });
  expect(readFileSync(file, 'utf8')).toContain('Running shoe');
  await page.locator('.steps .status.good').waitFor();
  await served.close();

  // Everything is on the overview, and nothing went wrong on the way.
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect.poll(() => page.locator('.runs .row').count()).toBe(2);
  const starts = (row: string) => page.locator(row).first().evaluate((e) => [...e.children].map((c) => Math.round(c.getBoundingClientRect().x)));
  expect(await starts('.runs .row')).toEqual(await starts('.runs .head'));
  expect(problems).toEqual([]);
}, 120_000);

test('a Figma component is linked to one of another name, and the code uses it', async () => {
  const shop = join(dir.path, 'shop');
  const use = async (name: string, args: object) => JSON.parse(((await p.tools.get(name)!.run({ project: shop, ...args })).content[0] as { text: string }).text);
  await page.goto(`${api.url}/#/project/choose`);
  await page.getByLabel('Project folder').fill(shop);
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('heading', { name: 'shop' }).waitFor();
  await page.goto(`${api.url}/#/runs/new`);
  await page.getByLabel('Figma link').fill(design);
  await page.getByRole('link', { name: 'Check its components' }).click();
  await page.getByRole('heading', { name: 'Button' }).waitFor();
  expect(await page.locator('.parts a').innerText()).toMatch(/Button\s+No match/);
  // Nothing is saved without a component from the list.
  await page.getByRole('combobox', { name: 'Component in your project' }).fill('Ct');
  await page.getByRole('button', { name: 'Save link' }).click();
  await page.getByText('Choose one from the list').waitFor();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-invalid'))).toBe('true');
  await page.keyboard.press('ArrowDown');
  await page.getByRole('option', { name: /Cta/ }).click();
  // It says what would be lost, until it is not.
  const result = page.getByRole('complementary', { name: 'Result' });
  await result.getByText('Its required look could not be told from the design').waitFor();
  const choose = async (field: string, option: string) => { await page.getByRole('combobox', { name: field, exact: true }).click(); await page.getByRole('option', { name: option }).first().click(); };
  await choose('Where Variant goes', 'look');
  await choose('look for Primary', 'solid');
  expect(await page.getByRole('combobox', { name: 'Where Label goes' }).textContent()).toBe('Automatic: label');
  await choose('Set another prop', 'wide');
  await choose('Value of wide', 'true');
  await expect.poll(() => result.locator('pre').innerText()).toBe('<Cta label="Add to cart" look="solid" wide />');

  // Another page asks first. Here it stays as it was left.
  await page.getByRole('link', { name: 'Overview' }).click();
  await page.getByRole('dialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Stay' }).click();
  expect((await use('project_list_component_mappings', {})).items).toEqual([]);
  await page.getByRole('button', { name: 'Save link' }).click();
  await page.locator('.edit header').getByText('Linked').waitFor();
  const { files } = await use('implementation_generate_code', { design });
  expect(files[0].content).toMatch(/import Cta from '[^']*Cta';[\s\S]*<Cta .*look="solid".*wide/);
  expect(files[0].content).not.toContain('<button');

  // The project knows it, leads back to it, and forgets it when asked.
  await page.getByRole('link', { name: 'Project', exact: true }).last().click();
  await page.locator('.linked').getByRole('link', { name: 'Button' }).click();
  await page.getByRole('combobox', { name: 'look for Primary' }).getByText('solid').waitFor();
  await page.getByRole('button', { name: 'Remove the link' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove link' }).click();
  await page.locator('.edit header').getByText('No match').waitFor();
  expect((await use('project_list_component_mappings', {})).items).toEqual([]);
  expect(problems).toEqual([]);
}, 40_000);

test('a link to a page asks which frame, wherever a frame is needed', async () => {
  const link = design.replace('10-1', '9-1');
  const before = figma.count('/v1/images');
  await page.goto(`${api.url}/#/design?d=${encodeURIComponent(link)}`);
  await page.getByRole('heading', { name: 'Choose a frame' }).waitFor();
  expect(await page.locator('.frames .cover').allTextContents()).toEqual(['Product card', 'Card, sold out']);
  // What a frame holds is folded away at first.
  expect(await page.locator('.layers .layer').count()).toBe(4);
  expect(figma.count('/v1/images')).toBe(before);
  await page.locator('.frames').getByRole('link', { name: 'Product card' }).click();
  await page.locator('.paper img').waitFor();

  await page.goto(`${api.url}/#/links?d=${encodeURIComponent(link)}`);
  await page.locator('.frames').getByRole('link', { name: 'Product card' }).click();
  await page.locator('.parts li').first().waitFor();

  await open('site');
  await page.goto(`${api.url}/#/runs/new?d=${encodeURIComponent(link)}`);
  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByText('This link is to a whole page.').waitFor();
  await page.locator('.frames').getByRole('button', { name: 'Card, sold out' }).click();
  await page.locator('.frames').waitFor({ state: 'detached' });
  expect(await page.getByRole('combobox', { name: 'Figma link' }).inputValue()).toMatch(/\/9:3$/);
  expect(problems).toEqual([]);
}, 30_000);

test('the controls work with the keyboard, and what is unsaved is not lost', async () => {
  await open('site');
  await page.goto(`${api.url}/#/runs/new`);
  // Nothing is sent while something is missing, and the first mistake gets the focus.
  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByText('Paste a Figma link').waitFor();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-invalid'))).toBe('true');
  await page.getByLabel('Figma link').fill('https://www.figma.com/design/abcDEF1234567890/Shop');
  await page.getByText(/link is to a whole file/).waitFor();
  const styling = page.getByRole('combobox', { name: 'Styling' });
  await styling.focus();
  for (const k of ['Enter', 'End', 'Enter']) await page.keyboard.press(k);
  expect(await styling.textContent()).toBe('Tailwind');

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('switch', { name: 'Run projects' }).click();
  // Another part of the settings keeps the change; another page asks first.
  await page.getByRole('link', { name: 'Comparison', exact: true }).click();
  await page.getByText('Unsaved changes').waitFor();
  await page.getByRole('link', { name: 'Overview' }).click();
  await page.getByRole('dialog', { name: 'Leave without saving?' }).waitFor();
  await page.keyboard.press('Escape');
  expect(page.url()).toContain('#/settings/comparison');
  await page.getByRole('spinbutton', { name: 'Edge similarity' }).fill('3');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.getByText('At most 1').waitFor();
  expect(p.config.permissions.has('run')).toBe(false);
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.getByText('Unsaved changes').waitFor({ state: 'detached' });
  expect(problems).toEqual([]);
}, 40_000);

const SCREENS = ['#/', '#/runs', '#/runs/new', 'run', '#/design', 'design', '#/project', '#/project/choose', '#/links', 'links', 'link', '#/compare', 'compare', '#/settings', '#/settings/figma', '#/settings/comparison', '#/settings/model', '#/settings/storage'];
test('no page is wider than the window, and none uses a control of the browser', async () => {
  // The workflows were in another project, which the tables then say.
  await open('shop');
  const { runs, designs, tests } = await page.evaluate(() => fetch('/api/overview').then((r) => r.json())) as { runs: { runId: string }[]; designs: { id: string }[]; tests: { reportId: string }[] };
  const real: Record<string, string> = { run: `#/runs/${runs[0]!.runId}`, design: `#/design?d=${encodeURIComponent(designs[0]!.id)}`, compare: `#/compare/${tests[0]!.reportId}` };
  // As a list, and with one of its components open.
  const { items } = JSON.parse(((await p.tools.get('project_match_components')!.run({ project: join(dir.path, 'shop'), design })).content[0] as { text: string }).text) as { items: { figmaKey: string }[] };
  real['links'] = `#/links?d=${encodeURIComponent(design)}`;
  real['link'] = `${real['links']}&c=${encodeURIComponent(items[0]!.figmaKey)}`;
  // What only that screen has, so that the one before it is not measured by mistake.
  const own: Record<string, string> = { run: '.log-card', design: '.panes', '#/project': 'h2:text-is("Structure")', '#/project/choose': 'h1:text-is("Change project")', compare: '.paper', links: '.parts li', link: '.edit .suggested, .edit .field' };
  const wrong: string[] = [];
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const s of SCREENS) {
      await page.evaluate((h) => new Promise<void>((done) => {
        addEventListener('hashchange', () => requestAnimationFrame(() => requestAnimationFrame(() => done())), { once: true });
        location.hash = h;
      }), real[s] ?? s);
      await page.locator(own[s] ?? 'h1').first().waitFor({ timeout: 5_000 });
      await page.locator('.loading').waitFor({ state: 'detached' });
      wrong.push(...(await page.evaluate(() => {
        const out = [...document.querySelectorAll('select, datalist, details, input[type=checkbox], input[type=radio], input[type=number], [title]')].map((e) => `browser control ${e.outerHTML.slice(0, 80)}`);
        const w = document.documentElement;
        if (w.scrollWidth > w.clientWidth) out.push(`${w.scrollWidth} px wide`);
        return out;
      })).map((x) => `${s} at ${width}: ${x}`));
    }
  }
  expect(wrong).toEqual([]);
}, 60_000);


