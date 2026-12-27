import { useState } from 'react';

export interface Point {
  x: number;
  y: number | null;
  label: string;
}
const [W, H, L, R, T, B] = [260, 110, 44, 14, 12, 20];

/** One measure over the comparisons of a session. Each measure has its own chart, because their scales differ. */
export function History({
  title,
  points,
  limit,
  format,
  current,
  better,
}: {
  title: string;
  points: Point[];
  limit: number | null;
  format: (v: number) => string;
  current: number | null;
  better: 'lower' | 'higher';
}) {
  const [at, setAt] = useState<number | null>(null);
  const known = points.filter((p): p is Point & { y: number } => p.y !== null);
  if (!known.length)
    return (
      <figure className="history">
        <figcaption>{title}</figcaption>
        <p className="empty">not measured</p>
      </figure>
    );
  const values = [...known.map((p) => p.y), ...(limit === null ? [] : [limit])];
  let [lo, hi] = [Math.min(...values), Math.max(...values)];
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.12;
  [lo, hi] = [
    better === 'lower' ? Math.max(0, lo - pad) : lo - pad,
    better === 'higher' ? Math.min(1, hi + pad) : hi + pad,
  ];
  if (hi === lo) hi = lo + 1;
  const [x0, x1] = [points[0]!.x, points.at(-1)!.x];
  const px = (x: number) => (x1 === x0 ? (L + W - R) / 2 : L + ((x - x0) / (x1 - x0)) * (W - L - R));
  const py = (y: number) => T + (1 - (y - lo) / (hi - lo)) * (H - T - B);
  const near = at === null ? null : known.reduce((a, b) => (Math.abs(px(b.x) - at) < Math.abs(px(a.x) - at) ? b : a));
  const last = known.at(-1)!;
  return (
    <figure className="history">
      <figcaption>
        {title}
        <b>{format((near ?? last).y)}</b>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${title}: ${known.map((p) => format(p.y)).join(', ')}`}
        onPointerMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          setAt(((e.clientX - b.left) / b.width) * W);
        }}
        onPointerLeave={() => setAt(null)}
      >
        <line className="axis" x1={L} x2={W - R} y1={H - B} y2={H - B} />
        {limit !== null && (
          <>
            <line className="limit" x1={L} x2={W - R} y1={py(limit)} y2={py(limit)} />
            <text x={L - 5} y={py(limit) + 3} textAnchor="end">
              {format(limit)}
            </text>
          </>
        )}
        <polyline className="series" points={known.map((p) => `${px(p.x)},${py(p.y)}`).join(' ')} />
        {known.map((p) => (
          <circle
            key={p.x}
            className={p.x === current ? 'dot current' : 'dot'}
            cx={px(p.x)}
            cy={py(p.y)}
            r={p.x === near?.x || p.x === current ? 5 : 4}
          />
        ))}
        {near && <line className="cross" x1={px(near.x)} x2={px(near.x)} y1={T} y2={H - B} />}
        <text x={px(x0)} y={H - 6} textAnchor={x0 === x1 ? 'middle' : 'start'}>
          {x0}
        </text>
        {x0 !== x1 && (
          <text x={px(x1)} y={H - 6} textAnchor="end">
            {x1}
          </text>
        )}
      </svg>
      <p className="tip">
        {near ? near.label : limit === null ? 'no limit' : `limit ${format(limit)}, ${better} is better`}
      </p>
    </figure>
  );
}
