import { existsSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphClient } from '@pixelforge/core-client';
import { buildTree, generate, PREVIEW_DIR, type AssetNeed, type Generated, type Styling } from '@pixelforge/code-generator';
import type { Design, DesignSource } from '@pixelforge/design-source';
import { findComponents, findTokens, inspectProject, matchTokens, ProjectFiles } from '@pixelforge/project-analyzer';
import { PixelForgeError } from '@pixelforge/shared-types';
import type { Run, RunStatus, Store } from '@pixelforge/storage';
import type { Criteria, IterationSummary, VisualTester } from '@pixelforge/visual-testing';
import { applyChanges, rollback, type Change } from './changes.ts';
import { correct, Corrector, type CorrectionStep, type CorrectOutput, type Measured, type Unfixed } from './correct.ts';
import { runScript, type DevServers } from './dev-server.ts';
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
  name?: string | undefined;
  directory?: string | undefined;
  styling?: Styling | undefined;
  /** Page to compare. By default a temporary page that shows only the new component. */
  url?: string | undefined;
  rootSelector?: string | undefined;
  browser?: 'chromium' | 'firefox' | 'webkit' | undefined;
  colorScheme?: 'light' | 'dark' | undefined;
  script?: string | undefined;
  scale?: number | undefined;
  maxIterations?: number | undefined;
  criteria?: Partial<Criteria> | undefined;
  /** Keep the temporary page after the run. */
  keepPreview?: boolean | undefined;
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
  previewCheckpoint?: string | null;
  /** Written again when a run is resumed: a run that ends leaves no temporary page behind. */
  previewSource?: Change[];
  /** A correction that was written but not judged yet. */
  inFlight?: string | null;
  lastReport?: string;
  steps?: CorrectionStep[];
  unfixed?: Unfixed[];
  stopped?: CorrectOutput['stopped'];
  check?: { script: string; ok: boolean; inNewFiles: string[] };
}

export interface WorkflowDeps {
  store: Store;
  designs: DesignSource;
  tester: VisualTester;
  devServers: DevServers;
  open: (design: string) => Promise<Design>;
  authorize: (project: string) => string;
  allowedHosts: string[];
  suggest?: ((o: { run: Run; projectRoot: string; unfixed: Unfixed[]; now: Measured; graph: GraphClient; log: Log }) => Promise<{ key: string; changes: Change[]; note: string }[]>) | undefined;
}
export type Log = (kind: 'info' | 'decision' | 'tool' | 'file' | 'warning' | 'error' | 'approval', message: string, data?: Record<string, unknown>) => void;

class Cancelled extends Error {}
const alive = (pid: number | undefined) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** The Figma client already waits and retries; these are worth one more look at this level. */
const TRANSIENT = new Set(['figma_unreachable', 'core_crashed']);

/** Runs a design through to verified code. Everything it needs to continue is stored after each stage. */
export class Workflows {
  readonly #d: WorkflowDeps;
  readonly #active = new Map<string, Promise<void>>();
  #closing = false;
  constructor(d: WorkflowDeps) { this.#d = d; }

  start(input: WorkflowInput): Run {
    const root = this.#d.authorize(input.project);
    if (input.mode === 'existing' && !input.url) throw new PixelForgeError('url_required', 'Correcting an existing page needs its url');
    this.#ensureFree(root);
    const session = this.#d.store.createSession({ goal: 'Implement and verify a design', design: input.design, project: root });
    const run = this.#d.store.createRun(session.id, { ...input, project: root });
    this.#launch(run.id);
    return this.#d.store.getRun(run.id);
  }
  /** Continues a run that failed, was interrupted, was cancelled, or has had its questions answered. */
  resume(id: string): Run {
    const { store } = this.#d;
    let run = store.getRun(id);
    if (this.#active.has(id)) return run;
    if (run.status === 'completed') throw new PixelForgeError('run_finished', `${id} is already complete`);
    if (run.status === 'running') {
      if (alive((run.state as State).owner)) throw new PixelForgeError('run_active', `${id} is running in another process`);
      run = store.updateRun(id, { status: 'failed', error: 'interrupted' });
    }
    this.#ensureFree(this.#d.authorize(String(run.input['project'])));
    if (!store.claimRun(id, ['failed', 'waiting', 'cancelled'])) throw new PixelForgeError('run_active', `${id} was just resumed elsewhere`);
    this.#launch(id);
    return store.getRun(id);
  }
  /** Takes effect between steps. What was written stays, and can be rolled back. */
  cancel(id: string): Run {
    const { store } = this.#d;
    const run = store.getRun(id);
    store.requestCancel(id);
    if (run.status === 'waiting' || run.status === 'failed') { this.#removePreview(id); store.updateRun(id, { status: 'cancelled' }); }
    return store.getRun(id);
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
    const other = this.#d.store.listRuns(200).find((r) => r.status === 'running' && r.input['project'] === root && alive((r.state as State).owner));
    if (other) throw new PixelForgeError('project_busy', `${other.id} is already working on this project`, 'Wait for it, or cancel it.');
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
          if (i >= 3 || !(e instanceof PixelForgeError) || !TRANSIENT.has(e.code) || stopRequested()) throw e;
          log('warning', `${what} failed (${e.message}); trying again`, { attempt: i });
          await new Promise((r) => setTimeout(r, 500 * 2 ** i));
        }
      }
    };
    let stopServer: (() => Promise<void>) | null = null;
    const undoInFlight = () => {
      if (!state.inFlight) return;
      log('warning', 'Undoing a correction that was never judged', { checkpoint: state.inFlight });
      rollback(store, state.inFlight, (r) => { this.#d.authorize(r); });
      save({ inFlight: null });
    };
    const removePreview = () => { this.#removePreview(id); state = store.getRun(id).state as State; };
    const addPreview = (files: Change[]) => {
      // One left by a run that was killed, or that waits for answers and writes its own again.
      for (const r of store.listRuns(200)) if (r.id !== id && r.input['project'] === root && r.input['keepPreview'] !== true) this.#removePreview(r.id);
      const p = (() => {
        try { return applyChanges(store, root, files, session); } catch (e) {
          if (e instanceof PixelForgeError && e.code === 'file_exists') throw new PixelForgeError(e.code, e.message, `It is a temporary page from an earlier run. Delete the ${PREVIEW_DIR} folder if you do not need it, then resume.`);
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

      // ---- understand, extract, analyze: read-only, so they simply run again after an interruption ----
      if (todo('understand')) { enter('understand'); log('decision', input.mode === 'existing' ? 'Validate and correct the page that exists' : 'Generate a new component, then validate and correct it'); }
      if (todo('extract')) enter('extract');
      const design = await retry('Reading the design', () => (state.designId ? this.#d.open(state.designId) : this.#d.open(input.design)));
      const nodeId = state.nodeId ?? input.nodeId ?? design.nodeId;
      if (!nodeId) throw new PixelForgeError('node_required', 'The design link does not name a frame', 'Select a frame in Figma and copy its link, or pass a nodeId.');
      save({ designId: design.id, nodeId });
      const graph = await designs.graph(design.id);
      const files = new ProjectFiles(root);
      const profile = inspectProject(files);
      const components = findComponents(files).components;
      const projectTokens = findTokens(files);
      const mappings = store.getMappings(root);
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
        const plan = await createPlan({ design, graph, nodeId, profile, components, tokens: projectTokens, mappings });
        const a = store.addArtifact({ data: Buffer.from(JSON.stringify(plan)), mime: 'application/json', kind: 'plan', sessionId: session });
        save({ planArtifact: a.id });
        for (const c of plan.components) log('decision', `${c.figmaComponent}: ${c.decision}`, { candidates: c.candidates.map((x) => x.component) });
        for (const u of plan.uncertainties) log('warning', u);
      }

      // ---- implement ----
      if (todo('implement') && input.mode !== 'existing') {
        enter('implement');
        if (!state.generated) {
          const g = await generate({
            graph, nodeId, files, profile, components, tokens: projectTokens, tokenReport: await graph.tokens(nodeId), mappings, exportAssets: (needs) => this.#assets(design.id, needs, session, log),
            name: input.name, directory: input.directory, styling: input.styling,
          });
          for (const d of g.decisions) log('decision', `${d.choice}: ${d.reason}`, { nodeId: d.nodeId, confidence: d.confidence });
          for (const n of g.notes) log('warning', n);
          const { files: written, preview, ...rest } = g;
          const r = (() => {
            try { return applyChanges(store, root, [...written, ...g.assets.map((a) => ({ path: a.path, artifact: a.artifactId }))], session); } catch (e) {
              if (e instanceof PixelForgeError && e.code === 'file_exists') throw new PixelForgeError(e.code, e.message, 'Nothing was overwritten. Start again with another name or directory.');
              throw e;
            }
          })();
          save({ checkpoint: r.checkpoint, generated: { ...rest, files: written.map((f) => f.path), previewPath: preview?.path ?? null, previewFiles: preview?.files.map((f) => f.path) ?? [] } });
          log('file', `Wrote ${r.files.length} files`, { files: r.files.map((f) => f.path), checkpoint: r.checkpoint });
          if (preview?.files.length && !input.url) addPreview(preview.files);
        }
      }

      // ---- execute ----
      let pageUrl = input.url ?? '';
      if (stage !== 'report') {
        if (todo('execute')) enter('execute');
        if (!input.url) {
          const path = state.generated?.previewPath;
          if (path == null) throw new PixelForgeError('no_preview', 'This project has no page that shows the new component', 'Add it to a page, then resume or start a run with mode "existing" and that url.');
          if (state.previewSource && !state.previewCheckpoint) addPreview(state.previewSource);
          if (state.generated!.previewFiles.some((f) => !existsSync(join(root, f)))) throw new PixelForgeError('preview_missing', 'The temporary preview page is gone, so the component cannot be shown', 'Start a run with mode "existing" and the url of a page that shows it.');
          const served = await this.#serve(root, profile.framework?.name === 'HTML', profile.scripts, profile.packageManager?.value ?? 'npm', input.script, log);
          stopServer = served.stop;
          pageUrl = new URL(path, served.url).href;
        }
        log('tool', `Page: ${pageUrl}`);
        const check = ['typecheck', 'type-check', 'check-types'].find((s) => s in profile.scripts);
        if (check && input.mode !== 'existing') {
          const r = await runScript({ projectRoot: root, script: check, scripts: profile.scripts, packageManager: profile.packageManager?.value ?? 'npm' });
          const mine = (state.generated?.files ?? []).filter((f) => r.output.includes(f));
          log(r.ok ? 'tool' : mine.length ? 'error' : 'warning', r.ok ? `"${check}" passed` : `"${check}" failed${mine.length ? ` in ${mine.join(', ')}` : ', but not in the new files'}`, r.ok ? {} : { output: r.output.slice(-3000) });
          save({ check: { script: check, ok: r.ok, inNewFiles: mine } });
        }
      }

      // ---- validate ----
      const rootSelector = input.rootSelector ?? (input.mode === 'existing' ? undefined : state.generated?.rootSelector);
      const measure = async (against?: IterationSummary): Promise<Measured> => {
        const r = await retry('Comparing', () => tester.compareFrame({
          designId: design.id, nodeId, scale: input.scale ?? 1, sessionId: session, capture: { url: pageUrl, rootSelector, browser: input.browser, colorScheme: input.colorScheme, allowedHosts: this.#d.allowedHosts },
          ...(input.criteria ? { criteria: input.criteria } : {}), against,
        }));
        save({ lastReport: r.reportArtifact.id });
        return { report: r.report, reportId: r.reportArtifact.id, summary: r.summary };
      };
      if (stage !== 'report') {
        if (todo('validate')) enter('validate');
        const first = await measure();
        const m = first.report;
        log('tool', `Verdict: ${m.verdict.status}`, { visibleDifferencePercent: m.image.color.overThresholdPercent, ssim: m.image.ssim, findings: m.findings.length, report: first.reportId });
        for (const n of [...m.notes, ...m.capture.warnings]) log('warning', n);

        // ---- correct ----
        enter('correct');
        const matched = matchTokens(await graph.tokens(nodeId), projectTokens).filter((t) => t.status === 'matched' && t.token?.name.startsWith('--') && t.token.value);
        const canonical = await buildTree({
          graph, rootId: nodeId, assets: new Map(), tokens: new Map(matched.map((t) => [t.figma.id, { variable: t.token!.name, value: t.token!.value! }])), documentDirection: profile.direction?.value,
          reuse: new Map((state.generated?.reused ?? []).map((r) => [r.nodeId, { name: r.component, file: r.file, props: r.props, content: null }])),
        });
        const decided = store.listApprovals({ runId: id });
        const keysOf = (s: string[]) => new Set(decided.filter((a) => s.includes(a.status)).map((a) => String(a.detail['key'])));
        const before = state.steps ?? [];
        const out = await correct({
          store, projectRoot: root, sessionId: session, prefer: state.generated?.files, corrector: new Corrector(canonical.root), start: first, compare: measure, maxIterations: Math.max(0, (input.maxIterations ?? 12) - before.length),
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
              if (!(e instanceof PixelForgeError)) throw e;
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
        enter('report');
      }

      // ---- report ----
      if (stopServer) { await stopServer(); stopServer = null; }
      removePreview();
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
        log('error', message, e instanceof PixelForgeError ? { code: e.code, hint: e.hint } : {});
        if (!(e instanceof PixelForgeError)) console.error(e);
      }
      await stopServer?.();
      stopServer = null;
      removePreview();
      store.updateRun(id, { status, error: message });
    } finally {
      await stopServer?.();
    }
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
    if (!existsSync(join(root, 'node_modules'))) throw new PixelForgeError('dependencies_missing', 'The project has no node_modules, so it cannot run', `Run \`${packageManager} install\` in ${root}, then resume.`);
    const script = wanted ?? ['dev', 'start', 'serve'].find((s) => s in scripts) ?? 'dev';
    const s = await this.#d.devServers.start({ projectRoot: root, script, scripts, packageManager });
    log('tool', s.reused ? `Using the "${script}" server that was already running` : `Started "${script}"`, { url: s.url });
    return { url: s.url, stop: () => this.#d.devServers.stop(s.id).catch(() => undefined) };
  }
}

/** Everything about a run that someone needs in order to follow or judge it. */
export function describeRun(store: Store, id: string) {
  const run = store.getRun(id);
  const { owner, steps, unfixed, generated, ...state } = run.state as State;
  const last = state.lastReport ? store.listIterations(run.sessionId).find((i) => i.reportArtifact === state.lastReport) : undefined;
  return {
    runId: run.id, sessionId: run.sessionId, status: run.status, stage: run.stage, error: run.error, interrupted: run.status === 'running' && !alive(owner), createdAt: run.createdAt, updatedAt: run.updatedAt, input: run.input,
    verdict: last?.summary['verdict'] ?? null, visibleDifferencePercent: last?.summary['visibleDifferencePercent'] ?? null, reportId: state.lastReport ?? null, stopped: state.stopped ?? null,
    designId: state.designId ?? null, component: generated && { name: generated.component, file: generated.componentFile, files: [...generated.files, ...generated.assets.map((a) => a.path)], reused: generated.reused, decisions: generated.decisions, notes: generated.notes },
    projectCheck: state.check ?? null, checkpoint: state.checkpoint ?? null, planArtifact: state.planArtifact ?? null, corrections: steps ?? [],
    unfixed: (unfixed ?? []).map((u) => ({ key: u.key, reason: u.reason, severity: u.finding.severity, suggestion: u.finding.suggestion })),
    approvals: store.listApprovals({ runId: id }),
  };
}
