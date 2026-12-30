import type { AgentCheck, AgentView, CheckItem } from '@pixelforge/agent-workflows';
import { useEffect, useState, type ReactNode } from 'react';

import { artifactUrl, go, href, type ApiError } from '../api.ts';
import { Button, Disclosure, LinkButton } from '../controls.tsx';
import { FixAll, FixOne, FixState, inCheck, isOf, leftIn, type Fixes } from '../fix.tsx';
import { Icon, type IconName } from '../icons.tsx';
import { Dialog } from '../overlay.tsx';
import { AGENT_STAGES, clientName, moodOf, useProject, verdictOf } from '../overview-data.ts';
import { remove } from '../remove.tsx';
import { Card, Empty, Notice, Page, Pair, Path, Problem, shortPath, Status, useNow, When } from '../ui.tsx';
import { AgentState } from './overview.tsx';
import { Log, Steps, type Run } from './runs.tsx';

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What an agent does with a design over MCP, while it does it. It leads; here it is only watched. */
export function AgentRun({
  r,
  agent: a,
  error,
  reload,
}: {
  r: Run;
  agent: AgentView;
  error: ApiError | undefined;
  reload: () => void;
}) {
  const { root } = useProject();
  const mood = moodOf(a, r.updatedAt, useNow());
  const who = clientName(a.client);
  const project = String(r.input['project'] ?? '');
  const title = a.title ?? 'A Figma link';
  return (
    <Page
      title={title}
      back={{ href: href('runs'), label: 'Workflows' }}
      status={<AgentState agent={a} at={r.updatedAt} />}
      meta={
        <>
          <span>
            <Icon name="agents" size={14} />
            {who}
          </span>
          {a.designs.map((d, i) => (
            <a key={d.designId} href={href('design', null, { d: d.designId })}>
              <Icon name="design" size={14} />
              {i ? d.name : 'Design'}
            </a>
          ))}
          {project !== '' && project !== root && (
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
        <Button
          kind="ghost"
          icon="trash"
          tip="Delete this workflow"
          onClick={() => remove({ kind: 'run', id: r.runId, name: title, live: false }, () => go('runs'))}
        />
      }
    >
      <Problem error={error} retry={reload} />
      <Steps stage={a.stage} status={r.status} live={mood === 'working'} of={AGENT_STAGES} />
      {r.fixOf && <FixState of={[r.fixOf]} source={r.fixOf.source} />}
      {/* One that was started here says itself what it does, and what came of it. */}
      {!r.fixOf && <Now a={a} who={who} mood={mood} at={r.updatedAt} />}
      <FixState of={r.fixes} />
      <div className="columns uneven">
        <div>
          <About a={a} who={who} working={mood === 'working'} given={!!r.fixOf} />
          <States a={a} run={r.runId} fixes={r} working={mood === 'working'} />
          <Log events={r.events} live={mood === 'working'} />
        </div>
        <div>
          <Where a={a} who={who} />
          <Files a={a} working={mood === 'working'} />
          {!!a.about?.notes.length && (
            <Card title="Written beside the design">
              <ul className="notes">
                {a.about.notes.map((n) => (
                  <li key={n} dir="auto">
                    {n}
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

/** Counts up while something runs. */
function Elapsed({ since }: { since: string }) {
  const [now, set] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  return <span className="work-elapsed">{s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`}</span>;
}
/** The one line that says what happens at this moment, or why nothing does. */
function Now({ a, who, mood, at }: { a: AgentView; who: string; mood: ReturnType<typeof moodOf>; at: string }) {
  const unchecked = a.states.filter((s) => !s.result).length;
  const open = a.states.filter((s) => s.result === 'differs' || s.result === 'look').length;
  const stale = a.states.filter((s) => s.result && s.stale).length;
  // What an agent says of itself never stands alone.
  const measured = [
    open > 0 && `${many(open, 'state')} still ${open === 1 ? 'differs or needs' : 'differ or need'} a look`,
    unchecked > 0 &&
      (unchecked === a.states.length
        ? 'nothing was checked'
        : `${many(unchecked, 'state')} ${unchecked === 1 ? 'was' : 'were'} never checked`),
    stale > 0 && `${many(stale, 'state')} changed after the last check`,
  ].filter((x): x is string => !!x);
  if (mood === 'done')
    return (
      <Notice tone={measured.length ? 'warn' : 'good'}>
        <strong>
          {measured.length
            ? `${who} says it is done, but ${measured.join(', and ')}`
            : `${who} is done, and every state matches`}
        </strong>
        {a.said.done && <span dir="auto">{a.said.done}</span>}
      </Notice>
    );
  return (
    <>
      {a.failed && (
        <Notice tone="warn">
          <strong>{a.failed.did} did not work</strong>
          <span>{a.failed.message}</span>
        </Notice>
      )}
      {mood === 'working' ? (
        <div className="work-now" role="status">
          <i className="spin" />
          {a.now.length ? (
            <ul>
              {a.now.map((n) => (
                <li key={`${n.since} ${n.does}`}>
                  <span dir="auto">{n.does}</span>
                  <Elapsed since={n.since} />
                </li>
              ))}
            </ul>
          ) : (
            <span>{who} is thinking or writing code</span>
          )}
        </div>
      ) : (
        <Notice>
          <strong>
            {mood === 'idle' ? `${who} may be waiting for you` : `${who} left without saying that it is done`}
          </strong>
          <span>
            {mood === 'idle' ? 'The last sign of it was ' : 'It was last seen '}
            <When at={at} />.
          </span>
        </Notice>
      )}
    </>
  );
}

const KIND: Record<NonNullable<AgentView['about']>['kind'], string> = {
  screen: 'A screen',
  screens: 'Several screens',
  component: 'A component',
  variants: 'A component with its variants',
  sheet: 'A sheet that explains a component',
  part: 'A part of a screen',
};
/** Words of the agent, set apart from what was read or measured. */
const Said = ({ who, children }: { who: string; children: ReactNode }) => (
  <blockquote className="work-said">
    <small>
      <Icon name="agents" size={14} />
      {who}
    </small>
    <p dir="auto">{children}</p>
  </blockquote>
);
function About({
  a,
  who,
  working,
  given,
}: {
  a: AgentView;
  who: string;
  working: boolean;
  /** It was told what this is about, and has nothing to say on it. */
  given: boolean;
}) {
  const { about } = a;
  if (!about)
    return (
      <Card title="What it is about">
        <Empty>{working ? 'The design is being read.' : 'The design was not read.'}</Empty>
      </Card>
    );
  const design = href('design', null, { d: a.designs[0]!.designId });
  return (
    <section className={`card work-about${about.picture ? '' : ' plain'}`}>
      {about.picture && (
        <a className="work-shot" href={design} aria-label="Open the design">
          <img src={artifactUrl(about.picture)} alt={`${a.designs[0]!.name} in Figma`} />
        </a>
      )}
      <div>
        <h2>What it is about</h2>
        {a.said.understood ? (
          <Said who={who}>{a.said.understood}</Said>
        ) : given ? null : (
          <p className="soft">
            {working ? `${who} has not said yet what it understood.` : `${who} did not say what it understood.`}
          </p>
        )}
        <dl className="facts">
          <div>
            <dt>In Figma</dt>
            <dd dir="auto">{a.designs[0]!.name}</dd>
          </div>
          <div>
            <dt>Read as</dt>
            <dd data-tip={about.why}>{KIND[about.kind]}</dd>
          </div>
          {a.states.length > 1 && (
            <div>
              <dt>States</dt>
              <dd>{a.states.length}</dd>
            </div>
          )}
        </dl>
      </div>
    </section>
  );
}

const WHAT = { component: 'Component', frame: 'Whole frame', behaviour: 'Behaviour' } as const;
/** So many are shown before somebody asks for more. */
const FEW = 3;
/** Each state of the design with its last check. */
function States({ a, run, fixes, working }: { a: AgentView; run: string; fixes: Fixes; working: boolean }) {
  const [shown, show] = useState<AgentCheck | null>(null);
  const v = verdictOf(a.states);
  if (!a.states.length) return null;
  // A sheet can explain dozens. A state takes room once there is something to see.
  const checked = a.states.filter((s) => s.result);
  const rest = a.states.filter((s) => !s.result);
  // The newest of them, also while its window is open.
  const now = shown && (a.checks.find((c) => c.nodeId === shown.nodeId && c.kind === shown.kind) ?? shown);
  return (
    <Card
      flush
      title={a.states.length > 1 ? 'States' : 'Check'}
      actions={
        v && (
          <>
            <Status value={v[0]} label={v[1]} />
            {/* Whoever is at it already corrects them. */}
            {!working && <FixAll primary of={fixes} {...leftIn(fixes, run, a.checks)} />}
          </>
        )
      }
    >
      {checked.length > 0 && (
        <ul className="work-states">
          {checked.map((s) => (
            <li key={s.nodeId}>
              {a.checks
                .filter((c) => c.nodeId === s.nodeId)
                .map((c, i) => (
                  <Check
                    key={c.kind}
                    c={c}
                    run={run}
                    fixes={fixes}
                    label={i ? null : s.label}
                    filesAt={a.filesAt}
                    onShow={() => show(c)}
                  />
                ))}
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <div className="work-rest">
          <p className="soft">
            {checked.length > 0 && `${rest.length} `}
            {`${checked.length ? 'not' : 'Not'} checked${working ? ' yet' : ''}`}
          </p>
          <ul>
            {rest.map((s) => (
              <li key={s.nodeId} dir="auto">
                {s.label}
              </li>
            ))}
          </ul>
        </div>
      )}
      {now && (
        <Dialog
          wide
          className="pictures"
          title={now.label}
          onClose={() => show(null)}
          actions={
            now.reportId && (
              <LinkButton icon="compare" href={href('compare', now.reportId)}>
                Open comparison
              </LinkButton>
            )
          }
        >
          <Pair of={now.pictures} name={now.label} />
          <Differences c={now} run={run} fixes={fixes} all />
        </Dialog>
      )}
    </Card>
  );
}
function Check({
  c,
  run,
  fixes,
  label,
  filesAt,
  onShow,
}: {
  c: AgentCheck;
  run: string;
  fixes: Fixes;
  label: string | null;
  filesAt: string | null;
  onShow: () => void;
}) {
  const stale = filesAt !== null && c.at < filesAt;
  const n = c.open.length + c.more;
  return (
    <div className="work-state">
      {c.pictures ? (
        <button type="button" className="work-twin" aria-label={`Pictures of ${c.label}`} onClick={onShow}>
          <img src={artifactUrl(c.pictures.reference)} alt="" loading="lazy" />
          <img src={artifactUrl(c.pictures.actual)} alt="" loading="lazy" />
        </button>
      ) : (
        <span className="work-twin none">
          <Icon name={c.kind === 'behaviour' ? 'hotspot' : 'image'} />
        </span>
      )}
      <div>
        <header>
          <strong dir="auto">{label ?? WHAT[c.kind]}</strong>
          <Status
            value={c.result}
            label={c.result === 'matches' ? 'matches' : c.result === 'differs' ? many(n, 'difference') : 'to look at'}
          />
        </header>
        <p className="soft">
          {[
            label && c.kind !== 'component' && WHAT[c.kind],
            c.of ? `${c.passed} of ${c.of} checks passed` : null,
            c.history.length > 1 && `${c.history.join(' → ')} open in ${c.history.length} checks`,
          ]
            .filter(Boolean)
            .map((t) => (
              <span key={String(t)}>{t}</span>
            ))}
          <When at={c.at} />
        </p>
        {stale && (
          <p className="work-stale-note">
            <Icon name="refresh" size={14} />
            Files changed since this check
          </p>
        )}
        <Differences c={c} run={run} fixes={fixes} />
      </div>
    </div>
  );
}
/**
 * Everything that a check found: what differs for certain, and what is only worth a look. Each can be given to an agent
 * by itself.
 */
export function Differences({
  c,
  run,
  fixes,
  all = false,
}: {
  c: AgentCheck;
  run: string;
  fixes: Fixes;
  all?: boolean;
}) {
  const certain = c.result === 'differs';
  return (
    <>
      <Found
        items={c.open}
        c={c}
        run={run}
        fixes={fixes}
        all={all}
        more={
          c.more > 0 && (
            <p className="soft">
              And {c.more} more
              {c.reportId ? (
                <>
                  {' '}
                  in the <a href={href('compare', c.reportId)}>comparison</a>.
                </>
              ) : (
                ', which were not kept. Check again to see all of them.'
              )}
            </p>
          )
        }
      />
      {certain && c.loose.length > 0 && (
        <Disclosure small title={`${c.loose.length} more to look at`} open={all}>
          <p className="soft">
            Not certain: two parts may have been taken for the same, or the page shows other data. They are not counted
            as differences.
          </p>
          <Found items={c.loose} c={c} run={run} fixes={fixes} all />
        </Disclosure>
      )}
    </>
  );
}
function Found({
  items,
  c,
  run,
  fixes,
  all,
  more,
}: {
  items: CheckItem[];
  c: AgentCheck;
  run: string;
  fixes: Fixes;
  all: boolean;
  more?: ReactNode;
}) {
  const [open, set] = useState(all);
  if (!items.length) return null;
  // One more line takes no more room than the button that would show it.
  const cut = items.length > FEW + 1;
  return (
    <>
      <ul className="work-diffs">
        <li className="head" aria-hidden="true">
          <span />
          <span>Figma</span>
          <span>Browser</span>
          <span />
        </li>
        {items.slice(0, open || !cut ? undefined : FEW).map((o) => (
          <li key={o.id}>
            <span dir="auto">
              <b>{o.name}</b> {o.property}
            </span>
            <span dir="auto">{o.design || 'Not there'}</span>
            <span dir="auto">{o.page || 'Not there'}</span>
            <div>
              <FixOne
                of={fixes}
                about={inCheck(run, c, [o.id])}
                at={c.at}
                which={isOf(c, o.id)}
                name={`${o.property} of ${o.name}`}
              />
            </div>
          </li>
        ))}
      </ul>
      {!all && cut && (
        <button type="button" className="more" aria-expanded={open} onClick={() => set(!open)}>
          {open ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
      {(open || !cut) && more}
    </>
  );
}

const rel = (f: string) => <Path of={f} />;
function Where({ a, who }: { a: AgentView; who: string }) {
  const changed = new Set(a.files.map((f) => f.path));
  const rest = a.places.filter((p) => !a.chosen.includes(p.file));
  const found = (
    <ul className="work-places">
      {rest.map((p) => (
        <li key={p.file}>
          <div>
            <span className="work-path">{rel(p.file)}</span>
            {changed.has(p.file) && <Status value="kept" label="changed" />}
          </div>
          <small>{p.evidence.slice(0, 2).join(' · ')}</small>
        </li>
      ))}
    </ul>
  );
  return (
    <Card title="Where it belongs">
      {a.said.located && <Said who={who}>{a.said.located}</Said>}
      {a.chosen.length > 0 && (
        <ul className="work-chosen">
          {a.chosen.map((f) => (
            <li key={f}>
              <Icon name="check" size={14} />
              <span className="work-path">{rel(f)}</span>
            </li>
          ))}
        </ul>
      )}
      {!a.chosen.length && !rest.length && !a.said.located && <Empty>Not looked for yet.</Empty>}
      {rest.length > 0 &&
        (a.chosen.length ? (
          <Disclosure small title={`${rest.length} other ${rest.length === 1 ? 'file' : 'files'} that came up`}>
            {found}
          </Disclosure>
        ) : (
          <>
            <p className="soft">Found by names, texts and recent work. {who} decides which it is.</p>
            {found}
          </>
        ))}
    </Card>
  );
}

const CHANGE: Record<AgentView['files'][number]['change'], [IconName, string]> = {
  added: ['added', 'New file'],
  changed: ['changed', 'Changed'],
  deleted: ['deleted', 'Deleted'],
};
function Files({ a, working }: { a: AgentView; working: boolean }) {
  return (
    <Card
      title={<>Changed files {a.files.length > 0 && <em className="count quiet">{a.files.length + a.moreFiles}</em>}</>}
    >
      {a.files.length ? (
        <>
          <ul className="work-changed">
            {a.files.map((f) => (
              <li key={f.path} className={f.change}>
                <span data-tip={CHANGE[f.change][1]}>
                  <Icon name={CHANGE[f.change][0]} size={14} />
                </span>
                <span className="work-path">{rel(f.path)}</span>
                {f.added !== null && (
                  <span className="work-lines" aria-label={`${f.added} lines added, ${f.removed} removed`}>
                    {f.change !== 'deleted' && <b>+{f.added}</b>} {f.change !== 'added' && <i>−{f.removed}</i>}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {a.moreFiles > 0 && <p className="soft">And {a.moreFiles} more.</p>}
          <p className="field-hint">
            Everything that is different in the project since this began, whoever changed it.
          </p>
        </>
      ) : (
        <Empty>{working ? 'No file changed yet.' : 'No file changed.'}</Empty>
      )}
    </Card>
  );
}
