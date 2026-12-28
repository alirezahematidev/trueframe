import type { ElementNode } from '@pixelforge/code-generator';
import { ProjectFiles, type TailwindTheme } from '@pixelforge/project-analyzer';
import { PixelForgeError } from '@pixelforge/shared-types';
import type { Store } from '@pixelforge/storage';
import { compareIterations, type Finding, type FrameReport, type IterationSummary, type Progress } from '@pixelforge/visual-testing';
import { applyChanges, fileSha, rollback, type Change } from './changes.ts';
import { findStyles, findTag, isTailwind, type SourceSet } from './source.ts';

export interface Measured { report: FrameReport; reportId: string; summary: IterationSummary }
/** Same finding in different comparisons. IDs such as F3 only order one report. */
export const findingKey = (f: Finding) => `${f.nodeId ?? f.selector ?? 'page'}|${f.category}|${f.property}`;

export interface CorrectionStep {
  number: number;
  attempted: { key: string; edits: string[] }[];
  outcome: 'kept' | 'rolled-back';
  why: string;
  progress: Pick<Progress, 'outcome' | 'resolved' | 'introduced'> | null;
  visibleDifferencePercent: { from: number; to: number };
  checkpoint: string;
  reportId: string;
  /** Who proposed the edit: the design's own values, or a model. */
  by: 'design' | 'model';
}
export interface Unfixed { key: string; finding: Finding; reason: string }

/** A project's files with edits that are not written yet. */
export class DraftSources implements SourceSet {
  readonly #files: ProjectFiles;
  readonly #edited = new Map<string, string>();
  readonly files: string[];
  /** `prefer` lists files to search first, when several show the same design node. */
  constructor(root: string, prefer: string[] = []) {
    this.#files = new ProjectFiles(root);
    this.files = [...prefer.filter((f) => this.#files.files.includes(f)), ...this.#files.files.filter((f) => !prefer.includes(f))];
  }
  read(path: string): string { return this.#edited.get(path) ?? this.#files.read(path); }
  write(path: string, content: string): void { if (content === this.#files.read(path)) this.#edited.delete(path); else this.#edited.set(path, content); }
  changes(): Change[] { return [...this.#edited].map(([path, content]) => ({ path, content, expectedSha256: fileSha(this.#files.root, path) })); }
}

const own = {
  color: ['color'], 'background-color': ['background-color'], 'border-width': ['border-width', 'border-style', 'border-color', 'outline', 'outline-offset', 'box-shadow'], 'border-color': ['border-color', 'outline'],
  'box-shadow': ['box-shadow'], 'border-radius': ['border-radius'], opacity: ['opacity'], 'font-family': ['font-family'], 'font-size': ['font-size'], 'font-weight': ['font-weight'], 'letter-spacing': ['letter-spacing'],
  'line-height': ['line-height'], padding: ['padding', 'box-sizing'], gap: ['gap'], width: ['width', 'min-width', 'max-width', 'flex', 'flex-shrink', 'align-self', 'box-sizing', 'white-space', 'inset', 'right'],
  height: ['height', 'min-height', 'max-height', 'flex', 'flex-shrink', 'align-self', 'box-sizing', 'aspect-ratio'],
  position: ['position', 'inset', 'left', 'top', 'right', 'bottom', 'margin', 'align-self', 'transform', 'transform-origin'],
} as Record<string, string[]>;
const ownBusiness = (name: string) => ({ reason: `it is drawn by the project's own ${name}, which is not changed for one page` });
/** Finished code has these names only if the run was told to keep them. */
const untagged = (id: string) => ({ reason: `the code does not say which element shows ${id}, so it was not edited. A run that keeps the design's node names (data-pixelforge-node="${id}") leaves that in` });
const ARRANGES = ['display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap', 'padding', 'position', 'box-sizing', 'direction'];
/** What to write when the design has no such declaration but the page shows one. */
const NEUTRAL: Record<string, string> = {
  'border-radius': '0', 'background-color': 'transparent', 'box-shadow': 'none', 'border-width': '0', opacity: '1', padding: '0', gap: '0', 'letter-spacing': '0',
};

export class Corrector {
  readonly #byNode = new Map<string, { el: ElementNode; parent: ElementNode | null }>();
  readonly #theme: TailwindTheme | null;
  constructor(canonical: ElementNode, theme: TailwindTheme | null = null) {
    this.#theme = theme;
    const visit = (el: ElementNode, parent: ElementNode | null) => {
      for (const id of el.ids) if (!this.#byNode.has(id)) this.#byNode.set(id, { el, parent });
      for (const c of el.children) if (typeof c === 'object') visit(c, el);
    };
    visit(canonical, null);
  }

  /**
   * Ways to fix one finding, smallest first. Each edits a draft and says what it changed, or
   * why it cannot help. Only declarations that differ from the design's are touched.
   */
  options(f: Finding): ((draft: SourceSet) => string[] | { reason: string })[] {
    const at = f.nodeId ? this.#byNode.get(f.nodeId) : undefined;
    if (!at) {
      // A layer of an instance carries the id of that instance in its own.
      const within = f.nodeId && [...this.#byNode].find(([id, x]) => x.el.component && f.nodeId!.startsWith(`${id.startsWith('I') ? id : `I${id}`};`))?.[1].el.component;
      return within ? [() => ownBusiness(within.name)] : [];
    }
    // Where it stands is the page's business, and only what it looks like is its own.
    const placed = f.property === 'position' || (f.property === 'width' && at.el.css['width'] !== undefined);
    if (at.el.component && !(placed && Object.keys(at.el.css).length)) return [() => ownBusiness(at.el.component!.name)];
    if (f.category === 'font' && String(f.actual).endsWith('(fallback)')) return [() => ({ reason: `the font "${String(f.expected)}" is requested but not available; add its files to the project` })];
    if (f.category === 'text-content') return [(d) => this.#text(d, f)];
    const group = own[f.property];
    if (!group) return [];
    const self = (d: SourceSet) => this.#align(d, at.el, group, f.property);
    // A project's variable is no help on a page that does not load it.
    const plain = at.el.plain;
    if (plain && group.some((p) => plain[p])) {
      const literal = (d: SourceSet) => { const r = this.#align(d, { ...at.el, css: { ...at.el.css, ...plain } }, group, f.property); return Array.isArray(r) ? r.map((e) => (e.includes(' var(') ? `${e}, as the variable has no effect here` : e)) : r; };
      return [self, literal];
    }
    if (f.property !== 'position' || !at.parent) return [self];
    const parent = (d: SourceSet) => this.#align(d, at.parent!, ARRANGES, null);
    return [self, parent, (d) => { const [a, b] = [self(d), parent(d)]; return Array.isArray(a) && Array.isArray(b) ? [...a, ...b] : { reason: 'the code already places it as the design says' }; }];
  }

  #align(d: SourceSet, el: ElementNode, props: string[], main: string | null): string[] | { reason: string } {
    const tag = findTag(d, el.ids[0]!);
    if (!tag) return untagged(el.ids[0]!);
    const target = findStyles(d, tag, main ? [main] : props, this.#theme);
    if ('reason' in target) return target;
    const set: Record<string, string | null> = {};
    for (const p of props) {
      const [want, have] = [el.css[p], target.current(p)];
      if (want !== undefined ? !target.says(p, want) : have !== undefined) set[p] = want ?? null;
      if (p === main && want === undefined && have === undefined && NEUTRAL[p]) set[p] = NEUTRAL[p];
    }
    // A named class such as `p-6` may well be right; only the property that was measured wrong is replaced.
    if (isTailwind(target) && main) for (const p of Object.keys(set)) if (p !== main && target.current(p) !== undefined && !target.current(p)!.includes('[')) delete set[p];
    if (!Object.keys(set).length) return { reason: 'the code already says what the design says, so the cause is elsewhere' };
    const was = Object.fromEntries(Object.keys(set).map((p) => [p, target.current(p)]));
    target.set(set);
    return Object.entries(set).map(([p, v]) => `${target.where}: ${p} ${was[p] ?? '(unset)'} → ${v ?? '(removed)'}`);
  }

  #text(d: SourceSet, f: Finding): string[] | { reason: string } {
    const tag = findTag(d, f.nodeId!);
    if (!tag) return untagged(f.nodeId!);
    const s = d.read(tag.path);
    const inner = /^\s*([^<{]+?)\s*</.exec(s.slice(tag.end));
    if (!inner || inner[1] !== String(f.actual)) return { reason: 'its text is not written literally in the source' };
    const want = String(f.expected);
    if (/[<>{}&\n\u2028\u2029]/.test(want)) return { reason: 'the text needs escaping; edit it by hand' };
    const from = tag.end + inner[0].indexOf(inner[1]!);
    d.write(tag.path, s.slice(0, from) + want + s.slice(from + inner[1]!.length));
    return [`${tag.path}: text "${inner[1]}" → "${want}"`];
  }
}

export interface CorrectInput {
  store: Store;
  projectRoot: string;
  sessionId: string;
  /** Files to look in first for the code of a node. */
  prefer?: string[] | undefined;
  corrector: Corrector;
  start: Measured;
  /** `previous` is the last kept state, which progress is measured against. */
  compare: (previous: IterationSummary) => Promise<Measured>;
  maxIterations: number;
  batchSize?: number;
  /** Findings a person approved, although they are uncertain. */
  approved?: ReadonlySet<string>;
  /** Findings a person decided to leave as they are. */
  declined?: ReadonlySet<string>;
  /** Asked once nothing else helps. Its edits are measured like any other. */
  suggest?: ((unfixed: Unfixed[], now: Measured) => Promise<{ key: string; changes: Change[]; note: string }[]>) | undefined;
  /** Called around every write, so that an interruption between them can be undone. */
  onWrite?: (checkpoint: string | null) => void;
  onStep?: (s: CorrectionStep) => void;
  onAttempt?: (keys: string[]) => void;
  cancelled?: () => boolean;
}
export interface CorrectOutput {
  final: Measured;
  steps: CorrectionStep[];
  unfixed: Unfixed[];
  /** Uncertain findings that could be fixed, waiting for someone to agree. */
  questions: { key: string; finding: Finding; edits: string[] }[];
  stopped: 'passed' | 'nothing-left' | 'budget' | 'cancelled';
}

const CERTAIN = 0.7;
/** Text may be sample content, so replacing it is never automatic. */
const certain = (f: Finding) => f.confidence >= CERTAIN && f.category !== 'text-content';

/**
 * Fixes findings in small batches. A batch stays only if measuring again shows that it
 * helped; otherwise it is rolled back and tried in halves, down to single fixes.
 */
export async function correct(o: CorrectInput): Promise<CorrectOutput> {
  let best = o.start;
  const steps: CorrectionStep[] = [];
  const optionOf = new Map<string, number>();
  const reasons = new Map<string, string>();
  const suggested = new Set<string>();
  /** Batches to try before looking for new ones: halves of one that failed. */
  const queue: string[][] = [];
  const limit = o.batchSize ?? 8;

  type Attempt = { items: { key: string; edits: string[] }[]; changes: Change[]; by: CorrectionStep['by'] };
  const allowed = (f: Finding) => !o.declined?.has(findingKey(f)) && f.visiblePercent !== 0 && (certain(f) || o.approved?.has(findingKey(f)));
  const draft = (keys: string[]): Attempt => {
    const d = new DraftSources(o.projectRoot, o.prefer);
    const items: Attempt['items'] = [];
    for (const f of best.report.findings) {
      const key = findingKey(f);
      if (!keys.includes(key) || items.some((i) => i.key === key)) continue;
      const options = o.corrector.options(f);
      for (let i = optionOf.get(key) ?? 0; ; i++) {
        optionOf.set(key, i);
        const option = options[i];
        if (!option) { if (!reasons.has(key)) reasons.set(key, options.length ? 'no edit helped' : 'there is no automatic fix for this kind of difference'); break; }
        const r = option(d);
        if (Array.isArray(r)) { items.push({ key, edits: r }); break; }
        // An earlier fix in this batch may already cover it; that says nothing about this option.
        if (items.length && Array.isArray(option(new DraftSources(o.projectRoot, o.prefer)))) break;
        reasons.set(key, r.reason);
      }
    }
    return { items, changes: d.changes(), by: 'design' };
  };
  const next = (): Attempt | null => {
    for (let keys = queue.shift(); keys; keys = queue.shift()) { const a = draft(keys); if (a.changes.length) return a; }
    // One batch at a time, but not past findings that turn out to have no fix.
    const open = [...new Set(best.report.findings.filter(allowed).map(findingKey))].filter((k) => !exhausted(k));
    while (open.length) { const a = draft(open.splice(0, limit)); if (a.changes.length) return a; }
    return null;
  };
  const exhausted = (k: string) => { const f = best.report.findings.find((x) => findingKey(x) === k); return !f || (optionOf.get(k) ?? 0) >= Math.max(1, o.corrector.options(f).length) && reasons.has(k); };

  /** Applies, measures, and keeps or undoes. */
  const attempt = async (a: Attempt) => {
    o.onAttempt?.(a.items.map((i) => i.key));
    const { checkpoint } = applyChanges(o.store, o.projectRoot, a.changes, o.sessionId);
    o.onWrite?.(checkpoint);
    const undo = () => { rollback(o.store, checkpoint, () => {}); o.onWrite?.(null); };
    let now: Measured;
    let p: Progress;
    try {
      now = await o.compare(best.summary);
      p = compareIterations(best.summary, now.summary);
      if (p.outcome === 'unchanged') {
        // The development server may not have noticed the new files yet.
        await new Promise((r) => setTimeout(r, 700));
        now = await o.compare(best.summary);
        p = compareIterations(best.summary, now.summary);
      }
    } catch (e) {
      undo();
      // An edit that breaks the page is a failed edit, not a failed run.
      if (e instanceof PixelForgeError && ['selector_not_found', 'page_load_failed'].includes(e.code)) return { kept: false, why: `the page broke: ${e.message}` };
      throw e;
    }
    const verdict = judgeStep(p, a.items.map((i) => i.key));
    if (verdict.keep) o.onWrite?.(null); else undo();
    const step: CorrectionStep = {
      number: steps.length + 1, attempted: a.items, outcome: verdict.keep ? 'kept' : 'rolled-back', why: verdict.why, checkpoint, reportId: now.reportId, by: a.by,
      progress: { outcome: p.outcome, resolved: p.resolved, introduced: p.introduced }, visibleDifferencePercent: { from: best.summary.visibleDifferencePercent, to: now.summary.visibleDifferencePercent },
    };
    steps.push(step);
    o.onStep?.(step);
    if (verdict.keep) best = now;
    return { kept: verdict.keep, why: verdict.why };
  };

  let stopped: CorrectOutput['stopped'] | null = null;
  while (!stopped) {
    if (o.cancelled?.()) stopped = 'cancelled';
    else if (best.report.verdict.status === 'pass') stopped = 'passed';
    else if (steps.length >= o.maxIterations) stopped = 'budget';
    if (stopped) break;
    const a = next();
    if (a) {
      const r = await attempt(a);
      if (r.kept) { queue.length = 0; continue; }
      const keys = a.items.map((i) => i.key);
      if (keys.length > 1) { const half = Math.ceil(keys.length / 2); queue.unshift(keys.slice(0, half), keys.slice(half)); } else { optionOf.set(keys[0]!, (optionOf.get(keys[0]!) ?? 0) + 1); reasons.set(keys[0]!, r.why); }
      continue;
    }
    const left = unfixed();
    const ideas = o.suggest && left.length ? (await o.suggest(left, best)).filter((i) => !suggested.has(i.key) && i.changes.length) : [];
    if (!ideas.length) { stopped = 'nothing-left'; break; }
    for (const i of ideas) {
      suggested.add(i.key);
      if (steps.length >= o.maxIterations || o.cancelled?.()) break;
      try { await attempt({ items: [{ key: i.key, edits: [i.note] }], changes: i.changes, by: 'model' }); } catch (e) {
        if (!(e instanceof PixelForgeError)) throw e;
        reasons.set(i.key, `the suggested edit could not be applied: ${e.message}`);
      }
    }
  }

  function unfixed(): Unfixed[] {
    return best.report.findings.filter((f) => f.visiblePercent !== 0 && allowed(f)).map((f) => ({ key: findingKey(f), finding: f, reason: reasons.get(findingKey(f)) ?? 'not reached within the iteration budget' }));
  }
  const questions = best.report.verdict.status === 'pass' ? [] : best.report.findings.flatMap((f) => {
    const key = findingKey(f);
    if (certain(f) || o.approved?.has(key) || o.declined?.has(key) || f.visiblePercent === 0) return [];
    for (const option of o.corrector.options(f)) { const r = option(new DraftSources(o.projectRoot, o.prefer)); if (Array.isArray(r)) return [{ key, finding: f, edits: r }]; }
    return [];
  });
  return { final: best, steps, unfixed: unfixed(), questions, stopped };
}

function judgeStep(p: Progress, keys: string[]): { keep: boolean; why: string } {
  if (p.outcome === 'improved') return { keep: true, why: 'measured better, and nothing got worse' };
  if (p.outcome === 'unchanged') return { keep: false, why: 'it changed nothing that was measured' };
  const visible = p.metrics['visibleDifferencePercent']?.better;
  // One metric may dip while the thing itself is fixed, as when a corrected title moves a few pixels of noise.
  if (p.outcome === 'mixed' && keys.some((k) => p.resolved.includes(k)) && !p.introduced.length && !p.worseRegions.length && visible !== false) return { keep: true, why: 'it fixed its target without a new problem' };
  if (p.introduced.length) return { keep: false, why: `it caused ${p.introduced.slice(0, 3).join('; ')}` };
  return { keep: false, why: p.outcome === 'regressed' ? 'it measured worse' : 'it helped in one place and hurt in another' };
}
