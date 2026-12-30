import type { AgentCheck, PartsCheck } from '@pixelforge/agent-workflows';
import { useState, type SyntheticEvent } from 'react';

import { artifactUrl, go, href, tool, useAction, type ApiError } from '../api.ts';
import { Button, LinkButton, Named } from '../controls.tsx';
import { FixAll, FixState, leftIn, type Fixes } from '../fix.tsx';
import { Icon } from '../icons.tsx';
import { Dialog } from '../overlay.tsx';
import { useProject } from '../overview-data.ts';
import { remove } from '../remove.tsx';
import { Card, Notice, Page, Pair, Problem, shortPath, Status, When } from '../ui.tsx';
import { Differences } from './agent-run.tsx';
import { Log, Steps, type Run } from './runs.tsx';

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const KIND: Record<PartsCheck['kind'], string> = {
  screen: 'A screen',
  screens: 'Several screens',
  component: 'A component',
  variants: 'A component with its variants',
  sheet: 'A sheet that explains a component',
  part: 'A part of a screen',
};
const ORDER = ['differs', 'look', 'matches'];
/** An address as people read it. One that cannot be decoded stays as it is. */
function plain(url: string) {
  try {
    return decodeURI(url).replace(/^https?:\/\//, '');
  } catch {
    return url;
  }
}

/**
 * A link that is no screen, looked for on a running page: which states the design shows, which element shows each
 * of them, and what differs between the two.
 */
export function PartsRun({
  r,
  parts: p,
  error,
  reload,
}: {
  r: Run;
  parts: PartsCheck;
  error: ApiError | undefined;
  reload: () => void;
}) {
  const { root } = useProject();
  const act = useAction();
  const [shown, show] = useState<AgentCheck | null>(null);
  const live = r.status === 'running' && !r.interrupted;
  const project = String(r.input['project'] ?? '');
  const design = r.designId ?? String(r.input['design'] ?? '');
  const said = typeof r.input['about'] === 'string' ? r.input['about'].trim() : '';
  const checks = p.checks.toSorted((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result));
  const now = shown && (p.checks.find((c) => c.nodeId === shown.nodeId) ?? shown);
  const n = (result: AgentCheck['result']) => p.checks.filter((c) => c.result === result).length;
  const failed = r.events.findLast((e) => e.kind === 'error')?.data['hint'];
  const hint = typeof failed === 'string' ? failed : null;
  const again = () =>
    void act.run(async () => {
      const { project: _, waitSeconds: __, ...same } = r.input;
      const next = await tool<Run>('implementation_run_workflow', { ...same, project, waitSeconds: 0 });
      go('runs', next.runId);
    });
  return (
    <Page
      title={p.name}
      back={{ href: href('runs'), label: 'Workflows' }}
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
            onClick={() => remove({ kind: 'run', id: r.runId, name: p.name, live }, () => go('runs'))}
          />
          {!live && (
            <>
              <LinkButton href={href('runs', 'new', { d: String(r.input['design'] ?? design), u: p.url, a: said })}>
                Change
              </LinkButton>
              <Button kind="primary" icon="refresh" busy={act.busy} onClick={again}>
                Check again
              </Button>
            </>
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
            {hint && <span>{hint}</span>}
          </div>
        </div>
      )}
      <Steps stage={r.stage} status={r.status} live={live} of={['understand', 'validate', 'report']} />
      <FixState of={r.fixes} />
      {p.checks.length > 0 && (
        <Notice tone={n('differs') || n('look') ? 'warn' : 'good'}>
          <strong>
            {n('differs')
              ? `${n('differs')} of ${many(p.checks.length, 'state')} on the page ${n('differs') === 1 && p.checks.length === 1 ? 'differs' : 'differ'} from the design`
              : n('look')
                ? `No certain difference, but ${many(n('look'), 'state')} to look at`
                : p.checks.length === 1
                  ? 'What the page shows matches the design'
                  : `All ${p.checks.length} states on the page match the design`}
          </strong>
          {p.missing.length > 0 && (
            <span>
              {many(p.missing.length, 'other state')} of the design {p.missing.length === 1 ? 'was' : 'were'} not
              compared by {p.missing.length === 1 ? 'itself' : 'themselves'}. Why is said for each.
            </span>
          )}
        </Notice>
      )}
      <div className="columns uneven">
        <div>
          <section className={`card work-about${p.picture ? '' : ' plain'}`}>
            {p.picture && (
              <a className="work-shot" href={href('design', null, { d: design })} aria-label="Open the design">
                <img src={artifactUrl(p.picture)} alt={`${p.name} in Figma`} />
              </a>
            )}
            <div>
              <h2>What was compared</h2>
              <p>
                {p.states.length > 1 ? 'Each state that the link shows' : 'What the link shows'} was looked for on the
                page, and compared with the element that shows it.
              </p>
              <dl className="facts">
                <div>
                  <dt>In Figma</dt>
                  <dd dir="auto">{p.name}</dd>
                </div>
                <div>
                  <dt>Read as</dt>
                  <dd data-tip={p.why}>{KIND[p.kind]}</dd>
                </div>
                {p.states.length > 1 && (
                  <div>
                    <dt>States</dt>
                    <dd>
                      {p.about?.words.length
                        ? `${p.about.kept} of ${p.about.of}, chosen by your words`
                        : p.states.length + p.more}
                      {p.more > 0 && `, of which the first ${p.states.length} were looked for`}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Page</dt>
                  <dd>
                    <a href={p.url} target="_blank" rel="noreferrer" dir="auto">
                      {plain(p.url)}
                    </a>
                  </dd>
                </div>
                <div>
                  <dt>Opened as</dt>
                  <dd>
                    A {p.window.openedAs}, {p.window.width} px wide
                  </dd>
                </div>
                <div>
                  <dt>Found by</dt>
                  <dd>
                    {p.by === 'looks'
                      ? 'What it is made of. Nobody named an element.'
                      : `The selector ${String(r.input['rootSelector'] ?? '')}`}
                  </dd>
                </div>
              </dl>
            </div>
          </section>
          {checks.length > 0 && (
            <Card
              flush
              title={checks.length > 1 ? 'States on the page' : 'Comparison'}
              actions={<FixAll primary of={r} {...leftIn(r, r.runId, checks)} />}
            >
              <ul className="found-list">
                {checks.map((c) => (
                  <Part key={c.nodeId} c={c} run={r.runId} fixes={r} onShow={() => show(c)} />
                ))}
              </ul>
              {p.by === 'looks' && (
                <p className="field-hint">
                  The pictures show which element was taken for each state. If one is wrong, say what to compare in
                  other words, or name the element under “Change”.
                </p>
              )}
            </Card>
          )}
        </div>
        {(said || p.missing.length > 0) && (
          <div>
            {said && (
              <Card title="What you asked for">
                <blockquote className="work-said">
                  <p dir="auto">{said}</p>
                </blockquote>
                <p className="found-said">
                  {p.about?.words.length
                    ? `The design calls ${p.about.kept === 1 ? 'one state' : `${p.about.kept} of its ${p.about.of} states`} by ${p.about.words.map((w) => `“${w}”`).join(', ')}, so ${p.about.kept === 1 ? 'that was' : 'those were'} looked for.`
                    : p.about
                      ? 'Nothing in the design is called by these words, so every state was looked for.'
                      : 'The link shows one state, so there was nothing to choose from.'}
                </p>
              </Card>
            )}
            {p.missing.length > 0 && <Missing of={p.missing} />}
          </div>
        )}
      </div>
      <Log events={r.events} live={live} />
      {now && (
        <Dialog wide className="pictures" title={now.label} onClose={() => show(null)}>
          <Pair of={now.pictures} name={now.label} />
          {now.element && (
            <p className="soft found-with">
              Compared with <code>{now.element}</code>
            </p>
          )}
          <Differences c={now} run={r.runId} fixes={r} all />
        </Dialog>
      )}
    </Page>
  );
}

/** One state of the design beside the element that shows it. */
function Part({ c, run, fixes, onShow }: { c: AgentCheck; run: string; fixes: Fixes; onShow: () => void }) {
  const open = c.open.length + c.more;
  return (
    <li className="found">
      <header>
        <strong dir="auto">{c.label}</strong>
        <Status
          value={c.result}
          label={c.result === 'matches' ? 'matches' : c.result === 'differs' ? many(open, 'difference') : 'to look at'}
        />
      </header>
      <p className="soft">
        {c.element && (
          <span>
            Compared with <code>{c.element}</code>
          </span>
        )}
        {c.of ? (
          <span>
            {c.passed} of {c.of} checks passed
          </span>
        ) : null}
      </p>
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
      <Differences c={c} run={run} fixes={fixes} />
    </li>
  );
}

/** A small thing is shown larger, but not so large that it turns into a blur: an icon of 24 px does not fill the box. */
const atMost = (e: SyntheticEvent<HTMLImageElement>) => {
  const i = e.currentTarget;
  i.style.maxWidth = `${i.naturalWidth * 1.5}px`;
  i.style.maxHeight = `${i.naturalHeight * 1.5}px`;
};

/** States the page does not show, by the reason. A sheet can show dozens, and most pages show a few. */
function Missing({ of }: { of: PartsCheck['missing'] }) {
  const by = new Map<string, string[]>();
  for (const m of of) by.set(m.why, [...(by.get(m.why) ?? []), m.label]);
  return (
    <Card
      title={
        <>
          Not compared <em className="count quiet">{of.length}</em>
        </>
      }
    >
      <ul className="found-missing">
        {[...by].map(([why, labels]) => (
          <li key={why}>
            <p>
              <Named>{why}</Named>
            </p>
            <ul>
              {labels.map((l, i) => (
                // Two states can be called the same.
                // oxlint-disable-next-line react/no-array-index-key
                <li key={`${i} ${l}`} dir="auto">
                  {l}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <p className="field-hint">
        A state that the page does not show says nothing about the code. It needs another address, other data, or to be
        brought about first.
      </p>
    </Card>
  );
}
