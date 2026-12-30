import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserRunner, Capture, CaptureOptions, ElementInfo } from '@pixelforge/browser-runner';
import type { CoreClient } from '@pixelforge/core-client';
import type { DesignSource, ProviderName } from '@pixelforge/design-source';
import { PixelForgeError, type Behaviour, type BehaviourCheck, type CompareOptions, type Covers, type DesignNode, type IgnoredArea, type ImageReport, type Rect, type Region } from '@pixelforge/shared-types';
import type { Artifact, Baseline, Store } from '@pixelforge/storage';
import { classify, type Classification, type Finding, type Tolerances } from './classify.ts';
import { compareComponent, type ComponentCheck } from './component.ts';
import { assign, type Found } from './find.ts';
import { deviceAreas, deviceNotes } from './device.ts';
import { compareLooks, lookOfNode, shapeLikeness, usesOf, type Likeness, type Use } from './lookalike.ts';
import { mapNodes, union, type MappedNode, type Mapping } from './mapping.ts';
import { describePictures, elementAreas, findPictures, insidePlaceholders, pictureAreas, picturesIn, toCover, type ImageRule, type PictureReport } from './pictures.ts';
import { compareIterations, judge, summarize, type Criteria, type IterationSummary, type Progress, type Verdict } from './verdict.ts';

export * from './classify.ts';
export * from './component.ts';
export * from './find.ts';
export * from './lookalike.ts';
export * from './mapping.ts';
export * from './pictures.ts';
export * from './verdict.ts';

export type FrameCapture = Omit<CaptureOptions, 'width' | 'height' | 'deviceScaleFactor'>;

export interface CompareFrameInput {
  designId: string;
  nodeId: string;
  capture: FrameCapture;
  /** Physical pixels per design px, for both images. */
  scale?: number;
  referenceProvider?: ProviderName;
  sessionId?: string | undefined;
  criteria?: Partial<Criteria>;
  tolerances?: Partial<Tolerances>;
  compare?: CompareOptions;
  /** What to make of pictures that are not the design's. Default: `placeholder`. */
  images?: ImageRule | undefined;
  /** State to measure progress against. Without it, the session's previous comparison. */
  against?: IterationSummary | undefined;
}

/** How a page did when its interactions were tried. There is no single score: what was not tried is no success. */
export interface InteractionReport { createdAt: string; designId: string; nodeId: string; name: string; url: string; passed: number; failed: number; notImplemented: number; notChecked: number; checks: BehaviourCheck[]; warnings: string[] }

/** The two pictures as they were, before what is in their pictures was covered. */
export interface Originals { reference: string; actual: string }
export interface ArtifactIds { reference: string; actual: string; /** Set when pictures were covered in `reference` and `actual`. */ originals?: Originals; heatmap: string; overlay: string; difference: string }

export interface FrameReport {
  createdAt: string;
  design: { id: string; fileKey: string; version: string | null; nodeId: string; name: string; sources: unknown };
  reference: { source: string; scale: number; warnings: string[] };
  environment: Capture['environment'];
  capture: { stable: boolean; warnings: string[]; consoleErrors: string[]; failedRequests: string[]; documentSize: { width: number; height: number } };
  verdict: Verdict;
  image: ImageReport;
  accuracy: Pick<Classification, 'geometry' | 'typography' | 'styling' | 'assets'>;
  findings: Finding[];
  /** Reports made before pictures were told apart have none. */
  pictures?: PictureReport;
  mapping: { mapped: (Mapping & { name: string; selectors: string[]; /** Where it is in the screenshot, in image pixels. */ box: Rect })[]; unmapped: { id: string; name: string; type: string }[]; unknownIds: { id: string; selector: string }[] };
  progress: Progress | null;
  iteration: number | null;
  artifacts: ArtifactIds;
  notes: string[];
}

export interface ComponentCheckInput {
  designId: string; nodeId: string;
  capture: Pick<CaptureOptions, 'url' | 'width' | 'height' | 'browser' | 'colorScheme' | 'device' | 'allowedHosts' | 'waitForSelector'> & { click?: string[] | undefined };
  /** Its name in the code, or a selector that finds it, or both. */
  component?: string | undefined; selector?: string | undefined;
  /** Which of several on the page, from 1. Without it, the one that shows most of what the design shows. */
  nth?: number | undefined;
  /** Selectors for nodes, where finding them by themselves went wrong. */
  parts?: Record<string, string> | undefined;
  exactTexts?: boolean | undefined;
}
export interface StatesCheckInput extends Omit<ComponentCheckInput, 'nodeId'> {
  /** `group` is the same for states of one component. */
  states: { nodeId: string; label: string; group?: string | null | undefined; /** Names of the components inside of it. */ holds?: string[] | undefined }[];
  /** How many are compared at most. */
  limit?: number | undefined;
  /** Other states of the same design that nobody asked for. An element that shows one of them is not taken for a state that was asked for. */
  rivals?: StatesCheckInput['states'] | undefined;
  /** What to make of pictures. Default: `placeholder`. */
  images?: ImageRule | undefined;
  /** Refuse with `page_shows_only_this` where one state is looked for and the page shows nothing but one thing of its size. Such a page can be compared as a whole. */
  unlessAlone?: boolean | undefined;
}
export interface StateCheck { nodeId: string; label: string; report: ComponentReport; reference: Artifact; actual: Artifact; artifact: Artifact }
export interface StatesCheck {
  checks: StateCheck[];
  /** States that were not compared, and why. */
  missing: { nodeId: string; label: string; why: string }[];
  by: ComponentReport['foundBy'];
}
/** One place on the page where the component stands. */
export interface SeenInstance { nth: number; size: [number, number]; texts: string[]; props: Use['props']; /** Parts of the design that it shows, of all. */ shows: [number, number] }
export interface ComponentReport extends ComponentCheck {
  createdAt: string; designId: string; nodeId: string; name: string; url: string; selector: string; component: string | null;
  /** How its element was chosen. `looks`: nobody named it; it was found by what it is made of. */
  foundBy: 'name' | 'selector' | 'looks';
  nth: number; instances: SeenInstance[]; environment: Capture['environment']; warnings: string[]; consoleErrors: string[]; notes: string[];
  artifacts: { reference: string; actual: string; originals?: Originals };
  /** Pictures that were covered in both. */
  covered?: number;
}

/** A project component that looks like something in a design. A suggestion for a person, never a decision. */
export interface Lookalike extends Likeness {
  component: string; file: string | null;
  /** The instance in the design that it resembles most, and where on which page it looks like that. */
  nodeId: string; page: number; box: Rect; selector: string;
  /** Its plain props there. */
  props: Use['props'];
  /** Times it appears on the pages. */
  uses: number;
}
export interface SeenPage { url: string; screenshot: Artifact; scale: number; area: Rect; /** Components of the project on it. */ components: string[]; /** Names the page gave that are not in the project. */ others: number; /** The same, each with its size and how often it is there. */ drawn: { name: string; file: string | null; size: [number, number]; count: number }[]; warnings: string[] }
/** Below this, too little agrees for it to be worth a look. */
const ALIKE = 0.72;
const GRID = 16;

const scaled = (r: Rect, k: number): Rect => ({ x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k });

export class VisualTester {
  readonly #core: CoreClient;
  readonly #store: Store;
  readonly #designs: DesignSource;
  readonly #browser: BrowserRunner;

  constructor(o: { core: CoreClient; store: Store; designs: DesignSource; browser: BrowserRunner }) {
    this.#core = o.core;
    this.#store = o.store;
    this.#designs = o.designs;
    this.#browser = o.browser;
  }

  /**
   * Finds, for components of a design, components of a project that look like them where they are really used.
   * Reads running pages; nothing is written to the project or drawn for the purpose.
   */
  async findLookalikes(o: { designId: string; frameId: string; nodes: Map<string, DesignNode>; parts: { key: string; nodeIds: string[] }[]; known: ReadonlySet<string>; pages: Omit<CaptureOptions, 'fullPage' | 'components'>[] }): Promise<{ pages: SeenPage[]; items: { key: string; found: Lookalike[] }[]; notes: string[] }> {
    const notes: string[] = [];
    const seen = await Promise.all(o.pages.map(async (p) => {
      const { capture: c, artifact } = await this.capture({ ...p, fullPage: true, components: true });
      // What lies below a very long page's end was not photographed.
      const uses = usesOf(c.elements, o.known).filter((u) => u.box.y < c.area.height && u.box.x < c.area.width);
      const names = new Set(c.elements.flatMap((e) => e.components?.map((x) => x.name) ?? []));
      const page: SeenPage = { url: c.environment.url, screenshot: artifact, scale: c.environment.deviceScaleFactor, area: c.area, components: [...new Set(uses.map((u) => u.name))].sort(), others: [...names].filter((x) => !o.known.has(x)).length,
        drawn: [...Map.groupBy(uses, (u) => `${u.name}#${u.file}`).values()].map((l) => ({ name: l[0]!.name, file: l[0]!.file, size: [Math.round(l[0]!.box.width), Math.round(l[0]!.box.height)] as [number, number], count: l.reduce((n, u) => n + u.count, 0) })), warnings: c.warnings };
      const shapes = uses.length ? await this.#core.sampleImage({ path: artifact.path, regions: uses.map((u, i) => ({ id: String(i), rect: scaled(u.box, page.scale) })), columns: GRID, rows: GRID }) : [];
      return { page, uses, shapes };
    }));

    const nodeIds = [...new Set(o.parts.flatMap((p) => p.nodeIds))].filter((id) => o.nodes.get(id)?.geometry.absoluteBounds);
    const origin = o.nodes.get(o.frameId)!.geometry.absoluteBounds!;
    const drawn = await this.#designs.reference(o.designId, o.frameId, { scale: Math.max(0.5, Math.min(2, Math.round(409_600 / Math.max(origin.width, origin.height)) / 100)) }).catch((e: Error) => { notes.push(`Shapes were not compared, because there is no picture of the frame: ${e.message}`); return null; });
    const shapes = new Map(drawn && nodeIds.length ? (await this.#core.sampleImage({
      path: drawn.artifact.path, columns: GRID, rows: GRID,
      regions: nodeIds.map((id) => { const b = o.nodes.get(id)!.geometry.absoluteBounds!; return { id, rect: scaled({ ...b, x: b.x - origin.x, y: b.y - origin.y }, drawn.scale) }; }),
    })).map((s, i) => [nodeIds[i]!, s]) : []);
    const below = new Map<string, DesignNode[]>();
    for (const n of o.nodes.values()) for (let p = n.parentId; p; p = o.nodes.get(p)?.parentId ?? null) { const l = below.get(p); if (l) l.push(n); else below.set(p, [n]); }
    const looks = new Map(nodeIds.map((id) => [id, lookOfNode(o.nodes.get(id)!, below.get(id) ?? [])]));

    const items = o.parts.map((part) => {
      const best = new Map<string, Lookalike>();
      seen.forEach(({ uses, shapes: theirs }, page) => uses.forEach((u, i) => {
        const key = `${u.name}#${u.file}`;
        const all = seen.reduce((n, s) => n + s.uses.filter((x) => x.name === u.name && x.file === u.file).reduce((m, x) => m + x.count, 0), 0);
        for (const nodeId of part.nodeIds) {
          const look = looks.get(nodeId);
          if (!look) continue;
          const like = compareLooks(look, u.look, shapeLikeness(shapes.get(nodeId), theirs[i]));
          if (like.score >= ALIKE && like.score > (best.get(key)?.score ?? 0)) best.set(key, { ...like, component: u.name, file: u.file, nodeId, page, box: u.box, selector: u.selector, props: u.props, uses: all });
        }
      }));
      return { key: part.key, found: [...best.values()].sort((a, b) => b.score - a.score || b.uses - a.uses).slice(0, 3) };
    });
    return { pages: seen.map((s) => s.page), items, notes };
  }

  /** Compares a component as it is designed with the one on a running page, whatever that shows at the moment. */
  async checkComponent(o: ComponentCheckInput): Promise<StateCheck> {
    const { checks, missing } = await this.checkStates({ ...o, states: [{ nodeId: o.nodeId, label: '' }] });
    if (!checks[0]) throw new PixelForgeError('component_not_on_page', missing[0]?.why ?? 'Nothing on this page looks like it', 'It may need another address, a click first, or another device. Or say which component it is, by its name in the code or a selector.');
    return checks[0];
  }

  /**
   * The same for several states at once, on a page that is opened once. Without a name or a selector, the component is
   * found by what it is made of, and each state is compared with the element that shows it.
   */
  async checkStates(o: StatesCheckInput): Promise<StatesCheck> {
    const g = await this.#designs.graph(o.designId);
    const readOne = async (s: StatesCheckInput['states'][number]) => {
      const [all, lines, device] = await Promise.all([this.#nodes(o.designId, s.nodeId), this.#lines(o.designId, s.nodeId), g.device(s.nodeId)]);
      const nodes = [...all, ...lines].filter((n) => !device.nodeIds.has(n.node.id));
      return { ...s, nodes, root: nodes.find((n) => n.node.id === s.nodeId) };
    };
    const [read, rivals] = await Promise.all([Promise.all(o.states.map(readOne)), Promise.all((o.rivals ?? []).map(readOne))]);
    const wanted = read.filter((w) => w.root);
    const others = rivals.filter((w) => w.root);
    const missing: StatesCheck['missing'] = read.filter((w) => !w.root).map((w) => ({ nodeId: w.nodeId, label: w.label, why: 'It is invisible or has no size in the design' }));
    if (!wanted.length) throw new PixelForgeError('not_comparable', `Node ${o.states[0]?.nodeId} is invisible or has no size`);
    const { component, selector } = o;
    const by = component ? 'name' : selector ? 'selector' : 'looks';
    let found: Found[] = [];
    let chosen: { w: (typeof wanted)[number]; f: Found; nth: number }[] = [];
    const shots = await this.#browser.captureElements({ ...o.capture, deviceScaleFactor: 2, fixedTime: null, among: selector, parts: o.parts }, (elements, among) => {
      let pool: ElementInfo[] | null = null;
      if (by !== 'looks') {
        const named = (e: ElementInfo) => !component || !!e.components?.some((c) => c.name === component);
        pool = elements.filter((e) => named(e) && (!selector || among.includes(e.index)) && e.rect.width >= 4 && e.rect.height >= 4);
        if (!pool.length) throw this.#notOnPage(elements, component, selector);
      }
      if (o.unlessAlone && by === 'looks' && wanted.length === 1) {
        const { width, height } = wanted[0]!.root!.region.bounds;
        const shown = elements.filter((e) => e.rect.width >= 1 && e.rect.height >= 1 && (e.text.trim() || e.picture)).map((e) => e.rect);
        const wide = Math.max(...shown.map((r) => r.x + r.width)) - Math.min(...shown.map((r) => r.x));
        const tall = Math.max(...shown.map((r) => r.y + r.height)) - Math.min(...shown.map((r) => r.y));
        if (shown.length && wide <= width * 1.5 && tall <= height * 1.5) throw new PixelForgeError('page_shows_only_this', 'The page shows nothing but one thing of this size');
      }
      found = assign([...wanted, ...others], elements, pool).slice(0, wanted.length);
      if (o.nth && wanted.length === 1 && !found[0]!.seen[o.nth - 1]) throw new PixelForgeError('component_not_on_page', `There ${found[0]!.seen.length === 1 ? 'is only one' : `are only ${found[0]!.seen.length}`} of ${component ?? selector ?? 'them'} to choose from on this page`);
      chosen = wanted.flatMap((w, i) => { const f = found[i]!; const nth = wanted.length === 1 && o.nth ? o.nth : f.nth; return nth ? [{ w, f, nth }] : []; }).slice(0, o.limit ?? 12);
      return chosen.map((c) => c.f.seen[c.nth - 1]!.e.index);
    });
    for (const [i, w] of wanted.entries()) {
      const f = found[i]!;
      if (chosen.some((c) => c.w === w)) continue;
      missing.push({ nodeId: w.nodeId, label: w.label, why: f.nth ? 'More states were found than are compared at once' : f.why ? f.why : !f.seen.length ? 'Nothing on this page looks like it' : f.rather.length ? `The page shows it in no such state. What it shows looks like ${f.rather.map((r) => `"${r}"`).join(', ')}` : 'What looks like it on this page fits another state better' });
    }
    const checks: StateCheck[] = [];
    for (const [i, { w, f, nth }] of chosen.entries()) {
      const shot = shots[i];
      if (!shot) { missing.push({ nodeId: w.nodeId, label: w.label, why: 'Its element went away while the page was read, or is outside of what the window can show' }); continue; }
      const notes: string[] = [];
      const given = new Map<string, number>();
      for (const [id, at] of wanted.length === 1 ? shot.parts : []) {
        if (at === null) notes.push(`${o.parts![id]} finds nothing inside of the component, so ${id} was looked for without it.`);
        else if (!w.nodes.some((n) => n.node.id === id)) notes.push(`${id} is not a layer of this state, or is part of an icon.`);
        else given.set(id, at);
      }
      const reference = await this.#designs.reference(o.designId, w.nodeId, { scale: 2 });
      const check = compareComponent({ nodes: w.nodes, rootId: w.nodeId, elements: shot.elements, given, behind: shot.behind, exactTexts: o.exactTexts ?? false });
      if (w.nodes.some((n) => n.node.warnings.some((x) => x.code === 'partial_source'))) notes.push('The design source reported no styles or text, so those were not compared.');
      const photo = this.#store.addArtifact({ data: shot.png, mime: 'image/png', kind: 'screenshot', meta: { environment: shot.environment, stable: shot.stable, area: shot.area } });
      const seen = (o.images ?? 'placeholder') === 'exact' ? { design: [], page: [] } : picturesIn(w.nodes, shot.elements, check.pairs);
      const covered = Math.max(seen.design.length, seen.page.length);
      const originals = { reference: reference.artifact, actual: photo };
      const { reference: drawn, actual } = covered ? await this.#covered(originals, { reference: pictureAreas(seen.design, w.nodes, reference.scale, (id, e) => check.pairs.some((p) => p.nodeId === id && p.selector !== e.selector)), actual: elementAreas(seen.page, shot.elements, shot.offset, 2) }, shot) : originals;
      if (covered) notes.push(`${covered === 1 ? 'One picture is' : `${covered} pictures are`} covered with the same gray in the design and on the page, as what ${covered === 1 ? 'it shows is' : 'they show is'} not compared.`);
      const instances: SeenInstance[] = f.seen.map(({ e, check: c }, n) => ({ nth: n + 1, size: c.size.page, texts: c.pairs.flatMap((p) => p.page ?? []).slice(0, 4), props: e.components?.find((x) => x.name === component)?.props ?? {}, shows: [c.pairs.length, c.pairs.length + c.onlyInDesign.length] }));
      const report: ComponentReport = {
        ...check, createdAt: new Date().toISOString(), designId: o.designId, nodeId: w.nodeId, name: w.root!.node.name, url: shot.environment.url, selector: shot.root.selector, component: component ?? null, foundBy: by, nth, instances,
        environment: shot.environment, warnings: [...reference.warnings, ...shot.warnings], consoleErrors: shot.consoleErrors, notes, artifacts: { reference: drawn.id, actual: actual.id, ...(covered ? { originals: { reference: reference.artifact.id, actual: photo.id } } : {}) }, covered,
      };
      const artifact = this.#store.addArtifact({ data: Buffer.from(JSON.stringify(report)), mime: 'application/json', kind: 'component-check', meta: { designId: o.designId, nodeId: w.nodeId, name: report.name, component: report.component, differences: check.differences.length } });
      checks.push({ nodeId: w.nodeId, label: w.label, report, reference: drawn, actual, artifact });
    }
    return { checks, missing, by };
  }
  /** The same two pictures, with what is in their pictures covered. */
  async #covered(from: { reference: Artifact; actual: Artifact }, covers: Covers, shot: Capture): Promise<{ reference: Artifact; actual: Artifact }> {
    const dir = mkdtempSync(join(this.#store.root, 'cover-'));
    try {
      const [reference, actual] = [join(dir, 'reference.png'), join(dir, 'actual.png')];
      await Promise.all([this.#core.coverImage({ path: from.reference.path, areas: covers.reference, out: reference }), this.#core.coverImage({ path: from.actual.path, areas: covers.actual, out: actual })]);
      return {
        reference: this.#store.adoptFile(reference, { mime: 'image/png', kind: 'reference', meta: { ...from.reference.meta, covered: from.reference.id } }),
        actual: this.#store.adoptFile(actual, { mime: 'image/png', kind: 'screenshot', meta: { covered: from.actual.id, environment: shot.environment, stable: shot.stable, area: shot.area } }),
      };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  #notOnPage(elements: ElementInfo[], component: string | undefined, selector: string | undefined): PixelForgeError {
    const other = 'It may need another address, a click first, or another device.';
    if (!component) return new PixelForgeError('component_not_on_page', `Nothing visible on this page matches ${selector}`, other);
    const names = [...new Set(elements.flatMap((e) => e.components?.map((c) => c.name) ?? []))];
    if (!names.length) return new PixelForgeError('component_not_on_page', 'The page does not say which components drew it', 'That needs the development server of a React, Vue or Svelte app. Or pass a selector.');
    const like = (n: string) => n.length > 3 && (n.toLowerCase().includes(component.toLowerCase()) || component.toLowerCase().includes(n.toLowerCase()));
    const near = names.filter(like).slice(0, 8);
    return new PixelForgeError('component_not_on_page', `No element on this page is drawn by ${component}`, `${near.length ? `Close to that name: ${near.join(', ')}. ` : ''}${other} One that draws several elements side by side needs a selector. The page draws ${names.slice(0, 60).join(', ')}${names.length > 60 ? ', …' : ''}.`);
  }

  async capture(o: CaptureOptions, sessionId?: string): Promise<{ capture: Capture; artifact: Artifact }> {
    if (sessionId) this.#store.requireActive(sessionId);
    const capture = await this.#browser.capture(o);
    const artifact = this.#store.addArtifact({
      data: capture.png, mime: 'image/png', kind: 'screenshot', sessionId, meta: { environment: capture.environment, stable: capture.stable, area: capture.area },
    });
    return { capture, artifact };
  }

  /** Compares two stored images. Works without Figma or a browser. */
  async compareImages(o: { reference: string; actual: string; regions?: { id: string; rect: Region['bounds'] }[]; ignore?: IgnoredArea[]; covers?: Covers | undefined; options?: CompareOptions | undefined; sessionId?: string | undefined }) {
    const [ref, act] = [this.#store.getArtifact(o.reference), this.#store.getArtifact(o.actual)];
    const dir = mkdtempSync(join(this.#store.root, 'compare-'));
    try {
      const { report, artifacts } = await this.#core.compareImages({
        reference: ref.path, actual: act.path, outDir: dir, ...(o.regions ? { regions: o.regions } : {}), ...(o.ignore?.length ? { ignore: o.ignore } : {}), ...(o.covers ? { covers: o.covers } : {}), ...(o.options ? { options: o.options } : {}),
      });
      const keep = (path: string, kind: string) => this.#store.adoptFile(path, { mime: 'image/png', kind, sessionId: o.sessionId, meta: { reference: ref.id, actual: act.id } }).id;
      const ids: ArtifactIds = {
        ...(artifacts!.covered ? { reference: keep(artifacts!.covered.reference, 'reference'), actual: keep(artifacts!.covered.actual, 'screenshot'), originals: { reference: ref.id, actual: act.id } } : { reference: ref.id, actual: act.id }), heatmap: keep(artifacts!.heatmap, 'heatmap'), overlay: keep(artifacts!.overlay, 'overlay'), difference: keep(artifacts!.mask, 'difference'),
      };
      return { report, artifacts: ids };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async #nodes(designId: string, nodeId: string): Promise<MappedNode[]> {
    const g = await this.#designs.graph(designId);
    const regions = await g.regions(nodeId);
    const all = await Promise.all(regions.map(async (region) => ({ region, node: await g.node(region.nodeId) })));
    // An icon is one element on the page; its paths are not looked for separately.
    const icons = new Set(all.filter((n) => n.node.inferences.some((i) => i.property === 'role' && i.value === 'icon')).map((n) => n.node.id));
    const inside = new Set<string>();
    for (const { node } of all) if (node.parentId && (icons.has(node.parentId) || inside.has(node.parentId))) inside.add(node.id);
    return all.filter((n) => !inside.has(n.node.id) && n.node.style.effectiveOpacity > 0);
  }

  /** Straight lines. They have no area in Figma, so they are no regions, but they are drawn: through an old price, between two parts. */
  async #lines(designId: string, nodeId: string): Promise<MappedNode[]> {
    const nodes = await (await this.#designs.graph(designId)).nodes(nodeId);
    const root = nodes.get(nodeId)!;
    const from = root.geometry.absoluteBounds;
    if (!from) return [];
    const isIcon = (n: DesignNode | undefined): boolean => !!n && n.id !== nodeId && (n.inferences.some((i) => i.property === 'role' && i.value === 'icon') || isIcon(nodes.get(n.parentId ?? '')));
    return [...nodes.values()].flatMap((node): MappedNode[] => {
      const b = node.geometry.absoluteBounds;
      const wide = Math.max(0, ...(node.style.strokeWeights ?? []));
      if (node.nodeType !== 'LINE' || !b || (b.width && b.height) || !wide || !node.effectiveVisible || !node.style.effectiveOpacity || !node.style.strokes.some((s) => s.visible) || isIcon(node)) return [];
      const [x, y] = [b.x - from.x, b.y - from.y];
      if (x + b.width < 0 || y + b.height < 0 || x > from.width || y > from.height) return [];
      const bounds = b.height ? { x: x - wide / 2, y, width: wide, height: b.height } : { x, y: y - wide / 2, width: b.width, height: wide };
      return [{ node, region: { nodeId: node.id, name: node.name, nodeType: node.nodeType, depth: node.depth - root.depth, bounds, visibleBounds: bounds } }];
    });
  }

  async compareFrame(o: CompareFrameInput): Promise<{ report: FrameReport; reportArtifact: Artifact; summary: IterationSummary }> {
    if (o.sessionId) this.#store.requireActive(o.sessionId);
    const design = this.#designs.get(o.designId);
    const [layers, device] = await Promise.all([this.#nodes(o.designId, o.nodeId), this.#designs.graph(o.designId).then((g) => g.device(o.nodeId))]);
    // Round corners and a shadow of the glass are not asked of the page.
    const all = layers.map((n) => (n.node.id === o.nodeId && device.corners ? { ...n, node: { ...n.node, style: { ...n.node.style, cornerRadii: null, effects: n.node.style.effects.filter((e) => e.kind !== 'drop_shadow') } } } : n));
    const frame = all.find((n) => n.node.id === o.nodeId);
    if (!frame) throw new PixelForgeError('not_comparable', `Node ${o.nodeId} is invisible or has no size`);
    const size = frame.region.bounds;
    const scale = o.scale ?? 1;
    // The phone draws its status bar, not the page. The page is told how much room it takes, and nothing there is judged.
    const nodes = all.filter((n) => !device.nodeIds.has(n.node.id));
    const safeArea = device.top || device.bottom ? { top: device.top, bottom: device.bottom } : undefined;
    const [reference, shot] = await Promise.all([
      this.#designs.reference(o.designId, o.nodeId, { scale, sessionId: o.sessionId, ...(o.referenceProvider ? { provider: o.referenceProvider } : {}) }),
      this.capture({ ...o.capture, width: size.width, height: size.height, deviceScaleFactor: scale, safeArea }, o.sessionId),
    ]);
    const { capture } = shot;
    const regions = nodes.map((n) => {
      const r = n.region.visibleBounds;
      return { id: n.node.id, rect: { x: r.x * reference.scale, y: r.y * reference.scale, width: r.width * reference.scale, height: r.height * reference.scale } };
    });
    const notThePages = deviceAreas(device, all, reference.scale);
    const mapping = mapNodes(nodes, capture.elements);
    mapping.unknownIds = mapping.unknownIds.filter((u) => !device.nodeIds.has(u.id));
    const rule = o.images ?? 'placeholder';
    const found = rule === 'exact' ? [] : findPictures(nodes, mapping, capture.elements);
    // First with nothing covered, to tell which pictures are the design's own.
    const whole = found.length ? (await this.#core.compareImages({ reference: reference.artifact.path, actual: shot.artifact.path, regions, ...(notThePages.length ? { ignore: notThePages } : {}), options: { ...o.compare, maxOffset: 0 } })).report : null;
    const items = whole ? describePictures(found, whole, reference.scale) : [];
    const covered = found.filter((f, i) => (items[i]!.covered = toCover(f, items[i]!.status)));
    const covers = covered.length ? { reference: pictureAreas(covered, nodes, reference.scale, (id, e) => !!mapping.mappings.get(id)?.elements.some((i) => i !== e.index)), actual: elementAreas([...new Set(covered.map((f) => f.element!))], capture.elements, capture.offset, scale) } : undefined;
    const { report: image, artifacts } = await this.compareImages({ reference: reference.artifact.id, actual: shot.artifact.id, regions, ignore: notThePages, covers, options: o.compare, sessionId: o.sessionId });
    if (covers) {
      // What was left out altogether keeps its real numbers, marked as not judged.
      const judged = new Map(image.regions.map((r) => [r.id, r]));
      image.regions = whole!.regions.map((r) => judged.get(r.id) ?? { ...r, ignoredPercent: 100 });
    }
    const pictures: PictureReport = {
      rule, items, ignoredPercent: covers ? Math.max(0, image.ignoredPercent - whole!.ignoredPercent) : 0,
      whole: covers ? { visibleDifferencePercent: whole!.color.overThresholdPercent, differentPercent: whole!.exact.differentPercent, ssim: whole!.ssim } : null,
    };
    const checked = classify({
      nodes, mapping, elements: capture.elements, image, scale: reference.scale, frame: { width: size.width, height: size.height },
      documentSize: capture.documentSize, capturesViewport: !o.capture.rootSelector, pictures: items, stands: insidePlaceholders(found, nodes), ...(o.tolerances ? { tolerances: o.tolerances } : {}),
    });
    const verdict = judge(image, checked, o.criteria);
    const summary = summarize(image, checked, verdict);
    const previous = o.sessionId ? this.#store.listIterations(o.sessionId).at(-1) : undefined;
    const before = o.against ?? (previous?.summary as unknown as IterationSummary | undefined);
    const progress = before ? compareIterations(before, summary) : null;

    const notes = [...checked.notes];
    notes.push(...deviceNotes(device, all, size.width));
    if (covers) {
      const names = `${covered.slice(0, 5).map((f) => f.node.node.name).join(', ')}${covered.length > 5 ? ', …' : ''}`;
      notes.push(`${covered.length === 1 ? 'One picture was' : `${covered.length} pictures were`} covered with the same gray in both (${names}). Place, size and shape were judged, what ${covered.length === 1 ? 'it shows was' : 'they show was'} not: ${pictures.ignoredPercent.toFixed(1)}% of the frame. What is see-through and lies on a picture, such as a text, is covered with it and judged by its styles alone. If the page should show the design's own pictures, compare with images "exact".`);
    }
    if (!image.dimensionsMatch) notes.push(`The images differ in size (${image.reference.width}×${image.reference.height} and ${image.actual.width}×${image.actual.height}); the area only one covers counts as different.`);
    const [ox, oy] = image.alignment?.offset ?? [0, 0];
    if (ox || oy) notes.push(`Everything appears shifted by (${ox}, ${oy})px. Diagnosis only: all metrics are measured without correcting it.`);
    if (image.alignment?.likelyDevicePixelRatio) notes.push(`The screenshot is ${image.alignment.likelyDevicePixelRatio}× the reference; check the scale.`);
    if (nodes.some((n) => n.node.warnings.some((w) => w.code === 'partial_source'))) notes.push('The design source reported no styles or text, so typography and styling were not checked.');
    if (nodes.length > 1 && mapping.mappings.size < nodes.length / 2) notes.push(`Only ${mapping.mappings.size} of ${nodes.length} nodes were found on the page. Tag elements with data-pixelforge-node for a fuller comparison.`);

    const report: FrameReport = {
      createdAt: new Date().toISOString(),
      design: { id: design.id, fileKey: design.fileKey, version: design.version, nodeId: o.nodeId, name: frame.node.name, sources: design.sources },
      reference: { source: reference.source, scale: reference.scale, warnings: reference.warnings },
      environment: capture.environment,
      capture: { stable: capture.stable, warnings: capture.warnings, consoleErrors: capture.consoleErrors, failedRequests: capture.failedRequests, documentSize: capture.documentSize },
      verdict, image,
      accuracy: { geometry: checked.geometry, typography: checked.typography, styling: checked.styling, assets: checked.assets },
      findings: checked.findings,
      pictures,
      mapping: {
        mapped: nodes.flatMap((n) => {
          const m = mapping.mappings.get(n.node.id);
          return m ? [{ ...m, name: n.node.name, selectors: m.elements.map((i) => capture.elements[i]!.selector), box: scaled(union(m.elements.map((i) => capture.elements[i]!.rect)), scale) }] : [];
        }),
        unmapped: nodes.filter((n) => !mapping.mappings.has(n.node.id)).map((n) => ({ id: n.node.id, name: n.node.name, type: n.node.nodeType })),
        unknownIds: mapping.unknownIds,
      },
      progress, iteration: previous || o.sessionId ? (previous?.number ?? 0) + 1 : null, artifacts, notes,
    };
    const reportArtifact = this.#store.addArtifact({ data: Buffer.from(JSON.stringify(report)), mime: 'application/json', kind: 'report', sessionId: o.sessionId, meta: { designId: o.designId, nodeId: o.nodeId, name: report.design.name, verdict: verdict.status } });
    if (o.sessionId) this.#store.addIteration(o.sessionId, summary as unknown as Record<string, unknown>, reportArtifact.id);
    return { report, reportArtifact, summary };
  }

  /**
   * Tries on a page what the prototype of a design says: rests the pointer on things, presses and clicks them,
   * and compares what comes of it with the design. Says for each whether it was there, not only for all.
   */
  async checkInteractions(o: { designId: string; nodeId: string; capture: FrameCapture; behaviour: Behaviour[]; /** The page is PixelForge's own preview. */ own: boolean; clicks: boolean; sessionId?: string | undefined }): Promise<{ report: InteractionReport; artifact: Artifact }> {
    const all = await this.#nodes(o.designId, o.nodeId);
    const frame = all.find((n) => n.node.id === o.nodeId);
    if (!frame) throw new PixelForgeError('not_comparable', `Node ${o.nodeId} is invisible or has no size`);
    const { width, height } = frame.region.bounds;
    // Room to scroll in: what is lower than a window is then out of sight at first.
    const { checks, warnings } = await this.#browser.interact({ ...o.capture, width, height: Math.min(height, 900), behaviour: o.behaviour, reports: o.own, clicks: o.clicks, locate: (elements) => new Map([...mapNodes(all, elements).mappings].map(([id, m]) => [id, m.elements[0]!])) });
    const count = (s: BehaviourCheck['status']) => checks.filter((c) => c.status === s).length;
    const report: InteractionReport = { createdAt: new Date().toISOString(), designId: o.designId, nodeId: o.nodeId, name: frame.node.name, url: o.capture.url, passed: count('pass'), failed: count('fail'), notImplemented: count('not-implemented'), notChecked: count('not-checked'), checks, warnings };
    const artifact = this.#store.addArtifact({ data: Buffer.from(JSON.stringify(report)), mime: 'application/json', kind: 'interactions', sessionId: o.sessionId, meta: { designId: o.designId, nodeId: o.nodeId, name: report.name, passed: report.passed, failed: report.failed } });
    return { report, artifact };
  }

  /**
   * One comparison per frame, each at its own width. Behaviour between those widths is not in
   * the design, so it is only checked for faults and always reported as unverified.
   */
  async compareResponsive(o: { frames: { designId: string; nodeId: string }[]; capture: FrameCapture; scale?: number; otherWidths?: number[]; criteria?: Partial<Criteria>; images?: ImageRule | undefined }) {
    const frames = await Promise.all(o.frames.map(async (f) => {
      const [every, device] = await Promise.all([this.#nodes(f.designId, f.nodeId), this.#designs.graph(f.designId).then((g) => g.device(f.nodeId))]);
      const nodes = every.filter((n) => !device.nodeIds.has(n.node.id));
      const size = nodes.find((n) => n.node.id === f.nodeId)?.region.bounds;
      if (!size) throw new PixelForgeError('not_comparable', `Node ${f.nodeId} is invisible or has no size`);
      const order = (n: MappedNode) => [Math.round(n.region.bounds.y), n.region.bounds.x] as const;
      const texts = nodes.filter((n) => n.node.typography?.characters.trim()).sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1]).map((n) => n.node.typography!.characters.trim());
      return { ...f, width: size.width, height: size.height, texts };
    }));
    frames.sort((a, b) => a.width - b.width);
    const [results, others] = await Promise.all([
      Promise.all(frames.map(async (f) => {
        const { report: r, reportArtifact } = await this.compareFrame({ designId: f.designId, nodeId: f.nodeId, capture: o.capture, ...(o.scale ? { scale: o.scale } : {}), ...(o.criteria ? { criteria: o.criteria } : {}), images: o.images });
        return { nodeId: f.nodeId, name: r.design.name, width: f.width, reportId: reportArtifact.id, verified: r.verdict.status === 'pass', verdict: r.verdict, visibleDifferencePercent: r.image.color.overThresholdPercent, findings: r.findings.length, picturesNotJudged: r.pictures!.items.filter((x) => x.covered).length,
          overflow: r.findings.filter((x) => x.category === 'overflow').map((x) => x.suggestion), missing: r.findings.filter((x) => x.category === 'missing-element').map((x) => x.expected), extra: r.findings.filter((x) => x.category === 'extra-element').map((x) => x.actual) };
      })),
      Promise.all([...new Set(o.otherWidths ?? [])].filter((w) => !frames.some((f) => Math.ceil(f.width) === w)).map(async (width) => {
        const { capture, artifact } = await this.capture({ ...o.capture, width, height: 900 });
        const wide = capture.elements.filter((e) => e.rect.width > 0 && e.rect.x + e.rect.width > width + 1).sort((a, b) => b.rect.x + b.rect.width - a.rect.x - a.rect.width);
        return { width, verified: false as const, scrollsSideways: capture.documentSize.width > width + 1, widest: capture.documentSize.width > width + 1 ? wide.slice(0, 3).map((e) => ({ selector: e.selector, right: Math.round(e.rect.x + e.rect.width) })) : [], screenshot: artifact.id };
      })),
    ]);
    // What the designs themselves change from one width to the next.
    const breakpoints = frames.slice(1).map((b, i) => {
      const a = frames[i]!;
      const both = a.texts.filter((t) => b.texts.includes(t));
      return { from: a.width, to: b.width, onlyAt: { [a.width]: a.texts.filter((t) => !b.texts.includes(t)), [b.width]: b.texts.filter((t) => !a.texts.includes(t)) }, reordered: both.join('\n') !== b.texts.filter((t) => a.texts.includes(t)).join('\n') };
    });
    return {
      verified: results.every((r) => r.verified), frames: results, designChanges: breakpoints, otherWidths: others,
      note: frames.length === 1 ? `Only ${frames[0]!.width}px was compared with a design. Behaviour at any other width is inferred, not verified.` : `Verified widths are ${frames.map((f) => `${f.width}px`).join(', ')}. Everything between them is inferred, not verified.`,
    };
  }

  /** Rendering differs between engines and platforms, so each has its own baseline. */
  static environmentKey(e: Capture['environment']): string {
    return [e.browser, e.browserVersion.split('.')[0], e.platform, `${e.viewport.width}x${e.viewport.height}@${e.deviceScaleFactor}`, e.colorScheme, ...(e.device ? [e.device] : [])].join('/');
  }

  /** Stores a capture as a candidate. It is not used until someone approves it. */
  async proposeBaseline(name: string, o: CaptureOptions, note?: string): Promise<Baseline> {
    const { capture, artifact } = await this.capture(o);
    if (!capture.stable) throw new PixelForgeError('unstable_page', 'The page kept changing while it was captured, so it cannot be a baseline');
    return this.#store.proposeBaseline({ name, environment: VisualTester.environmentKey(capture.environment), artifactId: artifact.id, ...(note ? { note } : {}) });
  }

  async runRegression(name: string, o: CaptureOptions, limits: { maxVisibleDifferencePercent?: number; compare?: CompareOptions } = {}) {
    const { capture, artifact } = await this.capture(o);
    const environment = VisualTester.environmentKey(capture.environment);
    const baseline = this.#store.approvedBaseline(name, environment);
    if (!baseline) return { status: 'no-baseline' as const, name, environment, actual: artifact.id, otherEnvironments: [...new Set(this.#store.listBaselines(name).map((b) => b.environment))] };
    const { report, artifacts } = await this.compareImages({ reference: baseline.artifactId, actual: artifact.id, options: limits.compare });
    const limit = limits.maxVisibleDifferencePercent ?? 0;
    const passed = report.dimensionsMatch && report.color.overThresholdPercent <= limit;
    return { status: passed ? 'pass' as const : 'fail' as const, name, environment, baseline: { id: baseline.id, version: baseline.version }, limit, report, artifacts, stable: capture.stable };
  }
}
