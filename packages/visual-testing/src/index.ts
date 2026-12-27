import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserRunner, Capture, CaptureOptions } from '@pixelforge/browser-runner';
import type { CoreClient } from '@pixelforge/core-client';
import type { DesignSource, ProviderName } from '@pixelforge/design-source';
import { PixelForgeError, type CompareOptions, type ImageReport, type Rect, type Region } from '@pixelforge/shared-types';
import type { Artifact, Baseline, Store } from '@pixelforge/storage';
import { classify, type Classification, type Finding, type Tolerances } from './classify.ts';
import { mapNodes, union, type MappedNode, type Mapping } from './mapping.ts';
import { compareIterations, judge, summarize, type Criteria, type IterationSummary, type Progress, type Verdict } from './verdict.ts';

export * from './classify.ts';
export * from './mapping.ts';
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
  /** State to measure progress against. Without it, the session's previous comparison. */
  against?: IterationSummary | undefined;
}

export interface ArtifactIds { reference: string; actual: string; heatmap: string; overlay: string; difference: string }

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
  mapping: { mapped: (Mapping & { name: string; selectors: string[]; /** Where it is in the screenshot, in image pixels. */ box: Rect })[]; unmapped: { id: string; name: string; type: string }[]; unknownIds: { id: string; selector: string }[] };
  progress: Progress | null;
  iteration: number | null;
  artifacts: ArtifactIds;
  notes: string[];
}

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

  async capture(o: CaptureOptions, sessionId?: string): Promise<{ capture: Capture; artifact: Artifact }> {
    if (sessionId) this.#store.requireActive(sessionId);
    const capture = await this.#browser.capture(o);
    const artifact = this.#store.addArtifact({
      data: capture.png, mime: 'image/png', kind: 'screenshot', sessionId, meta: { environment: capture.environment, stable: capture.stable, area: capture.area },
    });
    return { capture, artifact };
  }

  /** Compares two stored images. Works without Figma or a browser. */
  async compareImages(o: { reference: string; actual: string; regions?: { id: string; rect: Region['bounds'] }[]; options?: CompareOptions | undefined; sessionId?: string | undefined }) {
    const [ref, act] = [this.#store.getArtifact(o.reference), this.#store.getArtifact(o.actual)];
    const dir = mkdtempSync(join(this.#store.root, 'compare-'));
    try {
      const { report, artifacts } = await this.#core.compareImages({
        reference: ref.path, actual: act.path, outDir: dir, ...(o.regions ? { regions: o.regions } : {}), ...(o.options ? { options: o.options } : {}),
      });
      const keep = (path: string, kind: string) => this.#store.adoptFile(path, { mime: 'image/png', kind, sessionId: o.sessionId, meta: { reference: ref.id, actual: act.id } }).id;
      const ids: ArtifactIds = {
        reference: ref.id, actual: act.id, heatmap: keep(artifacts!.heatmap, 'heatmap'), overlay: keep(artifacts!.overlay, 'overlay'), difference: keep(artifacts!.mask, 'difference'),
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

  async compareFrame(o: CompareFrameInput): Promise<{ report: FrameReport; reportArtifact: Artifact; summary: IterationSummary }> {
    if (o.sessionId) this.#store.requireActive(o.sessionId);
    const design = this.#designs.get(o.designId);
    const nodes = await this.#nodes(o.designId, o.nodeId);
    const frame = nodes.find((n) => n.node.id === o.nodeId);
    if (!frame) throw new PixelForgeError('not_comparable', `Node ${o.nodeId} is invisible or has no size`);
    const size = frame.region.bounds;
    const scale = o.scale ?? 1;
    const [reference, shot] = await Promise.all([
      this.#designs.reference(o.designId, o.nodeId, { scale, sessionId: o.sessionId, ...(o.referenceProvider ? { provider: o.referenceProvider } : {}) }),
      this.capture({ ...o.capture, width: size.width, height: size.height, deviceScaleFactor: scale }, o.sessionId),
    ]);
    const { capture } = shot;
    const regions = nodes.map((n) => {
      const r = n.region.visibleBounds;
      return { id: n.node.id, rect: { x: r.x * reference.scale, y: r.y * reference.scale, width: r.width * reference.scale, height: r.height * reference.scale } };
    });
    const { report: image, artifacts } = await this.compareImages({ reference: reference.artifact.id, actual: shot.artifact.id, regions, options: o.compare, sessionId: o.sessionId });
    const mapping = mapNodes(nodes, capture.elements);
    const found = classify({
      nodes, mapping, elements: capture.elements, image, scale: reference.scale, frame: { width: size.width, height: size.height },
      documentSize: capture.documentSize, capturesViewport: !o.capture.rootSelector, ...(o.tolerances ? { tolerances: o.tolerances } : {}),
    });
    const verdict = judge(image, found, o.criteria);
    const summary = summarize(image, found, verdict);
    const previous = o.sessionId ? this.#store.listIterations(o.sessionId).at(-1) : undefined;
    const before = o.against ?? (previous?.summary as unknown as IterationSummary | undefined);
    const progress = before ? compareIterations(before, summary) : null;

    const notes = [...found.notes];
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
      accuracy: { geometry: found.geometry, typography: found.typography, styling: found.styling, assets: found.assets },
      findings: found.findings,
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
   * One comparison per frame, each at its own width. Behaviour between those widths is not in
   * the design, so it is only checked for faults and always reported as unverified.
   */
  async compareResponsive(o: { frames: { designId: string; nodeId: string }[]; capture: FrameCapture; scale?: number; otherWidths?: number[]; criteria?: Partial<Criteria> }) {
    const frames = await Promise.all(o.frames.map(async (f) => {
      const nodes = await this.#nodes(f.designId, f.nodeId);
      const size = nodes.find((n) => n.node.id === f.nodeId)?.region.bounds;
      if (!size) throw new PixelForgeError('not_comparable', `Node ${f.nodeId} is invisible or has no size`);
      const order = (n: MappedNode) => [Math.round(n.region.bounds.y), n.region.bounds.x] as const;
      const texts = nodes.filter((n) => n.node.typography?.characters.trim()).sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1]).map((n) => n.node.typography!.characters.trim());
      return { ...f, width: size.width, height: size.height, texts };
    }));
    frames.sort((a, b) => a.width - b.width);
    const [results, others] = await Promise.all([
      Promise.all(frames.map(async (f) => {
        const { report: r, reportArtifact } = await this.compareFrame({ designId: f.designId, nodeId: f.nodeId, capture: o.capture, ...(o.scale ? { scale: o.scale } : {}), ...(o.criteria ? { criteria: o.criteria } : {}) });
        return { nodeId: f.nodeId, name: r.design.name, width: f.width, reportId: reportArtifact.id, verified: r.verdict.status === 'pass', verdict: r.verdict, visibleDifferencePercent: r.image.color.overThresholdPercent, findings: r.findings.length,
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
    return [e.browser, e.browserVersion.split('.')[0], e.platform, `${e.viewport.width}x${e.viewport.height}@${e.deviceScaleFactor}`, e.colorScheme].join('/');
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
