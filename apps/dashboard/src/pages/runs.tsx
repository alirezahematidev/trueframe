import type { describeRun, FixView } from '@trueframe/agent-workflows';
import type { Finding } from '@trueframe/visual-testing';
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { get, go, href, post, put, tool, useAction, useEvents, useLoad, type Route, type RunEvent } from '../api.ts';
import { Attempts } from '../behaviour.tsx';
import { InProject } from '../choose.tsx';
import {
  Button,
  Cards,
  Combobox,
  Disclosure,
  LinkButton,
  Named,
  NumberField,
  numberError,
  Select,
  Switch,
  TextArea,
  TextField,
} from '../controls.tsx';
import { FixAll, FixOne, FixState, leftOf, startCompare, type Fixes } from '../fix.tsx';
import { FrameChoice, framesIn, type Choice } from '../frames.tsx';
import { Icon } from '../icons.tsx';
import { ask, toast } from '../overlay.tsx';
import { STAGES, useOverview, useProject } from '../overview-data.ts';
import { remove } from '../remove.tsx';
import {
  Card,
  Empty,
  Loading,
  Notice,
  Page,
  Pair,
  Path,
  percent,
  Problem,
  shortPath,
  Status,
  When,
  type Pictures,
} from '../ui.tsx';
import { AgentRun } from './agent-run.tsx';
import { RunTable } from './overview.tsx';
import { PartsRun } from './parts-run.tsx';
import type { State } from './settings.tsx';

export type Run = ReturnType<typeof describeRun> &
  Fixes & {
    events: RunEvent[];
    pictures: Pictures | null;
    /** Set where an agent was started for this. */
    fixOf: (FixView & { source: string }) | null;
  };

export function RunsPage({ route }: { route: Route }) {
  if (route.id === 'new') return <NewRun key={route.query.toString()} query={route.query} />;
  if (route.id) return <RunView key={route.id} id={route.id} />;
  return <RunList />;
}
function RunList() {
  const { data, error, reload } = useOverview();
  const start = (
    <LinkButton kind="primary" icon="plus" href={href('runs', 'new')}>
      New workflow
    </LinkButton>
  );
  return (
    <Page title="Workflows" actions={data?.runs.length ? start : undefined}>
      <Problem error={error} retry={reload} />
      {data ? (
        data.runs.length ? (
          <section className="card flush">
            <RunTable runs={data.runs} />
          </section>
        ) : (
          <Empty icon="runs" title="No workflow yet" action={start}>
            Give the Figma link of a feature to your agent, and its work appears here while it happens. Or start a
            workflow that builds a frame, compares it with Figma and corrects what differs.
          </Empty>
        )
      ) : (
        !error && <Loading />
      )}
    </Page>
  );
}

/** What is wrong with a design reference, or nothing. IDs of opened designs are allowed too. */
export function linkError(v: string, frame: boolean): string | undefined {
  const s = v.trim();
  if (!s) return 'Paste a Figma link';
  if (/^[\w-]+(@[^/]+)?\/[\w:;%-]+$/.test(s)) return undefined;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return 'That is not a link';
  }
  if (!/(^|\.)figma\.com$/.test(u.hostname)) return 'That is not a Figma link';
  return frame && !u.searchParams.get('node-id')
    ? 'This link is to a whole file. Select one frame in Figma and use "Copy link to selection".'
    : undefined;
}
const WORST = ['high', 'medium', 'low'];
const rank = (severity: string) => WORST.indexOf(severity);
/** What is left, by the element it is about, the worst first. Differences with the same cause share its explanation. */
function byElement(unfixed: Run['unfixed']) {
  interface Left {
    id: string;
    name: string;
    severity: string;
    keys: string[];
    reasons: Map<string, string[]>;
  }
  const all = new Map<string, Left>();
  for (const u of unfixed) {
    const id = u.nodeId ?? '';
    const e: Left = all.get(id) ?? {
      id,
      name: u.name || 'The page',
      severity: u.severity,
      keys: [],
      reasons: new Map(),
    };
    e.keys.push(u.key);
    if (rank(u.severity) < rank(e.severity)) e.severity = u.severity;
    e.reasons.set(u.reason, [...new Set([...(e.reasons.get(u.reason) ?? []), u.suggestion])]);
    all.set(id, e);
  }
  return [...all.values()].toSorted((a, b) => rank(a.severity) - rank(b.severity));
}
const MODES = [
  {
    value: 'generate',
    label: 'Write a new component',
    detail: 'Generates it in your project, checks it against Figma and corrects it.',
  },
  {
    value: 'existing',
    label: 'Check a page that exists',
    detail: 'Finds on a running page what the link shows, and compares each state with the element that shows it.',
  },
] as const;
const STYLES = [
  { value: '', label: 'As the project does' },
  { value: 'css-modules', label: 'CSS Modules' },
  { value: 'css', label: 'Plain CSS' },
  { value: 'tailwind', label: 'Tailwind' },
] as const;

const DEVICES = [
  { value: '', label: 'As the design is drawn' },
  { value: 'phone', label: 'A phone' },
  { value: 'desktop', label: 'A desktop' },
] as const;
const IMAGES = [
  { value: '', label: 'By default' },
  { value: 'placeholder', label: 'Covered in gray' },
  { value: 'exact', label: 'Must be the design’s' },
] as const;

const t = (x: string) => x.trim() || undefined;
function NewRun({ query }: { query: URLSearchParams }) {
  const act = useAction();
  const { data: recent } = useOverview();
  const project = useProject();
  const settings = useLoad('settings', () => get<State>('/api/settings'), { live: ['settings'] });
  const form = useRef<HTMLFormElement>(null);
  const [tried, setTried] = useState(false);
  const [choice, setChoice] = useState<{ of: string; frames: Choice[] }>();
  const [v, set] = useState({
    design: query.get('d') ?? '',
    mode: (query.get('u') ? 'existing' : 'generate') as 'generate' | 'existing',
    url: query.get('u') ?? '',
    about: query.get('a') ?? '',
    rootSelector: '',
    device: '' as (typeof DEVICES)[number]['value'],
    name: '',
    directory: '',
    styling: '' as (typeof STYLES)[number]['value'],
    maxIterations: '',
    scale: '',
    images: '' as (typeof IMAGES)[number]['value'],
    keepPreview: false,
    keepMarkers: false,
    useModel: false,
    byAgent: true,
  });
  const on =
    <K extends keyof typeof v>(k: K) =>
    (x: (typeof v)[K]) =>
      set((o) => ({ ...o, [k]: x }));
  const s = settings.data;
  /** Who compares, where somebody wants a page compared. */
  const agent = v.mode === 'existing' && v.byAgent ? (s?.agent ?? null) : null;
  const may = (p: string) => s?.effective.permissions.includes(p) ?? true;
  const missing = [
    ...(v.mode === 'existing' || may('write') ? [] : ['write']),
    ...(v.mode === 'generate' && project.framework && project.framework !== 'HTML' && !may('run') ? ['run'] : []),
  ];
  const errors: Partial<Record<keyof typeof v, string | undefined>> = {
    design: linkError(v.design, true),
    maxIterations: numberError(v.maxIterations, { min: 0, max: 50, whole: true, optional: true }),
    scale: numberError(v.scale, { min: 0.5, max: 4, optional: true }),
    ...(v.mode === 'existing'
      ? {
          url: /^https?:\/\/\S+$/.test(v.url.trim())
            ? undefined
            : v.url.trim()
              ? 'Start with http:// or https://'
              : 'Enter the address of the running page',
        }
      : {
          name:
            !v.name.trim() || /^[A-Za-z][\w-]*$/.test(v.name.trim())
              ? undefined
              : 'Use letters and digits, starting with a letter',
        }),
  };
  // Mistakes are named once someone tried to go on, not while they type.
  const say = (k: keyof typeof v) => (tried ? errors[k] : undefined);
  const start = () => {
    setTried(true);
    if (Object.values(errors).some(Boolean)) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus());
      return;
    }
    void act.run(async () => {
      const frames = await framesIn(v.design.trim());
      if (frames) {
        setChoice({ of: v.design, frames });
        return;
      }
      if (agent) {
        const id = await startCompare(
          {
            design: v.design.trim(),
            url: v.url.trim(),
            about: v.about.trim(),
            device: v.device || null,
            selector: v.rootSelector.trim(),
          },
          agent,
        );
        if (id) go('runs', id);
        return;
      }
      const own =
        v.mode === 'existing'
          ? { url: t(v.url), about: t(v.about), rootSelector: t(v.rootSelector), device: v.device || undefined }
          : {
              name: t(v.name),
              directory: t(v.directory),
              styling: v.styling || undefined,
              keepPreview: v.keepPreview,
              keepMarkers: v.keepMarkers,
            };
      const r = await tool<Run>('implementation_run_workflow', {
        design: v.design.trim(),
        project: project.root,
        mode: v.mode,
        waitSeconds: 0,
        useModel: v.useModel,
        images: v.images || undefined,
        ...own,
        ...(t(v.maxIterations) ? { maxIterations: Number(v.maxIterations) } : {}),
        ...(t(v.scale) ? { scale: Number(v.scale) } : {}),
      });
      go('runs', r.runId);
    });
  };
  const allow = () =>
    void act.run(async () => {
      if (locked) await post('/api/settings/accept', { grants: asked.map((a) => a.grant) });
      else await put('/api/settings', { permissions: [...new Set([...s!.effective.permissions, ...missing])] });
      settings.reload();
      toast('Allowed. You can change this in the settings.');
    });
  const locked = s?.fixed['permissions'];
  const asked = s?.asks.filter((a) => missing.some((m) => a.grant === `permission:${m}`)) ?? [];
  return (
    <Page narrow title="New workflow" back={{ href: href('runs'), label: 'Workflows' }} meta={<InProject />}>
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!act.busy) start();
        }}
      >
        <Cards label="What to do" options={MODES} value={v.mode} onChange={on('mode')} />
        <section className="card">
          <div className="stack">
            <Combobox
              label="Figma link"
              named
              icon="design"
              value={v.design}
              onChange={on('design')}
              error={say('design')}
              placeholder="https://www.figma.com/design/…?node-id=…"
              hint={
                v.mode === 'existing'
                  ? 'Of a screen, of a component, or of the sheet that explains one.'
                  : 'Of one frame. Recent frames are suggested.'
              }
              options={
                recent?.designs.filter((d) => d.nodeId).map((d) => ({ value: d.id, label: d.name, detail: d.id })) ?? []
              }
            />
            {choice?.of === v.design && (
              <div className="choose inset" role="group" aria-label="Choose a frame">
                <p>
                  <b>This link is to a whole page.</b> Choose the frame to build.
                </p>
                <FrameChoice frames={choice.frames} onPick={on('design')} />
              </div>
            )}
            {v.mode === 'existing' ? (
              <>
                <TextField
                  label="Page address"
                  icon="globe"
                  value={v.url}
                  onChange={on('url')}
                  error={say('url')}
                  placeholder="http://localhost:3000/page"
                  hint="Of a page that shows what you built. It must be running already."
                />
                <TextArea
                  label="What to compare"
                  value={v.about}
                  onChange={on('about')}
                  max={500}
                  placeholder="The product card with a discount, and the one that is sold out"
                  hint={
                    agent
                      ? 'Optional, in your own words, such as “the gallery on mobile”.'
                      : 'Optional, in your own words. They choose among the states the design shows.'
                  }
                />
                {s?.agent && (
                  <Switch
                    label={`Let ${s.agent} compare`}
                    hint={
                      agent
                        ? 'It reads the design and the notes around it, opens the page the right way, and looks at both pictures. It uses your account and changes nothing.'
                        : 'Off: a fixed search finds the element. That takes seconds and uses no account, but it can take the wrong one.'
                    }
                    checked={v.byAgent}
                    onChange={on('byAgent')}
                  />
                )}
              </>
            ) : (
              <div className="fields three">
                <TextField
                  label="Component name"
                  value={v.name}
                  onChange={on('name')}
                  error={say('name')}
                  placeholder="From the design"
                />
                <TextField
                  label="Folder"
                  value={v.directory}
                  onChange={on('directory')}
                  placeholder="As the project does"
                />
                <Select label="Styling" options={STYLES} value={v.styling} onChange={on('styling')} />
              </div>
            )}
            <Disclosure title="More options" open={!!(tried && (errors.maxIterations || errors.scale))}>
              <div className="stack">
                {!agent && (
                  <div className="fields">
                    <NumberField
                      label="Most corrections"
                      value={v.maxIterations}
                      onChange={on('maxIterations')}
                      min={0}
                      max={50}
                      placeholder={String(s?.settings.maxIterations ?? 10)}
                      error={say('maxIterations')}
                    />
                    <NumberField
                      label="Pixels per design pixel"
                      value={v.scale}
                      onChange={on('scale')}
                      min={0.5}
                      max={4}
                      step={0.5}
                      placeholder="1"
                      error={say('scale')}
                    />
                  </div>
                )}
                {v.mode === 'existing' && (
                  <div className="fields">
                    <Select label="Open the page as" options={DEVICES} value={v.device} onChange={on('device')} />
                    <TextField
                      label="Element to compare"
                      mono
                      value={v.rootSelector}
                      onChange={on('rootSelector')}
                      placeholder="Found by itself"
                      hint="A CSS selector, if the wrong element was found."
                    />
                  </div>
                )}
                {!agent && (
                  <Select
                    label="Pictures on the page"
                    hint={
                      (v.images || settings.data?.settings.images) === 'exact'
                        ? 'Every picture is compared with the design’s, pixel by pixel.'
                        : 'Pictures are covered with the same gray in both. Their place, size and shape are judged, not what they show.'
                    }
                    options={IMAGES}
                    value={v.images}
                    onChange={on('images')}
                  />
                )}
                {v.mode === 'generate' && (
                  <Switch
                    label="Keep the preview page"
                    hint="A temporary page shows the component while it is checked. It is removed at the end."
                    checked={v.keepPreview}
                    onChange={on('keepPreview')}
                  />
                )}
                {v.mode === 'generate' && (
                  <Switch
                    label="Keep the design’s node names in the code"
                    hint="They say which element stands for which layer. Keep them only to compare the code again later."
                    checked={v.keepMarkers}
                    onChange={on('keepMarkers')}
                  />
                )}
                {!agent && (
                  <Switch
                    label="Let the language model propose edits"
                    hint={
                      s && !s.settings.llm.enabled ? (
                        <>
                          Turn a model on in <a href="#/settings/model">the settings</a> first.
                        </>
                      ) : (
                        'Only where no rule applies.'
                      )
                    }
                    disabled={!!s && !s.settings.llm.enabled}
                    checked={v.useModel}
                    onChange={on('useModel')}
                  />
                )}
              </div>
            </Disclosure>
          </div>
        </section>
        {missing.length > 0 && (
          <Notice
            tone="warn"
            action={
              (!locked || asked.length === missing.length) && (
                <Button small busy={act.busy} onClick={allow}>
                  Allow
                </Button>
              )
            }
          >
            <strong>
              Trueframe may not {missing.map((m) => (m === 'write' ? 'write files' : 'run projects')).join(' or ')} yet
            </strong>
            <span>
              {locked && asked.length < missing.length
                ? locked === 'file'
                  ? 'trueframe.config.json decides this. Add it to the permissions there.'
                  : 'An environment variable decides this. Change it where Trueframe is started.'
                : missing.includes('run')
                  ? 'The workflow writes in your project and starts its own dev script.'
                  : 'The workflow writes in your project. Every change can be undone.'}
            </span>
          </Notice>
        )}
        <Problem error={act.error} />
        <div className="submit">
          <Button kind="primary" type="submit" icon="play" busy={act.busy} disabled={missing.length > 0}>
            Start
          </Button>
          {v.mode === 'generate' && !errors.design && (
            <LinkButton href={href('links', null, { d: v.design.trim() })}>Check its components</LinkButton>
          )}
          <LinkButton kind="ghost" href={href('runs')}>
            Cancel
          </LinkButton>
        </div>
      </form>
    </Page>
  );
}

function RunView({ id }: { id: string }) {
  const { data: r, error, reload } = useLoad(id, () => get<Run>(`/api/run/${id}`), { live: ['runs', 'agents'] });
  const { data: shared } = useOverview();
  const { root } = useProject();
  const act = useAction();
  useEvents(reload, id);
  const back = { href: href('runs'), label: 'Workflows' };
  // Deleted here, in another window or by an agent.
  if (error?.code === 'run_not_found')
    return (
      <Page title="Workflow" back={back}>
        <Empty
          icon="runs"
          title="This workflow was deleted"
          action={<LinkButton href={href('runs')}>All workflows</LinkButton>}
        >
          The code it wrote is still in your project.
        </Empty>
      </Page>
    );
  if (!r)
    return (
      <Page title="Workflow" back={back}>
        {error ? <Problem error={error} retry={reload} /> : <Loading />}
      </Page>
    );
  if (r.agent) return <AgentRun r={r} agent={r.agent} error={error} reload={reload} />;
  if (r.parts) return <PartsRun r={r} parts={r.parts} error={error} reload={reload} />;
  const live = r.status === 'running' && !r.interrupted;
  const pending = r.approvals.filter((a) => a.status === 'pending');
  const approved = r.approvals.filter((a) => a.status === 'approved').length;
  const resumable =
    r.interrupted ||
    ['failed', 'cancelled', 'interrupted'].includes(r.status) ||
    (r.status === 'waiting' && !pending.length) ||
    (approved > 0 && !live);
  const kept = r.corrections.filter((c) => c.outcome === 'kept');
  const say = (what: string, f: () => Promise<unknown>) =>
    void act.run(async () => {
      await f();
      reload();
      toast(what);
    });
  const resume = () => say('Going on', () => tool('implementation_resume_workflow', { runId: id, waitSeconds: 0 }));
  const decide = (a: string, decision: 'approved' | 'rejected') =>
    say(decision === 'approved' ? 'Approved' : 'Rejected', () => post(`/api/approval/${a}`, { decision }));
  const undo = async () => {
    const yes = await ask({
      title: 'Undo everything?',
      danger: true,
      action: 'Undo everything',
      body: (
        <>
          <p>
            This removes the generated files and takes back{' '}
            {kept.length
              ? `the ${kept.length} correction${kept.length > 1 ? 's' : ''} that ${kept.length > 1 ? 'were' : 'was'} kept`
              : 'every change of this workflow'}
            . Files that were edited since are left alone, and the undo stops there.
          </p>
          <ul className="paths">
            {r.component?.files.map((f) => (
              <li key={f}>
                <Path of={f} />
              </li>
            ))}
          </ul>
        </>
      ),
    });
    if (yes)
      say('Everything was undone', async () => {
        // The last change first: each one lies on top of the one before.
        for (const checkpoint of r.undo) await tool('implementation_rollback', { checkpoint });
      });
  };
  const project = String(r.input['project'] ?? '');
  const design = r.designId ?? String(r.input['design'] ?? '');
  const compare = r.reportId && href('compare', r.reportId, { r: id });
  const title = r.component?.name ?? shared?.designs.find((d) => d.id === r.designId)?.name ?? 'Check of a page';
  return (
    <Page
      title={title}
      back={back}
      status={<Status value={r.interrupted ? 'interrupted' : r.status} />}
      meta={
        <>
          <a href={href('design', null, { d: design })}>
            <Icon name="design" size={14} />
            Design
          </a>
          {project !== root && (
            <span className="cut" data-tip={project}>
              in {shortPath(project)}
            </span>
          )}
          <span>
            started <When at={r.createdAt} />
          </span>
        </>
      }
      actions={
        <>
          <Button
            kind="ghost"
            icon="trash"
            tip="Delete this workflow"
            onClick={() => remove({ kind: 'run', id, name: title, live }, () => go('runs'))}
          />
          {live && (
            <Button
              icon="stop"
              busy={act.busy}
              onClick={() =>
                say('Stopping at the next safe point', () => tool('implementation_cancel_workflow', { runId: id }))
              }
            >
              Stop
            </Button>
          )}
          {compare && (
            <LinkButton icon="compare" href={compare}>
              Open comparison
            </LinkButton>
          )}
          {resumable && (
            <Button kind="primary" icon="play" busy={act.busy} onClick={resume}>
              Continue
            </Button>
          )}
        </>
      }
    >
      <Problem error={error} retry={reload} />
      <Problem error={act.error} />
      {r.error && (
        <div className="notice bad" role="alert">
          <Icon name="warn" />
          <div>
            <strong>{r.error.split('\n')[0]}</strong>
            {r.error.includes('\n') && <pre>{r.error.split('\n').slice(1).join('\n').trim()}</pre>}
          </div>
        </div>
      )}
      <Steps stage={r.stage} status={r.status} live={live} />
      <FixState of={r.fixes} />
      {pending.length > 0 && (
        <Card
          title={
            <>
              Your decision is needed <em className="count">{pending.length}</em>
            </>
          }
        >
          <ul className="approvals">
            {pending.map((a) => {
              const f = a.detail['finding'] as Finding | undefined;
              return (
                <li key={a.id}>
                  <strong dir="auto">{a.title}</strong>
                  <p>{String(a.detail['reason'] ?? '')}</p>
                  {f && (
                    <div className="change">
                      <div>
                        <small>On the page now</small>
                        <b dir="auto">{plainValue(f.actual)}</b>
                      </div>
                      <Icon name="right" />
                      <div>
                        <small>In the design</small>
                        <b dir="auto">{plainValue(f.expected)}</b>
                      </div>
                    </div>
                  )}
                  {(a.detail['edits'] as string[] | undefined)?.length ? (
                    <Disclosure small title="Exact edit">
                      <pre>{(a.detail['edits'] as string[]).join('\n')}</pre>
                    </Disclosure>
                  ) : null}
                  <div className="actions">
                    <Button kind="primary" icon="check" busy={act.busy} onClick={() => decide(a.id, 'approved')}>
                      Approve
                    </Button>
                    <Button icon="cross" busy={act.busy} onClick={() => decide(a.id, 'rejected')}>
                      Reject
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="field-hint">
            Approved changes are made when the workflow continues, and only stay if the page then measures closer to
            Figma.
          </p>
        </Card>
      )}
      {!pending.length && approved > 0 && !live && (
        <Notice tone="good">
          <strong>All decided</strong>
          <span>
            Continue the workflow to make the {approved === 1 ? 'approved change' : `${approved} approved changes`}.
          </span>
        </Notice>
      )}
      <section className="card outcome">
        {compare ? (
          <a className="look" href={compare} aria-label="Compare design and page">
            <Pair of={r.pictures} name="Result" />
          </a>
        ) : (
          <span className="look">
            <span className="pair">
              <span className="nothing">
                <Icon name="image" size={20} />
                {live ? 'The first comparison is still to come' : 'Nothing was compared'}
              </span>
            </span>
          </span>
        )}
        <dl>
          <div>
            <dt>Verdict</dt>
            <dd>
              <Status value={r.verdict as string | null} />
            </dd>
          </div>
          <div>
            <dt>Visible difference</dt>
            <dd>
              <b>{percent(r.visibleDifferencePercent as number | null)}</b>
            </dd>
          </div>
          <div>
            <dt>Corrections kept</dt>
            <dd>
              <b>{kept.length}</b> of {r.corrections.length}
            </dd>
          </div>
          <div>
            <dt>Left to fix</dt>
            <dd>
              <b>{r.unfixed.length}</b>
            </dd>
          </div>
        </dl>
      </section>
      <div className="columns uneven">
        <Log events={r.events} live={live} />
        <div>
          {r.component && (
            <Card title="Generated code">
              <ul className="paths">
                {r.component.files.map((f) => (
                  <li key={f}>
                    <Path of={f} />
                  </li>
                ))}
              </ul>
              {r.projectCheck && (
                <p>
                  <Status
                    value={r.projectCheck.ok ? 'pass' : r.projectCheck.inNewFiles.length ? 'fail' : 'inconclusive'}
                    label={`"${r.projectCheck.script}" ${r.projectCheck.ok ? 'passed' : r.projectCheck.inNewFiles.length ? `failed in ${r.projectCheck.inNewFiles.join(', ')}` : 'failed, but not in the new files'}`}
                  />
                </p>
              )}
              {!!r.projectCheck?.errors?.length && (
                <ul className="paths">
                  {r.projectCheck.errors.slice(0, 8).map((e) => (
                    <li key={`${e.file} ${e.line} ${e.column} ${e.message}`}>
                      {e.file.split('/').pop()}:{e.line} {e.message}
                    </li>
                  ))}
                </ul>
              )}
              {r.undo.length > 0 && !live && (
                <Button small kind="danger" icon="undo" busy={act.busy} onClick={() => void undo()}>
                  Undo everything
                </Button>
              )}
            </Card>
          )}
          <Attempts written={r.component?.behaviour ?? []} checks={r.interactions?.checks ?? null} />
          <Card title="Corrections">
            {r.corrections.length ? (
              <ol className="steps">
                {r.corrections.map((c) => (
                  <li key={c.number}>
                    <div>
                      <Status
                        value={c.outcome === 'kept' ? 'kept' : 'none'}
                        label={c.outcome === 'kept' ? 'kept' : 'rolled back'}
                      />
                      <span className="soft">
                        {percent(c.visibleDifferencePercent.from)} → {percent(c.visibleDifferencePercent.to)}
                      </span>
                      {c.reportId && <a href={href('compare', c.reportId, { r: id })}>Compare</a>}
                    </div>
                    <p>
                      {c.why}
                      {c.by === 'model' && ' Proposed by the model.'}
                    </p>
                    <ul className="paths">
                      {c.attempted
                        .flatMap((x) => x.edits)
                        .map((e) => (
                          <li key={e}>{e}</li>
                        ))}
                    </ul>
                  </li>
                ))}
              </ol>
            ) : (
              <Empty>{live ? 'None so far.' : 'None were made.'}</Empty>
            )}
          </Card>
          {r.unfixed.length > 0 && (
            <Card
              title="Left to fix"
              actions={
                r.reportId &&
                !live && (
                  <FixAll
                    primary
                    of={r}
                    {...leftOf(
                      r,
                      r.reportId,
                      r.updatedAt,
                      r.unfixed,
                      (u) => u.key,
                      (u) => (i) => (i.about ?? '') === (u.nodeId ?? ''),
                    )}
                  />
                )
              }
            >
              <ul className="left">
                {byElement(r.unfixed).map((e) => (
                  <li key={e.id}>
                    <div>
                      <b dir="auto">{e.name}</b>
                      <span className="actions">
                        <Status value={e.severity} />
                        {r.reportId && !live && (
                          <FixOne
                            of={r}
                            about={{ report: r.reportId, ids: e.keys }}
                            at={r.updatedAt}
                            which={(i) => (i.about ?? '') === e.id}
                            name={e.name}
                          />
                        )}
                      </span>
                    </div>
                    {[...e.reasons].map(([reason, wanted]) => (
                      <Fragment key={reason}>
                        {wanted.map((w) => (
                          <p key={w}>{w}</p>
                        ))}
                        <small>Not fixed: {reason}</small>
                      </Fragment>
                    ))}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {r.approvals.length > pending.length && (
            <Card flush title="Decisions made">
              <ul className="list">
                {r.approvals
                  .filter((a) => a.status !== 'pending')
                  .map((a) => (
                    <li className="row" key={a.id}>
                      <span className="cut" data-tip={a.title} data-tip-cut="">
                        {a.title}
                      </span>
                      <Status value={a.status} />
                      {a.decidedAt && (
                        <span className="soft">
                          <When at={a.decidedAt} />
                        </span>
                      )}
                    </li>
                  ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </Page>
  );
}
const plainValue = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export function Steps({
  stage,
  status,
  live,
  of = STAGES,
}: {
  stage: string;
  status: string;
  live: boolean;
  of?: string[];
}) {
  const at = of.indexOf(stage);
  const state = (i: number) =>
    i < at || status === 'completed'
      ? 'done'
      : i > at
        ? 'todo'
        : status === 'failed'
          ? 'failed'
          : live
            ? 'now'
            : 'paused';
  return (
    <>
      <ol className="stages" aria-label="Steps">
        {of.map((s, i) => (
          <li key={s} className={state(i)} aria-current={i === at ? 'step' : undefined}>
            <i aria-hidden="true">
              {state(i) === 'done' ? (
                <Icon name="check" size={12} />
              ) : state(i) === 'failed' ? (
                <Icon name="cross" size={12} />
              ) : (
                i + 1
              )}
            </i>
            <span>{s}</span>
          </li>
        ))}
      </ol>
      <p className="stage-line" aria-hidden="true">
        {status === 'completed' ? 'All steps done' : `Step ${at + 1} of ${of.length}: ${stage}`}
      </p>
    </>
  );
}

const KINDS = [
  { value: '', label: 'Everything' },
  { value: 'decision', label: 'Decisions' },
  { value: 'tool', label: 'Tools' },
  { value: 'file', label: 'Files' },
  { value: 'warning', label: 'Warnings' },
  { value: 'error', label: 'Errors' },
  { value: 'approval', label: 'Approvals' },
] as const;
/** What happened, step by step. Follows new lines while its end is in view. */
export function Log({ events, live, open = live }: { events: RunEvent[]; live: boolean; open?: boolean }) {
  const [on, setOn] = useState(open);
  const [kind, setKind] = useState<(typeof KINDS)[number]['value']>('');
  const box = useRef<HTMLOListElement>(null);
  const shown = useMemo(() => events.filter((e) => !kind || e.kind === kind), [events, kind]);
  const last = shown.at(-1)?.seq;
  /** The last line there was when someone scrolled away from the end, or null while following. */
  const [left, setLeft] = useState<number | null>(live ? null : (last ?? 0));
  const end = () => box.current?.scrollTo({ top: box.current.scrollHeight });
  useLayoutEffect(() => {
    if (on && left === null && last !== undefined) box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [last, left, on]);
  const behind = live && left !== null && last !== undefined && last > left;
  return (
    <section className={`card flush log-card${on ? '' : ' folded'}`}>
      <header>
        <h2>
          <button type="button" className="unfold" aria-expanded={on} onClick={() => setOn(!on)}>
            <Icon name="right" size={14} />
            Log
          </button>
        </h2>
        {on && (
          <div className="actions">
            <Select label="Show" hideLabel small options={KINDS} value={kind} onChange={setKind} />
          </div>
        )}
      </header>
      {!on ? null : shown.length ? (
        <ol
          className="log"
          ref={box}
          // It scrolls, so it must be reachable with the keyboard.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          aria-label="Log"
          onScroll={(e) => {
            const b = e.currentTarget;
            const atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
            setLeft((l) => (live && atEnd ? null : (l ?? last ?? 0)));
          }}
        >
          {shown.map((e) => {
            const step = !kind && /^Stage: (.+)$/.exec(e.message)?.[1];
            return step ? (
              <li key={e.seq} className="mark">
                {step}
              </li>
            ) : (
              <li key={e.seq} className={e.kind}>
                <time>{new Date(e.at).toLocaleTimeString([], { hour12: false })}</time>
                <b>{e.kind}</b>
                <div>
                  <span>
                    <Named>{e.message}</Named>
                  </span>
                  {Object.keys(e.data).length > 0 && (
                    <Disclosure small title="Details">
                      <pre>{JSON.stringify(e.data, null, 2)}</pre>
                    </Disclosure>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <Empty>{kind ? 'Nothing of this kind.' : live ? 'Waiting for the first line…' : 'Nothing was logged.'}</Empty>
      )}
      {on && behind && (
        <Button small className="to-end" icon="down" onClick={end}>
          Newest
        </Button>
      )}
    </section>
  );
}
