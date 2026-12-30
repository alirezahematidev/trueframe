import type { AgentCheck, FixRequest, FixView } from '@trueframe/agent-workflows';
import { useState } from 'react';

import { ApiError, href, post } from './api.ts';
import { Button, CopyButton, LinkButton } from './controls.tsx';
import { Icon } from './icons.tsx';
import { ask, Dialog, signal } from './overlay.tsx';
import { Status } from './ui.tsx';

/** What every page that lists differences is told about their correction. */
export interface Fixes {
  /** The newest first. */
  fixes: FixView[];
  /** The agent that can be started here, if there is one. */
  fixer: string | null;
}

const KNOWN = 'fix.known';
const request = signal<{ text: string; why: string } | null>(null);
/** What is being asked for right now, so that a button answers at once. */
const asking = signal<string | null>(null);

/** Gives differences to an agent. What is in the way is said in a window, where it is read. */
async function start(about: FixRequest, fixer: string | null): Promise<void> {
  if (asking.get()) return;
  asking.set(JSON.stringify(about));
  try {
    const words = async (why: string) =>
      request.set({ why, text: (await post<{ text: string }>('/api/fix', { about, words: true })).text });
    if (!fixer) {
      await words('Claude Code was not found on this computer, so it cannot be started from here.');
      return;
    }
    if (!localStorage.getItem(KNOWN)) {
      const yes = await ask({
        title: `Let ${fixer} fix this?`,
        action: 'Start fixing',
        body: (
          <>
            <p>
              This starts {fixer} on this computer, with your own account. It changes files in your project, measures
              the result on the running page, and you can watch it here.
            </p>
            <p>It cannot run commands, and it commits nothing. You are asked this once.</p>
          </>
        ),
      });
      if (!yes) return;
      localStorage.setItem(KNOWN, 'yes');
    }
    try {
      await post('/api/fix', { about });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.code === 'no_agent') {
        await words(e.message);
        return;
      }
      if (e.code !== 'page_gone') throw e;
      const yes = await ask({
        title: 'Fix it without measuring?',
        action: 'Fix anyway',
        body: (
          <>
            <p>{e.message}, so nobody can tell afterwards whether the difference is gone.</p>
            <p>{e.hint}</p>
          </>
        ),
      });
      if (yes) await post('/api/fix', { about, anyway: true });
    }
  } catch (e) {
    await ask({
      title: 'It was not started',
      action: 'All right',
      cancel: 'Close',
      body: (
        <>
          <p>{(e as Error).message}</p>
          {e instanceof ApiError && e.hint && <p>{e.hint}</p>}
        </>
      ),
    });
  } finally {
    asking.set(null);
  }
}

const COMPARES = 'compare.known';
export interface CompareRequest {
  design: string;
  url: string;
  about?: string | null | undefined;
  device?: 'phone' | 'desktop' | null | undefined;
  selector?: string | null | undefined;
}
/** Lets an agent compare a link with a page. The workflow it can be watched in, or nothing if the person said no. */
export async function startCompare(r: CompareRequest, agent: string): Promise<string | null> {
  if (!localStorage.getItem(COMPARES)) {
    const yes = await ask({
      title: `Let ${agent} compare?`,
      action: 'Start',
      body: (
        <>
          <p>
            This starts {agent} on this computer, with your own account. It reads the design and your code, opens the
            page, and compares the pictures of both. You can watch it here.
          </p>
          <p>It changes no file and cannot run commands. You are asked this once.</p>
        </>
      ),
    });
    if (!yes) return null;
    localStorage.setItem(COMPARES, 'yes');
  }
  return (await post<FixView>('/api/compare', r)).runId;
}

/** For an agent that somebody starts by themselves. Stands once in the page. */
export function FixRequestText() {
  const r = request.use();
  if (!r) return null;
  return (
    <Dialog
      wide
      title="Give this to your agent"
      onClose={() => request.set(null)}
      actions={
        <CopyButton text={r.text} what="Request">
          Copy
        </CopyButton>
      }
    >
      <p>{r.why} Any agent that has Trueframe connected can do the same with this text.</p>
      <pre className="request" dir="auto">
        {r.text}
      </pre>
    </Dialog>
  );
}

const running = (f: FixView) => (f.status === 'running' || f.status === 'queued') && !f.interrupted;
type Item = FixView['items'][number];
/** The newest that was asked for about one difference, or one element with several, unless it was measured again since. */
function latest(
  { fixes }: Fixes,
  at: string,
  which: (i: Item) => boolean,
): { fix: FixView; outcome: Item['outcome'] } | undefined {
  for (const fix of fixes) {
    if (fix.createdAt <= at) continue;
    const all = fix.items.filter(which).map((i) => i.outcome);
    // Several are only gone when all of them are.
    if (all.length)
      return { fix, outcome: ([null, 'open', 'unchecked', 'gone'] as const).find((o) => all.includes(o))! };
  }
  return undefined;
}

/** What nobody corrects yet: it is neither gone nor being worked on. */
const isLeft = (of: Fixes, at: string, which: (i: Item) => boolean) => {
  const known = latest(of, at, which);
  return !known || (known.outcome !== 'gone' && !running(known.fix));
};
/** Of some checks, everything that is certain and that nobody corrects yet. */
export function leftIn(of: Fixes, run: string, checks: AgentCheck[]): { about: FixRequest; n: number } {
  const only = checks
    .filter((c) => c.result === 'differs')
    .map((c) => ({
      node: c.nodeId,
      kind: c.kind,
      ids: c.open.filter((o) => isLeft(of, c.at, isOf(c, o.id))).map((o) => o.id),
    }))
    .filter((c) => c.ids.length);
  return { about: { run, only }, n: only.reduce((n, c) => n + c.ids.length, 0) };
}
/** The same, of the findings of a report. */
export function leftOf<T>(
  of: Fixes,
  report: string,
  at: string,
  items: T[],
  id: (t: T) => string,
  which: (t: T) => (i: Item) => boolean,
): { about: FixRequest; n: number } {
  const ids = items.filter((t) => isLeft(of, at, which(t))).map(id);
  return { about: { report, ids }, n: ids.length };
}
/** Whether an item is this difference of this check. */
export const isOf = (c: AgentCheck, id: string) => (i: Item) =>
  i.node === c.nodeId && i.kind === c.kind && i.ref === id;

/** The button of one difference, or how far its correction is. */
export function FixOne({
  of,
  about,
  at,
  which,
  name,
}: {
  of: Fixes;
  about: FixRequest;
  /** When it was measured. */
  at: string;
  which: (i: Item) => boolean;
  /** What is corrected, for those who only hear the button. */
  name: string;
}) {
  const busy = asking.use() === JSON.stringify(about);
  const known = latest(of, at, which);
  if (known && running(known.fix))
    return known.outcome === 'gone' ? (
      <Status value="kept" label="gone" />
    ) : (
      <Status
        value={known.fix.status === 'queued' ? 'waiting' : 'running'}
        label={known.fix.status === 'queued' ? 'waiting' : 'fixing'}
      />
    );
  if (known?.outcome === 'gone') return <Status value="kept" label="gone" />;
  const again = known && (known.outcome === 'open' ? 'It is still there after the last try' : undefined);
  return (
    <Button
      small
      icon={known ? 'refresh' : 'fix'}
      busy={busy}
      tip={again}
      aria-label={`${known ? 'Try again to fix' : 'Fix'} ${name}`}
      onClick={() => void start(about, of.fixer)}
    >
      {known ? 'Again' : 'Fix'}
    </Button>
  );
}
/** Everything that is certain, at once. */
export function FixAll({
  of,
  about,
  n,
  primary = false,
  label = 'Fix all',
}: {
  of: Fixes;
  about: FixRequest;
  n: number;
  primary?: boolean;
  label?: string;
}) {
  const busy = asking.use() === JSON.stringify(about);
  if (!n) return null;
  return (
    <Button
      small
      icon="fix"
      {...(primary ? { kind: 'primary' as const } : {})}
      busy={busy}
      onClick={() => void start(about, of.fixer)}
    >
      {n === 1 ? 'Fix it' : `${label} ${n}`}
    </Button>
  );
}

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** What came of it. That is counted from the agent's own last check, whatever it says. */
function result(f: FixView): { tone: 'good' | 'warn' | 'bad'; says: string } {
  const n = (o: Item['outcome']) => f.items.filter((i) => i.outcome === o).length;
  const [gone, open, unchecked] = [n('gone'), n('open'), n('unchecked')];
  const all = f.items.length;
  if (f.does === 'compare')
    return f.status === 'failed'
      ? { tone: 'bad', says: 'Claude Code could not finish the comparison' }
      : { tone: 'warn', says: 'The comparison was stopped' };
  const measured =
    gone === all
      ? all === 1
        ? 'the difference is gone'
        : `all ${all} differences are gone`
      : [
          gone > 0 && `${gone} of ${all} ${gone === 1 ? 'is' : 'are'} gone`,
          open > 0 && `${open === all && all === 1 ? 'the difference' : open} ${open === 1 ? 'is' : 'are'} still there`,
          unchecked > 0 &&
            `${unchecked === all ? 'the result' : unchecked} ${unchecked === 1 || unchecked === all ? 'was' : 'were'} not measured`,
        ]
          .filter(Boolean)
          .join(', ');
  if (f.status === 'failed') return { tone: 'bad', says: 'Claude Code could not finish the fix' };
  if (f.status === 'stopped' || f.interrupted) return { tone: 'warn', says: `The fix was stopped: ${measured}` };
  return { tone: gone === all ? 'good' : 'warn', says: `Claude Code is done: ${measured}` };
}
function Stop({ f }: { f: FixView }) {
  const [busy, set] = useState(false);
  return (
    <Button
      small
      icon="stop"
      busy={busy}
      onClick={() => {
        set(true);
        void post(`/api/fix/${f.id}/stop`).then(
          () => set(false),
          (e: ApiError) => {
            set(false);
            void ask({ title: 'It was not stopped', action: 'All right', cancel: 'Close', body: <p>{e.message}</p> });
          },
        );
      }}
    >
      Stop
    </Button>
  );
}
/** What an agent does right now about the differences on this page, or what came of the last time. */
export function FixState({
  of,
  source,
}: {
  of: FixView[];
  /** Set where this page is the work itself: what it was asked for about. */
  source?: string | undefined;
}) {
  const here = source !== undefined;
  const [kind, id] = (source ?? '').split(':');
  const back = here && id && (
    <LinkButton small href={href(kind === 'report' ? 'compare' : 'runs', id)}>
      Where it was found
    </LinkButton>
  );
  const active = of.filter(running);
  const shown = active.length ? active : of.slice(0, 1);
  return shown.map((f) => {
    const n = many(f.items.length, 'difference');
    const [waits, works] =
      f.does === 'compare'
        ? ['The comparison is waiting', 'Claude Code is comparing the design with the page']
        : [`${n} waiting to be fixed`, `Claude Code is fixing ${n}`];
    if (running(f))
      return (
        <div className="work-now fixing" role="status" key={f.id}>
          {f.status === 'queued' ? <Icon name="pause" /> : <i className="spin" />}
          <div>
            <strong>{f.status === 'queued' ? waits : works}</strong>
            <span dir="auto">
              {f.status === 'queued'
                ? 'Claude Code is still busy with something else. This is next.'
                : (f.doing ?? 'Thinking')}
            </span>
          </div>
          <div className="actions">
            {back}
            {!here && f.runId && (
              <LinkButton small href={href('runs', f.runId)}>
                Watch
              </LinkButton>
            )}
            <Stop f={f} />
          </div>
        </div>
      );
    const { tone, says } = result(f);
    return (
      <div className={`notice ${tone}`} role="status" key={f.id}>
        <Icon name={tone === 'good' ? 'check' : 'warn'} />
        <div>
          <strong>{says}</strong>
          {(f.error ?? (here ? null : f.said)) && (
            <span className="fix-said" dir="auto">
              {f.error ?? f.said}
            </span>
          )}
        </div>
        {back}
        {!here && f.runId && (
          <LinkButton small href={href('runs', f.runId)}>
            See what it did
          </LinkButton>
        )}
      </div>
    );
  });
}

/** How the differences of a check are asked for. */
export const inCheck = (run: string, c: AgentCheck, ids?: string[]): FixRequest => ({
  run,
  only: [{ node: c.nodeId, kind: c.kind, ...(ids ? { ids } : {}) }],
});
