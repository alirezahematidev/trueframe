import type { CaptureOptions } from '@trueframe/browser-runner';
import { TrueframeError } from '@trueframe/shared-types';
import type { ComponentReport, ImageRule, StateCheck, StatesCheck, VisualTester } from '@trueframe/visual-testing';
import { isPhone, type Brief, type Shown } from './brief.ts';

/** Windows that people use. */
export const WINDOWS = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } } as const;

/** Which window a design was drawn for. A part of a screen does not say, so that is only assumed. */
export function windowFor(b: Brief): { device: 'phone' | 'desktop'; width: number; why: string } {
  const [w] = b.kind === 'sheet' || b.kind === 'variants' ? (b.subjects[0]?.sizes[0]?.split('×').map(Number) ?? [390]) : b.size ?? [390];
  if (b.kind === 'screen') return { device: isPhone(w!) ? 'phone' : 'desktop', width: w!, why: `The design is a screen of ${w} px` };
  return w! <= 480 ? { device: 'phone', ...WINDOWS.phone, why: `Opened as a phone, since it is ${w} px wide in the design` } : { device: 'desktop', ...WINDOWS.desktop, why: `Opened as a desktop, since it is ${w} px wide in the design` };
}

const PHONE = /\b(?:in|on|for|as)(?: an?| the)? (?:mobile|phone)s?(?=\s*(?:[,.;:!?)]|$|(?:and|but|with|only|too|also)\b))|\bmobile (?:view|version|size|layout|screen|web|page|design)\b|^\s*mobile\s*$|(?:در|روی|نسخه|نسخهٔ|حالت) ?(?:ی )?موبایل/iu;
const DESKTOP = /\b(?:in|on|for|as)(?: an?| the)? desktops?(?=\s*(?:[,.;:!?)]|$|(?:and|but|with|only|too|also)\b))|\bdesktop (?:view|version|size|layout|screen|web|page|design)\b|^\s*desktop\s*$|(?:در|روی|نسخه|نسخهٔ|حالت) ?(?:ی )?دسکتاپ/iu;
/** What somebody said the page is to be opened as. Only where they said one: a shop also sells phones. */
export function deviceIn(about: string | undefined): 'phone' | 'desktop' | undefined {
  const [phone, desktop] = [PHONE.test(about ?? ''), DESKTOP.test(about ?? '')];
  return phone === desktop ? undefined : phone ? 'phone' : 'desktop';
}

export interface LinkState { nodeId: string; label: string; group: string | null; /** Names of the components that stand inside of it. */ holds?: string[] }
/** Words that say nothing about which part is meant. */
const EMPTY = new Set(['the', 'and', 'with', 'for', 'from', 'that', 'this', 'its', 'are', 'was', 'all', 'any', 'new', 'on', 'in', 'of', 'to', 'is', 'it', 'at', 'as', 'by', 'or', 'an', 'my', 'page', 'compare', 'check', 'test', 'design', 'figma', 'component', 'state', 'states', 'only', 'should', 'be', 'like', 'same']);
const wordsOf = (s: string) => [...new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 && !EMPTY.has(w)))];
/** What a state is called: what the designer wrote beside it, or else what sets it apart. */
export const labelOf = (s: Shown): string => s.label ?? (Object.entries(s.properties).map(([k, v]) => (v === 'true' ? k : v === 'false' ? `without ${k}` : v)).join(', ') || s.name);

/**
 * The states that a link asks to be looked for on a page: itself, or what a sheet or a set of variants shows. With
 * `about`, somebody said in their own words which of them are meant. Those words only choose among what the design
 * names; where they name nothing, all states stay and that is said.
 */
export function statesOf(b: Brief, about?: string): { states: LinkState[]; more: number; understood: { words: string[]; kept: number; of: number } | null; /** What the words left out. */ rivals: LinkState[] } {
  if (b.kind === 'screens') {
    const screens = b.panels.flatMap((p) => p.shows).slice(0, 12).map((s) => `${s.nodeId} (${labelOf(s)})`);
    throw new TrueframeError('not_one_state', `"${b.name}" shows several screens, and a page shows one at a time`, `Compare one of them: ${screens.join(', ')}.`);
  }
  const shown = b.kind === 'sheet' || b.kind === 'variants' ? b.panels.flatMap((p) => p.shows.map((x) => ({ x, title: p.title ?? '' }))) : [];
  if (!shown.length) return { states: [{ nodeId: b.nodeId, label: b.name, group: null }], more: 0, understood: null, rivals: [] };
  let all = shown;
  let understood: { words: string[]; kept: number; of: number } | null = null;
  const words = wordsOf(about ?? '');
  if (words.length) {
    // A switch that is off is not what a state is called by.
    const named = shown.map(({ x, title }) => { const t = ` ${wordsOf(`${x.label ?? ''} ${x.name} ${x.component ?? ''} ${title} ${Object.entries(x.properties).map(([k, v]) => (v === 'true' ? k : v === 'false' ? '' : `${k} ${v}`)).join(' ')}`).join(' ')} `; return words.filter((w) => t.includes(` ${w}`)); });
    // A word that every state is called by, such as the name of the component, chooses nothing.
    const said = named.map((s) => s.filter((w) => !named.every((o) => o.includes(w))));
    const most = Math.max(...said.map((s) => s.length));
    if (most > 0) all = shown.filter((_, i) => said[i]!.length === most);
    understood = { words: most > 0 ? [...new Set(said.filter((s) => s.length === most).flat())] : [], kept: all.length, of: shown.length };
  }
  const inside = new Map(b.subjects.map((s) => [s.name, s.parts]));
  const state = ({ x }: (typeof shown)[number]): LinkState => ({ nodeId: x.nodeId, label: labelOf(x), group: x.component ?? x.name, holds: inside.get(x.component ?? x.name) ?? [] });
  const states = all.map(state);
  return { states: states.slice(0, 40), more: Math.max(0, states.length - 40), understood, rivals: all === shown ? [] : shown.filter((s) => !all.includes(s)).map(state).slice(0, 40) };
}

/** From here on, a finding is worth acting on. Below, two parts may have been taken for the same by mistake. */
const SURE = 0.7;
/** What a check of one state found, in three plain answers. How much was compared stands beside it, and what was not. */
export function answerOf(r: ComponentReport): Record<string, unknown> {
  const sure = r.differences.filter((d) => d.confidence >= SURE);
  const unsure = r.differences.filter((d) => d.confidence < SURE);
  const shown = r.instances.find((x) => x.nth === r.nth)!;
  // Said from the component on, as everything in it starts with the same long way there.
  const near = (s: string) => (s === r.selector ? ':scope' : s.startsWith(`${r.selector} > `) ? `:scope > ${s.slice(r.selector.length + 3)}` : s);
  const at = <T extends { selector: string }>(x: T): T => ({ ...x, selector: near(x.selector) });
  const open = r.onlyInDesign.length + r.onlyOnPage.length + r.counts.length;
  return {
    result: sure.length ? 'differs' : unsure.length || open ? 'look' : 'matches',
    says: sure.length ? `${sure.length} ${sure.length === 1 ? 'difference' : 'differences'} to correct` : unsure.length || open ? 'No certain difference, but something to look at in the pictures' : 'Everything that was compared agrees',
    checks: { passed: r.passed, of: r.checked }, size: r.size,
    differences: sure.map(at), unsure: unsure.map(at), onlyInDesign: r.onlyInDesign, onlyOnPage: r.onlyOnPage.map(({ id, name: _, ...x }) => ({ selector: near(id), ...x })), otherNumbers: r.counts,
    element: { component: r.component, selector: r.selector, nth: r.nth, of: r.instances.length, props: shown.props, ...(r.foundBy === 'looks' ? { foundBy: 'what it is made of: nobody named it. Look at the picture of the page to see that it is the right one' } : {}) },
    ...(r.instances.length > 1 ? { others: r.instances.filter((x) => x.nth !== r.nth).toSorted((x, y) => y.shows[0] - x.shows[0]).slice(0, 5).map(({ nth, shows, props }) => ({ nth, shows: `${shows[0]} of ${shows[1]} parts`, props })) } : {}),
    pairs: r.pairs.map(at),
    notCompared: ['the words, unless texts is "exact"', 'what pictures and icons show', 'effects such as blur, and gradients beyond there being one', 'other states, and what happens on hover, press or scroll'],
    warnings: r.warnings, consoleErrors: r.consoleErrors.slice(0, 10), notes: r.notes,
  };
}

export interface LinkCheckInput {
  designId: string; brief: Brief; url: string;
  /** In the words of a person: which part of the design is meant. */
  about?: string | undefined;
  component?: string | undefined; selector?: string | undefined; nth?: number | undefined;
  parts?: Record<string, string> | undefined; exactTexts?: boolean | undefined;
  device?: 'phone' | 'desktop' | undefined; width?: number | undefined; height?: number | undefined;
  click?: string[] | undefined; waitForSelector?: string | undefined; limit?: number | undefined;
  images?: ImageRule | undefined;
  /** See `StatesCheckInput`. */
  unlessAlone?: boolean | undefined;
  browser: Pick<CaptureOptions, 'browser' | 'colorScheme' | 'allowedHosts'>;
}
export interface LinkCheck extends StatesCheck {
  window: { openedAs: 'phone' | 'desktop'; width: number; assumed?: string };
  /** How many states were looked for, and which words chose them. */
  states: LinkState[]; more: number; understood: ReturnType<typeof statesOf>['understood'];
}

/**
 * Compares what a link shows with a running page. Which states there are comes from the design, where they stand on
 * the page is found by what they are made of, and each is compared with the element that shows it.
 */
export async function checkLink(tester: VisualTester, i: LinkCheckInput): Promise<LinkCheck> {
  const { states, more, understood, rivals } = statesOf(i.brief, i.about);
  const sized = windowFor(i.brief);
  const said = i.width ? undefined : deviceIn(i.about);
  const as = i.device ?? (i.width ? (isPhone(i.width) ? 'phone' : 'desktop') : said ?? sized.device);
  const width = i.width ?? (as === sized.device ? sized.width : WINDOWS[as].width);
  const tall = Math.max(...i.brief.subjects.flatMap((s) => s.sizes.map((x) => Number(x.split('×')[1]) || 0)), states.length === 1 ? i.brief.size?.[1] ?? 0 : 0);
  const r = await tester.checkStates({
    designId: i.designId, states, rivals, unlessAlone: i.unlessAlone, component: i.component, selector: i.selector, nth: i.nth, parts: i.parts, exactTexts: i.exactTexts, images: i.images, limit: i.limit,
    capture: { url: i.url, width, height: i.height ?? Math.max(WINDOWS[as].height, Math.min(4000, Math.ceil(tall * 1.3) + 40)), device: as, ...i.browser, waitForSelector: i.waitForSelector, click: i.click },
  });
  return { ...r, states, more, understood, window: { openedAs: as, width, ...(i.device || i.width || said ? {} : { assumed: `${sized.why}. Pass device or width if that is wrong.` }) } };
}
export type { StateCheck };
