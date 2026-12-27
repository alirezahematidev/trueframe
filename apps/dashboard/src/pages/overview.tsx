import { get, href, useLoad } from '../api.ts';
import { LinkButton } from '../controls.tsx';
import { Icon } from '../icons.tsx';
import { STAGES, useOverview, type Overview, type RunRow } from '../overview-data.ts';
import { Card, Empty, Loading, Page, percent, Problem, Result, shortPath, Status, When } from '../ui.tsx';
import type { State } from './settings.tsx';

export const runName = (r: Pick<RunRow, 'component' | 'designName' | 'design'>) =>
  r.component ?? r.designName ?? shortPath(r.design);
const stateOf = (r: RunRow) => (
  <Status
    value={r.interrupted ? 'interrupted' : r.status}
    label={
      r.pending ? `${r.pending} to decide` : r.interrupted ? 'interrupted' : r.status === 'running' ? r.stage : r.status
    }
  />
);
export function RunTable({ runs }: { runs: RunRow[] }) {
  return (
    <div className="list runs" role="table" aria-label="Workflows">
      <div role="row" className="head">
        <span role="columnheader">Name</span>
        <span role="columnheader">State</span>
        <span role="columnheader">Verdict</span>
        <span role="columnheader" className="n">
          Difference
        </span>
        <span role="columnheader">Project</span>
        <span role="columnheader" className="n">
          Updated
        </span>
      </div>
      {runs.map((r) => (
        <div role="row" className={r.verdict ? 'row' : 'row unmeasured'} key={r.runId}>
          <span role="cell">
            <a className="cover" dir="auto" href={href('runs', r.runId)} data-tip={runName(r)} data-tip-cut="">
              {runName(r)}
            </a>
          </span>
          <span role="cell">{stateOf(r)}</span>
          <span role="cell">
            <Status value={r.verdict} />
          </span>
          <span role="cell" className="n">
            {percent(r.visibleDifferencePercent)}
          </span>
          <span role="cell" className="cut soft" data-tip={r.project} data-tip-cut="">
            {shortPath(r.project)}
          </span>
          <span role="cell" className="n soft">
            <When at={r.updatedAt} />
          </span>
        </div>
      ))}
    </div>
  );
}

export function OverviewPage() {
  const { data, error, reload } = useOverview();
  const settings = useLoad('settings', () => get<State>('/api/settings'));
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
  const running = data.runs.filter((r) => r.status === 'running' && !r.interrupted);
  const stats: [string, number][] = [
    ['Running', running.length],
    ['Waiting for you', waiting.length],
    ['Finished', done.length],
    ['Finished and verified', done.filter((r) => r.verdict === 'pass').length],
  ];
  return (
    <Page title="Overview" actions={actions}>
      <Problem error={error} retry={reload} />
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
            const at = STAGES.indexOf(r.stage);
            return (
              <li key={r.runId}>
                <i className="spin" />
                <div>
                  <strong dir="auto">{runName(r)}</strong>
                  <span>
                    Step {at + 1} of {STAGES.length}: {r.stage}
                  </span>
                  <i className="progress" aria-hidden="true">
                    <b style={{ width: `${((at + 0.5) / STAGES.length) * 100}%` }} />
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
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Designs you open appear here.</Empty>
          )}
        </Card>
        <Card flush title="Projects">
          {data.projects.length ? (
            <ul className="list">
              {data.projects.slice(0, 6).map((p) => (
                <li className="row" key={p.root}>
                  <Icon name="project" />
                  <a className="cover" href={href('project', null, { p: p.root })} data-tip={p.root}>
                    {p.name ?? shortPath(p.root)}
                  </a>
                  <span className="soft">{p.framework ?? 'unknown framework'}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Projects you inspect appear here.</Empty>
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
      text: 'PixelForge only writes inside the folders you allow, and every change can be undone.',
      to: href('settings', 'permissions'),
      action: 'Choose',
    },
    {
      done: data.runs.length > 0,
      title: 'Turn a frame into code',
      text: 'Give a Figma link and a project folder.',
      to: href('runs', 'new'),
      action: 'Start',
    },
  ];
  const next = steps.findIndex((s) => !s.done);
  if (next < 0) return null;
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
