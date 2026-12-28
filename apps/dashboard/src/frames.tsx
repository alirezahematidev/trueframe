import type { Page as Paged, Row } from '@pixelforge/shared-types';
import { useState } from 'react';

import { tool } from './api.ts';
import { SearchField } from './controls.tsx';
import { Icon } from './icons.tsx';
import { Empty } from './ui.tsx';

const HOLDS = new Set(['DOCUMENT', 'CANVAS', 'SECTION']);
/** A page or a whole file. It has no picture and cannot be built; the frames on it can. */
export const isWhole = (r: Row | undefined) => r?.type === 'DOCUMENT' || r?.type === 'CANVAS';

export interface Choice {
  /** Opens this frame, as the `design` of any tool. */
  design: string;
  name: string;
  /** The page or section it lies in. */
  place: string;
  size: string;
}
/** The frames on a page, also those inside its sections. */
export function framesOf(rows: Row[], designId: string): Choice[] {
  const up: Row[] = [];
  return rows.flatMap((r) => {
    while (up.length && up.at(-1)!.depth >= r.depth) up.pop();
    const parent = up.at(-1);
    up.push(r);
    if (!parent || !HOLDS.has(parent.type) || HOLDS.has(r.type) || !r.bounds || r.hidden) return [];
    return [
      {
        design: designId.replace(/\/.*$/, `/${r.id}`),
        name: r.name,
        place: parent.name,
        size: `${Math.round(r.bounds.width)} × ${Math.round(r.bounds.height)}`,
      },
    ];
  });
}
/** What to choose from where a link names no frame. `null` if it does. */
export async function framesIn(design: string): Promise<Choice[] | null> {
  const r = await tool<Paged<Row> & { designId: string }>('figma_get_node_tree', { design, maxDepth: 3, limit: 200 });
  return isWhole(r.items[0]) ? framesOf(r.items, r.designId) : null;
}

export function FrameChoice({
  frames,
  to,
  onPick,
}: {
  frames: Choice[];
  /** Where a frame leads, or what choosing it does. */
  to?: (design: string) => string;
  onPick?: (design: string) => void;
}) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q ? frames.filter((f) => `${f.name} ${f.place}`.toLowerCase().includes(q)) : frames;
  const places = [...new Set(shown.map((f) => f.place))];
  if (!frames.length) return <Empty>There are no frames here. Select one in Figma and copy its link.</Empty>;
  return (
    <div className="frames">
      {frames.length > 10 && (
        <SearchField label="Search frames" placeholder="Search frames" value={query} onChange={setQuery} />
      )}
      {places.map((place) => (
        <section key={place}>
          {(places.length > 1 || frames.some((f) => f.place !== place)) && <h3 dir="auto">{place}</h3>}
          <ul className="list">
            {shown
              .filter((f) => f.place === place)
              .map((f) => (
                <li className="row" key={f.design}>
                  <Icon name="frame" />
                  {to ? (
                    <a className="cover" dir="auto" href={to(f.design)} data-tip={f.name} data-tip-cut="">
                      {f.name}
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="cover"
                      dir="auto"
                      onClick={() => onPick?.(f.design)}
                      data-tip={f.name}
                      data-tip-cut=""
                    >
                      {f.name}
                    </button>
                  )}
                  <span className="soft">{f.size}</span>
                </li>
              ))}
          </ul>
        </section>
      ))}
      {!shown.length && <Empty>No frame matches.</Empty>}
    </div>
  );
}
