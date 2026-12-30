import type { AgentCheck } from '@trueframe/agent-workflows';
import type { aboutDesign, aboutProject, aboutRun } from '@trueframe/platform';
import { useState, type ReactNode } from 'react';

import { get, post, useAction, useLoad } from './api.ts';
import { Button, Cards, Switch } from './controls.tsx';
import { Icon } from './icons.tsx';
import { Dialog, signal, toast } from './overlay.tsx';
import { bytes, Loading, Path, Problem } from './ui.tsx';

type Target =
  | { kind: 'run'; id: string; live: boolean }
  | { kind: 'design'; id: string }
  | { kind: 'project'; id: string }
  /** A comparison of a whole frame, or of one state in a workflow. */
  | { kind: 'report'; id: string }
  | { kind: 'check'; id: string; node: string; check: AgentCheck['kind'] };
const asked = signal<(Target & { name: string; done?: (() => void) | undefined }) | null>(null);
/** Asks before something is deleted, says what goes with it, and deletes it. `done` is called once it is gone. */
export const remove = (t: Target & { name: string }, done?: () => void): void => asked.set({ ...t, done });

/** For the end of a row in a list. */
export const RemoveButton = ({ tip, onClick }: { tip: string; onClick: () => void }) => (
  <Button kind="ghost" small icon="trash" className="end" tip={tip} onClick={onClick} />
);

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const list = (parts: (string | false)[]) => {
  const all = parts.filter((x): x is string => !!x);
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)!}` : (all[0] ?? '');
};
const Fate = ({ goes, stays }: { goes: ReactNode; stays: ReactNode }) => (
  <dl className="fate">
    <div className="goes">
      <dt>
        <Icon name="trash" size={14} />
        Deleted
      </dt>
      <dd>{goes}</dd>
    </div>
    <div>
      <dt>
        <Icon name="check" size={14} />
        Stays
      </dt>
      <dd>{stays}</dd>
    </div>
  </dl>
);

export function Removals() {
  const t = asked.use();
  if (!t) return null;
  if (t.kind === 'run') return <RemoveRun key={t.id} id={t.id} name={t.name} live={t.live} />;
  if (t.kind === 'design') return <RemoveDesign key={t.id} id={t.id} name={t.name} />;
  if (t.kind === 'report') return <RemoveComparison name={t.name} body={{ report: t.id }} />;
  if (t.kind === 'check')
    return <RemoveComparison name={t.name} body={{ check: { run: t.id, node: t.node, kind: t.check } }} />;
  return <RemoveProject key={t.id} root={t.id} name={t.name} />;
}
/** The window around each of them: the button, its progress, and what went wrong. */
function Ask({
  title,
  action,
  body,
  loading,
  blocked = false,
  children,
  said,
}: {
  title: string;
  action: string;
  body: object;
  loading: Pick<ReturnType<typeof useLoad>, 'data' | 'error' | 'reload'>;
  blocked?: boolean;
  children: ReactNode;
  said: string;
}) {
  const act = useAction();
  const close = () => {
    if (!act.busy) asked.set(null);
  };
  const go = () =>
    void act.run(async () => {
      const r = await post<{ kept?: string[] }>('/api/remove', body);
      const done = asked.get()?.done;
      asked.set(null);
      toast(r.kept?.length ? `${said}. Not Trueframe’s, so kept: ${r.kept.join(', ')}` : said);
      done?.();
    });
  return (
    <Dialog
      title={title}
      onClose={close}
      actions={
        <>
          <Button data-first disabled={act.busy} onClick={close}>
            Cancel
          </Button>
          <Button kind="danger" icon="trash" busy={act.busy} disabled={!loading.data || blocked} onClick={go}>
            {action}
          </Button>
        </>
      }
    >
      {loading.data ? (
        children
      ) : loading.error ? (
        <Problem error={loading.error} retry={loading.reload} />
      ) : (
        <Loading rows={3} />
      )}
      <Problem error={act.error} />
    </Dialog>
  );
}

const NOTHING_TO_LOAD = { data: true, error: undefined, reload: () => undefined };
function RemoveComparison({ name, body }: { name: string; body: object }) {
  return (
    <Ask
      title={`Delete the comparison “${name}”?`}
      action="Delete comparison"
      said="The comparison was deleted"
      body={body}
      loading={NOTHING_TO_LOAD}
    >
      <Fate
        goes={<p>Its pictures and the differences it found.</p>}
        stays={<p>Your code, and the design in Figma.</p>}
      />
    </Ask>
  );
}

function RemoveRun({ id, name, live }: { id: string; name: string; live: boolean }) {
  const about = useLoad(id, () => get<ReturnType<typeof aboutRun>>(`/api/removal?run=${encodeURIComponent(id)}`));
  const d = about.data;
  return (
    <Ask
      title={`Delete the workflow “${name}”?`}
      action={live ? 'Stop and delete' : 'Delete workflow'}
      said="The workflow was deleted"
      body={{ run: id }}
      loading={about}
    >
      {d && (
        <>
          {live && <p>It is still working. It stops at its next safe point, and is deleted then.</p>}
          {d.agent?.connected && (
            <p>The agent is not stopped by this. If it goes on with the design, that appears as a new workflow.</p>
          )}
          <Fate
            goes={
              <p>
                {d.agent ? 'Its log and what the agent said' : 'Its log, plan and decisions'}
                {d.comparisons > 0 &&
                  `, and ${many(d.comparisons, 'comparison')} with ${d.comparisons === 1 ? 'its' : 'their'} pictures`}
                .
              </p>
            }
            stays={
              <>
                <p>
                  {d.agent
                    ? 'The code, as it is now.'
                    : d.files.length
                      ? `The code it wrote.${d.undoable ? ' Trueframe can no longer undo it afterwards. To take it back, use “Undo everything” first.' : ''}`
                      : 'Your project, as it is now.'}
                  {d.baselines > 0 && ' Pictures that baselines use are kept too.'}
                </p>
                {d.files.length > 0 && (
                  <ul className="paths">
                    {d.files.slice(0, 5).map((f) => (
                      <li key={f}>
                        <Path of={f} />
                      </li>
                    ))}
                    {d.files.length > 5 && <li>and {d.files.length - 5} more</li>}
                  </ul>
                )}
              </>
            }
          />
        </>
      )}
    </Ask>
  );
}

function RemoveDesign({ id, name }: { id: string; name: string }) {
  const about = useLoad(id, () => get<ReturnType<typeof aboutDesign>>(`/api/removal?design=${encodeURIComponent(id)}`));
  const [work, setWork] = useState(false);
  const d = about.data;
  const made =
    d &&
    list([d.workflows > 0 && many(d.workflows, 'workflow'), d.comparisons > 0 && many(d.comparisons, 'comparison')]);
  return (
    <Ask
      title={`Delete the design “${name}”?`}
      action="Delete design"
      said="The design was deleted"
      body={{ design: id, work }}
      loading={about}
    >
      {d && (
        <>
          <Fate
            goes={
              <p>
                What Trueframe read and drew of it, in every version{work && made ? `, and ${made} made from it` : ''}.
              </p>
            }
            stays={
              <p>
                The design in Figma, and the code in your project.
                {made && !work ? ` Also ${made} made from it, with all pictures.` : ''}
              </p>
            }
          />
          {made && (
            <Switch
              label={`Also delete ${made}`}
              hint={
                d.running
                  ? 'One that is still working is stopped first.'
                  : 'The code stays, and can no longer be undone.'
              }
              checked={work}
              onChange={setWork}
            />
          )}
        </>
      )}
    </Ask>
  );
}

const HOW = [
  {
    value: 'list',
    label: 'Take it off the list',
    detail: 'Its data stays in its folder. Open the folder again to go on.',
  },
  {
    value: 'data',
    label: 'Delete its data too',
    detail: 'Everything Trueframe stored about it. This cannot be undone.',
  },
] as const;
function RemoveProject({ root, name }: { root: string; name: string }) {
  const about = useLoad(root, () =>
    get<ReturnType<typeof aboutProject> & { open: boolean }>(`/api/removal?project=${encodeURIComponent(root)}`),
  );
  const [how, setHow] = useState<(typeof HOW)[number]['value']>('list');
  const d = about.data;
  const all = d?.dataDir && how === 'data';
  return (
    <Ask
      title={`Delete the project “${name}”?`}
      action={all ? 'Delete project and data' : 'Take off the list'}
      said={all ? 'The project and its data were deleted' : 'The project was taken off the list'}
      body={{ project: root, data: !!all }}
      loading={about}
      blocked={!!all && d.running > 0}
    >
      {d && (
        <>
          <p className="soft">
            <Path of={root} />
          </p>
          {d.dataDir && <Cards label="How" options={HOW} value={how} onChange={setHow} />}
          {all ? (
            <Fate
              goes={
                <p>
                  {list([
                    d.designs > 0 && many(d.designs, 'design'),
                    d.workflows > 0 && many(d.workflows, 'workflow'),
                    d.comparisons > 0 && many(d.comparisons, 'comparison'),
                    d.baselines > 0 && many(d.baselines, 'approved baseline'),
                    d.links > 0 && many(d.links, 'component link'),
                    'its settings here',
                    d.keys && 'the keys entered for it',
                  ])}
                  , {bytes(d.bytes)} in <code>.trueframe</code>.
                </p>
              }
              stays={
                <p>
                  All of your code, also what Trueframe wrote, and <code>trueframe.config.json</code>.
                </p>
              }
            />
          ) : (
            <Fate goes={<p>Its place in the list of projects.</p>} stays={<p>Your code, and all of its data.</p>} />
          )}
          {all && d.running > 0 && (
            <p className="field-error">
              <Icon name="warn" size={14} />
              {d.running === 1 ? 'A workflow is' : `${d.running} workflows are`} still working in it. Stop{' '}
              {d.running === 1 ? 'it' : 'them'} first.
            </p>
          )}
          {d.open && <p className="field-hint">It is open now. You choose another project afterwards.</p>}
        </>
      )}
    </Ask>
  );
}
