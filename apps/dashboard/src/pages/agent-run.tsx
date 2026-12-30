import type { AgentCheck, AgentView, CheckItem } from '@trueframe/agent-workflows';
import { useEffect, useState, type ReactNode, type SyntheticEvent } from 'react';

import { artifactUrl, go, href, useAction, type ApiError } from '../api.ts';
import { Button, Disclosure, LinkButton } from '../controls.tsx';
import {
  FixAll,
  FixOne,
  FixState,
  inCheck,
  isOf,
  leftIn,
  startCompare,
  type CompareRequest,
  type Fixes,
} from '../fix.tsx';
import { Icon, type IconName } from '../icons.tsx';
import { Dialog } from '../overlay.tsx';
import { AGENT_STAGES, clientName, moodOf, useProject, verdictOf } from '../overview-data.ts';
import { remove, RemoveButton } from '../remove.tsx';
import { Card, Empty, Fold, Notice, Page, Pair, Path, Problem, shortPath, Status, useNow, When } from '../ui.tsx';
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
  const act = useAction();
  /** Set where somebody asked for this in the dashboard, and nothing is changed. */
  const asked = r.fixOf?.does === 'compare' ? (r.input['ask'] as Omit<CompareRequest, 'design'>) : null;
  const request = asked && { design: String(r.input['design']), ...asked };
  const going = !!r.fixOf && !r.fixOf.interrupted && ['queued', 'running'].includes(r.fixOf.status);
  const again = () =>
    void act.run(async () => {
      const next = await startCompare(request!, r.fixer!);
      if (next) go('runs', next);
    });
  const states = <States a={a} run={r.runId} fixes={r} working={mood === 'working'} />;
  const about = <About a={a} who={who} working={mood === 'working'} given={!!r.fixOf && !asked} />;
  const chose = a.chosen.length > 0 || !!a.said.located;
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
        <>
          <Button
            kind="ghost"
            icon="trash"
            tip="Delete this workflow"
            onClick={() => remove({ kind: 'run', id: r.runId, name: title, live: going }, () => go('runs'))}
          />
          {request && !going && (
            <>
              <LinkButton href={href('runs', 'new', { d: request.design, u: request.url, a: request.about ?? null })}>
                Change
              </LinkButton>
              {r.fixer && (
                <Button kind="primary" icon="refresh" busy={act.busy} onClick={again}>
                  Compare again
                </Button>
              )}
            </>
          )}
        </>
      }
    >
      <Problem error={error} retry={reload} />
      <Problem error={act.error} />
      {/* The way there matters while it is walked. */}
      {mood === 'working' && !asked && <Steps stage={a.stage} status={r.status} live of={AGENT_STAGES} />}
      {/* One that was started here says itself what it does, and what came of it. */}
      {r.fixOf && !(asked && mood === 'done') ? (
        <FixState of={[r.fixOf]} source={asked ? '' : r.fixOf.source} />
      ) : asked ? (
        <Outcome a={a} />
      ) : (
        <Now a={a} who={who} mood={mood} at={r.updatedAt} />
      )}
      {r.fixOf?.note && (
        <Notice>
          <strong>Another model is used</strong>
          <span dir="auto">{r.fixOf.note}</span>
        </Notice>
      )}
      <FixState of={r.fixes} />
      {a.checks.length > 0 ? states : about}
      {a.checks.length > 0 ? about : states}
      {!asked && a.files.length > 0 && <Files a={a} />}
      {chose && <Where a={a} who={who} />}
      {!chose && a.places.length > 0 && (
        <Fold title="Files that may be meant" count={a.places.length}>
          <Places a={a} />
        </Fold>
      )}
      {!!a.about?.notes.length && (
        <Fold title="Written beside the design" count={a.about.notes.length}>
          <ul className="notes">
            {a.about.notes.map((n) => (
              <li key={n} dir="auto">
                {n}
              </li>
            ))}
          </ul>
        </Fold>
      )}
      <Log events={r.events} live={mood === 'working'} open={false} />
    </Page>
  );
}

/** What came of a comparison that somebody asked for: what was measured first, then the words of the agent. */
function Outcome({ a }: { a: AgentView }) {
  const n = (x: AgentCheck['result']) => a.checks.filter((c) => c.result === x).length;
  const all = many(a.checks.length, 'comparison');
  const [tone, says] = !a.checks.length
    ? (['warn', 'Nothing could be compared'] as const)
    : n('differs')
      ? (['warn', `${n('differs')} of ${all} ${n('differs') === 1 ? 'differs' : 'differ'} from the design`] as const)
      : n('look')
        ? (['warn', `No certain difference, but ${many(n('look'), 'comparison')} to look at`] as const)
        : (['good', a.checks.length === 1 ? 'The page matches the design' : `All ${all} match the design`] as const);
  return (
    <Notice tone={tone}>
      <strong>{says}</strong>
      {a.said.done && (
        <span className="outcome-said" dir="auto">
          {a.said.done}
        </span>
      )}
    </Notice>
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
        <p className="soft">
          <span data-tip={about.why}>{KIND[about.kind]}</span>
          {a.states.length > 1 && `, in ${a.states.length} states`}
        </p>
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
      title={a.states.length > 1 ? 'States' : 'Comparison'}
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
                  <Compared
                    key={c.kind}
                    c={c}
                    run={run}
                    fixes={fixes}
                    title={i ? `${s.label} · ${WHAT[c.kind]}` : s.label}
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
          {now.element && (
            <p className="soft found-with">
              Compared with <code>{now.element}</code>
            </p>
          )}
          <Differences c={now} run={run} fixes={fixes} all />
        </Dialog>
      )}
    </Card>
  );
}
/** One state of the design beside what the page shows, and what differs between the two. */
export function Compared({
  c,
  run,
  fixes,
  filesAt = null,
  title,
  fixed = false,
  onShow,
}: {
  c: AgentCheck;
  run: string;
  fixes: Fixes;
  /** When code was changed last. */
  filesAt?: string | null;
  title: string;
  /** It is still being worked on, so nothing can be taken out. */
  fixed?: boolean;
  onShow: () => void;
}) {
  const n = c.open.length + c.more;
  return (
    <div className="found">
      <header>
        <strong dir="auto">{title}</strong>
        <span className="actions">
          <Status
            value={c.result}
            label={c.result === 'matches' ? 'matches' : c.result === 'differs' ? many(n, 'difference') : 'to look at'}
          />
          {!fixed && (
            <RemoveButton
              tip="Delete this comparison"
              onClick={() => remove({ kind: 'check', id: run, node: c.nodeId, check: c.kind, name: title })}
            />
          )}
        </span>
      </header>
      {c.pictures && (
        <button type="button" className="found-pair" aria-label={`Pictures of ${c.label}, larger`} onClick={onShow}>
          <span>
            <img src={artifactUrl(c.pictures.reference)} alt={`${c.label} in Figma`} loading="lazy" onLoad={atMost} />
            <em>Figma</em>
          </span>
          <span>
            <img
              src={artifactUrl(c.pictures.actual)}
              alt={`${c.label} in the browser`}
              loading="lazy"
              onLoad={atMost}
            />
            <em>Browser</em>
          </span>
        </button>
      )}
      <p className="soft">
        {[
          c.of ? `${c.passed} of ${c.of} checks passed` : null,
          c.history.length > 1 && `${c.history.join(' → ')} open in ${c.history.length} checks`,
        ]
          .filter(Boolean)
          .map((t) => (
            <span key={String(t)}>{t}</span>
          ))}
        <When at={c.at} />
      </p>
      {filesAt !== null && c.at < filesAt && (
        <p className="work-stale-note">
          <Icon name="refresh" size={14} />
          Files changed since this check
        </p>
      )}
      <Differences c={c} run={run} fixes={fixes} />
    </div>
  );
}
/** A small thing is shown larger, but not so large that it turns into a blur: an icon of 24 px does not fill the box. */
const atMost = (e: SyntheticEvent<HTMLImageElement>) => {
  const i = e.currentTarget;
  i.style.maxWidth = `${i.naturalWidth * 1.5}px`;
  i.style.maxHeight = `${i.naturalHeight * 1.5}px`;
};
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
            {/* Pixels can differ without a value on either side. */}
            <span dir="auto">{o.design || (o.page ? 'Not there' : '–')}</span>
            <span dir="auto">{o.page || (o.design ? 'Not there' : '–')}</span>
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
/** Files that a search found, and nobody chose. */
function Places({ a }: { a: AgentView }) {
  const changed = new Set(a.files.map((f) => f.path));
  return (
    <ul className="work-places">
      {a.places
        .filter((p) => !a.chosen.includes(p.file))
        .map((p) => (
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
}
function Where({ a, who }: { a: AgentView; who: string }) {
  const rest = a.places.filter((p) => !a.chosen.includes(p.file));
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
      {rest.length > 0 && (
        <Disclosure small title={`${rest.length} other ${rest.length === 1 ? 'file' : 'files'} that came up`}>
          <Places a={a} />
        </Disclosure>
      )}
    </Card>
  );
}

const CHANGE: Record<AgentView['files'][number]['change'], [IconName, string]> = {
  added: ['added', 'New file'],
  changed: ['changed', 'Changed'],
  deleted: ['deleted', 'Deleted'],
};
function Files({ a }: { a: AgentView }) {
  return (
    <Card
      title={
        <>
          Changed files <em className="count quiet">{a.files.length + a.moreFiles}</em>
        </>
      }
    >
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
    </Card>
  );
}
