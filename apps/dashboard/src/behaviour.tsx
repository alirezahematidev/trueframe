import type {
  Annotation,
  Behaviour,
  BehaviourCheck,
  BehaviourNode,
  Interaction,
  Motion,
} from '@pixelforge/shared-types';
import type { ReactNode } from 'react';

import { all, useLoad } from './api.ts';
import { Button, Disclosure } from './controls.tsx';
import { Icon } from './icons.tsx';
import { actionWords, triggerWords, viaWords } from './play.ts';
import { Card, Facts, Section, Status } from './ui.tsx';

interface Source {
  source: string;
  status: string;
  detail: string;
}
type Noted = Omit<BehaviourNode, 'interactions' | 'motion'>;
type Acting = Omit<BehaviourNode, 'annotations'>;
export interface FrameBehaviour {
  notes: Noted[];
  acting: Acting[];
  destinations: Record<string, { name: string } | undefined>;
  /** What PixelForge knows of animations and variable names, and from where. */
  motion: Source | null;
}
/** Notes, prototype and animations of everything in a frame. */
export const useBehaviour = (designId: string | null, frameId: string | null) =>
  useLoad<FrameBehaviour>(designId && frameId ? `behaviour ${designId} ${frameId}` : null, async () => {
    const at = { design: designId, nodeId: frameId };
    const [notes, acting] = await Promise.all([
      all<Noted>('design_get_annotations', at),
      all<Acting>('design_get_prototype', at),
    ]);
    return {
      notes: notes.items,
      acting: acting.items,
      destinations: (acting.first['destinations'] ?? {}) as FrameBehaviour['destinations'],
      motion: (acting.first['motionSource'] ?? null) as Source | null,
    };
  });

/** How animations and names of variables come to be known, when they are not. */
export const HowToRead = ({ what }: { what: string }) => (
  <>
    Figma’s web API does not tell {what}. Open this file in the Figma desktop app with its MCP server on and load this
    page again, or send the frame with the <a href="#/settings/figma">PixelForge plugin</a>.
  </>
);
export const unread = (b: FrameBehaviour | undefined): string | null =>
  b && b.motion?.status !== 'ok' && !b.acting.some((n) => n.motion) ? 'which animations a frame has' : null;

const Layer = ({ of, onSelect }: { of: { id: string; name: string; hidden: boolean }; onSelect: Select }) => (
  <button type="button" className="link" dir="auto" onClick={() => onSelect(of.id)}>
    {of.name}
    {of.hidden ? ' (hidden)' : ''}
  </button>
);
type Select = (id: string) => void;

const Note = ({ of: a }: { of: Annotation }) => (
  <>
    {a.label && (
      <p className="said-by" dir="auto">
        {a.label}
      </p>
    )}
    {(a.category || a.properties.length > 0) && (
      <small>
        {[a.category, a.properties.length && `about ${a.properties.join(', ')}`].filter(Boolean).join(' · ')}
      </small>
    )}
  </>
);
const Reaction = ({ of: i, destinations }: { of: Interaction; destinations: FrameBehaviour['destinations'] }) => (
  <p>
    {triggerWords(i)}:{' '}
    {i.actions.length
      ? i.actions
          .map((a) => {
            const via = viaWords(a.transition);
            return `${actionWords(a, a.destinationId && destinations[a.destinationId]?.name)}${via ? ` (${via})` : ''}`;
          })
          .join(', then ')
      : 'nothing is set'}
  </p>
);
const LOOPS: Record<string, string> = { loop: 'again and again', boomerang: 'back and forth', once: 'once' };
const Movement = ({ of: m }: { of: Motion }) => (
  <>
    <Facts
      of={{
        duration: `${Math.round(m.durationMs)} ms, ${m.loop ? LOOPS[m.loop] : 'how it repeats is not known'}`,
        ...Object.fromEntries(m.tracks.map((t) => [t.property, t.keyframes.map((k) => k.value).join(' → ')])),
        'turns around': m.transformOrigin,
        'read from': m.source,
      }}
    />
    {m.notRead.length > 0 && <p className="field-hint">CSS cannot animate: {m.notRead.join(', ')}</p>}
  </>
);

/** What designers wrote on a layer and what it does. For the frame itself: of everything in it. */
export function BehaviourOf({
  of: b,
  nodeId,
  whole,
  onSelect,
  onPlay,
}: {
  of: FrameBehaviour;
  nodeId: string;
  whole: boolean;
  onSelect: Select;
  onPlay: (() => void) | null;
}) {
  const mine = <T extends { id: string }>(list: T[]) => (whole ? list : list.filter((n) => n.id === nodeId));
  const [notes, reacting, moving] = [
    mine(b.notes),
    mine(b.acting).filter((n) => n.interactions.length),
    mine(b.acting).filter((n) => n.motion),
  ];
  const list = <T extends { id: string; name: string; hidden: boolean }>(of: T[], show: (n: T) => ReactNode) => (
    <ul className="notes">
      {of.map((n) => (
        <li key={n.id}>
          {whole && <Layer of={n} onSelect={onSelect} />}
          {show(n)}
        </li>
      ))}
    </ul>
  );
  const why = whole ? unread(b) : null;
  const play = onPlay && (
    <Button small icon="play" onClick={onPlay}>
      Play it
    </Button>
  );
  return (
    <>
      {notes.length > 0 && (
        <Section title={`Notes of the designers (${notes.reduce((s, n) => s + n.annotations.length, 0)})`}>
          {list(notes, (n) =>
            n.annotations.map((a) => <Note key={`${a.label} ${a.category} ${a.properties.join()}`} of={a} />),
          )}
        </Section>
      )}
      {reacting.length > 0 && (
        <Section title={`Prototype (${reacting.reduce((s, n) => s + n.interactions.length, 0)})`}>
          {list(reacting, (n) =>
            n.interactions.map((i) => (
              <Reaction key={JSON.stringify([i.trigger, i.delayMs, i.actions])} of={i} destinations={b.destinations} />
            )),
          )}
          {play}
        </Section>
      )}
      {moving.length > 0 && (
        <Section title={whole ? `Animations (${moving.length})` : 'Animation'}>
          {list(moving, (n) => (
            <Movement of={n.motion!} />
          ))}
          {!reacting.length && play}
        </Section>
      )}
      {why && (
        <p className="field-hint">
          <Icon name="info" size={13} />
          <span>
            <HowToRead what={why} />
          </span>
        </p>
      )}
    </>
  );
}

const VERDICTS: Record<BehaviourCheck['status'] | 'untried' | 'left', [string, string]> = {
  fail: ['fail', 'differs'],
  'not-implemented': ['incomplete', 'not in the code'],
  left: ['incomplete', 'not in the code'],
  'not-checked': ['inconclusive', 'not checked'],
  untried: ['inconclusive', 'not tried'],
  pass: ['pass', 'works'],
};
const ORDER = Object.keys(VERDICTS);
type Tried = Pick<Behaviour, 'nodeId' | 'name' | 'trigger' | 'action' | 'to'> & {
  verdict: keyof typeof VERDICTS;
  detail: string;
  differences: BehaviourCheck['differences'];
};
const Attempt = ({ of: t }: { of: Tried }) => (
  <li>
    <div>
      <b dir="auto">{t.name}</b>
      <Status value={VERDICTS[t.verdict][0]} label={VERDICTS[t.verdict][1]} />
    </div>
    <p>
      {t.trigger === 'animation' || t.action === 'animation'
        ? 'Animation'
        : `${triggerWords({ trigger: t.trigger })}: ${actionWords({ kind: t.action, ...(t.to ? { url: t.to } : {}) }, t.to)}`}
    </p>
    <small>{t.detail.charAt(0).toUpperCase() + t.detail.slice(1)}</small>
    {t.differences.length > 0 && (
      <Disclosure small title={t.differences.length === 1 ? 'What differs' : `${t.differences.length} differences`}>
        <ul className="paths">
          {t.differences.map((d) => (
            <li key={`${d.nodeId} ${d.property}`}>
              {d.property}: {d.actual || 'nothing'}, designed as {d.expected || 'nothing'}
            </li>
          ))}
        </ul>
      </Disclosure>
    )}
  </li>
);
/** What became of the prototype and the animations: written or not, and what a browser said to it. */
export function Attempts({ written, checks }: { written: Behaviour[]; checks: BehaviourCheck[] | null }) {
  const tried: Tried[] = checks
    ? checks.map((c) => ({ ...c, verdict: c.status }))
    : written.map((b) => ({
        ...b,
        verdict: b.outcome === 'left' ? 'left' : 'untried',
        detail: b.how,
        differences: [],
      }));
  if (!tried.length) return null;
  const list = (of: Tried[]) => (
    <ul className="left">
      {of.map((t) => (
        <Attempt key={`${t.nodeId} ${t.trigger} ${t.action} ${t.to}`} of={t} />
      ))}
    </ul>
  );
  const works = tried.filter((t) => t.verdict === 'pass');
  const rest = tried
    .filter((t) => t.verdict !== 'pass')
    .toSorted((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict));
  return (
    <Card title="Prototype and animations">
      {checks && (
        <p className="soft">
          {works.length === tried.length
            ? `All ${tried.length} do in the browser what the prototype says.`
            : `${works.length} of ${tried.length} do in the browser what the prototype says.`}
        </p>
      )}
      {rest.length > 0 && list(rest)}
      {works.length > 0 && (
        <Disclosure title={works.length === 1 ? 'The one that works' : `The ${works.length} that work`}>
          {list(works)}
        </Disclosure>
      )}
    </Card>
  );
}
