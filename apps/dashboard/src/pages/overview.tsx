import { get, href, useLoad } from '../api.ts';
import { LinkButton } from '../controls.tsx';
import { Icon } from '../icons.tsx';
import {
  AGENT_STAGES,
  clientName,
  moodOf,
  STAGES,
  useIsLive,
  useOverview,
  useProject,
  verdictOf,
  type Overview,
  type RunRow,
} from '../overview-data.ts';
import { remove, RemoveButton } from '../remove.tsx';
import {
  Card,
  Empty,
  Loading,
  Notice,
  Page,
  percent,
  Problem,
  Result,
  shortPath,
  Status,
  useNow,
  When,
} from '../ui.tsx';
import { Asks, type State } from './settings.tsx';

export const runName = (r: Pick<RunRow, 'agent' | 'component' | 'designName' | 'design'>) =>
  r.agent?.title ?? r.component ?? r.designName ?? shortPath(r.design);
/** An agent says what step it is at while it works. */
export const AgentState = ({
  agent,
  stage,
  at,
}: {
  agent: { done: boolean; connected: boolean; now: unknown };
  stage?: string;
  at: string;
}) => {
  const mood = moodOf(agent, at, useNow());
  return <Status value={mood} label={mood === 'working' && stage ? stage : mood} />;
};
const stateOf = (r: RunRow) =>
  r.agent ? (
    <AgentState agent={r.agent} stage={r.stage} at={r.updatedAt} />
  ) : (
    <Status
      value={r.interrupted ? 'interrupted' : r.status}
      label={
        r.pending
          ? `${r.pending} to decide`
          : r.interrupted
            ? 'interrupted'
            : r.status === 'running'
              ? r.stage
              : r.status
      }
    />
  );
const Verdict = ({ of: r }: { of: RunRow }) => {
  const v = r.agent ? verdictOf(r.agent.states) : null;
  return v ? <Status value={v[0]} label={v[1]} /> : <Status value={r.verdict} />;
};
export function RunTable({ runs }: { runs: RunRow[] }) {
  const { root } = useProject();
  const isLive = useIsLive();
  return (
    <div className="list runs" role="table" aria-label="Workflows">
      <div role="row" className="head">
        <span role="columnheader">Name</span>
        <span role="columnheader">State</span>
        <span role="columnheader">Verdict</span>
        <span role="columnheader" className="n">
          Difference
        </span>
        <span role="columnheader" className="n">
          Updated
        </span>
        <span role="columnheader" aria-label="Delete" />
      </div>
      {runs.map((r) => (
        <div
          role="row"
          className={r.verdict || (r.agent && verdictOf(r.agent.states)) ? 'row' : 'row unmeasured'}
          key={r.runId}
        >
          <span role="cell">
            <a className="cover" dir="auto" href={href('runs', r.runId)} data-tip={runName(r)} data-tip-cut="">
              {runName(r)}
            </a>
            {(r.agent || r.project !== root) && (
              <small className="soft" data-tip={r.project !== root ? r.project : undefined}>
                {[r.agent && clientName(r.agent.client), r.project !== root && `in ${shortPath(r.project)}`]
                  .filter(Boolean)
                  .join(' ')}
              </small>
            )}
          </span>
          <span role="cell">{stateOf(r)}</span>
          <span role="cell">
            <Verdict of={r} />
          </span>
          <span role="cell" className="n">
            {percent(r.visibleDifferencePercent)}
          </span>
          <span role="cell" className="n soft">
            <When at={r.updatedAt} />
          </span>
          <span role="cell">
            <RemoveButton
              tip="Delete this workflow"
              onClick={() => remove({ kind: 'run', id: r.runId, name: runName(r), live: !r.agent && isLive(r) })}
            />
          </span>
        </div>
      ))}
    </div>
  );
}

export function OverviewPage() {
  const { data, error, reload } = useOverview();
  const settings = useLoad('settings', () => get<State>('/api/settings'), { live: ['settings'] });
  const isLive = useIsLive();
  const actions = (
    <LinkButton kind="primary" icon="plus" href={href('runs', 'new')}>
      New workflow
    </LinkButton>
  );
  if (!data)
    return (
      <Page title="Overview" actions={actions}>
        {error ? <Problem error={error} retry={reload} /> : <Loading />}
      </Page>
    );
  const done = data.runs.filter((r) => r.status === 'completed');
  const waiting = data.runs.filter((r) => r.pending > 0);
  const running = data.runs.filter(isLive);
  const stats: [string, number][] = [
    ['Running', running.length],
    ['Waiting for you', waiting.length],
    ['Finished', done.length],
    [
      'Finished and verified',
      done.filter((r) => r.verdict === 'pass' || (r.agent && verdictOf(r.agent.states)?.[0] === 'matches')).length,
    ],
  ];
  return (
    <Page title="Overview" actions={actions}>
      <Problem error={error} retry={reload} />
      {settings.data && <Asks s={settings.data} reload={settings.reload} />}
      {settings.data && <Setup data={data} settings={settings.data} />}
      {(waiting.length > 0 || running.length > 0) && (
        <ul className="ongoing">
          {waiting.map((r) => (
            <li key={r.runId} className="decide">
              <Icon name="info" />
              <div>
                <strong dir="auto">{runName(r)}</strong>
                <span>{r.pending === 1 ? 'One change needs' : `${r.pending} changes need`} your decision</span>
              </div>
              <LinkButton small kind="primary" href={href('runs', r.runId)}>
                Decide
              </LinkButton>
            </li>
          ))}
          {running.map((r) => {
            const stages = r.agent ? AGENT_STAGES : STAGES;
            const at = stages.indexOf(r.stage);
            return (
              <li key={r.runId}>
                <i className="spin" />
                <div>
                  <strong dir="auto">{runName(r)}</strong>
                  <span className="cut">
                    {r.agent
                      ? `${clientName(r.agent.client)} · ${r.agent.now ?? 'Thinking or writing code'}`
                      : `Step ${at + 1} of ${stages.length}: ${r.stage}`}
                  </span>
                  <i className="progress" aria-hidden="true">
                    <b style={{ width: `${((at + 0.5) / stages.length) * 100}%` }} />
                  </i>
                </div>
                <LinkButton small href={href('runs', r.runId)}>
                  Watch
                </LinkButton>
              </li>
            );
          })}
        </ul>
      )}
      {data.agents.length > 0 && !data.runs.some((r) => r.agent) && (
        <Notice>
          <strong>{clientName(data.agents.at(-1)!.client)} is connected</strong>
          <span>
            Give it the Figma link of a feature. What it understands, changes and checks appears here while it works.
          </span>
        </Notice>
      )}
      {data.runs.length > 0 && (
        <dl className="stats">
          {stats.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {data.tests.length > 0 && (
        <Card
          title="Latest comparisons"
          actions={
            <LinkButton small kind="ghost" href={href('compare')}>
              All comparisons
            </LinkButton>
          }
        >
          <ul className="results">
            {data.tests.slice(0, 4).map((t) => (
              <Result
                key={t.reportId}
                href={href('compare', t.reportId)}
                name={t.name ?? `Node ${t.nodeId}`}
                verdict={t.verdict}
                pictures={t.pictures}
                at={t.createdAt}
              />
            ))}
          </ul>
        </Card>
      )}
      {data.runs.length > 0 && (
        <Card
          flush
          title="Workflows"
          actions={
            <LinkButton small kind="ghost" href={href('runs')}>
              All workflows
            </LinkButton>
          }
        >
          <RunTable runs={data.runs.slice(0, 6)} />
        </Card>
      )}
      <div className="columns">
        <Card flush title="Figma documents">
          {data.designs.length ? (
            <ul className="list">
              {data.designs.slice(0, 6).map((d) => (
                <li className="row" key={d.id}>
                  <Icon name="design" />
                  <a
                    className="cover"
                    dir="auto"
                    href={href('design', null, { d: d.id })}
                    data-tip={d.name}
                    data-tip-cut=""
                  >
                    {d.name}
                  </a>
                  <span className="soft">
                    <When at={d.openedAt} />
                  </span>
                  <RemoveButton
                    tip="Delete this design"
                    onClick={() => remove({ kind: 'design', id: d.id, name: d.name })}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Designs you open appear here.</Empty>
          )}
        </Card>
        {data.sessions.length > 0 && (
          <Card flush title="Sessions">
            <ul className="list">
              {data.sessions.slice(0, 6).map((s) => (
                <li className="row" key={s.id}>
                  <Icon name="runs" />
                  <span className="cut" dir="auto" data-tip={s.id}>
                    {s.meta.goal ?? s.id.slice(0, 12)}
                  </span>
                  <Status value={s.status} />
                  <span className="soft">
                    <When at={s.updatedAt} />
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </Page>
  );
}

/** The way to a first result. Gone once it has been walked. */
function Setup({ data, settings }: { data: Overview; settings: State }) {
  const steps = [
    {
      done: settings.credentials.figmaToken || data.designs.length > 0,
      title: 'Connect Figma',
      text: 'Add a token, or use the Figma desktop app or the plugin.',
      to: href('settings', 'figma'),
      action: 'Connect',
    },
    {
      done: settings.effective.permissions.includes('write'),
      title: 'Allow writing files',
      text: 'PixelForge only writes inside your project, and every change can be undone.',
      to: href('settings', 'permissions'),
      action: 'Choose',
    },
    {
      done: data.runs.length > 0,
      title: 'Work on a design',
      text: 'Give the Figma link of a feature to your agent and watch it here, or let PixelForge build a frame.',
      to: href('runs', 'new'),
      action: 'Start',
    },
  ];
  const next = steps.findIndex((s) => !s.done);
  // An agent writes code itself, so its work needs nothing more allowed here.
  if (next < 0 || (steps[0]!.done && data.runs.some((r) => r.agent))) return null;
  return (
    <section className="card setup">
      <header>
        <h2>Get started</h2>
        <span className="soft">
          {steps.filter((s) => s.done).length} of {steps.length} done
        </span>
      </header>
      <ol>
        {steps.map((s, i) => (
          <li key={s.title} className={s.done ? 'done' : i === next ? 'next' : ''}>
            <i>{s.done ? <Icon name="check" size={14} /> : i + 1}</i>
            <div>
              <strong>{s.title}</strong>
              <span>{s.text}</span>
            </div>
            {!s.done && (
              <LinkButton small {...(i === next ? { kind: 'primary' as const } : {})} href={s.to}>
                {s.action}
              </LinkButton>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
