import type { describeRun } from '@pixelforge/agent-workflows';
import type { Finding } from '@pixelforge/visual-testing';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { get, go, href, post, put, tool, useAction, useEvents, useLoad, type Route, type RunEvent } from '../api.ts';
import {
  Button,
  Cards,
  Combobox,
  Disclosure,
  LinkButton,
  NumberField,
  numberError,
  Select,
  Switch,
  TextField,
} from '../controls.tsx';
import { pickFolder } from '../folders.tsx';
import { Icon } from '../icons.tsx';
import { ask, toast } from '../overlay.tsx';
import { STAGES, useOverview } from '../overview-data.ts';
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
import { RunTable } from './overview.tsx';
import type { State } from './settings.tsx';

type Run = ReturnType<typeof describeRun> & { events: RunEvent[]; pictures: Pictures | null };

export function RunsPage({ route }: { route: Route }) {
  if (route.id === 'new') return <NewRun query={route.query} />;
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
            A workflow turns a Figma frame into a component of your project, compares the two and corrects what differs.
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
const MODES = [
  {
    value: 'generate',
    label: 'Write a new component',
    detail: 'Generates it in your project, checks it against Figma and corrects it.',
  },
  {
    value: 'existing',
    label: 'Check a page that exists',
    detail: 'Compares a running page with the frame and corrects its styles.',
  },
] as const;
const STYLES = [
  { value: '', label: 'As the project does' },
  { value: 'css-modules', label: 'CSS Modules' },
  { value: 'css', label: 'Plain CSS' },
  { value: 'tailwind', label: 'Tailwind' },
] as const;

const t = (x: string) => x.trim() || undefined;
function NewRun({ query }: { query: URLSearchParams }) {
  const act = useAction();
  const { data: recent } = useOverview();
  const settings = useLoad('settings', () => get<State>('/api/settings'));
  const form = useRef<HTMLFormElement>(null);
  const [tried, setTried] = useState(false);
  const [v, set] = useState({
    design: query.get('d') ?? '',
    project: query.get('p') ?? '',
    mode: 'generate' as 'generate' | 'existing',
    url: '',
    rootSelector: '',
    name: '',
    directory: '',
    styling: '' as (typeof STYLES)[number]['value'],
    maxIterations: '',
    scale: '',
    keepPreview: false,
    useModel: false,
  });
  const on =
    <K extends keyof typeof v>(k: K) =>
    (x: (typeof v)[K]) =>
      set((o) => ({ ...o, [k]: x }));
  const s = settings.data;
  const may = (p: string) => s?.effective.permissions.includes(p) ?? true;
  const framework = recent?.projects.find((p) => p.root === v.project.trim())?.framework;
  const missing = [
    ...(may('write') ? [] : ['write']),
    ...(v.mode === 'generate' && framework && framework !== 'HTML' && !may('run') ? ['run'] : []),
  ];
  const errors: Partial<Record<keyof typeof v, string | undefined>> = {
    design: linkError(v.design, true),
    project: v.project.trim() ? undefined : 'Enter the folder of the project',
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
      const own =
        v.mode === 'existing'
          ? { url: t(v.url), rootSelector: t(v.rootSelector) }
          : { name: t(v.name), directory: t(v.directory), styling: v.styling || undefined, keepPreview: v.keepPreview };
      const r = await tool<Run>('implementation_run_workflow', {
        design: v.design.trim(),
        project: v.project.trim(),
        mode: v.mode,
        waitSeconds: 0,
        useModel: v.useModel,
        ...own,
        ...(t(v.maxIterations) ? { maxIterations: Number(v.maxIterations) } : {}),
        ...(t(v.scale) ? { scale: Number(v.scale) } : {}),
      });
      go('runs', r.runId);
    });
  };
  const allow = () =>
    void act.run(async () => {
      await put('/api/settings', { permissions: [...new Set([...s!.effective.permissions, ...missing])] });
      settings.reload();
      toast('Allowed. You can change this in the settings.');
    });
  const locked = s?.locked.includes('permissions');
  return (
    <Page narrow title="New workflow" back={{ href: href('runs'), label: 'Workflows' }}>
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
              hint="Of one frame. Recent frames are suggested."
              options={
                recent?.designs.filter((d) => d.nodeId).map((d) => ({ value: d.id, label: d.name, detail: d.id })) ?? []
              }
            />
            <Combobox
              label="Project folder"
              icon="project"
              value={v.project}
              onChange={on('project')}
              error={say('project')}
              placeholder="/path/to/project"
              action={
                <Button
                  small
                  kind="ghost"
                  onClick={() =>
                    void pickFolder({ at: v.project, use: true }).then((x) => {
                      if (x) on('project')(x);
                    })
                  }
                >
                  Browse…
                </Button>
              }
              options={
                recent?.projects.map((p) => ({ value: p.root, label: p.name ?? shortPath(p.root), detail: p.root })) ??
                []
              }
            />
            {v.mode === 'existing' ? (
              <div className="fields">
                <TextField
                  label="Page address"
                  value={v.url}
                  onChange={on('url')}
                  error={say('url')}
                  placeholder="http://localhost:3000/page"
                  hint="It must be running already."
                />
                <TextField
                  label="Element to compare"
                  mono
                  value={v.rootSelector}
                  onChange={on('rootSelector')}
                  placeholder="main .card"
                  hint="A CSS selector. The whole page if empty."
                />
              </div>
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
                {v.mode === 'generate' && (
                  <Switch
                    label="Keep the preview page"
                    hint="A temporary page shows the component while it is checked. It is removed at the end."
                    checked={v.keepPreview}
                    onChange={on('keepPreview')}
                  />
                )}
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
              </div>
            </Disclosure>
          </div>
        </section>
        {missing.length > 0 && (
          <Notice
            tone="warn"
            action={
              !locked && (
                <Button small busy={act.busy} onClick={allow}>
                  Allow
                </Button>
              )
            }
          >
            <strong>
              PixelForge may not {missing.map((m) => (m === 'write' ? 'write files' : 'run projects')).join(' or ')} yet
            </strong>
            <span>
              {locked
                ? 'An environment variable decides this. Change it where PixelForge is started.'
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
          <LinkButton kind="ghost" href={href('runs')}>
            Cancel
          </LinkButton>
        </div>
      </form>
    </Page>
  );
}

function RunView({ id }: { id: string }) {
  const { data: r, error, reload } = useLoad(id, () => get<Run>(`/api/run/${id}`));
  const { data: shared } = useOverview();
  const act = useAction();
  useEvents(reload, id);
  const back = { href: href('runs'), label: 'Workflows' };
  if (!r)
    return (
      <Page title="Workflow" back={back}>
        {error ? <Problem error={error} retry={reload} /> : <Loading />}
      </Page>
    );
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
        for (const c of kept.toReversed()) await tool('implementation_rollback', { checkpoint: c.checkpoint });
        await tool('implementation_rollback', { checkpoint: r.checkpoint });
      });
  };
  const project = String(r.input['project'] ?? '');
  const design = r.designId ?? String(r.input['design'] ?? '');
  const compare = r.reportId && href('compare', r.reportId, { r: id });
  return (
    <Page
      title={r.component?.name ?? shared?.designs.find((d) => d.id === r.designId)?.name ?? 'Check of a page'}
      back={back}
      status={<Status value={r.interrupted ? 'interrupted' : r.status} />}
      meta={
        <>
          <a href={href('design', null, { d: design })}>
            <Icon name="design" size={14} />
            Design
          </a>
          <a href={href('project', null, { p: project })} data-tip={project}>
            <Icon name="project" size={14} />
            <span className="cut">{shortPath(project)}</span>
          </a>
          <span>
            started <When at={r.createdAt} />
          </span>
        </>
      }
      actions={
        <>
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
              {r.checkpoint && !live && (
                <Button small kind="danger" icon="undo" busy={act.busy} onClick={() => void undo()}>
                  Undo everything
                </Button>
              )}
            </Card>
          )}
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
                      <a href={href('compare', c.reportId, { r: id })}>Compare</a>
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
            <Card title="Left to fix">
              <ul className="notes">
                {r.unfixed.map((u) => (
                  <li key={u.key}>
                    <Status value={u.severity} />
                    <p>{u.suggestion}</p>
                    <small>Not fixed: {u.reason}</small>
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

function Steps({ stage, status, live }: { stage: string; status: string; live: boolean }) {
  const at = STAGES.indexOf(stage);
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
        {STAGES.map((s, i) => (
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
        {status === 'completed' ? 'All steps done' : `Step ${at + 1} of ${STAGES.length}: ${stage}`}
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
function Log({ events, live }: { events: RunEvent[]; live: boolean }) {
  const [kind, setKind] = useState<(typeof KINDS)[number]['value']>('');
  const box = useRef<HTMLOListElement>(null);
  const shown = useMemo(() => events.filter((e) => !kind || e.kind === kind), [events, kind]);
  const last = shown.at(-1)?.seq;
  /** The last line there was when someone scrolled away from the end, or null while following. */
  const [left, setLeft] = useState<number | null>(live ? null : (last ?? 0));
  const end = () => box.current?.scrollTo({ top: box.current.scrollHeight });
  useLayoutEffect(() => {
    if (left === null && last !== undefined) box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [last, left]);
  const behind = live && left !== null && last !== undefined && last > left;
  return (
    <section className="card flush log-card">
      <header>
        <h2>Log</h2>
        <div className="actions">
          <Select label="Show" hideLabel small options={KINDS} value={kind} onChange={setKind} />
        </div>
      </header>
      {shown.length ? (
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
                  <span dir="auto">{e.message}</span>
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
      {behind && (
        <Button small className="to-end" icon="down" onClick={end}>
          Newest
        </Button>
      )}
    </section>
  );
}
