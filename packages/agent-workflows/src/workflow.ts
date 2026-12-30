import { existsSync, readFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphClient } from '@trueframe/core-client';
import { designTree, expectedBehaviour, generate, PREVIEW_DIR, withoutMarkers, type AssetNeed, type DesignContext, type Generated, type Styling } from '@trueframe/code-generator';
import type { Design, DesignSource } from '@trueframe/design-source';
import { asLinks, findComponents, findTokens, inspectProject, ProjectFiles, tailwindTheme } from '@trueframe/project-analyzer';
import { parseFigmaUrl } from '@trueframe/figma-rest';
import { TrueframeError, type BehaviourCheck } from '@trueframe/shared-types';
import type { Deleted, Run, RunStatus, Store } from '@trueframe/storage';
import type { Criteria, ImageRule, IterationSummary, VisualTester } from '@trueframe/visual-testing';
import { agentView, alive, asCheck, inWords, wholeCheck, type AgentCheck } from './agent-work.ts';
import { describeDesign, type Brief } from './brief.ts';
import { checkLink } from './link-check.ts';
import { applyChanges, fileSha, rollback, type Change, writtenIn } from './changes.ts';
import { readErrors, refused, type CheckError } from './check.ts';
import { correct, Corrector, DraftSources, type CorrectionStep, type CorrectOutput, type Measured, type Unfixed } from './correct.ts';
import { lastWords, runScript, type DevServers } from './dev-server.ts';
import { findFormatter, format } from './format.ts';
import { createPlan } from './plan.ts';
import { serveFolder } from './static-server.ts';

export const STAGES = ['understand', 'extract', 'analyze', 'plan', 'implement', 'execute', 'validate', 'correct', 'report'] as const;
export type Stage = (typeof STAGES)[number];

export interface WorkflowInput {
  design: string;
  nodeId?: string | undefined;
  project: string;
  /** `generate` writes a new component; `existing` only validates and corrects the page at `url`. */
  mode?: 'generate' | 'existing' | undefined;
  /** In the words of a person: what of the design is to be compared, where a link shows more than that. */
  about?: string | undefined;
  /** Compare the node with the page as it stands, even if it is no screen. For going on from such a comparison. */
  whole?: boolean | undefined;
  name?: string | undefined;
  directory?: string | undefined;
  styling?: Styling | undefined;
  /** Page to compare. By default a temporary page that shows only the new component. */
  url?: string | undefined;
  rootSelector?: string | undefined;
  browser?: 'chromium' | 'firefox' | 'webkit' | undefined;
  colorScheme?: 'light' | 'dark' | undefined;
  /** What to open a page as that is not Trueframe's own. */
  device?: 'phone' | 'desktop' | undefined;
  script?: string | undefined;
  scale?: number | undefined;
  maxIterations?: number | undefined;
  criteria?: Partial<Criteria> | undefined;
  /** By default a page that Trueframe wrote must show the design's own pictures, and one that exists may show others. */
  images?: ImageRule | undefined;
  /** Keep the temporary page after the run. */
  keepPreview?: boolean | undefined;
  /** Keep the `data-trueframe-node` attributes, which tie elements to the design. Without them the finished code has no trace of Trueframe. */
  keepMarkers?: boolean | undefined;
  /** Let a configured model propose edits for what cannot be fixed by rule. */
  useModel?: boolean | undefined;
}
interface State {
  owner?: number;
  designId?: string;
  nodeId?: string;
  planArtifact?: string;
  generated?: Omit<Generated, 'files' | 'preview'> & { files: string[]; previewPath: string | null; previewFiles: string[] };
  checkpoint?: string;
  /** Components of the project that its own type check refused, by the instance they stood for. */
  without?: string[];
  /** The names for the comparison were taken out again. */
  tidied?: string | null;
  previewCheckpoint?: string | null;
  /** Written again when a run is resumed: a run that ends leaves no temporary page behind. */
  previewSource?: Change[];
  /** A correction that was written but not judged yet. */
  inFlight?: string | null;
  lastReport?: string;
  steps?: CorrectionStep[];
  unfixed?: Unfixed[];
  stopped?: CorrectOutput['stopped'];
  /** What came of trying the prototype and the animations of the design on the page. */
  interactions?: { artifact: string; passed: number; failed: number; notImplemented: number; notChecked: number; checks: BehaviourCheck[] } | null;
  check?: { script: string; ok: boolean; inNewFiles: string[]; errors?: CheckError[] };
  parts?: PartsCheck;
}

/** What came of looking for the states of a design on a page, where the design is no screen. */
export interface PartsCheck {
  name: string; kind: Brief['kind']; why: string; picture: string | null;
  url: string; window: { openedAs: 'phone' | 'desktop'; width: number };
  /** How the elements were found. `looks`: by what the component is made of. */
  by: 'looks' | 'name' | 'selector';
  /** What a person said is meant, and what the design calls so. */
  about: { said: string; words: string[]; kept: number; of: number } | null;
  states: { nodeId: string; label: string }[]; more: number;
  checks: AgentCheck[];
  missing: { nodeId: string; label: string; why: string }[];
}
const KINDS: Record<Brief['kind'], string> = { screen: 'a screen', screens: 'several screens', component: 'one component', variants: 'a component with its variants', sheet: 'a sheet that explains a component', part: 'a part of a screen' };
const verdictOf = (p: PartsCheck) => (p.checks.some((c) => c.result === 'differs') ? 'fail' : p.checks.some((c) => c.result === 'look') ? 'inconclusive' : 'pass');

export interface WorkflowDeps {
  store: Store;
  designs: DesignSource;
  tester: VisualTester;
  devServers: DevServers;
  open: (design: string) => Promise<Design>;
  authorize: (project: string) => string;
  allowedHosts: string[];
  /** Whether programs of the project may be started. Its formatter is one. */
  mayRun?: (() => boolean) | undefined;
  /** Whether files of the project may be changed. A page can be compared without. Default: yes. */
  mayWrite?: (() => boolean) | undefined;
  suggest?: ((o: { run: Run; projectRoot: string; unfixed: Unfixed[]; now: Measured; graph: GraphClient; log: Log }) => Promise<{ key: string; changes: Change[]; note: string }[]>) | undefined;
}
export type Log = (kind: 'info' | 'decision' | 'tool' | 'file' | 'warning' | 'error' | 'approval', message: string, data?: Record<string, unknown>) => void;

class Cancelled extends Error {}
/** The Figma client already waits and retries; these are worth one more look at this level. */
const TRANSIENT = new Set(['figma_unreachable', 'core_crashed']);

/** Runs a design through to verified code. Everything it needs to continue is stored after each stage. */
export class Workflows {
  readonly #d: WorkflowDeps;
  readonly #active = new Map<string, Promise<void>>();
  #closing = false;
  constructor(d: WorkflowDeps) { this.#d = d; }
  /** How many run in this process. */
  get active(): number { return this.#active.size; }

  start(input: WorkflowInput): Run {
    const root = this.#d.authorize(input.project);
    if (input.mode === 'existing' && !input.url) throw new TrueframeError('url_required', 'Correcting an existing page needs its url');
    this.#ensureFree(root);
    const session = this.#d.store.createSession({ goal: 'Implement and verify a design', design: input.design, project: root });
    const run = this.#d.store.createRun(session.id, { ...input, project: root });
    this.#launch(run.id);
    return this.#d.store.getRun(run.id);
  }
  /** Continues a run that failed, was interrupted, was cancelled, or has had its questions answered. */
  resume(id: string): Run {
    const { store } = this.#d;
    let run = this.#own(id);
    if (this.#active.has(id)) return run;
    if (run.status === 'completed') throw new TrueframeError('run_finished', `${id} is already complete`);
    if (run.status === 'running') {
      if (alive((run.state as State).owner)) throw new TrueframeError('run_active', `${id} is running in another process`);
      run = store.updateRun(id, { status: 'failed', error: 'interrupted' });
    }
    this.#ensureFree(this.#d.authorize(String(run.input['project'])));
    if (!store.claimRun(id, ['failed', 'waiting', 'cancelled'])) throw new TrueframeError('run_active', `${id} was just resumed elsewhere`);
    this.#launch(id);
    return store.getRun(id);
  }
  /** Takes effect between steps. What was written stays, and can be rolled back. */
  cancel(id: string): Run {
    const { store } = this.#d;
    const run = this.#own(id);
    store.requestCancel(id);
    if (run.status === 'waiting' || run.status === 'failed') { this.#removePreview(id); this.#tidy(id); store.updateRun(id, { status: 'cancelled' }); }
    return store.getRun(id);
  }
  /** An agent leads its own work. It is only followed here. */
  #own(id: string): Run {
    const run = this.#d.store.getRun(id);
    if (run.input['mode'] === 'agent') throw new TrueframeError('agent_work', 'An agent does this work, so only the agent can stop it or go on with it', 'Tell the agent.');
    return run;
  }
  isActive(run: Run): boolean { return run.input['mode'] !== 'agent' && run.status === 'running' && (this.#active.has(run.id) || alive((run.state as State).owner)); }
  /** Deletes a run and everything it recorded, after stopping it if it still works. The code it wrote stays as it is, and can no longer be undone. */
  async remove(id: string, stopWithinMs = 60_000): Promise<Deleted> {
    const { store } = this.#d;
    if (this.isActive(store.getRun(id))) {
      store.requestCancel(id);
      for (const end = Date.now() + stopWithinMs; this.isActive(store.getRun(id)); await new Promise((r) => setTimeout(r, 100))) {
        if (Date.now() > end) throw new TrueframeError('run_active', 'The workflow has not stopped yet', 'It stops at its next safe point. Delete it then.');
      }
      await this.#active.get(id);
    }
    // Only its record knows what it added to the project for the comparison.
    if (store.getRun(id).status !== 'completed') { this.#removePreview(id); this.#tidy(id); }
    return store.deleteRun(id);
  }
  async wait(id: string, timeoutMs = 0): Promise<Run> {
    const p = this.#active.get(id);
    let timer: NodeJS.Timeout | undefined;
    if (p && timeoutMs > 0) await Promise.race([p, new Promise((r) => { timer = setTimeout(r, timeoutMs); })]).finally(() => clearTimeout(timer));
    return this.#d.store.getRun(id);
  }
  /** Lets running work stop at its next safe point; it can be resumed later. */
  async close(): Promise<void> { this.#closing = true; await Promise.all(this.#active.values()); }

  /** Two runs editing one project would undo each other's changes. */
  #ensureFree(root: string): void {
    const other = this.#d.store.listRuns(200).find((r) => r.status === 'running' && r.input['mode'] !== 'agent' && r.input['project'] === root && alive((r.state as State).owner));
    if (other) throw new TrueframeError('project_busy', `${other.id} is already working on this project`, 'Wait for it, or cancel it.');
  }
  #removePreview(id: string): void {
    const { store } = this.#d;
    const { input, state, stage } = store.getRun(id);
    const { previewCheckpoint } = state as State;
    if (!previewCheckpoint || input['keepPreview']) return;
    const log = (kind: 'file' | 'warning', message: string, data: Record<string, unknown>) => { store.addEvent({ runId: id, stage, kind, message, data }); };
    try {
      const { removed } = rollback(store, previewCheckpoint, (r) => { this.#d.authorize(r); });
      for (const dir of new Set(removed.map((f) => f.slice(0, f.lastIndexOf('/'))).filter((d) => d.endsWith(PREVIEW_DIR)))) {
        const full = join(String(input['project']), dir);
        if (existsSync(full)) try { rmdirSync(full); } catch { /* Someone put a file there. */ }
      }
      store.updateRun(id, { state: { ...state, previewCheckpoint: null } });
      log('file', 'Removed the temporary preview page', { files: removed });
    } catch (e) { log('warning', `The temporary preview page could not be removed: ${(e as Error).message}`, { checkpoint: previewCheckpoint }); }
  }
  /** Every state in which runs for this design left a file of this project. */
  #left(root: string, fileKey: string, nodeId: string): Set<string> {
    const { store, designs } = this.#d;
    const same = (s: State) => { try { return s.nodeId === nodeId && !!s.designId && designs.get(s.designId).fileKey === fileKey; } catch { return false; } };
    return new Set(store.listRuns(500).filter((r) => r.input['project'] === root && same(r.state as State)).flatMap((r) => undoOrder(r.state as State)).flatMap((c) => writtenIn(store, c)).map((f) => `${f.path} ${f.sha256}`));
  }
  /** What the finished files are to be: without the names that only the comparison needs. */
  #clean(id: string): { path: string; content: string }[] {
    const { input, state } = this.#d.store.getRun(id);
    const { generated, tidied } = state as State;
    if (!generated || tidied || input['keepMarkers']) return [];
    return generated.files.flatMap((path) => {
      const full = join(String(input['project']), path);
      if (!existsSync(full)) return [];
      const text = readFileSync(full, 'utf8');
      const content = withoutMarkers(text);
      return content === text ? [] : [{ path, content }];
    });
  }
  #tidy(id: string, files = this.#clean(id)): void {
    const { store } = this.#d;
    const { input, stage, sessionId } = store.getRun(id);
    if (!files.length) return;
    const root = String(input['project']);
    try {
      const { checkpoint } = applyChanges(store, root, files.map((f) => ({ ...f, expectedSha256: fileSha(root, f.path) })), sessionId);
      store.updateRun(id, { state: { ...store.getRun(id).state, tidied: checkpoint } });
      store.addEvent({ runId: id, stage, kind: 'file', message: 'Took the names for the comparison out of the code', data: { files: files.map((f) => f.path), checkpoint } });
    } catch (e) { store.addEvent({ runId: id, stage, kind: 'warning', message: `The data-trueframe-node attributes are still in the code: ${(e as Error).message}`, data: {} }); }
  }
  #launch(id: string): void {
    this.#d.store.updateRun(id, { state: { ...this.#d.store.getRun(id).state, owner: process.pid } });
    // Starting on the next tick lets the caller see the run before it moves.
    const p = new Promise<void>((r) => setImmediate(r)).then(() => this.#execute(id)).finally(() => this.#active.delete(id));
    this.#active.set(id, p);
  }

  async #execute(id: string): Promise<void> {
    const { store, designs, tester } = this.#d;
    const run = store.getRun(id);
    const input = run.input as unknown as WorkflowInput;
    const root = input.project;
    const session = run.sessionId;
    let stage = run.stage as Stage;
    let state = run.state as State;
    const log: Log = (kind, message, data) => { store.addEvent({ runId: id, stage, kind, message, ...(data ? { data } : {}) }); };
    const save = (u: Partial<State>) => { state = { ...state, ...u }; store.updateRun(id, { state: state as Record<string, unknown> }); };
    const stopRequested = () => this.#closing || store.getRun(id).cancelRequested;
    const enter = (s: Stage) => { if (stopRequested()) throw new Cancelled(); stage = s; store.updateRun(id, { stage: s }); log('info', `Stage: ${s}`); };
    const from = STAGES.indexOf(stage);
    const todo = (s: Stage) => STAGES.indexOf(s) >= from;
    const retry = async <T>(what: string, f: () => Promise<T>): Promise<T> => {
      for (let i = 1; ; i++) {
        try { return await f(); } catch (e) {
          if (i >= 3 || !(e instanceof TrueframeError) || !TRANSIENT.has(e.code) || stopRequested()) throw e;
          log('warning', `${what} failed (${e.message}); trying again`, { attempt: i });
          await new Promise((r) => setTimeout(r, 500 * 2 ** i));
        }
      }
    };
    let server: { stop: () => Promise<void> } | null = null as { stop: () => Promise<void> } | null;
    const stopServer = async () => { const s = server; server = null; await s?.stop(); };
    const undoInFlight = () => {
      if (!state.inFlight) return;
      log('warning', 'Undoing a correction that was never judged', { checkpoint: state.inFlight });
      rollback(store, state.inFlight, (r) => { this.#d.authorize(r); });
      save({ inFlight: null });
    };
    /** A run that ended early took the names out of its code. To go on, it needs them. */
    const restoreNames = () => {
      if (!state.tidied) return;
      try { rollback(store, state.tidied, (r) => { this.#d.authorize(r); }); save({ tidied: null }); } catch (e) {
        log('warning', `The code was edited since, so elements are found by their text and place: ${(e as Error).message}`);
        unnamed = true;
      }
    };
    let unnamed = false;
    const removePreview = () => { this.#removePreview(id); state = store.getRun(id).state as State; };
    const addPreview = (files: Change[]) => {
      // One left by a run that was killed, or that waits for answers and writes its own again.
      for (const r of store.listRuns(200)) if (r.id !== id && r.input['project'] === root && r.input['keepPreview'] !== true) this.#removePreview(r.id);
      const p = (() => {
        try { return applyChanges(store, root, files, session); } catch (e) {
          if (e instanceof TrueframeError && e.code === 'file_exists') throw new TrueframeError(e.code, e.message, `It is a temporary page from an earlier run. Delete the ${PREVIEW_DIR} folder if you do not need it, then resume.`);
          throw e;
        }
      })();
      save({ previewCheckpoint: p.checkpoint, previewSource: files });
      log('file', 'Added a temporary page that shows only this component', { files: p.files.map((f) => f.path) });
    };

    try {
      if (from > 0) log('info', `Resuming at ${stage}`);
      this.#d.authorize(root);
      undoInFlight();
      restoreNames();

      // ---- understand, extract, analyze: read-only, so they simply run again after an interruption ----
      if (todo('understand')) { enter('understand'); log('decision', input.mode === 'existing' ? 'Compare the page that exists with the design' : 'Generate a new component, then validate and correct it'); }
      if (todo('extract')) enter('extract');
      const design = await retry('Reading the design', () => (state.designId ? this.#d.open(state.designId) : this.#d.open(input.design)));
      const asked = state.nodeId ?? input.nodeId ?? design.nodeId;
      if (!asked) throw new TrueframeError('node_required', 'The design link does not name a frame', 'Select a frame in Figma and copy its link, or pass a nodeId.');
      // A page is compared with a screen. Anything else is looked for on it, piece by piece.
      if (input.mode === 'existing' && !input.whole) {
        const g = await designs.graph(design.id);
        const brief = describeDesign(await g.nodes(asked), asked, await g.device(asked));
        if (brief.kind !== 'screen') {
          const one = brief.kind === 'component' || brief.kind === 'part';
          log('decision', `"${brief.name}" is ${KINDS[brief.kind]}, not a screen: ${brief.why}. So ${one ? 'it is looked for on the page, and compared with the element that shows it' : 'what it shows is looked for on the page, and each state is compared with the element that shows it'}`, { kind: brief.kind });
          log('tool', `Page: ${input.url}`);
          const r = await retry('Comparing', () => checkLink(tester, { designId: design.id, brief, url: input.url!, about: input.about, selector: input.rootSelector, device: input.device, images: input.images, unlessAlone: one, browser: { browser: input.browser, colorScheme: input.colorScheme, allowedHosts: this.#d.allowedHosts } })).catch((e: unknown) => {
            if (e instanceof TrueframeError && e.code === 'page_shows_only_this') return null;
            throw e;
          });
          if (r) {
            save({ designId: design.id, nodeId: asked });
            const longest = Math.max(...(brief.size ?? [1, 1]));
            const picture = brief.size ? await designs.reference(design.id, asked, { scale: Math.max(0.1, Math.min(2, Math.round((1500 / longest) * 100) / 100)), sessionId: session }).catch(() => null) : null;
            store.adoptArtifacts(session, r.checks.flatMap((c) => [c.artifact.id, c.reference.id, c.actual.id, ...Object.values(c.report.artifacts.originals ?? {})]));
            const parts: PartsCheck = {
              name: brief.name, kind: brief.kind, why: brief.why, picture: picture?.artifact.id ?? null, url: input.url!, window: { openedAs: r.window.openedAs, width: r.window.width }, by: r.by,
              about: input.about?.trim() && r.understood ? { said: input.about.trim(), ...r.understood } : null,
              states: r.states.map((s) => ({ nodeId: s.nodeId, label: s.label })), more: r.more, checks: r.checks.map((c) => asCheck(c, input.url!)), missing: r.missing,
            };
            save({ parts });
            enter('validate');
            if (!parts.about && input.about?.trim()) log('info', 'The link shows one thing only, so your description had nothing to choose from');
            if (parts.about) log(parts.about.words.length ? 'decision' : 'warning', parts.about.words.length ? `"${parts.about.words.join('", "')}" in your description chose ${parts.about.kept} of ${parts.about.of} states` : 'Nothing in the design is called as in your description, so every state was looked for');
            if (!parts.checks.length) throw new TrueframeError('component_not_on_page', `Nothing on ${input.url} looks like what "${brief.name}" shows`, 'It may need another address, a state that the page has to be brought into first, or another device.');
            log('tool', `Opened as a ${r.window.openedAs}, ${r.window.width} px wide. ${parts.by === 'looks' ? 'The elements were found by what the component is made of' : 'The elements were found by the selector'}`, r.window.assumed ? { assumed: r.window.assumed } : undefined);
            for (const c of parts.checks) log('tool', `Compared "${c.label}" with ${c.element}: ${c.result === 'matches' ? 'everything that was compared agrees' : c.result === 'differs' ? `${c.open.length + c.more} ${c.open.length + c.more === 1 ? 'difference' : 'differences'}` : 'no certain difference, but something to look at'} (${c.passed} of ${c.of} checks passed)`, c.open.length ? { open: inWords(c) } : undefined);
            for (const m of parts.missing) log('info', `"${m.label}" was not compared: ${m.why}`);
            enter('report');
            log('info', `Finished: ${verdictOf(parts)}`, { compared: parts.checks.length, leftOut: parts.missing.length });
            store.updateRun(id, { status: 'completed' });
            store.setSessionStatus(session, 'completed');
            return;
          }
          log('decision', 'The page shows nothing but this, so the two are compared as a whole, and what differs can be corrected');
        }
      }
      // Decided once: what was built stays what is compared.
      const screen = state.nodeId ? null : await designs.screen(design.id, asked);
      const nodeId = screen?.id ?? asked;
      save({ designId: design.id, nodeId });
      if (screen?.mockup) log('decision', `Only the screen "${screen.name}" is built, not the device around it: ${screen.mockup.why}`, { nodeId, around: screen.mockup.nodeId, confidence: screen.mockup.confidence });
      const graph = await designs.graph(design.id);
      // What this run wrote is not a part of the project that it can learn from.
      const files = new ProjectFiles(root, undefined, [...(state.generated?.files ?? []), ...(state.generated?.previewFiles ?? [])]);
      const profile = inspectProject(files);
      const components = findComponents(files).components;
      const projectTokens = findTokens(files);
      const links = asLinks(store.getMappings(root));
      const linked = (ids: string[]) => designs.linked(design.id, ids);
      if (todo('extract')) {
        // The render is fetched now, in parallel, so that a design Figma cannot render fails before any code is written.
        const [frame, reference] = await Promise.all([graph.node(nodeId), retry('Rendering the design', () => designs.reference(design.id, nodeId, { scale: input.scale ?? 1, sessionId: session }))]);
        log('tool', `Read "${frame.name}" at version ${design.version ?? 'unknown'}`, { nodes: design.summary.nodeCount, withWarnings: design.summary.completeness.nodesWithWarnings, reference: reference.artifact.id });
        for (const s of design.sources.filter((x) => x.status !== 'ok')) log('warning', `${s.source}: ${s.detail}`);
      }
      if (todo('analyze')) {
        enter('analyze');
        log('tool', `Project uses ${profile.framework?.name ?? 'an unknown framework'}`, { styling: profile.styling.map((s) => s.value), components: components.length, tokens: projectTokens.length });
        store.rememberProject({ root, name: profile.name, framework: profile.framework?.name ?? null });
      }
      if (todo('plan')) {
        enter('plan');
        const plan = await createPlan({ design, graph, nodeId, files, profile, components, tokens: projectTokens, links, linked });
        const a = store.addArtifact({ data: Buffer.from(JSON.stringify(plan)), mime: 'application/json', kind: 'plan', sessionId: session });
        save({ planArtifact: a.id });
        for (const c of plan.components) log('decision', `${c.figmaComponent}: ${c.decision}`, { candidates: c.candidates.map((x) => x.component) });
        for (const u of plan.uncertainties) log('warning', u);
      }

      // ---- implement ----
      const manager = profile.packageManager?.value ?? 'npm';
      const mayRun = this.#d.mayRun?.() ?? false;
      const formatter = mayRun ? findFormatter(files, profile.appRoot) : null;
      const formatted = async <T extends { path: string; content: string }>(list: T[]): Promise<T[]> => {
        if (!formatter || !list.length) return list;
        const r = await format(formatter, root, list);
        if (r.problem) log('warning', `${formatter.name} could not format the new code: ${r.problem}`);
        return r.files;
      };
      const context = async (): Promise<DesignContext> => ({
        graph, nodeId, files, profile, components, tokens: projectTokens, tokenReport: await graph.tokens(nodeId), fileKey: design.fileKey, links, without: new Set(state.without), linked,
      });
      /** Writes the component, or writes it again without what the project refused. */
      const implement = async (): Promise<Generated> => {
        const again = !!state.generated;
        if (again) rollback(store, state.checkpoint!, (r) => { this.#d.authorize(r); });
        const g = await generate({ ...(await context()), exportAssets: (needs) => this.#assets(design.id, needs, session, log), name: input.name, directory: input.directory, styling: input.styling });
        if (!again) for (const d of g.decisions) log('decision', `${d.choice}: ${d.reason}`, { nodeId: d.nodeId, confidence: d.confidence });
        for (const n of g.notes) if (!again || !state.generated!.notes.includes(n)) log('warning', n);
        const { files: raw, preview, ...rest } = g;
        const written = await formatted(raw);
        const r = await (async () => {
          try {
            // What an earlier run for this design left, and nobody has touched since, may be written again.
            const left = this.#left(root, design.fileKey, nodeId);
            const own = (path: string) => { const now = existsSync(join(root, path)) ? fileSha(root, path) : null; return now && left.has(`${path} ${now}`) ? { expectedSha256: now } : {}; };
            return applyChanges(store, root, [...written.map((f) => ({ ...f, ...own(f.path) })), ...g.assets.map((a) => ({ path: a.path, artifact: a.artifactId, ...own(a.path) }))], session);
          } catch (e) {
            if (e instanceof TrueframeError && e.code === 'file_exists') throw new TrueframeError(e.code, e.message, 'Nothing was overwritten. Start again with another name or directory.');
            throw e;
          }
        })();
        save({ checkpoint: r.checkpoint, generated: { ...rest, files: written.map((f) => f.path), previewPath: preview?.path ?? null, previewFiles: preview?.files.map((f) => f.path) ?? [] } });
        log('file', `Wrote ${r.files.length} files${formatter ? `, formatted with ${formatter.name}` : ''}`, { files: r.files.map((f) => f.path), checkpoint: r.checkpoint });
        return g;
      };
      if (todo('implement') && input.mode !== 'existing') {
        enter('implement');
        if (!state.generated) {
          const { preview } = await implement();
          if (preview?.files.length && !input.url) addPreview(preview.files);
        }
      }

      // ---- execute ----
      let pageUrl = input.url ?? '';
      if (stage !== 'report') {
        if (todo('execute')) enter('execute');
        const script = ['typecheck', 'type-check', 'check-types'].find((s) => s in profile.scripts);
        /** The project's own check has the last word on whether a component was used rightly. */
        const typeCheck = async () => {
          if (!script || input.mode === 'existing' || (state.check && !todo('execute'))) return;
          // Corrections lie on top of what was written, so it is not written again under them.
          const corrected = (state.steps ?? []).some((x) => x.outcome === 'kept');
          for (let i = 1; ; i++) {
            const r = await runScript({ projectRoot: root, script, scripts: profile.scripts, packageManager: manager });
            const errors = r.ok ? [] : readErrors(r.output, state.generated?.files ?? []);
            save({ check: { script, ok: r.ok, inNewFiles: [...new Set(errors.map((e) => e.file))], errors } });
            if (r.ok) { log('tool', `"${script}" passed`); return; }
            if (!errors.length) { log('warning', `"${script}" failed, but not in the new files`, { output: lastWords(r.output, 30) }); return; }
            const blamed = [...refused(new DraftSources(root, state.generated!.files), errors, state.generated!.reused)].filter((x) => !state.without?.includes(x));
            log(blamed.length && !corrected && i < 4 ? 'warning' : 'error', `"${script}" found ${errors.length === 1 ? 'an error' : `${errors.length} errors`} in the new code: ${errors.slice(0, 3).map((e) => `${e.file}:${e.line} ${e.message}`).join('; ')}`, { errors });
            if (!blamed.length || corrected || i >= 4 || stopRequested()) return;
            const names = state.generated!.reused.filter((x) => blamed.includes(x.nodeId)).map((x) => x.component);
            log('decision', `Writing it again without ${[...new Set(names)].join(', ')} where the check refused ${names.length === 1 ? 'it' : 'them'}`, { nodes: blamed });
            save({ without: [...(state.without ?? []), ...blamed] });
            await implement();
          }
        };
        const start = async () => {
          if (input.url) return;
          const path = state.generated?.previewPath;
          if (path == null) throw new TrueframeError('no_preview', 'This project has no page that shows the new component', 'Add it to a page, then resume or start a run with mode "existing" and that url.');
          if (state.previewSource && !state.previewCheckpoint) addPreview(state.previewSource);
          if (state.generated!.previewFiles.some((f) => !existsSync(join(root, f)))) throw new TrueframeError('preview_missing', 'The temporary preview page is gone, so the component cannot be shown', 'Start a run with mode "existing" and the url of a page that shows it.');
          const served = await this.#serve(root, profile.framework?.name === 'HTML', profile.scripts, manager, input.script, log);
          server = served;
          pageUrl = new URL(path, served.url).href;
        };
        // Neither needs the other. Both are over before anything else happens, whichever fails.
        const [, checked] = await Promise.allSettled([start(), typeCheck()]).then(([a, b]) => { if (a.status === 'rejected') throw a.reason; return [a, b]; });
        if (checked?.status === 'rejected') throw checked.reason;
        if (!input.url) await this.#ready(pageUrl, log);
        log('tool', `Page: ${pageUrl}`);
      }

      // ---- validate ----
      const rootSelector = input.rootSelector ?? (input.mode === 'existing' || unnamed ? undefined : state.generated?.rootSelector);
      const measure = async (against?: IterationSummary): Promise<Measured> => {
        const r = await retry('Comparing', () => tester.compareFrame({
          designId: design.id, nodeId, scale: input.scale ?? 1, sessionId: session, capture: { url: pageUrl, rootSelector, browser: input.browser, colorScheme: input.colorScheme, device: input.device, allowedHosts: this.#d.allowedHosts },
          ...(input.criteria ? { criteria: input.criteria } : {}), images: input.images, against,
        }));
        save({ lastReport: r.reportArtifact.id });
        return { report: r.report, reportId: r.reportArtifact.id, summary: r.summary };
      };
      /** Whether what the prototype says also happens. It is no part of the verdict, which is about looks. */
      const tryInteractions = async () => {
        const own = input.mode !== 'existing' && !input.url;
        try {
          const behaviour = input.mode === 'existing' || !state.generated ? await expectedBehaviour(await context()) : state.generated.behaviour ?? [];
          if (!behaviour.length) { save({ interactions: null }); return; }
          const { report: r, artifact } = await tester.checkInteractions({
            designId: design.id, nodeId, behaviour, own, clicks: own, sessionId: session, capture: { url: pageUrl, rootSelector, browser: input.browser, colorScheme: input.colorScheme, device: input.device, allowedHosts: this.#d.allowedHosts },
          });
          save({ interactions: { artifact: artifact.id, passed: r.passed, failed: r.failed, notImplemented: r.notImplemented, notChecked: r.notChecked, checks: r.checks } });
          log('tool', `Tried ${r.passed + r.failed} of ${r.checks.length} interactions and animations: ${r.failed ? `${r.failed} did not do what the prototype says` : 'all did what the prototype says'}`, { passed: r.passed, failed: r.failed, notImplemented: r.notImplemented, notChecked: r.notChecked, report: artifact.id });
          for (const c of r.checks) if (c.status !== 'pass') log('warning', `"${c.name}", ${c.trigger === 'animation' ? 'its animation' : `on ${c.trigger.replace('_', ' ')}`}: ${c.detail}`, { nodeId: c.nodeId, status: c.status, ...(c.differences.length ? { differences: c.differences } : {}) });
        } catch (e) {
          if (!(e instanceof TrueframeError)) throw e;
          log('warning', `The interactions could not be tried: ${e.message}`, { code: e.code, hint: e.hint });
        }
      };
      if (stage !== 'report') {
        if (todo('validate')) enter('validate');
        const first = await measure();
        const m = first.report;
        log('tool', `Verdict: ${m.verdict.status}`, { visibleDifferencePercent: m.image.color.overThresholdPercent, ssim: m.image.ssim, findings: m.findings.length, report: first.reportId });
        for (const n of [...m.notes, ...m.capture.warnings]) log('warning', n);

        // ---- correct ----
        enter('correct');
        const mayWrite = this.#d.mayWrite?.() ?? true;
        if (!mayWrite) log('warning', 'Writing files is switched off, so nothing is corrected. What differs is listed.');
        // A page that existed before is compared with the design itself. Which components drew it is not known.
        const canonical = await designTree(input.mode === 'existing' ? { ...(await context()), components: [], links: new Map() } : await context());
        const theme = state.generated ? (state.generated.styling === 'tailwind' ? tailwindTheme(files, profile, projectTokens) : null) : tailwindTheme(files, profile, projectTokens);
        const decided = store.listApprovals({ runId: id });
        const keysOf = (s: string[]) => new Set(decided.filter((a) => s.includes(a.status)).map((a) => String(a.detail['key'])));
        const before = state.steps ?? [];
        const out = await correct({
          store, projectRoot: root, sessionId: session, prefer: state.generated?.files, corrector: new Corrector(canonical.root, theme), start: first, compare: measure, maxIterations: mayWrite ? Math.max(0, (input.maxIterations ?? 12) - before.length) : 0,
          approved: keysOf(['approved', 'applied']), declined: keysOf(['rejected']), cancelled: stopRequested,
          onAttempt: (keys) => log('tool', `Correcting ${keys.length} finding(s)`, { findings: keys }),
          onWrite: (checkpoint) => save({ inFlight: checkpoint }),
          onStep: (s) => {
            const step = { ...s, number: before.length + s.number };
            save({ steps: [...(state.steps ?? []), step] });
            log('decision', `${s.outcome === 'kept' ? 'Kept' : 'Rolled back'}: ${s.why}`, { edits: s.attempted.flatMap((a) => a.edits), visibleDifferencePercent: s.visibleDifferencePercent, report: s.reportId });
          },
          ...(input.useModel && this.#d.suggest ? { suggest: async (unfixed: Unfixed[], now: Measured) => {
            // Without a model the run is still valid, only less complete.
            try { return await this.#d.suggest!({ run, projectRoot: root, unfixed, now, graph, log }); } catch (e) {
              if (!(e instanceof TrueframeError)) throw e;
              log('warning', `The model could not help: ${e.message}`, { hint: e.hint });
              return [];
            }
          } } : {}),
        });
        save({ lastReport: out.final.reportId, unfixed: out.unfixed, stopped: out.stopped });
        if (out.stopped === 'cancelled') throw new Cancelled();
        for (const a of decided.filter((x) => x.status === 'approved')) store.markApplied(a.id);
        const asked = new Set(decided.map((a) => a.detail['key']));
        const fresh = out.questions.filter((q) => !asked.has(q.key));
        for (const q of fresh) {
          const a = store.requestApproval(id, `${q.finding.nodeName ?? q.finding.selector ?? 'Page'}: ${q.finding.suggestion}`, { key: q.key, finding: q.finding, edits: q.edits, reason: q.finding.category === 'text-content' ? 'The text may be sample content.' : `The match is only ${Math.round(q.finding.confidence * 100)}% certain.` });
          log('approval', `Needs a decision: ${a.title}`, { approval: a.id, edits: q.edits });
        }
        if (store.listApprovals({ runId: id, status: 'pending' }).length) {
          // The preview page is needed again once there are answers, so it stays for now.
          store.updateRun(id, { status: 'waiting' });
          log('info', 'Waiting for decisions; resume the run afterwards');
          return;
        }
        await tryInteractions();
        enter('report');
      }

      // ---- report ----
      await stopServer();
      removePreview();
      this.#tidy(id, await formatted(this.#clean(id)));
      state = store.getRun(id).state as State;
      const last = store.listIterations(session).find((i) => i.reportArtifact === state.lastReport);
      log('info', `Finished: ${String(last?.summary['verdict'] ?? 'not verified')}`, { report: state.lastReport, stopped: state.stopped, unfixed: state.unfixed?.length ?? 0 });
      store.updateRun(id, { status: 'completed' });
      store.setSessionStatus(session, 'completed');
    } catch (e) {
      let status: RunStatus = 'failed';
      let message: string;
      if (e instanceof Cancelled) {
        // Closing the process is an interruption, not a decision to stop.
        status = store.getRun(id).cancelRequested ? 'cancelled' : 'failed';
        message = status === 'cancelled' ? 'cancelled' : 'interrupted';
        log('info', status === 'cancelled' ? 'Cancelled. Written files were kept.' : 'Interrupted; it can be resumed', { checkpoint: state.checkpoint });
      } else {
        message = (e as Error).message;
        log('error', message, e instanceof TrueframeError ? { code: e.code, hint: e.hint } : {});
        if (!(e instanceof TrueframeError)) console.error(e);
      }
      await stopServer();
      removePreview();
      this.#tidy(id);
      store.updateRun(id, { status, error: message });
    } finally {
      await stopServer();
    }
  }

  /** Waits until the server knows the new page. One that was running before may need a moment to see it, and has to build it. */
  async #ready(url: string, log: Log): Promise<void> {
    const begun = Date.now();
    let [status, body] = [0, ''];
    for (let failed = 0; Date.now() - begun < 60_000; await new Promise((r) => setTimeout(r, 500))) {
      try { const r = await fetch(url, { signal: AbortSignal.timeout(45_000) }); [status, body] = [r.status, await r.text()]; } catch { status = 0; }
      if (status > 0 && status < 400) return;
      if (status >= 400) failed ||= Date.now();
      // Long enough for a watcher to notice a file, and for a page to be built a second time.
      if (failed && Date.now() - failed > 8000) break;
    }
    if (!status) { log('warning', 'The new page did not answer in time; trying to open it anyway'); return; }
    const said = /"err":\{[^{}]*?"message":"((?:[^"\\]|\\.)*)"/.exec(body)?.[1];
    const reason = said ? (JSON.parse(`"${said}"`) as string).replace(/\u001b\[[0-9;]*m/g, '').split('\n').slice(0, 4).join(' ').slice(0, 500) : null;
    if (status === 404) throw new TrueframeError('preview_not_served', `The project does not serve the page that shows the new component: ${url} answers HTTP 404`, 'The server may show another copy of the project, or its routing hides new pages. Restart it, or start a run with the url of a page that shows the component.');
    throw new TrueframeError('preview_broken', `The page that shows the new component answers HTTP ${status}${reason ? `: ${reason}` : ''}`, 'The new files were kept. Open the page to see the whole error, then resume.');
  }

  async #assets(designId: string, needs: AssetNeed[], session: string, log: Log) {
    const out = new Map<string, { artifactId: string; ext: string; width: number | null; height: number | null }>();
    for (const f of await this.#d.designs.exportAssets(designId, needs.map(({ kind, reference }) => ({ kind, reference })), session)) {
      if (!f.artifact) { log('warning', `${f.reference} could not be exported: ${f.error}`); continue; }
      const ext = this.#d.designs.extension(f.artifact);
      if (!ext) { log('warning', `${f.reference} has an unknown file type`); continue; }
      out.set(f.reference, { artifactId: f.artifact.id, ext, ...(await this.#d.designs.imageSize(f.artifact)) });
    }
    log('tool', `Exported ${out.size} of ${needs.length} assets`);
    return out;
  }

  async #serve(root: string, plain: boolean, scripts: Record<string, string>, packageManager: string, wanted: string | undefined, log: Log): Promise<{ url: string; stop: () => Promise<void> }> {
    if (plain) { const s = await serveFolder(root); return { url: s.url, stop: s.close }; }
    if (!existsSync(join(root, 'node_modules'))) throw new TrueframeError('dependencies_missing', 'The project has no node_modules, so it cannot run', `Run \`${packageManager} install\` in ${root}, then resume.`);
    const script = wanted ?? ['dev', 'start', 'serve'].find((s) => s in scripts) ?? 'dev';
    const s = await this.#d.devServers.start({ projectRoot: root, script, scripts, packageManager });
    log('tool', s.reused ? `Using the "${script}" server that was already running` : `Started "${script}"`, { url: s.url });
    return { url: s.url, stop: () => this.#d.devServers.stop(s.id).catch(() => undefined) };
  }
}

/** What takes a run's changes back, the last one first: each lies on top of the one before. */
const undoOrder = (s: State): string[] => [s.tidied, ...(s.steps ?? []).filter((x) => x.outcome === 'kept').map((x) => x.checkpoint).reverse(), s.checkpoint].filter((x): x is string => !!x);

/** Everything about a run that someone needs in order to follow or judge it. */
export type RunView = ReturnType<typeof describeRun>;
/** What a run was made from, as far as it is known. */
export function designOf(run: Run): { fileKey: string; /** The node it built. */ nodeId: string | null; /** The node its design was opened at. */ designNodeId: string | null } | null {
  const { designId, nodeId } = run.state as State;
  const from = designId ?? String(run.input['design'] ?? '');
  const m = /^([0-9A-Za-z]+)@[^/]+\/(.+)$/.exec(from);
  if (m) { const at = m[2] === 'file' ? null : m[2]!; return { fileKey: m[1]!, nodeId: nodeId ?? (run.input['nodeId'] as string | undefined) ?? at, designNodeId: at }; }
  try { const t = parseFigmaUrl(from); return { fileKey: t.fileKey, nodeId: nodeId ?? t.nodeId, designNodeId: t.nodeId }; } catch { return null; }
}
/** With `brief`, checks stay as they were stored. That is enough for a list, and reads no reports. */
export function describeRun(store: Store, id: string, o: { brief?: boolean } = {}) {
  const run = store.getRun(id);
  const { owner, steps, unfixed, generated, parts, ...state } = run.state as State;
  const whole = (c: AgentCheck) => (o.brief ? c : wholeCheck(store, run.sessionId, c));
  const seen = agentView(run);
  const agent = seen && { ...seen, checks: seen.checks.map(whole) };
  const last = state.lastReport ? store.listIterations(run.sessionId).find((i) => i.reportArtifact === state.lastReport) : undefined;
  /** A comparison can be deleted by itself. */
  const there = (r: string | null | undefined) => (r && store.hasArtifact(r) ? r : null);
  return {
    runId: run.id, sessionId: run.sessionId, status: run.status, stage: run.stage, error: run.error, /** What an agent did, if it is the work of one. */ agent, interrupted: !agent && run.status === 'running' && !alive(owner), createdAt: run.createdAt, updatedAt: run.updatedAt, input: run.input,
    /** Set where the design is no screen: its states were looked for on the page and compared one by one. */
    parts: parts ? { ...parts, checks: parts.checks.map(whole) } : null,
    verdict: last?.summary['verdict'] ?? (parts?.checks.length ? verdictOf(parts) : null), visibleDifferencePercent: last?.summary['visibleDifferencePercent'] ?? null, reportId: there(state.lastReport), stopped: state.stopped ?? null,
    designId: state.designId ?? null, component: generated && { name: generated.component, file: generated.componentFile, files: [...generated.files, ...generated.assets.map((a) => a.path)], reused: generated.reused, decisions: generated.decisions, notes: generated.notes, behaviour: generated.behaviour ?? [] },
    interactions: state.interactions ?? null,
    projectCheck: state.check ?? null, checkpoint: state.checkpoint ?? null, undo: generated && generated.files.every((f) => !existsSync(join(String(run.input['project']), f))) ? [] : undoOrder(run.state as State), planArtifact: state.planArtifact ?? null, corrections: (steps ?? []).map((s) => ({ ...s, reportId: there(s.reportId) })),
    unfixed: (unfixed ?? []).map((u) => ({ key: u.key, nodeId: u.finding.nodeId, name: u.finding.nodeName, reason: u.reason, severity: u.finding.severity, suggestion: u.finding.suggestion })),
    approvals: store.listApprovals({ runId: id }),
  };
}
