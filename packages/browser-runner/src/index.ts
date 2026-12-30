import { createHash } from 'node:crypto';
import { TrueframeError, type BehaviourCheck, type Rect } from '@trueframe/shared-types';
import { chromium, devices, firefox, webkit, type Browser, type BrowserType, type JSHandle, type Page } from 'playwright';
import { checkInteractions, type InteractionOptions } from './interactions.ts';
import { collectElements, STYLE_PROPERTIES, type ElementInfo } from './snapshot.ts';

export type { InteractionOptions } from './interactions.ts';
export { STYLE_PROPERTIES, type ElementInfo, type UsedComponent } from './snapshot.ts';

export type BrowserName = 'chromium' | 'firefox' | 'webkit';

export interface CaptureOptions {
  url: string;
  width: number;
  height: number;
  /** Physical pixels per CSS px. Match it to the reference's scale. */
  deviceScaleFactor?: number;
  browser?: BrowserName;
  /** Captures this element instead of the viewport. */
  rootSelector?: string | undefined;
  /** Waits for this before capturing. */
  waitForSelector?: string | undefined;
  colorScheme?: 'light' | 'dark';
  locale?: string;
  /** Freezes `Date`; timers keep running. `null` leaves the clock alone. */
  fixedTime?: string | null;
  scrollY?: number;
  /** The whole page instead of what fits the window, up to 6000 px. */
  fullPage?: boolean;
  /** Also asks the framework which components drew the elements. */
  components?: boolean;
  /** Covers what differs on each visit with a flat colour. Its place and size still show. */
  mask?: string[] | undefined;
  /** What `env(safe-area-inset-…)` gives the page, as on a phone that draws a status bar over it. CSS px. */
  safeArea?: { top: number; bottom: number } | undefined;
  /** `phone`: says it is one, has touch, and follows the page's viewport as phones do. Many apps decide by that which page they send. */
  device?: 'phone' | 'desktop' | undefined;
  timeoutMs?: number;
  /** Hosts that may be opened besides this machine. */
  allowedHosts?: string[];
}

export interface Capture {
  png: Uint8Array;
  elements: ElementInfo[];
  environment: {
    browser: BrowserName; browserVersion: string; platform: string; viewport: { width: number; height: number }; deviceScaleFactor: number;
    colorScheme: string; locale: string; timezone: string; fixedTime: string | null; scrollY: number; url: string; rootSelector: string | null;
    /** Not there for what is no phone. */
    device?: 'phone';
  };
  /** Captured area in CSS px, in viewport coordinates. */
  area: Rect;
  /** Where the elements' coordinates begin in the picture, in CSS px. Pictures begin at a whole pixel, elements anywhere. */
  offset: { x: number; y: number };
  documentSize: { width: number; height: number };
  /** Two consecutive captures were identical. */
  stable: boolean;
  consoleErrors: string[];
  failedRequests: string[];
  warnings: string[];
}

const TYPES: Record<BrowserName, BrowserType> = { chromium, firefox, webkit };
/** What a phone says of itself. Playwright has it for the version of each engine it brings along. */
const PHONES: Record<BrowserName, string> = { chromium: devices['Pixel 7']!.userAgent, webkit: devices['iPhone 14']!.userAgent, firefox: 'Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0' };
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function assertAllowedUrl(raw: string, allowedHosts: string[] = []): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new TrueframeError('invalid_url', `Not a URL: ${raw}`); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new TrueframeError('blocked_url', `Only http and https pages can be captured, not ${u.protocol}`, 'Serve the page locally first.');
  if (!LOOPBACK.has(u.hostname) && !u.hostname.endsWith('.localhost') && !allowedHosts.includes(u.host)) {
    throw new TrueframeError('blocked_url', `${u.host} is not on this machine`, 'Add it to TRUEFRAME_ALLOWED_HOSTS to allow it.');
  }
  return u;
}

export type ElementCaptureOptions = Omit<CaptureOptions, 'rootSelector' | 'fullPage' | 'mask' | 'scrollY'> & {
  /** Pressed first, in this order, to bring the page into the state that is wanted. */
  click?: string[] | undefined;
  /** Only elements that this selector finds. `pick` gets their numbers. */
  among?: string | undefined;
  /** Parts of the element by any name, each with a selector that is looked for inside it. */
  parts?: Record<string, string> | undefined;
};
export type ElementCapture = Capture & { root: ElementInfo; /** What the selectors of `parts` found. */ parts: Map<string, number | null>; /** Colour that it lies on. */ behind: string | null };

/**
 * How Chromium is started, so that the same page gives the same pixels on every machine. Font hinting and colour
 * profiles vary by machine: headless Chromium on Linux hints fully and places glyphs on whole pixels, on macOS it
 * does neither. Partial raster reuses tiles, which changed a few anti-aliased pixels in about one capture in ten.
 * Whoever draws a picture to compare a capture with has to start the browser the same way.
 */
export const STEADY = ['--font-render-hinting=none', '--force-color-profile=srgb', '--disable-lcd-text', '--disable-partial-raster'] as const;

/** Keeps one browser per engine open; every capture gets a fresh, isolated context. */
export class BrowserRunner {
  readonly #browsers = new Map<BrowserName, Promise<Browser>>();

  #browser(name: BrowserName): Promise<Browser> {
    let b = this.#browsers.get(name);
    if (!b) {
      const args = name === 'chromium' ? [...STEADY] : [];
      b = TYPES[name].launch({ args }).then((x) => {
        x.on('disconnected', () => this.#browsers.delete(name));
        return x;
      }, (e: Error) => {
        this.#browsers.delete(name);
        throw new TrueframeError('browser_unavailable', `Could not start ${name}: ${e.message.split('\n')[0]}`, `Run \`npx playwright install ${name}\`.`);
      });
      this.#browsers.set(name, b);
    }
    return b;
  }

  async close(): Promise<void> {
    const all = [...this.#browsers.values()];
    this.#browsers.clear();
    await Promise.all(all.map((b) => b.then((x) => x.close(), () => undefined)));
  }

  /** Opens a page in a context of its own and waits until it is all there. */
  async #visit<T>(o: CaptureOptions, moving: boolean, use: (v: { page: Page; browser: Browser; env: { colorScheme: 'light' | 'dark'; locale: string; timezone: string }; fixedTime: string | null; viewport: { width: number; height: number }; consoleErrors: string[]; failedRequests: string[]; warnings: string[] }) => Promise<T>): Promise<T> {
    assertAllowedUrl(o.url, o.allowedHosts);
    const name = o.browser ?? 'chromium';
    const dpr = o.deviceScaleFactor ?? 1;
    const viewport = { width: Math.ceil(o.width), height: Math.ceil(o.height) };
    const env = { colorScheme: o.colorScheme ?? 'light', locale: o.locale ?? 'en-US', timezone: 'UTC' };
    const fixedTime = o.fixedTime === undefined ? '2025-01-15T12:00:00Z' : o.fixedTime;
    const timeout = o.timeoutMs ?? 30_000;
    const browser = await this.#browser(name);
    const context = await browser.newContext({
      viewport, deviceScaleFactor: dpr, colorScheme: env.colorScheme, locale: env.locale, timezoneId: env.timezone, reducedMotion: moving ? 'no-preference' : 'reduce',
      // Firefox has no way to follow a viewport like a phone. What it says of itself is what most apps look at.
      ...(o.device === 'phone' ? { userAgent: PHONES[name], hasTouch: true, ...(name === 'firefox' ? {} : { isMobile: true }) } : {}),
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(timeout);
      const consoleErrors: string[] = [];
      const failedRequests: string[] = [];
      const warnings: string[] = [];
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 500)); });
      page.on('pageerror', (e) => consoleErrors.push(`Uncaught ${e.message}`.slice(0, 500)));
      page.on('requestfailed', (r) => failedRequests.push(`${r.url().slice(0, 200)}: ${r.failure()?.errorText ?? 'failed'}`));
      page.on('response', (r) => { if (r.status() >= 400) failedRequests.push(`${r.url().slice(0, 200)}: HTTP ${r.status()}`); });
      if (o.safeArea) {
        // The other engines have no way to pretend it.
        if (name === 'chromium') await (await context.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top: Math.round(o.safeArea.top), bottom: Math.round(o.safeArea.bottom), left: 0, right: 0 } });
        else warnings.push(`${name} cannot pretend to have a status bar, so what keeps clear of one may stand too high.`);
      }
      if (fixedTime) await page.clock.setFixedTime(new Date(fixedTime));

      let status: number | undefined;
      try {
        status = (await page.goto(o.url, { waitUntil: 'load', timeout }))?.status();
      } catch (e) {
        throw new TrueframeError('page_load_failed', `Could not open ${o.url}: ${(e as Error).message.split('\n')[0]}`, 'Is the development server running?');
      }
      // A redirect must not lead somewhere the caller was not allowed to go.
      assertAllowedUrl(page.url(), o.allowedHosts);
      if (status !== undefined && status >= 400) throw new TrueframeError('page_load_failed', `${o.url} answered HTTP ${status}`);

      // Pages with polling or live reload never go idle; that alone is no problem.
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => warnings.push('The network never went idle; content may still have been loading.'));
      for (const s of [o.waitForSelector, o.rootSelector]) {
        if (!s) continue;
        await page.waitForSelector(s, { state: 'visible' }).catch(async () => {
          const shows = await page.evaluate(() => (document.querySelector('nextjs-portal')?.shadowRoot?.querySelector('[data-nextjs-dialog]') as HTMLElement | null ?? document.body).innerText.replace(/\s+/g, ' ').trim().slice(0, 200)).catch(() => '');
          throw new TrueframeError('selector_not_found', `Nothing visible matches ${s} on ${page.url()}. The page shows ${shows ? `"${shows}"` : 'nothing'}${consoleErrors[0] ? ` and reports: ${consoleErrors[0].split('\n')[0]!.slice(0, 300)}` : ''}`);
        });
      }
      if (o.scrollY) await page.evaluate((y) => scrollTo({ top: y, behavior: 'instant' }), o.scrollY);
      const pending = await page.evaluate(async () => {
        const inTime = <T>(p: Promise<T>) => Promise.race([p.then(() => true, () => true), new Promise<false>((r) => setTimeout(() => r(false), 5000))]);
        const fonts = await inTime(document.fonts.ready);
        const images = await Promise.all([...document.images].filter((i) => i.loading !== 'lazy' || i.complete).map((i) => inTime(i.decode())));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const broken = [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family);
        return { fonts, images: images.filter((x) => !x).length, broken };
      });
      if (!pending.fonts) warnings.push('Fonts were still loading after 5s.');
      if (pending.images) warnings.push(`${pending.images} images were still loading after 5s.`);
      if (pending.broken.length) warnings.push(`Fonts failed to load: ${[...new Set(pending.broken)].join(', ')}`);

      // Next.js draws its development badge over the page, and a dialog where anything on the page failed. That may be
      // a request the app makes on every page, so the page is shown as it is and the error is told in words.
      const overlay = await page.evaluate(() => {
        const portals = [...document.querySelectorAll<HTMLElement>('nextjs-portal')];
        const dialog = portals.map((e) => e.shadowRoot?.querySelector<HTMLElement>('[data-nextjs-dialog]')).find((e) => e);
        const part = (id: string) => dialog?.querySelector<HTMLElement>(`#nextjs__container_errors_${id}`)?.innerText.trim();
        const said = dialog && ([part('label'), part('desc')].filter(Boolean).join(': ') || dialog.innerText).replace(/\s+/g, ' ').trim().slice(0, 300);
        for (const e of portals) e.style.setProperty('display', 'none', 'important');
        return { badge: portals.length > 0, said };
      });
      if (o.device === 'phone' && name !== 'firefox' && !await page.evaluate(() => !!document.querySelector('meta[name="viewport"]'))) warnings.push('The page has no viewport meta tag, so a phone lays it out as if it were 980 px wide.');
      if (overlay.said !== undefined) warnings.push(`Next.js reports an error on this page${overlay.said ? ` (${overlay.said})` : ''}. Its error dialog was hidden for the screenshot; the error is still there.`);
      else if (overlay.badge) warnings.push("Next.js's development badge was hidden for the screenshot.");

      return await use({ page, browser, env, fixedTime, viewport, consoleErrors, failedRequests, warnings });
    } finally {
      await context.close();
    }
  }

  /** Tries what a prototype says on a page. */
  async interact(o: CaptureOptions & Omit<InteractionOptions, 'reopen'>): Promise<{ checks: BehaviourCheck[]; warnings: string[] }> {
    return this.#visit(o, true, async ({ page, warnings }) => {
      await this.#keepIn(page, o);
      return {
        checks: await checkInteractions(page, { rootSelector: o.rootSelector, behaviour: o.behaviour, locate: o.locate, reports: o.reports, clicks: o.clicks, reopen: async () => { await page.goto(o.url, { waitUntil: 'load' }); await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined); if (o.rootSelector) await page.waitForSelector(o.rootSelector, { state: 'visible' }); } }),
        warnings,
      };
    });
  }

  async capture(o: CaptureOptions): Promise<Capture> {
    const name = o.browser ?? 'chromium';
    return this.#visit(o, false, async ({ page, browser, env, fixedTime, viewport, consoleErrors, failedRequests, warnings }) => {
      const { offset, ...clip } = o.fullPage && !o.rootSelector ? await page.evaluate(() => { const d = document.documentElement; return { x: 0, y: 0, width: Math.max(innerWidth, d.scrollWidth), height: Math.min(6000, Math.max(innerHeight, d.scrollHeight)), offset: { x: 0, y: 0 } }; }) : await this.#area(page, o, viewport);
      const mask = (o.mask ?? []).map((s) => page.locator(s));
      for (const [i, m] of mask.entries()) {
        const n = await m.count().catch(() => { throw new TrueframeError('bad_selector', `${o.mask![i]} is not a selector`); });
        // Otherwise a renamed class would quietly bring the changing part back.
        if (!n) warnings.push(`Nothing on the page matches ${o.mask![i]}, so nothing was covered there.`);
      }
      const shoot = () => page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide', scale: 'device', clip, ...(o.fullPage && !o.rootSelector ? { fullPage: true } : {}), ...(mask.length ? { mask, maskColor: '#8A8F98' } : {}) }).catch((e: Error) => {
        // The window is as large as the design, so in one of 40 px a page can lay a small part out of reach.
        if (o.rootSelector && e.message.includes('Clipped area')) throw new TrueframeError('outside_window', `${o.rootSelector} lies outside of a window of ${viewport.width} × ${viewport.height} px, which is as large as the design`, 'For a part of a page use visual_check_component with this as "selector". It opens the page as large as a real window.');
        throw e;
      });
      const { png, stable } = await this.#still(page, shoot, warnings);
      const { elements, documentSize } = await this.#read(page, name, o.rootSelector ?? null, !!o.components, warnings);
      return {
        png, elements, area: clip, offset, documentSize, stable, consoleErrors, failedRequests, warnings,
        environment: this.#environment(o, page, browser, { ...env, fixedTime, viewport }),
      };
    });
  }

  /**
   * One element of a page, picked from all that is on it once it is there. For what has no address of its own,
   * such as the third card of a list. `pick` gets everything on the page, with the components that drew it.
   */
  async captureElement(o: ElementCaptureOptions, pick: (all: ElementInfo[], among: number[]) => number): Promise<ElementCapture> {
    const [one] = await this.captureElements(o, (all, among) => [pick(all, among)]);
    if (!one) throw new TrueframeError('selector_not_found', 'The element went away, or is outside of what the window can show');
    return one;
  }

  /** The same for several elements of one page, which is opened once. `null` for one that went away meanwhile. */
  async captureElements(o: ElementCaptureOptions, pick: (all: ElementInfo[], among: number[]) => number[]): Promise<(ElementCapture | null)[]> {
    const name = o.browser ?? 'chromium';
    return this.#visit(o, false, async ({ page, browser, env, fixedTime, viewport, consoleErrors, failedRequests, warnings }) => {
      if (o.click?.length) await this.#keepIn(page, o);
      for (const s of o.click ?? []) {
        await page.locator(s).first().click({ timeout: 5000 }).catch((e: Error) => { throw new TrueframeError('not_clickable', `${s} could not be pressed: ${e.message.split('\n')[0]}`, 'Give a selector of something visible, or an address where the page is in that state already.'); });
        await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
        await page.waitForTimeout(400);
      }
      const shoot = async (root: ElementInfo, at: JSHandle<Element>): Promise<ElementCapture | null> => {
        const mine: string[] = [];
        // In the middle, since headers and bars that stay in place cover the edges.
        const box = await at.evaluate(async (e) => {
          e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          const inTime = (p: Promise<unknown>) => Promise.race([p.catch(() => undefined), new Promise((r) => setTimeout(r, 5000))]);
          await Promise.all([...e.querySelectorAll('img')].map((i) => inTime(i.decode())));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          if (!e.isConnected) return null;
          const b = e.getBoundingClientRect();
          const over = [0.2, 0.5, 0.8].flatMap((y) => [0.2, 0.5, 0.8].map((x) => document.elementFromPoint(b.x + b.width * x, b.y + b.height * y))).filter((t) => t && t !== e && !e.contains(t) && !t.contains(e));
          let behind: string | null = null;
          for (let p = e.parentElement; p && !behind; p = p.parentElement) { const s = getComputedStyle(p); if (s.backgroundImage !== 'none') break; if (!/^rgba\(.*, 0\)$|^transparent$/.test(s.backgroundColor)) behind = s.backgroundColor; else if (!p.parentElement) behind = 'rgb(255, 255, 255)'; }
          return { behind, x: b.x, y: b.y, width: b.width, height: b.height, covered: over.length > 0, seen: Math.max(0, Math.min(b.right, innerWidth) - Math.max(b.x, 0)) * Math.max(0, Math.min(b.bottom, innerHeight) - Math.max(b.y, 0)) };
        }).catch(() => null);
        if (!box || box.seen < 1) return null;
        if (box.covered) mine.push('Something else on the page lies over part of it, such as a bar that stays in place or a dialog.');
        if (box.seen < 0.95 * box.width * box.height) mine.push('Part of it lies outside of the window, so it is not in the picture.');
        const x = Math.max(0, Math.round(box.x));
        const y = Math.max(0, Math.round(box.y));
        const clip = { x, y, width: Math.max(1, Math.min(viewport.width, Math.round(box.x + box.width)) - x), height: Math.max(1, Math.min(viewport.height, Math.round(box.y + box.height)) - y) };
        const { png, stable } = await this.#still(page, () => page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide', scale: 'device', clip }), mine);
        const own = await this.#read(page, name, at, true, mine);
        const parts = new Map<string, number | null>();
        for (const [k, s] of Object.entries(o.parts ?? {})) parts.set(k, (await this.#indexes(page, s))[0] ?? null);
        return { root, parts, behind: box.behind, png, stable, elements: own.elements, documentSize: own.documentSize, area: clip, offset: { x: box.x - x, y: box.y - y }, consoleErrors, failedRequests, warnings: mine, environment: this.#environment(o, page, browser, { ...env, fixedTime, viewport }, root.selector) };
      };
      // A list that still loads can throw away what was picked. Then it is looked for once more.
      for (let again = false; ; again = true) {
        const all = await this.#read(page, name, null, true, [], false);
        const among = o.among ? await this.#indexes(page, o.among) : [];
        const roots = pick(all.elements, among).map((i) => all.elements[i]!);
        // Reading one of them numbers the elements anew, so all are taken hold of first.
        const held = await Promise.all(roots.map((r) => page.evaluateHandle((i) => (globalThis as unknown as { __trueframe: Element[] }).__trueframe[i]!, r.index)));
        const shots: (ElementCapture | null)[] = [];
        for (const [i, root] of roots.entries()) shots.push(await shoot(root, held[i]!));
        if (shots.some((x) => !x) && !again) continue;
        for (const x of shots) if (x) x.warnings = [...warnings, ...x.warnings];
        return shots;
      }
    });
  }

  /** Which of the elements that were last read a selector finds. */
  #indexes(page: Page, selector: string): Promise<number[]> {
    return page.evaluate((s) => (globalThis as unknown as { __trueframe: Element[] }).__trueframe.flatMap((e, i) => (e.matches(s) ? [i] : [])), selector).catch(() => { throw new TrueframeError('bad_selector', `${selector} is not a selector`); });
  }

  /** What is pressed may lead anywhere. Only where the caller was allowed to go is followed. */
  async #keepIn(page: Page, o: CaptureOptions): Promise<void> {
    await page.route('**/*', (route) => {
      const r = route.request();
      if (r.isNavigationRequest() && r.frame() === page.mainFrame()) try { assertAllowedUrl(r.url(), o.allowedHosts); } catch { return route.abort(); }
      return route.fallback();
    });
    page.context().on('page', (p) => { void p.close().catch(() => undefined); });
  }

  /** Takes pictures until two in a row are the same. */
  async #still(page: Page, shoot: () => Promise<Buffer>, warnings: string[]): Promise<{ png: Uint8Array; stable: boolean }> {
    const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
    let png = await shoot();
    let stable = false;
    for (let i = 0; i < 6 && !stable; i++) {
      await page.waitForTimeout(100);
      const next = await shoot();
      stable = hash(next) === hash(png);
      png = next;
    }
    if (!stable) warnings.push('The page kept changing between captures, so results may not be repeatable.');
    return { png, stable };
  }

  async #read(page: Page, name: BrowserName, root: string | JSHandle<Element> | null, components: boolean, warnings: string[], fonts = true): Promise<{ elements: ElementInfo[]; documentSize: Capture['documentSize'] }> {
    const snap = await page.evaluate(collectElements, { root, props: STYLE_PROPERTIES, limit: 5000, components });
    if (!snap) throw new TrueframeError('selector_not_found', `${typeof root === 'string' ? root : 'The element'} disappeared while capturing`);
    if (snap.truncated) warnings.push('The page has more than 5000 elements; the rest were not inspected.');
    const elements: ElementInfo[] = snap.elements.map((e) => ({ ...e, renderedFonts: [] }));
    if (fonts && name === 'chromium') await this.#fonts(page, elements);
    return { elements, documentSize: snap.documentSize };
  }

  #environment(o: CaptureOptions, page: Page, browser: Browser, v: Pick<Capture['environment'], 'colorScheme' | 'locale' | 'timezone' | 'fixedTime' | 'viewport'>, rootSelector = o.rootSelector ?? null): Capture['environment'] {
    return {
      browser: o.browser ?? 'chromium', browserVersion: browser.version(), platform: `${process.platform}-${process.arch}`, deviceScaleFactor: o.deviceScaleFactor ?? 1,
      ...v, scrollY: o.scrollY ?? 0, url: page.url(), rootSelector, ...(o.device === 'phone' ? { device: 'phone' as const } : {}),
    };
  }

  async #area(page: Page, o: CaptureOptions, viewport: { width: number; height: number }): Promise<Rect & Pick<Capture, 'offset'>> {
    if (!o.rootSelector) return { x: 0, y: 0, ...viewport, offset: await page.evaluate(() => ({ x: 0 - scrollX, y: 0 - scrollY })) };
    const loc = page.locator(o.rootSelector).first();
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    if (!b) throw new TrueframeError('selector_not_found', `${o.rootSelector} has no box to capture`);
    // Same rounding for origin and size, so a fractional origin cannot add a row of pixels.
    const [x, y] = [Math.round(b.x), Math.round(b.y)];
    return { x, y, width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)), offset: { x: b.x - x, y: b.y - y } };
  }

  /** CSS says which fonts were asked for; only the engine knows which were drawn. */
  async #fonts(page: Page, elements: ElementInfo[]): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('DOM.enable');
      await cdp.send('CSS.enable');
      await cdp.send('DOM.getDocument', { depth: 0 });
      for (const e of elements.filter((x) => x.text).slice(0, 500)) {
        const { result } = await cdp.send('Runtime.evaluate', { expression: `globalThis.__trueframe[${e.index}]` });
        if (!result.objectId) continue;
        const { nodeId } = await cdp.send('DOM.requestNode', { objectId: result.objectId });
        if (!nodeId) continue;
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
        e.renderedFonts = fonts.sort((a, b) => b.glyphCount - a.glyphCount).map((f) => f.familyName);
      }
    } finally {
      await cdp.detach();
    }
  }
}
