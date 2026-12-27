import { createHash } from 'node:crypto';
import { PixelForgeError, type Rect } from '@pixelforge/shared-types';
import { chromium, firefox, webkit, type Browser, type BrowserType, type Page } from 'playwright';
import { collectElements, STYLE_PROPERTIES, type ElementInfo } from './snapshot.ts';

export { STYLE_PROPERTIES, type ElementInfo } from './snapshot.ts';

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
  };
  /** Captured area in CSS px, in viewport coordinates. */
  area: Rect;
  documentSize: { width: number; height: number };
  /** Two consecutive captures were identical. */
  stable: boolean;
  consoleErrors: string[];
  failedRequests: string[];
  warnings: string[];
}

const TYPES: Record<BrowserName, BrowserType> = { chromium, firefox, webkit };
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function assertAllowedUrl(raw: string, allowedHosts: string[] = []): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new PixelForgeError('invalid_url', `Not a URL: ${raw}`); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new PixelForgeError('blocked_url', `Only http and https pages can be captured, not ${u.protocol}`, 'Serve the page locally first.');
  if (!LOOPBACK.has(u.hostname) && !u.hostname.endsWith('.localhost') && !allowedHosts.includes(u.host)) {
    throw new PixelForgeError('blocked_url', `${u.host} is not on this machine`, 'Add it to PIXELFORGE_ALLOWED_HOSTS to allow it.');
  }
  return u;
}

/** Keeps one browser per engine open; every capture gets a fresh, isolated context. */
export class BrowserRunner {
  readonly #browsers = new Map<BrowserName, Promise<Browser>>();

  #browser(name: BrowserName): Promise<Browser> {
    let b = this.#browsers.get(name);
    if (!b) {
      // Font hinting and colour profiles vary by machine. Partial raster reuses tiles, which
      // changed a few anti-aliased pixels in about one capture in ten.
      const args = name === 'chromium' ? ['--font-render-hinting=none', '--force-color-profile=srgb', '--disable-lcd-text', '--disable-partial-raster'] : [];
      b = TYPES[name].launch({ args }).then((x) => {
        x.on('disconnected', () => this.#browsers.delete(name));
        return x;
      }, (e: Error) => {
        this.#browsers.delete(name);
        throw new PixelForgeError('browser_unavailable', `Could not start ${name}: ${e.message.split('\n')[0]}`, `Run \`npx playwright install ${name}\`.`);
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

  async capture(o: CaptureOptions): Promise<Capture> {
    assertAllowedUrl(o.url, o.allowedHosts);
    const name = o.browser ?? 'chromium';
    const dpr = o.deviceScaleFactor ?? 1;
    const viewport = { width: Math.ceil(o.width), height: Math.ceil(o.height) };
    const env = { colorScheme: o.colorScheme ?? 'light', locale: o.locale ?? 'en-US', timezone: 'UTC' };
    const fixedTime = o.fixedTime === undefined ? '2025-01-15T12:00:00Z' : o.fixedTime;
    const timeout = o.timeoutMs ?? 30_000;
    const browser = await this.#browser(name);
    const context = await browser.newContext({
      viewport, deviceScaleFactor: dpr, colorScheme: env.colorScheme, locale: env.locale, timezoneId: env.timezone, reducedMotion: 'reduce',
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
      if (fixedTime) await page.clock.setFixedTime(new Date(fixedTime));

      let status: number | undefined;
      try {
        status = (await page.goto(o.url, { waitUntil: 'load', timeout }))?.status();
      } catch (e) {
        throw new PixelForgeError('page_load_failed', `Could not open ${o.url}: ${(e as Error).message.split('\n')[0]}`, 'Is the development server running?');
      }
      // A redirect must not lead somewhere the caller was not allowed to go.
      assertAllowedUrl(page.url(), o.allowedHosts);
      if (status !== undefined && status >= 400) throw new PixelForgeError('page_load_failed', `${o.url} answered HTTP ${status}`);

      // Pages with polling or live reload never go idle; that alone is no problem.
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => warnings.push('The network never went idle; content may still have been loading.'));
      for (const s of [o.waitForSelector, o.rootSelector]) {
        if (!s) continue;
        await page.waitForSelector(s, { state: 'visible' }).catch(() => { throw new PixelForgeError('selector_not_found', `Nothing visible matches ${s} on ${o.url}`); });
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

      // Next.js draws its development badge over the page. The same element shows errors, and those must be seen.
      const badge = await page.evaluate(() => {
        const portals = [...document.querySelectorAll<HTMLElement>('nextjs-portal')];
        if (portals.some((e) => e.shadowRoot?.querySelector('[data-nextjs-dialog]'))) return 'error';
        for (const e of portals) e.style.setProperty('display', 'none', 'important');
        return portals.length ? 'hidden' : null;
      });
      if (badge === 'hidden') warnings.push("Next.js's development badge was hidden for the screenshot.");
      if (badge === 'error') warnings.push('Next.js is showing an error dialog over the page.');

      const clip = await this.#area(page, o, viewport);
      const shoot = () => page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide', scale: 'device', clip });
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

      const snap = await page.evaluate(collectElements, { root: o.rootSelector ?? null, props: STYLE_PROPERTIES, limit: 5000 });
      if (!snap) throw new PixelForgeError('selector_not_found', `${o.rootSelector} disappeared while capturing`);
      if (snap.truncated) warnings.push('The page has more than 5000 elements; the rest were not inspected.');
      const elements: ElementInfo[] = snap.elements.map((e) => ({ ...e, renderedFonts: [] }));
      if (name === 'chromium') await this.#fonts(page, elements);
      return {
        png, elements, area: clip, documentSize: snap.documentSize, stable, consoleErrors, failedRequests, warnings,
        environment: {
          browser: name, browserVersion: browser.version(), platform: `${process.platform}-${process.arch}`, viewport, deviceScaleFactor: dpr,
          ...env, fixedTime, scrollY: o.scrollY ?? 0, url: page.url(), rootSelector: o.rootSelector ?? null,
        },
      };
    } finally {
      await context.close();
    }
  }

  async #area(page: Page, o: CaptureOptions, viewport: { width: number; height: number }): Promise<Rect> {
    if (!o.rootSelector) return { x: 0, y: 0, ...viewport };
    const loc = page.locator(o.rootSelector).first();
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    if (!b) throw new PixelForgeError('selector_not_found', `${o.rootSelector} has no box to capture`);
    // Same rounding for origin and size, so a fractional origin cannot add a row of pixels.
    return { x: Math.round(b.x), y: Math.round(b.y), width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) };
  }

  /** CSS says which fonts were asked for; only the engine knows which were drawn. */
  async #fonts(page: Page, elements: ElementInfo[]): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('DOM.enable');
      await cdp.send('CSS.enable');
      await cdp.send('DOM.getDocument', { depth: 0 });
      for (const e of elements.filter((x) => x.text).slice(0, 500)) {
        const { result } = await cdp.send('Runtime.evaluate', { expression: `globalThis.__pixelforge[${e.index}]` });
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
