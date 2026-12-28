import type { LeftOut } from '@pixelforge/shared-types';

import { tool, useLoad } from './api.ts';
import { Icon } from './icons.tsx';
import { Section } from './ui.tsx';

/** What of a frame only shows it on a device. */
export interface DeviceParts {
  rule: 'leave-out' | 'build';
  screen: { id: string; name: string };
  around: { nodeId: string; name: string; why: string; confidence: number } | null;
  severalScreens: { id: string; name: string }[];
  leftOut: LeftOut[];
  layers: string[];
  corners?: string;
}
export const useDevice = (designId: string | null, frameId: string | null) =>
  useLoad<DeviceParts>(designId && frameId ? `device ${designId} ${frameId}` : null, () =>
    tool<DeviceParts>('design_get_device_parts', { design: designId, nodeId: frameId }),
  );

/** The layers that are not built, each with the part it belongs to. Rows are in the order of the tree. */
export type NotBuilt = ReadonlyMap<string, LeftOut | null>;
export function notBuilt(rows: { id: string; depth: number }[], d: DeviceParts | undefined): NotBuilt {
  const out = new Map<string, LeftOut | null>(d?.layers.map((id) => [id, null]));
  if (!d) return out;
  /** The first row after a layer and all that is in it. */
  const after = (i: number) => {
    let end = i + 1;
    while (end < rows.length && rows[end]!.depth > rows[i]!.depth) end++;
    return end;
  };
  const at = new Map(rows.map((r, i) => [r.id, i]));
  for (const part of d.leftOut)
    for (const id of part.nodeIds) {
      const i = at.get(id);
      if (i !== undefined) for (const r of rows.slice(i, after(i))) out.set(r.id, part);
    }
  const screen = d.around ? at.get(d.screen.id) : undefined;
  if (screen === undefined) return out;
  // What holds the screen is not left out as a whole, so only what stands beside it is marked.
  const holds = new Set<number>();
  for (let i = screen, depth = Infinity; i >= 0; i--)
    if (rows[i]!.depth < depth) {
      holds.add(i);
      depth = rows[i]!.depth;
    }
  const end = after(screen);
  rows.forEach((r, i) => {
    if ((i < screen || i >= end) && !holds.has(i) && !out.has(r.id)) out.set(r.id, null);
  });
  return out;
}

const sure = (confidence: number) => (confidence < 0.8 ? ' Not certain.' : '');
/** Why a layer is not built. For the frame itself: all that is left out of it. */
export function DeviceOf({
  of: d,
  nodeId,
  whole,
  apart,
  onSelect,
}: {
  of: DeviceParts;
  nodeId: string;
  whole: boolean;
  apart: NotBuilt;
  onSelect: (id: string) => void;
}) {
  const part = whole ? null : apart.get(nodeId);
  const mine = whole ? d.leftOut : part ? [part] : [];
  const several = whole && d.severalScreens.length > 0;
  if (!whole && !apart.has(nodeId)) return null;
  if (whole && !mine.length && !d.around && !d.corners && !several) return null;
  const go = (id: string, name: string) => (
    <button type="button" className="link" dir="auto" onClick={() => onSelect(id)}>
      {name}
    </button>
  );
  return (
    <Section title={several && !mine.length ? 'Screens on devices' : 'Not built'}>
      <ul className="notes">
        {whole && d.around && (
          <li>
            Only the screen {go(d.screen.id, d.screen.name)} is built, not the device around it
            <small className="why">
              Because {d.around.why}.{sure(d.around.confidence)}
            </small>
          </li>
        )}
        {mine.map((p) => (
          <li key={p.nodeIds[0]}>
            {whole ? go(p.nodeIds[0]!, p.name) : null}
            {whole
              ? `: ${p.what}`
              : `${p.nodeIds.includes(nodeId) ? 'This is' : 'Part of'} the ${p.what}. The device draws it, not the page.`}
            <small className="why">
              Recognised by {p.recognisedBy}.{sure(p.confidence)}
              {p.room ? ` The page keeps ${p.room.replace(/,.*/, '')} clear for it.` : ''}
            </small>
          </li>
        ))}
        {!whole && !mine.length && (
          <li>It only shows the device around the screen {go(d.screen.id, d.screen.name)}.</li>
        )}
        {whole && d.corners && <li>Corners {d.corners}</li>}
        {several && (
          <li>
            All of it is built, the devices too. To build one screen, open it:
            {d.severalScreens.map((s) => (
              <span key={s.id}> {go(s.id, s.name)}</span>
            ))}
          </li>
        )}
      </ul>
      {(mine.length > 0 || d.around) && (
        <p className="field-hint">
          <Icon name="info" size={12} />
          <span>
            If this belongs to your design, have it built in the <a href="#/settings/comparison">settings</a>.
          </span>
        </p>
      )}
    </Section>
  );
}
