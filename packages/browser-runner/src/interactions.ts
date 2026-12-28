import type { Behaviour, BehaviourCheck, Expectation } from '@pixelforge/shared-types';
import type { ElementHandle, JSHandle, Page } from 'playwright';
import { collectElements, STYLE_PROPERTIES, type ElementInfo } from './snapshot.ts';

export interface InteractionOptions {
  rootSelector?: string | undefined;
  behaviour: Behaviour[];
  /** Which element stands for each layer. */
  locate: (elements: ElementInfo[]) => ReadonlyMap<string, number>;
  /** The page notes on its body what the component calls, as PixelForge's own preview does. */
  reports: boolean;
  /** Whether to click. On a page that somebody uses, a click may do more than the prototype says. */
  clicks: boolean;
  /** Opens the page again after something led away from it. */
  reopen: () => Promise<void>;
}
/** Each one takes up to a second or two. More of the same teaches little. */
const MOST = 60;
type Handles = Record<string, Element | null>;
interface Seen { nodeId: string; property: string; expected: string; actual: string }

/** Runs in the page. What a layer should look like, as the browser itself computes it, against what it looks like. */
function measure({ at, changes }: { at: Handles; changes: { nodeId: string; css: Record<string, string> }[] }): { off: { nodeId: string; property: string; expected: string; actual: string }[]; missing: string[]; durations: Record<string, Record<string, number>> } {
  const brush = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const plain = (v: string) => v.replace(/(oklch|oklab|lch|lab|color|hwb|color-mix|rgba?)\((?:[^()]|\([^()]*\))*\)/g, (c) => { brush.clearRect(0, 0, 1, 1); brush.fillStyle = c; brush.fillRect(0, 0, 1, 1); const [r, g, b, a] = brush.getImageData(0, 0, 1, 1).data; return `rgba(${r}, ${g}, ${b}, ${Math.round((a! / 255) * 100) / 100})`; });
  /** The same words, and numbers that no eye tells apart. */
  const alike = (a: string, b: string, colour: boolean) => {
    const [x, y] = [a, b].map((s) => plain(s).split(/(-?\d*\.?\d+)/)) as [string[], string[]];
    return x.length === y.length && x.every((p, i) => (i % 2 ? Math.abs(Number(p) - Number(y[i])) <= (colour ? 2 : Math.abs(Number(p)) <= 1 ? 0.011 : 0.6) : p === y[i]));
  };
  const out: ReturnType<typeof measure> = { off: [], missing: [], durations: {} };
  for (const { nodeId, css } of changes) {
    const el = at[nodeId] as HTMLElement | null | undefined;
    if (!el) { out.missing.push(nodeId); continue; }
    const now = getComputedStyle(el);
    const probe = document.createElement('div');
    for (const [k, v] of Object.entries(css)) probe.style.setProperty(k, v);
    const names = [...probe.style];
    probe.style.setProperty('position', 'absolute');
    probe.style.setProperty('visibility', 'hidden');
    // A border without a style has no width, whatever it is told.
    if (!css['border-style']) probe.style.setProperty('border-style', now.borderTopStyle);
    (el.parentElement ?? document.body).append(probe);
    const want = getComputedStyle(probe);
    for (const p of names) {
      const [w, h] = [css['width'], css['height']];
      if ((p === 'width' && !/px$/.test(w ?? '')) || (p === 'height' && !/px$/.test(h ?? ''))) continue;
      // What is in a flexible row is a block of its own, whatever it calls itself.
      if (p === 'display' ? (css[p] === 'none') === (now.display === 'none') : alike(want.getPropertyValue(p), now.getPropertyValue(p), /color|shadow|image/.test(p))) continue;
      out.off.push({ nodeId, property: p, expected: p === 'display' ? css[p]! : want.getPropertyValue(p), actual: now.getPropertyValue(p) });
    }
    probe.remove();
    const [props, times] = [now.transitionProperty.split(', '), now.transitionDuration.split(', ').map((t) => parseFloat(t) * (t.endsWith('ms') ? 1 : 1000))];
    out.durations[nodeId] = Object.fromEntries(props.map((p, i) => [p, times[i % times.length]!]));
  }
  return out;
}
/** Runs in the page. Everything visible about an element and what is in it, also inside of web components. */
function looks(el: Element, props: readonly string[]): string[] {
  const out: string[] = [];
  const visit = (e: Element) => {
    if (out.length > 400) return;
    const cs = getComputedStyle(e);
    const own = [...e.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('');
    out.push(JSON.stringify([e.localName, own, ...props.map((p) => cs.getPropertyValue(p)), cs.outlineColor, cs.scale, cs.translate, (e as HTMLInputElement).checked ?? null]));
    for (const c of e.shadowRoot?.children ?? []) visit(c);
    for (const c of e.children) visit(c);
  };
  visit(el);
  return out;
}
const settled = (page: Page, atLeast: number) => page.evaluate(async (ms) => {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const ends = document.getAnimations().filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime ?? 0))).map((a) => a.finished.catch(() => undefined));
  await Promise.race([Promise.all(ends), new Promise((r) => setTimeout(r, Math.min(ms, 10_000) + 1500))]);
  await new Promise((r) => requestAnimationFrame(r));
}, atLeast);

/** Does on a page what the prototype says, one thing after another, and looks what comes of it. */
export async function checkInteractions(page: Page, o: InteractionOptions): Promise<BehaviourCheck[]> {
  const out: BehaviourCheck[] = [];
  let where: ReadonlyMap<string, number> = new Map();
  let list: JSHandle<Element[]> | null = null;
  let url = page.url();
  const read = async () => {
    const snap = await page.evaluate(collectElements, { root: o.rootSelector ?? null, props: STYLE_PROPERTIES, limit: 5000, components: false });
    where = snap ? o.locate(snap.elements as ElementInfo[]) : new Map();
    await page.evaluate(() => {
      const w = window as unknown as { __said?: string[] };
      w.__said = [];
      for (const e of ['navigate', 'open', 'close']) document.addEventListener(e, (x) => { if (x instanceof CustomEvent) w.__said!.push([e, x.detail].filter((v) => v !== null).join(' ')); });
      history.back = () => { w.__said!.push('back'); };
    });
    list = await page.evaluateHandle(() => (globalThis as unknown as { __pixelforge: Element[] }).__pixelforge);
    url = page.url().split('#')[0]!;
  };
  await read();
  /** By the place it was found at, or by its name for one that was not visible then. */
  const handle = async (nodeId: string): Promise<ElementHandle<Element> | null> => (await page.evaluateHandle(({ all, i, id }) => {
    const known = i === null ? null : all[i] ?? null;
    return known?.isConnected ? known : document.querySelector(`[data-pixelforge-node~="${CSS.escape(id)}"]`);
  }, { all: list!, i: where.get(nodeId) ?? null, id: nodeId })).asElement() as ElementHandle<Element> | null;
  const away = async () => { await page.mouse.move(0, 0); await page.mouse.move(1, page.viewportSize()!.height - 1); };
  const quick = { timeout: 2500 };

  for (const b of o.behaviour) {
    const base = { nodeId: b.nodeId, name: b.name, trigger: b.trigger, action: b.action, to: b.to };
    const say = (status: BehaviourCheck['status'], detail: string, differences: Seen[] = []) => out.push({ ...base, status, detail, differences });
    if (b.outcome === 'left' || !b.expect) { say('not-implemented', b.how); continue; }
    if (out.filter((r) => r.status !== 'not-implemented').length >= MOST) { say('not-checked', `only the first ${MOST} are tried`); continue; }
    const clicked = ['scroll', 'call', 'back'].includes(b.expect.kind) || ('when' in b.expect && b.expect.when === 'on');
    if (clicked && !o.clicks) { say('not-checked', 'it takes a click, and clicking was not asked for on this page'); continue; }
    const el = await handle(b.nodeId);
    if (!el) { say('not-checked', 'its element was not found on the page'); continue; }
    try {
      const { status, detail, differences } = await one(b, b.expect, el);
      say(status, detail, differences);
    } catch (e) {
      const message = (e as Error).message;
      const covered = /<([^>]+)>.* intercepts pointer events/.exec(message)?.[1];
      say(covered ? 'fail' : 'not-checked', covered ? `the pointer does not reach it: <${covered.slice(0, 80)}> lies over it` : `it could not be tried: ${message.split('\n')[0]!.slice(0, 200)}`);
    }
    await page.mouse.up().catch(() => undefined);
    if (page.url().split('#')[0] !== url || !(await page.evaluate(() => Array.isArray((window as unknown as { __said?: string[] }).__said)).catch(() => false))) { await o.reopen(); await read(); }
    else await away();
  }
  return out;

  async function one(b: Behaviour, e: Expectation, el: ElementHandle<Element>): Promise<{ status: BehaviourCheck['status']; detail: string; differences?: Seen[] }> {
    const trigger = async (when: 'hover' | 'active' | 'on') => { if (when === 'hover') await el.hover(quick); else if (when === 'on') { await el.click(quick); await away(); } else { await el.hover(quick); await page.mouse.down(); } };
    const release = async (when: 'hover' | 'active' | 'on') => { if (when === 'on') { await el.click(quick); await away(); } else { await away(); if (when === 'active') await page.mouse.up(); } };
    switch (e.kind) {
      case 'link': {
        const href = await el.evaluate((x) => x.closest('a[href]')?.getAttribute('href') ?? x.querySelector('a[href]')?.getAttribute('href') ?? null);
        return href === e.href ? { status: 'pass', detail: `it links to ${href}` } : { status: 'fail', detail: href === null ? 'it is no link' : 'it links elsewhere', differences: [{ nodeId: b.nodeId, property: 'href', expected: e.href, actual: href ?? 'none' }] };
      }
      case 'scroll': {
        const to = await handle(e.nodeId);
        if (!to) return { status: 'not-checked', detail: 'the element it leads to was not found on the page' };
        await el.click(quick);
        await page.waitForFunction((x) => { const w = window as unknown as { __y?: number }; const same = w.__y === scrollY; w.__y = scrollY; const r = x.getBoundingClientRect(); return same && r.top >= -1 && r.top < innerHeight; }, to, { timeout: 3000, polling: 120 }).catch(() => undefined);
        const top = await to.evaluate((x) => { const r = x.getBoundingClientRect(); return { top: r.top, seen: r.bottom > 0 && r.top < innerHeight }; });
        const works = top.seen && await el.evaluate((x, id) => x.closest('a[href]')?.getAttribute('href') === `#${id}`, await to.evaluate((x) => x.closest('[id]')?.id ?? ''));
        return top.seen ? { status: 'pass', detail: works ? 'its link shows the place it leads to' : 'the place is in view after a click' } : { status: 'fail', detail: 'the place it leads to is not in view after a click', differences: [{ nodeId: e.nodeId, property: 'top', expected: 'in view', actual: `${Math.round(top.top)}px` }] };
      }
      case 'call': case 'back': {
        const want = e.kind === 'back' ? 'back' : [e.event, e.value].filter((v) => v !== null).join(' ');
        await page.evaluate(() => { delete document.body.dataset['pixelforge']; (window as unknown as { __said: string[] }).__said.length = 0; });
        await el.click(quick);
        await page.waitForTimeout(80);
        const after = page.url();
        const said = await page.evaluate(() => [...(window as unknown as { __said?: string[] }).__said ?? [], ...(document.body.dataset['pixelforge'] ? [document.body.dataset['pixelforge']] : [])]).catch(() => [] as string[]);
        if (said.includes(want)) return { status: 'pass', detail: `a click ${e.kind === 'back' ? 'goes back' : `calls ${e.event}${e.value === null ? '' : ` with "${e.value}"`}`}` };
        if (after.split('#')[0] !== url) return { status: 'not-checked', detail: `a click opens ${after}. Whether that is "${b.to ?? 'the right page'}" is for a person to say` };
        return o.reports || e.kind === 'back' ? { status: 'fail', detail: 'a click does not do it', differences: [{ nodeId: b.nodeId, property: 'click', expected: want, actual: said.join(', ') || 'nothing' }] } : { status: 'not-checked', detail: 'the page does not say what a click calls there' };
      }
      case 'animation': {
        const got = await el.evaluate((x) => x.getAnimations().filter((a) => a instanceof CSSAnimation).map((a) => {
          const k = a.effect as KeyframeEffect; const t = k.getComputedTiming();
          return { durationMs: Number(t.duration), endless: t.iterations === Infinity, properties: [...new Set(k.getKeyframes().flatMap((f) => Object.keys(f)))].filter((p) => !['offset', 'computedOffset', 'easing', 'composite'].includes(p)).map((p) => p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)) };
        }));
        const off: Seen[] = [];
        const add = (property: string, expected: string, actual: string) => off.push({ nodeId: b.nodeId, property, expected, actual });
        if (!got.length) return { status: 'fail', detail: 'nothing moves', differences: [{ nodeId: b.nodeId, property: 'animation', expected: e.properties.join(', '), actual: 'none' }] };
        const all = new Set(got.flatMap((g) => g.properties));
        for (const p of e.properties) if (![...all].some((x) => x === p || x.startsWith(`${p}-`) || (p === 'border-radius' && /^border-.*-radius$/.test(x)) || (p === 'border-width' && /^border-.*-width$/.test(x)) || (p === 'gap' && /-gap$/.test(x)))) add(p, 'moves', 'does not');
        for (const g of got) { if (Math.abs(g.durationMs - e.durationMs) > 1) add('animation-duration', `${Math.round(e.durationMs)}ms`, `${Math.round(g.durationMs)}ms`); if (g.endless !== e.endless) add('animation-iteration-count', e.endless ? 'infinite' : '1', g.endless ? 'infinite' : 'an end'); }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const still = await el.evaluate(async (x) => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return !x.getAnimations().some((a) => a.playState === 'running'); });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        if (!still) add('prefers-reduced-motion', 'it stands still', 'it still moves');
        return { status: off.length ? 'fail' : 'pass', detail: off.length ? 'it moves in another way' : `${e.properties.join(', ')} ${e.properties.length === 1 ? 'moves' : 'move'} for ${Math.round(e.durationMs)}ms${e.endless ? ', without end' : ''}, and not for people who asked for less motion`, differences: off };
      }
      case 'reacts': {
        const before = await el.evaluate(looks, STYLE_PROPERTIES);
        await trigger(e.when);
        await settled(page, 600);
        const after = await el.evaluate(looks, STYLE_PROPERTIES);
        await release(e.when);
        const n = Math.max(after.length, before.length) - after.filter((x, i) => x === before[i]).length;
        return n ? { status: 'pass', detail: `the project's component reacts: ${n === 1 ? 'one of its elements changes' : `${n} of its elements change`}. Whether it looks as in the design was not compared` } : { status: 'fail', detail: "the project's component does not visibly react" };
      }
      case 'state': {
        const at: Record<string, ElementHandle<Element> | null> = Object.fromEntries(await Promise.all(e.changes.map(async (c) => [c.nodeId, await handle(c.nodeId)] as const)));
        const look = () => page.evaluate(measure as (a: unknown) => ReturnType<typeof measure>, { at, changes: e.changes });
        const rest = await look();
        const away1 = rest.off.length + rest.missing.length;
        await trigger(e.when);
        await settled(page, e.durationMs);
        const there = await look();
        const off = [...there.off];
        if (e.durationMs) for (const c of e.changes) for (const p of Object.keys(c.css)) { const d = there.durations[c.nodeId]; const is = d?.[p] ?? d?.['all']; if (is !== undefined && Math.abs(is - e.durationMs) > 1 && !['display', 'background-image'].includes(p)) off.push({ nodeId: c.nodeId, property: `transition of ${p}`, expected: `${e.durationMs}ms`, actual: `${is}ms` }); }
        let back: Seen[] = [];
        if (!e.once) {
          await release(e.when);
          await settled(page, e.durationMs);
          const end = await look();
          // As before: what differed from the state then has to differ from it again.
          const key = (s: Seen) => `${s.nodeId} ${s.property} ${s.actual}`;
          const were = new Set(rest.off.map(key));
          back = end.off.length < rest.off.length || end.off.some((s) => !were.has(key(s))) ? [{ nodeId: b.nodeId, property: 'afterwards', expected: 'as before', actual: 'still changed' }] : [];
        }
        const all = [...off, ...back];
        const what = e.when === 'hover' ? 'under the pointer' : e.when === 'active' ? 'while pressed' : 'after a click';
        const lost = there.missing.length ? `. ${there.missing.length === 1 ? 'One element was' : `${there.missing.length} elements were`} not found, so not looked at` : '';
        if (there.missing.length === e.changes.length) return { status: 'not-checked', detail: 'none of the elements that change were found on the page' };
        if (all.length) return { status: 'fail', detail: `${off.length ? `it does not look as designed ${what}` : 'it does not go back'}${lost}`, differences: all };
        return away1 ? { status: 'pass', detail: `it looks as designed ${what}${e.once ? '' : ', and as before afterwards'}${lost}` } : { status: 'not-checked', detail: `it already looks like that without being touched` };
      }
    }
  }
}
