import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, expect, onTestFailed, test } from 'vitest';
import { startApi, type Api } from '../apps/api/src/server.ts';
import { page as card } from '../fixtures/product-card/page.ts';
import { serveFolder } from '../packages/agent-workflows/src/index.ts';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { createPlatform, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { htmlProject } from './support/project.ts';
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
  dir = tempDir();
  // Vitest sets NODE_ENV to "test", which would build React's development version. People get the production one.
  for (const [mode, out] of [['production', 'dist'], ['development', 'dist-dev']] as const) execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', join(dir.path, out), '--logLevel', 'error'], { cwd: fileURLToPath(new URL('../apps/dashboard/', import.meta.url)), env: { ...process.env, NODE_ENV: mode } });
  htmlProject(join(dir.path, 'site'));
  figma = await mockFigma({ token: SECRET });
  const [app, runner] = [await mockApp({ '/truth': card() }), new BrowserRunner()];
  const shoot = (deviceScaleFactor: number) => runner.capture({ url: `${app.url}/truth`, width: 360, height: 352, deviceScaleFactor }).then((c) => Buffer.from(c.png));
  [figma.state.render, figma.state.render2] = [await shoot(1), await shoot(2)];
  await runner.close();
  await app.close();
  p = await createPlatform(loadConfig({ PIXELFORGE_DATA: join(dir.path, 'data'), PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_PROJECT_ROOTS: dir.path }, dir.path));
  api = await startApi(p, { port: 0, dist: join(dir.path, 'dist') });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${m.text()} ${m.location().url}`); });
}, 60_000);
afterAll(async () => { await browser.close(); await api.close(); await p.close(); await figma.close(); dir.remove(); });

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
  await page.getByLabel('Project folder').fill(site);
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

  // Someone changed the text. PixelForge must ask before it changes it back.
  const file = join(site, 'product-card.html');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Running shoe', 'Walking boot'));
  const served = await serveFolder(site);
  await page.getByRole('link', { name: 'Workflows' }).click();
  await page.getByRole('link', { name: 'New workflow' }).click();
  await page.getByLabel('Figma link').fill(design);
  await page.getByLabel('Project folder').fill(site);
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
  expect(problems).toEqual([]);
}, 120_000);

test('the controls work with the keyboard, and what is unsaved is not lost', async () => {
  await page.goto(`${new URL(api.loginUrl).origin}/#/runs/new`);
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

const SCREENS = ['#/', '#/runs', '#/runs/new', 'run', '#/design', 'design', '#/project', 'project', '#/compare', 'compare', '#/settings', '#/settings/figma', '#/settings/comparison', '#/settings/model', '#/settings/storage'];
test('no page is wider than the window, and none uses a control of the browser', async () => {
  const { runs, designs, tests } = await page.evaluate(() => fetch('/api/overview').then((r) => r.json())) as { runs: { runId: string }[]; designs: { id: string }[]; tests: { reportId: string }[] };
  const real: Record<string, string> = { run: `#/runs/${runs[0]!.runId}`, design: `#/design?d=${encodeURIComponent(designs[0]!.id)}`, project: `#/project?p=${encodeURIComponent(join(dir.path, 'site'))}`, compare: `#/compare/${tests[0]!.reportId}` };
  // What only that screen has, so that the one before it is not measured by mistake.
  const own: Record<string, string> = { run: '.log', design: '.panes', project: 'h2:text-is("Structure")', compare: '.paper' };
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

test('it says when PixelForge stops, and when a new link is needed', async () => {
  const own = await startApi(p, { port: 0, dist: join(dir.path, 'dist') });
  const other = await (await browser.newContext()).newPage();
  await other.goto(own.loginUrl);
  await other.getByRole('heading', { name: 'Overview' }).waitFor();
  const port = Number(new URL(own.loginUrl).port);
  await own.close();
  await other.getByText('PixelForge is not answering').waitFor({ timeout: 10_000 });
  const again = await startApi(p, { port, dist: join(dir.path, 'dist') });
  await other.getByText('PixelForge was started again').waitFor({ timeout: 10_000 });
  await other.context().close();
  await again.close();
}, 40_000);

test('a large project outside the allowed folders is chosen by pointing at it, allowed, and opened', async () => {
  const work = join(dir.path, 'work');
  const large = join(work, 'clients/large');
  for (const d of [join(large, 'src'), join(work, 'clients/other'), join(work, 'notes')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(large, 'package.json'), '{"name":"large","dependencies":{"react":"19"}}');
  const props = Array.from({ length: 25 }, (_, i) => `someProperty${i}?: 'first' | 'second' | 'third'`).join('; ');
  writeFileSync(join(large, 'src/All.tsx'), Array.from({ length: 150 }, (_, i) => `export function Part${i}(p: { ${props} }) { return <i />; }`).join('\n'));
  const mine = createPlatform(loadConfig({ PIXELFORGE_DATA: join(dir.path, 'data-large'), PIXELFORGE_FIGMA_DESKTOP: 'off' }, join(dir.path, 'site')));
  const own = await startApi(mine, { port: 0, dist: join(dir.path, 'dist') });
  const other = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  other.setDefaultTimeout(6000);
  const wrong: string[] = [];
  other.on('pageerror', (e) => wrong.push(String(e)));
  try {
    await other.goto(own.loginUrl);
    await other.getByRole('link', { name: 'Project', exact: true }).click();
    await other.getByRole('button', { name: 'Browse…' }).click();
    const box = other.getByRole('dialog', { name: 'Choose a folder' });
    // A path that does not exist says so and cannot be chosen.
    await box.getByLabel('Path').fill(join(work, 'nowhere'));
    await other.keyboard.press('Enter');
    await box.getByText('There is no folder').waitFor();
    expect(await box.getByRole('button', { name: /hoose/ }).last().isDisabled()).toBe(true);
    await box.getByLabel('Path').fill(work);
    await other.keyboard.press('Enter');
    await box.getByRole('button', { name: 'clients' }).click();
    await box.getByRole('button', { name: 'large project' }).waitFor();
    // From here with the keyboard: a letter finds the folder, Enter opens it.
    await other.keyboard.press('l');
    await other.keyboard.press('Enter');
    await box.getByText('may not use this folder yet').waitFor();
    expect(mine.config.settings.projectRoots).toEqual([]);
    await box.getByRole('button', { name: 'Allow and choose large' }).click();
    await other.getByRole('heading', { name: 'Components 150' }).waitFor();
    await other.getByText('The first 100 of 150').waitFor();
    expect(mine.config.settings.projectRoots).toEqual([large]);

    // Typed or linked, a folder that is not allowed can be allowed where it was refused.
    await other.evaluate((h) => { location.hash = h; }, `#/project?p=${encodeURIComponent(join(work, 'clients/other'))}`);
    await other.getByRole('button', { name: 'Allow this folder' }).click();
    await other.getByRole('heading', { name: 'Structure' }).waitFor();

    // In the settings nothing is saved until Save is pressed.
    await other.getByRole('link', { name: 'Settings' }).click();
    await other.getByRole('button', { name: 'Add a folder…' }).click();
    await box.getByRole('button', { name: 'Folder above' }).click();
    await box.getByRole('button', { name: 'Choose clients' }).click();
    await other.getByText('Unsaved changes').waitFor();
    expect(mine.config.settings.projectRoots).toHaveLength(2);
    await other.getByRole('button', { name: 'Save settings' }).click();
    await expect.poll(() => mine.config.settings.projectRoots).toEqual([large, join(work, 'clients/other'), join(work, 'clients')]);
    await other.getByText('Unsaved changes').waitFor({ state: 'detached' });

    await other.evaluate(() => { location.hash = '#/runs/new'; });
    await other.getByRole('button', { name: 'Browse…' }).click();
    await box.getByRole('button', { name: 'large project' }).click();
    await box.getByRole('button', { name: 'Choose large' }).click();
    expect(await other.getByRole('combobox', { name: 'Project folder' }).inputValue()).toBe(large);
    expect(wrong).toEqual([]);
  } finally { await other.context().close(); await own.close(); await mine.close(); }
}, 60_000);
