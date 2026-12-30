import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { DesignSource } from '@trueframe/design-source';
import { normalizeNodeId, parseFigmaUrl } from '@trueframe/figma-rest';
import { Since, watchProject, type FileChange } from '@trueframe/project-analyzer';
import { TrueframeError } from '@trueframe/shared-types';
import type { Run, Store } from '@trueframe/storage';
import type { ComponentReport } from '@trueframe/visual-testing';
import type { Brief } from './brief.ts';
import type { FixInput } from './fix.ts';
import { answerOf, labelOf, type StateCheck } from './link-check.ts';

export const alive = (pid: number | undefined): boolean => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** The way of an agent from a link to a checked change. It may go back: after a check, more is changed. */
export const AGENT_STAGES = ['understand', 'locate', 'change', 'check', 'done'] as const;
export type AgentStage = (typeof AGENT_STAGES)[number];
/** What an agent can tell in its own words. */
export const TELLS = ['understood', 'located', 'changed', 'done'] as const;
export type Tell = (typeof TELLS)[number];

/** One thing that a check found. */
export interface CheckItem {
  /** Stays the same from check to check, for as long as it is about the same part and property. */
  id: string;
  name: string; property: string; design: string; page: string;
  /** Where it is in the design, and on the page: from the element on that was compared. */
  nodeId: string | null; selector: string | null;
}
export interface AgentCheck {
  nodeId: string; label: string;
  /** One component with other contents, a whole frame pixel by pixel, or what a prototype does. */
  kind: 'component' | 'frame' | 'behaviour';
  at: string; url: string;
  /** `look`: nothing is wrong for certain, but not everything could be judged. */
  result: 'matches' | 'look' | 'differs';
  passed: number | null; of: number | null;
  /** What is open: the certain differences, or what to look at where there are none. */
  open: CheckItem[]; /** What of it is not listed here. Only the report of a whole frame can hold so much. */ more: number;
  /** Beside certain differences, what to look at: guesses, and what only one side has. */
  loose: CheckItem[];
  /** How much was open after each check of it, the oldest first. */
  history: number[];
  pictures: { reference: string; actual: string } | null; reportId: string | null;
  /** The element on the page that it was compared with, and how that was chosen. `looks`: found by what it is made of. */
  element: string | null; foundBy: 'looks' | 'name' | 'selector' | null;
  /** What the page was opened as and brought into, to measure the same again. */
  how?: Record<string, unknown>;
}
export interface AgentPlace { file: string; component: string | null; score: number; evidence: string[] }
interface AgentState {
  /** The process that holds the connection to the agent. */
  owner: number;
  /** Which connection it is. A server that starts anew goes on with its work. */
  agent: string;
  client: string | null;
  /** In the words of the agent, or as the design is called. */
  title: string | null;
  /** The design it began with, for everything that asks which design a workflow is about. */
  designId: string | null; nodeId: string | null;
  designs: { designId: string; fileKey: string; nodeId: string | null; name: string }[];
  about: { kind: Brief['kind']; why: string; picture: string | null; notes: string[] } | null;
  states: { nodeId: string; label: string }[];
  /** What the agent said, and nothing that was measured. */
  said: Partial<Record<Tell, string>>;
  chosen: string[];
  places: AgentPlace[];
  /** What is different in the project since this began, whoever changed it. */
  files: FileChange[]; moreFiles: number; filesAt: string | null;
  head: string | null; dirty: string[];
  checks: AgentCheck[];
  /** The calls that run right now. */
  now: { does: string; since: string }[];
  failed: { did: string; message: string; at: string } | null;
  /** Checks that a person deleted. Only a newer one of the same state is shown again. */
  dropped?: Dropped[];
}
export interface Dropped { nodeId: string; kind: AgentCheck['kind']; at: string }
interface Work { id: string; root: string; stage: AgentStage; done: boolean; state: AgentState; since: Promise<Since | null>; /** Files are looked at one batch after the other, beside the calls, which must not wait for git. */ looking: Promise<unknown>; unwatch: (() => void) | undefined }

/** A call that runs, and the stage it came from. */
interface Mark { w: Work; label: string; now: AgentState['now'][number]; from: AgentStage }

/** As tools answer over MCP. */
export interface Answer { content: { type: string; text?: string }[]; isError?: boolean }
type Json = Record<string, unknown>;
export interface AgentWorkDeps {
  store: Store; designs: DesignSource;
  /** The project that is meant by an argument, or by none. `null` where there is none. */
  root(project: string | undefined): string | null;
}
export interface Who { id: string; owner: number; client(): string | null; /** It was started from the dashboard to correct these differences. */ fix?: string | undefined; /** Told when the agent begins something, or goes on with what was done. */ begins?(run: string, root: string | null): void }

const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isJson) : []);
const say = (v: unknown, max = 200): string => { const t = typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
/** So much of a frame is kept with the workflow. Its report has everything. */
const MOST = 200;
/** So much of a check is written into the log. */
const FEW = 12;
/** More at once is no work on a feature: another branch was checked out, or something was installed. */
const MANY_FILES = 100;
/** One that nobody touched for so long is over, even if a process still has the number its agent had. */
const FORGOTTEN_MS = 24 * 3_600_000;

/** Tools that begin a piece of work when there is none for their design. Those that only look something up do not. */
const BEGINS = new Set(['design_read_link', 'project_locate_design', 'implementation_generate_code', 'visual_check_component', 'visual_compare_frame', 'visual_compare_node', 'visual_check_interactions']);
const HOW = ['device', 'width', 'height', 'click', 'component', 'selector', 'rootSelector', 'nth', 'parts', 'texts', 'images', 'scale', 'browser', 'colorScheme', 'waitForSelector', 'scrollY', 'clicks'];
const CHECKS: Record<string, AgentCheck['kind']> = { visual_check_component: 'component', visual_compare_frame: 'frame', visual_compare_node: 'frame', visual_check_interactions: 'behaviour' };
export const REPORT = 'implementation_report_progress';
/** What a call is about, while it runs and afterwards. `%` stands for the part of the design. */
const DOES: Record<string, [now: string, then: string]> = {
  design_read_link: ['Reading the design', 'Read the design'],
  figma_get_node_screenshot: ['Looking at %', 'Looked at %'],
  design_get_normalized_tree: ['Reading the exact values of %', 'Read the exact values of %'],
  design_get_prototype: ['Reading what % does', 'Read what % does'],
  design_get_assets: ['Reading the pictures in %', 'Read the pictures in %'],
  project_locate_design: ['Looking for the code it belongs to', 'Looked for the code it belongs to'],
  project_get_conventions: ['Reading how this project writes code', 'Read how this project writes code'],
  project_match_components: ['Looking for components to reuse', 'Looked for components to reuse'],
  project_set_component_mapping: ['Linking a component', 'Linked a component'],
  implementation_generate_code: ['Drafting the code of %', 'Drafted the code of %'],
  implementation_run_workflow: ['Running a workflow for %', 'Ran a workflow for %'],
  visual_check_component: ['Comparing % with the page', 'Compared % with the page'],
  visual_compare_frame: ['Comparing % with the page, pixel by pixel', 'Compared % with the page, pixel by pixel'],
  visual_compare_node: ['Comparing % with the page, pixel by pixel', 'Compared % with the page, pixel by pixel'],
  visual_check_interactions: ['Trying on the page what % does', 'Tried on the page what % does'],
};
const STAGE: Record<string, AgentStage> = { project_locate_design: 'locate', implementation_generate_code: 'change', ...Object.fromEntries(Object.keys(CHECKS).map((k) => [k, 'check' as const])) };

/** The part of a file that a link or a designId names. */
function keyOf(design: unknown): { fileKey: string; nodeId: string | null; /** A person gave it. Agents go on with a designId. */ link: boolean } | null {
  if (typeof design !== 'string') return null;
  const m = /^([0-9A-Za-z]+)@[^/]+\/(.+)$/.exec(design);
  if (m) return { fileKey: m[1]!, nodeId: m[2] === 'file' ? null : m[2]!, link: false };
  try { const t = parseFigmaUrl(design); return { fileKey: t.fileKey, nodeId: t.nodeId, link: true }; } catch { return null; }
}
/** As the project names a file, however the agent wrote it. */
function inProject(root: string, file: string): string {
  if (!isAbsolute(file) || !root) return file.replace(/^\.\//, '');
  // The way there can lead over a link. What does not exist yet has none.
  const real = (f: string) => { try { return realpathSync(f); } catch { return f; } };
  const path = [relative(root, real(file)), relative(real(root), real(file)), relative(root, file)].find((p) => !p.startsWith('..')) ?? '..';
  return path.startsWith('..') ? file : path.split(sep).join('/');
}
/**
 * Follows what an agent does from a Figma link on, and keeps it as a workflow, so that a person can watch it in the dashboard.
 * The agent leads: nothing here starts, stops or changes its work, and a fault in here never reaches it.
 */
export class AgentWork {
  readonly #d: AgentWorkDeps;
  #who: Who | undefined;
  #work: Work | undefined;
  /** One thing after the other: an agent may call several tools at once, while files change. */
  #turn: Promise<unknown> = Promise.resolve();
  constructor(d: AgentWorkDeps) { this.#d = d; }

  /** From here on, calls belong to this agent. Goes on with what it was doing when its server started anew. */
  connect(who: Who): void {
    this.#who = who;
    const run = this.#d.store.listRuns(200).find((r) => r.input['mode'] === 'agent' && (r.state as Partial<AgentState>).agent === who.id);
    if (!run) { if (who.fix) this.#toFix(who.fix); return; }
    this.#goOn(run);
  }
  /** With a workflow that is there already. `fresh`: nothing was changed for it yet, so the files are as they were. */
  #goOn(run: Run, fresh = false): void {
    const who = this.#who!;
    if (this.#work) this.#stop(this.#work);
    const state = run.state as unknown as AgentState;
    const root = String(run.input['project'] ?? '');
    const w: Work = { id: run.id, root, looking: Promise.resolve(), stage: run.stage as AgentStage, done: run.status === 'completed', state: { ...state, agent: who.id, owner: who.owner, now: [] }, since: !root ? Promise.resolve(null) : fresh ? Since.start(root).then((s) => { this.#from(w, s); return s; }, () => null) : Promise.resolve(Since.from(root, state.head, state.dirty)), unwatch: undefined };
    this.#work = w;
    if (!this.#work.done) { this.#save(); this.#follow(this.#work); }
  }
  /** How the project was when the work began, for a server that takes over. */
  #from({ state }: Work, s: Since): void { state.head = s.head; state.dirty = s.dirty.slice(0, 500); }
  /** What it was started for is known before its first call, so that whoever asked for it sees it begin. */
  #toFix(id: string): void {
    const { store } = this.#d;
    try {
      const { input, runId } = store.getFix(id);
      const { title, design, project, checks, about } = input as unknown as FixInput;
      const key = keyOf(design);
      if (!key) return;
      // Claude Code starts its server once more where the first one is slow. Either may be the one it uses.
      if (runId) { const run = store.getRun(runId); this.#goOn(run, !(run.state as unknown as AgentState).files.length); return; }
      const w = this.#start(design, key.fileKey, key.nodeId, project, id);
      Object.assign(w.state, { title, client: 'claude-code', designId: design, about, states: checks.filter((c, i) => checks.findIndex((x) => x.nodeId === c.nodeId) === i).map(({ nodeId, label }) => ({ nodeId, label })) });
      w.state.designs[0]!.name = title.replace(/^Fix /, '');
      this.#save();
      store.updateFix(id, { runId: w.id });
    } catch (e) { console.error(`The workflow of a fix could not be started: ${(e as Error).message}`); }
  }
  /** Runs a tool for the agent, and notes what it was for and what came of it. */
  async call<T extends Answer>(name: string, args: unknown, run: () => Promise<T>): Promise<T> {
    if (!this.#who || name === REPORT) return run();
    const a = isJson(args) ? args : {};
    const mark = await this.#next(() => this.#begin(name, a));
    const r = await run();
    if (mark) await this.#next(() => this.#end(mark, name, a, r));
    return r;
  }
  /** What the agent says about its work. At the end, it hears what was measured, and what was not. */
  async report(a: { step: Tell; says: string; title?: string | undefined; files?: string[] | undefined }): Promise<object> {
    if (!this.#who) throw new TrueframeError('no_agent', 'This is for an agent that is connected over MCP');
    let out: object | undefined;
    await this.#next(async () => {
      const w = this.#here(true);
      if (!w) return;
      // As after every call: how the files were must be known before it changes them.
      await w.since;
      if (w.done && a.step !== 'done') this.#reopen(w);
      if (a.step === 'done' && !w.done) await this.#last(w);
      const { state: s } = w;
      s.said = { ...s.said, [a.step]: a.says };
      if (a.title) s.title = a.title;
      const files = [...new Set((a.files ?? []).map((f) => inProject(w.root, f)))];
      if (a.step === 'located' && files.length) s.chosen = files;
      this.#log(w, 'decision', a.says, { step: a.step, ...(files.length ? { files } : {}) });
      if (a.step !== 'done') { this.#enter(w, a.step === 'understood' ? 'locate' : a.step === 'located' ? 'change' : 'check'); this.#save(); out = { noted: a.step }; return; }
      this.#enter(w, 'done');
      w.done = true;
      this.#stop(w);
      this.#save('completed');
      const sum = summary(s);
      const of = (r: AgentCheck['result']) => sum.states.filter((x) => x.result === r).map((x) => x.label);
      const open = [...of('differs'), ...of('look')];
      out = {
        noted: a.step, measured: { matches: of('matches'), differs: of('differs'), lookedAtNeeded: of('look') },
        notChecked: sum.states.filter((x) => !x.result).map((x) => x.label), changedSinceTheirCheck: sum.states.filter((x) => x.stale).map((x) => x.label),
        next: open.length || sum.states.some((x) => !x.result || x.stale) ? 'Tell the user this as well: what still differs, what was not checked, and what was changed after its check. Go on with it if they expect it.' : 'Every state was compared after the last change. Tell the user what was checked, and on which page.',
      };
    }, true);
    if (!out) throw new TrueframeError('no_work', 'No design was read yet, so there is nothing to report on', 'Read the Figma link with design_read_link first.');
    return out;
  }
  async close(): Promise<void> {
    if (this.#work) { this.#stop(this.#work); await this.#work.looking; }
    await this.#turn;
    this.#who = this.#work = undefined;
  }

  #next<T>(f: () => T | Promise<T>, strict = false): Promise<T | undefined> {
    const p = this.#turn.then(f);
    this.#turn = p.catch(() => undefined);
    // Whoever watches misses a step. The agent does not.
    return strict ? p : p.catch((e: Error) => { console.error(`A step of the agent is missing in its workflow: ${e.message}`); return undefined; });
  }
  /** The work at hand, unless it was deleted meanwhile. */
  #here(calling = false): Work | undefined {
    const w = this.#work;
    if (!w) return undefined;
    let run: Run;
    try { run = this.#d.store.getRun(w.id); } catch (e) {
      // Any other fault passes, and the work goes on.
      if (!(e instanceof TrueframeError) || e.code !== 'run_not_found') throw e;
      this.#stop(w);
      this.#work = undefined;
      return undefined;
    }
    if ((run.state as Partial<AgentState>).agent === this.#who!.id) return w;
    // Another server of the same agent has it. The one that is called takes it, and the other must not write over that.
    if (!calling) return undefined;
    this.#goOn(run);
    return this.#work;
  }
  #save(status?: 'completed' | 'running'): void {
    const w = this.#work!;
    // Deleted in the dashboard, which is another process.
    const dropped = (this.#d.store.getRun(w.id).state as Partial<AgentState>).dropped;
    if (dropped?.length) { w.state.dropped = dropped; w.state.checks = w.state.checks.filter((c) => !isDropped(dropped, c)); }
    this.#d.store.updateRun(w.id, { stage: w.stage, state: w.state as unknown as Json, ...(status ? { status } : {}) });
  }
  #log(w: Work, kind: string, message: string, data?: Json): void { this.#d.store.addEvent({ runId: w.id, stage: w.stage, kind, message, ...(data ? { data } : {}) }); }
  #enter(w: Work, stage: AgentStage): void { if (w.stage === stage) return; w.stage = stage; this.#log(w, 'info', `Stage: ${stage}`); }

  // ---- which work a call is for ----
  async #workFor(name: string, a: Json): Promise<Work | undefined> {
    const w = this.#here(true);
    const key = keyOf(a['design']);
    // One that was started for something works on nothing else, whatever it reads on the way.
    if (w && this.#who!.fix) { if (w.done && key) this.#reopen(w); return w; }
    // A call without a design, such as reading the rules of the project, is for what is being done.
    if (!key) return w;
    const nodeId = typeof a['nodeId'] === 'string' ? normalizeNodeId(a['nodeId']) : key.nodeId;
    if (w) {
      const { state: s } = w;
      const same = s.designs.some((d) => d.fileKey === key.fileKey);
      const known = same && (nodeId === null || s.designs.some((d) => d.fileKey === key.fileKey && (d.nodeId === nodeId || d.nodeId === key.nodeId)) || s.states.some((x) => x.nodeId === nodeId) || await this.#inside(s, key.fileKey, nodeId));
      // Links that are read one after the other, before anything was looked for, are about one thing.
      const reading = name === 'design_read_link' && !w.done && w.stage === 'understand';
      if (known || reading || (name === 'design_read_link' ? same && !key.link : same || !BEGINS.has(name))) { if (w.done) this.#reopen(w); return w; }
    }
    return BEGINS.has(name) ? this.#start(String(a['design']), key.fileKey, nodeId, typeof a['project'] === 'string' ? a['project'] : undefined) : undefined;
  }
  async #inside(s: AgentState, fileKey: string, nodeId: string): Promise<boolean> {
    for (const d of s.designs) if (d.fileKey === fileKey && await this.#d.designs.graph(d.designId).then((g) => g.node(nodeId)).then(() => true, () => false)) return true;
    return false;
  }
  #start(design: string, fileKey: string, nodeId: string | null, project: string | undefined, fix?: string): Work {
    const { store } = this.#d;
    if (this.#work) this.#stop(this.#work);
    const who = this.#who!;
    const root = this.#d.root(project);
    const session = store.createSession({ goal: 'Work on a design with an agent', design, project: root });
    const state = begun({ owner: who.owner, agent: who.id, client: who.client() }, design, fileKey, nodeId);
    const { id } = store.createRun(session.id, { mode: 'agent', design, nodeId, project: root ?? '', ...(fix ? { fix } : {}) });
    const w: Work = { id, root: root ?? '', stage: 'understand', done: false, state, since: Promise.resolve(null), looking: Promise.resolve(), unwatch: undefined };
    this.#work = w;
    this.#save();
    this.#log(w, 'info', 'Stage: understand');
    this.#log(w, 'info', fix ? 'Started from the dashboard, to correct differences' : 'Started on a Figma link', { design, agent: who.client() });
    if (root) {
      w.since = Since.start(root).then((s) => { this.#from(w, s); void this.#next(() => { if (this.#here() === w) this.#save(); }); return s; }, (e: Error) => { this.#log(w, 'warning', `Changes in the project cannot be followed: ${e.message}`); return null; });
      this.#follow(w);
    }
    if (!fix) who.begins?.(id, root);
    return w;
  }
  #reopen(w: Work): void {
    w.done = false;
    delete w.state.said.done;
    this.#save('running');
    this.#log(w, 'info', 'Went on with it');
    this.#follow(w);
    this.#who?.begins?.(w.id, w.root || null);
  }

  // ---- calls ----
  /** What a part of the design is called where people read it. */
  #label(s: AgentState, a: Json): string {
    const nodeId = typeof a['nodeId'] === 'string' ? normalizeNodeId(a['nodeId']) : keyOf(a['design'])?.nodeId;
    const whole = !nodeId || s.designs.some((d) => d.nodeId === nodeId);
    const state = s.states.length > 1 || !whole ? s.states.find((x) => x.nodeId === nodeId) : undefined;
    return state ? `“${state.label}”` : whole ? 'the design' : `node ${nodeId}`;
  }
  async #begin(name: string, a: Json): Promise<Mark | undefined> {
    const w = await this.#workFor(name, a);
    if (!w) return undefined;
    const { state: s } = w;
    s.client = this.#who!.client() ?? s.client;
    const label = this.#label(s, a);
    const from = w.stage;
    const now = { does: (DOES[name]?.[0] ?? name.replaceAll('_', ' ')).replace('%', label), since: new Date().toISOString() };
    s.now = [...s.now, now];
    if (STAGE[name]) this.#enter(w, STAGE[name]);
    this.#save();
    return { w, label, now, from };
  }
  async #end({ w, label, now, from }: Mark, name: string, a: Json, r: Answer): Promise<void> {
    // With an answer the agent may change files at once. How they were must be known by then.
    await w.since;
    if (this.#here() !== w) return;
    const { state: s } = w;
    s.now = s.now.filter((x) => x !== now);
    const v = this.#answer(r);
    const did = (DOES[name]?.[1] ?? name.replaceAll('_', ' ')).replace('%', label);
    if (r.isError) {
      const message = say(isJson(v['error']) ? v['error']['message'] : 'It failed', 500);
      s.failed = { did: now.does, message, at: new Date().toISOString() };
      this.#log(w, 'error', `${now.does}: ${message}`, isJson(v['error']) ? v['error'] : undefined);
      // It did not get there.
      if (w.stage === STAGE[name]) this.#enter(w, from);
      this.#save();
      return;
    }
    s.failed = null;
    try {
      this.#note(w, name, a, v, label, did, now.since);
      this.#keep(w, v);
    } finally { this.#save(); }
  }
  #answer(r: Answer): Json {
    const parse = (t: string | undefined): Json => { try { const p: unknown = JSON.parse(t ?? '{}'); return isJson(p) ? p : {}; } catch { return {}; } };
    const v = parse(r.content[0]?.type === 'text' ? r.content[0].text : undefined);
    // Too long for a model, it was put aside. All of it counts here.
    return v['tooLarge'] === true && isJson(v['artifact']) ? parse(readFileSync(this.#d.store.getArtifact(String(v['artifact']['id'])).path, 'utf8')) : v;
  }
  #note(w: Work, name: string, a: Json, v: Json, label: string, did: string, at: string): void {
    if (name === 'design_read_link') this.#read(w, v);
    else if (name === 'project_locate_design') this.#located(w, v);
    else if (CHECKS[name]) this.#checked(w, CHECKS[name], v, a, label, at);
    else this.#log(w, 'tool', did, name === 'project_get_conventions' && Array.isArray(v['guides']) && v['guides'].length ? { guides: v['guides'] } : name === 'implementation_generate_code' ? { component: v['component'], written: !!a['write'], notes: v['notes'] } : { tool: name });
  }
  /** Pictures and reports of a call go with the workflow when it is deleted. */
  #keep(w: Work, v: Json): void {
    const ids = [...JSON.stringify([list(v['states']).map((s) => [s['report'], s['pictures']]), v['originals'], v['picture'], v['pictures'], v['artifact'], v['artifacts'], v['report'], v['reportId'], v['running']]).matchAll(/"(art_[0-9a-f-]{36})"/g)].map((m) => m[1]!);
    if (ids.length) this.#d.store.adoptArtifacts(this.#d.store.getRun(w.id).sessionId, [...new Set(ids)]);
  }
  #read(w: Work, v: Json): void {
    const { state: s } = w;
    const [designId, nodeId, name] = [say(v['designId'], 500), say(v['nodeId'], 500), say(v['name'])];
    if (v['kind'] === 'page') { this.#log(w, 'tool', `The link leads to a whole page with ${many(list(v['frames']).length + Number(v['more'] ?? 0), 'frame')}`); return; }
    const b = v as unknown as Brief & { picture: { id?: string } | null };
    const { fileKey } = keyOf(designId)!;
    const shows = b.panels.flatMap((p) => p.shows);
    const states = (['sheet', 'screens', 'variants'].includes(b.kind) && shows.length ? shows.map((x) => ({ nodeId: x.nodeId, label: say(labelOf(x), 80) })) : [{ nodeId, label: name }]).slice(0, 40);
    const inside = s.about !== null && s.states.some((x) => x.nodeId === nodeId);
    if (!s.about) {
      Object.assign(s, { designId, nodeId, title: s.title ?? name, designs: [{ designId, fileKey, nodeId, name }], states, about: { kind: b.kind, why: b.why, picture: b.picture?.id ?? null, notes: b.notes.slice(0, 20).map((n) => say(n.text, 1000)) } });
    } else if (!inside && !s.designs.some((d) => d.fileKey === fileKey && d.nodeId === nodeId)) {
      s.designs.push({ designId, fileKey, nodeId, name });
      s.states.push(...states.filter((x) => !s.states.some((y) => y.nodeId === x.nodeId)));
    }
    this.#log(w, 'tool', `Read “${name}”: ${b.why}`, { kind: b.kind, states: states.map((x) => x.label), notes: b.notes.length });
  }
  #located(w: Work, v: Json): void {
    const { state: s } = w;
    s.places = (list(v['places']) as unknown as { file: string; components: { name: string }[]; score: number; evidence: string[] }[]).slice(0, 8).map((p) => ({ file: p.file, component: p.components[0]?.name ?? null, score: p.score, evidence: p.evidence.slice(0, 6).map((e) => say(e, 300)) }));
    const [first] = s.places;
    this.#log(w, 'tool', first ? `Found ${many(s.places.length, 'file')} that may be meant, first ${first.file}` : 'Found no file that fits', { places: s.places.map((p) => `${p.file} (${Math.round(p.score * 100) / 100})`) });
  }
  #checked(w: Work, kind: AgentCheck['kind'], v: Json, a: Json, label: string, /** When it began: what was saved later, it may not have seen. */ at: string): void {
    const asked = typeof a['nodeId'] === 'string' ? normalizeNodeId(a['nodeId']) : say(keyOf(a['design'])?.nodeId, 500);
    // A link that shows several states is compared state by state, each with the element that shows it.
    if (kind === 'component' && Array.isArray(v['states'])) {
      for (const one of list(v['states'])) this.#compared(w, kind, say(one['nodeId'], 500), `“${say(one['label'], 80)}”`, ofComponent(this.#whole(w, one)), a, at);
      for (const m of list(v['leftOut'])) this.#log(w, 'info', `“${say(m['label'], 80)}” was not compared: ${say(m['why'], 300)}`);
      return;
    }
    // One that lies deeper than what the link was read as. Its report knows what it is called.
    if (label.startsWith('node ')) {
      const r = reportOf(this.#d.store, isJson(v['report']) ? v['report']['id'] : v['reportId']);
      const name = say(isJson(r?.['design']) ? r['design']['name'] : r?.['name'], 80);
      if (name) label = `“${name}”`;
    }
    this.#compared(w, kind, asked, label, kind === 'component' ? ofComponent(this.#whole(w, v)) : kind === 'frame' ? ofFrame(v, reportOf(this.#d.store, v['reportId'])) : ofBehaviour(v), a, at);
  }
  /** An answer is cut to what a model reads at once. Its report has all that was found. */
  #whole(w: Work, v: Json): Json {
    const { store } = this.#d;
    const r = reportOf(store, isJson(v['report']) ? v['report']['id'] : null) as unknown as ComponentReport | null;
    if (!r) return v;
    if (r.artifacts.originals) store.adoptArtifacts(store.getRun(w.id).sessionId, Object.values(r.artifacts.originals));
    return { ...answerOf(r), pictures: v['pictures'] };
  }
  #compared(w: Work, kind: AgentCheck['kind'], nodeId: string, label: string, c: Found, a: Json, at: string): void {
    const { state: s } = w;
    const before = s.checks.find((x) => x.nodeId === nodeId && x.kind === kind);
    const check: AgentCheck = { nodeId, label: label.replace(/^“|”$/g, ''), kind, at, url: say(a['url'], 2000), how: Object.fromEntries(HOW.flatMap((k) => (a[k] === undefined ? [] : [[k, a[k]]]))), ...c, history: [...(before?.history ?? []), c.open.length + c.more].slice(-20) };
    s.checks = [...s.checks.filter((x) => x !== before), check].slice(-60);
    const n = check.open.length + check.more;
    this.#log(w, 'tool', `Compared ${label} with the page: ${check.result === 'matches' ? 'everything that was compared agrees' : check.result === 'differs' ? many(n, 'difference') : 'no certain difference, but something to look at'}${check.of ? ` (${check.passed} of ${check.of} checks passed)` : ''}`, { url: check.url, ...(check.element ? { element: check.element, found: check.foundBy === 'looks' ? 'by what it is made of' : `by its ${check.foundBy}` } : {}), ...(check.open.length ? { open: inWords(check) } : {}) });
  }

  // ---- the project ----
  #follow(w: Work): void {
    if (!w.root || w.unwatch) return;
    try {
      w.unwatch = watchProject(w.root, (files) => {
        w.looking = w.looking.then(async () => {
          const seen = files.length > MANY_FILES ? null : await (await w.since)?.look(files);
          await this.#next(() => this.#changed(w, files.length, seen));
        }).catch((e: Error) => console.error(`A change in the project is missing in the workflow of the agent: ${e.message}`));
      });
    } catch (e) { this.#log(w, 'warning', `Changes in the project cannot be followed: ${(e as Error).message}`); }
  }
  /** What was saved a moment ago is not told yet. After the end nobody would hear of it, and a check would look newer than it is. */
  async #last(w: Work): Promise<void> {
    const { state: s } = w;
    const known = Date.parse(s.filesAt ?? '') || 0;
    const files = [...new Set([...s.files.map((f) => f.path), ...s.chosen])].filter((f) => { try { return Math.floor(lstatSync(join(w.root, f)).mtimeMs) > known; } catch { return false; } });
    const seen = files.length ? await (await w.since)?.look(files).catch(() => null) : null;
    if (seen) this.#changed(w, files.length, seen);
  }
  #stop(w: Work): void { w.unwatch?.(); w.unwatch = undefined; }
  #changed(w: Work, count: number, seen: { changed: FileChange[]; same: string[] } | null | undefined): void {
    if (this.#here() !== w || w.done) return;
    const { state: s } = w;
    if (!seen) {
      if (count > MANY_FILES) this.#log(w, 'info', `${count} files changed at once, as when another branch is checked out. They are not listed.`);
      return;
    }
    const known = new Map(s.files.map((f) => [f.path, f]));
    const news = seen.changed.filter((c) => { const k = known.get(c.path); return !k || c.added === null || k.added !== c.added || k.removed !== c.removed || k.change !== c.change; });
    const back = seen.same.filter((f) => known.delete(f));
    // Also what changed within the same number of lines makes a check old.
    const saved = [...seen.changed.map((c) => c.path), ...back].map((f) => { try { return Math.min(Date.now(), lstatSync(join(w.root, f)).mtimeMs); } catch { return Date.now(); } });
    if (saved.length) s.filesAt = new Date(Math.max(Date.parse(s.filesAt ?? '') || 0, ...saved)).toISOString();
    if (!saved.length) return;
    for (const c of news) known.set(c.path, c);
    const all = [...known.values()].toSorted((x, y) => (x.path < y.path ? -1 : 1));
    [s.files, s.moreFiles] = [all.slice(0, 200), Math.max(0, all.length - 200)];
    this.#enter(w, 'change');
    for (const c of news.slice(0, 20)) this.#log(w, 'file', `${{ added: 'New file', changed: 'Changed', deleted: 'Deleted' }[c.change]} ${c.path}${lines(c)}`);
    if (news.length > 20) this.#log(w, 'file', `And ${news.length - 20} more files`);
    for (const f of back.slice(0, 20)) this.#log(w, 'file', `${f} is as it was before`);
    this.#save();
  }
}

const begun = (who: Pick<AgentState, 'owner' | 'agent' | 'client'>, design: string, fileKey: string, nodeId: string | null): AgentState => ({
  ...who, title: null, designId: null, nodeId, designs: [{ designId: design, fileKey, nodeId, name: '' }], about: null, states: [], said: {}, chosen: [], places: [],
  files: [], moreFiles: 0, filesAt: null, head: null, dirty: [], checks: [], now: [], failed: null,
});
const isDropped = (dropped: Dropped[] | undefined, c: Dropped) => !!dropped?.some((d) => d.nodeId === c.nodeId && d.kind === c.kind && c.at <= d.at);

/** A comparison that a person asked for. Its workflow is there at once, before the agent that does it has started. */
export interface Asked { url: string; about: string | null; device: 'phone' | 'desktop' | null; selector: string | null }
export function beginAsked(store: Store, o: { design: string; project: string; ask: Asked }): string {
  const key = keyOf(o.design);
  if (!key?.nodeId) throw new TrueframeError('node_required', 'The design link does not name a frame', 'Select a frame in Figma and copy its link.');
  const session = store.createSession({ goal: 'Compare a design with a page', design: o.design, project: o.project });
  const { id } = store.createRun(session.id, { mode: 'agent', design: o.design, nodeId: key.nodeId, project: o.project, ask: o.ask });
  store.updateRun(id, { stage: 'understand', state: begun({ owner: process.pid, agent: '', client: 'claude-code' }, o.design, key.fileKey, key.nodeId) as unknown as Json });
  store.addEvent({ runId: id, stage: 'understand', kind: 'info', message: 'Stage: understand' });
  store.addEvent({ runId: id, stage: 'understand', kind: 'info', message: 'Asked for in the dashboard', data: { ...o.ask } });
  return id;
}
/** The agent of it is gone. What it said last stands for a report that it did not make. */
export function endAsked(store: Store, id: string, o: { ok: boolean; said: string | null; error: string | null }): void {
  const run = store.getRun(id);
  const s = run.state as unknown as AgentState;
  // Without a name, a server that is still closing writes nothing over this.
  const state = { ...s, owner: 0, agent: '', now: [], ...(o.ok && !s.said.done && o.said ? { said: { ...s.said, done: o.said } } : {}) };
  if (o.error) store.addEvent({ runId: id, stage: run.stage, kind: 'error', message: o.error });
  store.updateRun(id, { state: state as unknown as Json, ...(o.ok ? { status: 'completed', stage: 'done' } : { status: 'failed', error: o.error ?? 'It was stopped' }) });
}
/** Takes one comparison out of a workflow, and says which pictures and reports were its own. */
export function dropCheck(store: Store, id: string, nodeId: string, kind: AgentCheck['kind']): AgentCheck {
  const run = store.getRun(id);
  const agent = run.input['mode'] === 'agent';
  const state = run.state as { checks?: AgentCheck[]; dropped?: Dropped[]; parts?: { checks: AgentCheck[]; states: { nodeId: string }[] } };
  const all = (agent ? state.checks : state.parts?.checks) ?? [];
  const c = all.find((x) => x.nodeId === nodeId && x.kind === kind);
  if (!c) throw new TrueframeError('comparison_not_found', 'This comparison is not there any more');
  const checks = all.filter((x) => x !== c);
  store.updateRun(id, { state: agent ? { ...state, checks, dropped: [...(state.dropped ?? []).filter((d) => d.nodeId !== nodeId || d.kind !== kind), { nodeId, kind, at: c.at }] } : { ...state, parts: { ...state.parts!, checks, states: state.parts!.states.filter((s) => s.nodeId !== nodeId) } } });
  return c;
}

/** Of a new file nothing was removed, and of a deleted one nothing is new. */
const lines = (c: FileChange) => (c.added === null ? '' : c.change === 'added' ? ` (+${c.added})` : c.change === 'deleted' ? ` (−${c.removed})` : ` (+${c.added} −${c.removed})`);

type Found = Pick<AgentCheck, 'result' | 'passed' | 'of' | 'open' | 'more' | 'loose' | 'pictures' | 'reportId' | 'element' | 'foundBy'>;
const pair = (reference: unknown, actual: unknown): AgentCheck['pictures'] => { const id = (x: unknown) => (isJson(x) && typeof x['id'] === 'string' ? x['id'] : null); const [r, a] = [id(reference), id(actual)]; return r && a ? { reference: r, actual: a } : null; };
/** What a comparison of one state found, as those who watch are shown it. */
export function asCheck(c: StateCheck, url: string, before?: AgentCheck): AgentCheck {
  const f = ofComponent({ ...answerOf(c.report), pictures: { design: { id: c.reference.id }, page: { id: c.actual.id } } });
  return { nodeId: c.nodeId, label: c.label, kind: 'component', at: c.report.createdAt, url, ...f, history: [...(before?.history ?? []), f.open.length + f.more].slice(-20) };
}
/** What is open, for a log. */
export const inWords = (c: Pick<AgentCheck, 'open' | 'more'>): string[] => { const rest = c.open.length + c.more - FEW; return [...c.open.slice(0, FEW).map((o) => `${o.name}: ${o.property} is ${o.page || 'missing'}, ${o.design || 'nothing'} in the design`), ...(rest > 0 ? [`And ${rest} more`] : [])]; };
/** Of a kept report, what is in it. */
function reportOf(store: Store, id: unknown): Json | null {
  if (typeof id !== 'string') return null;
  try { const r: unknown = JSON.parse(readFileSync(store.getArtifact(id).path, 'utf8')); return isJson(r) ? r : null; } catch { return null; }
}
/** Two things with the same part and property are told apart by their order. */
function named(items: Omit<CheckItem, 'id'>[], seen = new Map<string, number>()): CheckItem[] {
  return items.map((d) => { const key = `${d.nodeId ?? d.selector ?? ''}|${d.property}`; const n = (seen.get(key) ?? 0) + 1; seen.set(key, n); return { id: n > 1 ? `${key}|${n}` : key, ...d }; });
}
/**
 * A check as it is shown. Workflows from before every difference was kept have only the first few of them; the rest
 * is taken from the report, if that is still there.
 */
export function wholeCheck(store: Store, sessionId: string, c: AgentCheck): AgentCheck {
  if (c.loose) return c;
  const old = { ...c, open: named(c.open.map((o) => ({ ...o, nodeId: null, selector: null }))), loose: [] };
  if (c.kind === 'frame' && c.reportId) {
    const r = reportOf(store, c.reportId);
    return r ? { ...old, ...framed(r, c.open.length + c.more) } : old;
  }
  if (c.kind !== 'component' || !c.pictures) return old;
  const { actual } = c.pictures;
  const all = [...store.listArtifacts(sessionId), ...store.recentArtifacts('component-check', 500)].filter((a) => a.kind === 'component-check' && a.meta['nodeId'] === c.nodeId);
  for (const a of all) {
    const r = reportOf(store, a.id) as unknown as ComponentReport | null;
    if (r?.artifacts.actual !== actual) continue;
    const f = ofComponent(answerOf(r));
    return { ...c, open: f.open, more: 0, loose: f.loose };
  }
  return old;
}
/** Parts of the page that have no name of their own. */
const PART: Record<string, string> = { text: 'A text', icon: 'An icon', picture: 'A picture', box: 'A box' };
export function ofComponent(v: Json): Found {
  const c = isJson(v['checks']) ? v['checks'] : {};
  const id = (x: unknown) => say(x, 500) || null;
  const of = (l: unknown) => list(l).map((d) => ({ name: say(d['name']) || 'The component', property: say(d['property'], 80), design: say(d['design'], 120), page: say(d['page'], 120), nodeId: id(d['nodeId']), selector: id(d['selector']) }));
  const seen = new Map<string, number>();
  const sure = named(of(v['differences']), seen);
  const result = v['result'] === 'matches' || v['result'] === 'differs' ? v['result'] : 'look';
  const loose = named([...of(v['unsure']), ...list(v['onlyInDesign']).map((d) => ({ name: say(d['name']), property: 'only in the design', design: say(d['text'], 120) || 'There', page: '', nodeId: id(d['id']), selector: null })), ...list(v['onlyOnPage']).map((d) => ({ name: say(d['text'], 80) || PART[String(d['kind'])] || 'Something', property: 'only on the page', design: '', page: 'There', nodeId: null, selector: id(d['selector']) })), ...list(v['otherNumbers']).map((d) => ({ name: say(d['name']), property: 'number of them', design: say(d['design']), page: say(d['page']), nodeId: null, selector: null }))], seen);
  const pics = isJson(v['pictures']) ? v['pictures'] : {};
  const el = isJson(v['element']) ? v['element'] : {};
  return { result, passed: Number(c['passed'] ?? 0), of: Number(c['of'] ?? 0), open: result === 'differs' ? sure : result === 'look' ? loose : [], more: 0, loose: result === 'differs' ? loose : [], pictures: pair(pics['design'], pics['page']), reportId: null, element: say(el['selector'], 300) || null, foundBy: el['foundBy'] ? 'looks' : el['component'] ? 'name' : 'selector' };
}
/** What the report of a frame lists, up to what is kept of it. */
function framed(report: Json, total: number): Pick<Found, 'open' | 'more'> {
  const open = asItems(list(report['findings']).slice(0, MOST));
  return { open, more: Math.max(0, total - open.length) };
}
/** Findings of a whole frame, called as in a check. */
export const asItems = (findings: Json[]) => named(findings.map((d) => ({ name: say(d['nodeName']) || 'The frame', property: say(d['property'], 80), design: say(d['expected'], 120), page: say(d['actual'], 120), nodeId: say(d['nodeId'], 500) || null, selector: say(d['selector'], 500) || null })));
function ofFrame(v: Json, report: Json | null): Found {
  const f = isJson(v['findings']) ? v['findings'] : {};
  const top = asItems(list(f['top']));
  const art = isJson(v['artifacts']) ? v['artifacts'] : {};
  const total = Number(f['total'] ?? top.length);
  return { result: v['verdict'] === 'pass' ? 'matches' : v['verdict'] === 'fail' ? 'differs' : 'look', passed: null, of: null, ...(report ? framed(report, total) : { open: top, more: Math.max(0, total - top.length) }), loose: [], pictures: pair(art['reference'], art['actual']), reportId: typeof v['reportId'] === 'string' ? v['reportId'] : null , element: null, foundBy: null };
}
function ofBehaviour(v: Json): Found {
  const all = list(v['checks']);
  const bad = all.filter((c) => c['status'] === 'fail' || c['status'] === 'not-implemented');
  const open = named((bad.length ? bad : all.filter((c) => c['status'] !== 'pass')).map((c) => ({ name: say(c['name']), property: say(c['trigger'], 80), design: say(c['action'], 120), page: say(c['detail'], 160), nodeId: say(c['nodeId'], 500) || null, selector: say(c['selector'], 500) || null })));
  const passed = all.filter((c) => c['status'] === 'pass').length;
  return { result: bad.length ? 'differs' : all.length && passed === all.length ? 'matches' : 'look', passed, of: all.length, open, more: 0, loose: [], pictures: null, reportId: null , element: null, foundBy: null };
}

export interface StateSummary { nodeId: string; label: string; /** The worst of its checks. `null`: it was not checked. */ result: AgentCheck['result'] | null; /** Files were changed after its last check. */ stale: boolean }
/** How far each state of the design is. States that were only checked, and not listed by the design, count too. */
function summary(s: Pick<AgentState, 'states' | 'checks' | 'filesAt' | 'dropped'>): { states: StateSummary[]; result: AgentCheck['result'] | null } {
  const checked = new Set(s.checks.map((c) => c.nodeId));
  // Whoever deletes a comparison does not want to hear that it is missing.
  const all = new Map(s.states.filter((x) => checked.has(x.nodeId) || !s.dropped?.some((d) => d.nodeId === x.nodeId)).map((x) => [x.nodeId, x.label]));
  for (const c of s.checks) if (!all.has(c.nodeId)) all.set(c.nodeId, c.label);
  const worst = (r: (AgentCheck['result'] | null)[]) => (['differs', 'look', 'matches'] as const).find((x) => r.includes(x)) ?? null;
  // A sheet with everything on it is not checked itself, only what it shows.
  const states = [...all].map(([nodeId, label]): StateSummary => {
    const own = s.checks.filter((c) => c.nodeId === nodeId);
    return { nodeId, label, result: worst(own.map((c) => c.result)), stale: own.length > 0 && s.filesAt !== null && own.some((c) => c.at < s.filesAt!) };
  });
  return { states, result: worst(states.map((x) => x.result)) };
}

/** The work of an agent, for those who watch. `null` for a workflow that Trueframe runs itself. */
export function agentView(run: Run) {
  if (run.input['mode'] !== 'agent') return null;
  const { owner, agent: _, head: _h, dirty: _d, designId: _i, nodeId: _n, dropped, ...s } = run.state as unknown as AgentState;
  return {
    ...s, stage: run.stage as AgentStage, done: run.status === 'completed',
    /** Whether the agent is still there. It may wait for its person. */
    connected: alive(owner) && Date.now() - Date.parse(run.updatedAt) < FORGOTTEN_MS,
    ...summary({ ...s, ...(dropped ? { dropped } : {}) }),
  };
}
export type AgentView = NonNullable<ReturnType<typeof agentView>>;
