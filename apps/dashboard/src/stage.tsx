import type { Rect } from '@pixelforge/shared-types';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';

import { Button, Segmented, Select } from './controls.tsx';

export interface Box {
  id: string;
  rect: Rect;
  label?: string;
  tone?: 'node' | 'dom' | 'bad';
}
export interface PixelReadout {
  x: number;
  y: number;
  values: Record<string, string | null>;
}
export interface RegionStats {
  rect: Rect;
  differentPercent: number;
  meanAbsoluteError: number;
}

/** Decoded pixels of an image, for reading exact colours. */
export function usePixels(url: string | null): ImageData | null {
  const [read, set] = useState<{ url: string; data: ImageData } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    const img = new Image();
    img.src = url;
    img
      .decode()
      .then(() => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext('2d', { willReadFrequently: true });
        if (!live || !g) return;
        g.drawImage(img, 0, 0);
        set({ url, data: g.getImageData(0, 0, c.width, c.height) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [url]);
  return read?.url === url ? read.data : null;
}
export function pixelAt(d: ImageData | null, x: number, y: number): string | null {
  if (!d || x < 0 || y < 0 || x >= d.width || y >= d.height) return null;
  const i = (y * d.width + x) * 4;
  return `#${[0, 1, 2].map((k) => d.data[i + k]!.toString(16).padStart(2, '0')).join('')}`;
}
/** Exact differences inside a rectangle. Simple channel arithmetic, unlike the perceptual metrics of the report. */
export function compareRegion(a: ImageData | null, b: ImageData | null, r: Rect): RegionStats | null {
  if (!a || !b) return null;
  const [x0, y0] = [Math.max(0, Math.floor(r.x)), Math.max(0, Math.floor(r.y))];
  const [x1, y1] = [
    Math.min(a.width, b.width, Math.ceil(r.x + r.width)),
    Math.min(a.height, b.height, Math.ceil(r.y + r.height)),
  ];
  let [n, different, sum] = [0, 0, 0];
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const [i, j] = [(y * a.width + x) * 4, (y * b.width + x) * 4];
      let d = 0;
      for (let k = 0; k < 3; k++) d += Math.abs(a.data[i + k]! - b.data[j + k]!);
      n++;
      sum += d / 3;
      if (d) different++;
    }
  return n
    ? {
        rect: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
        differentPercent: (100 * different) / n,
        meanAbsoluteError: sum / n,
      }
    : null;
}

const inside = (r: Rect, x: number, y: number) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
/** Where something of this length may start so that 40 px of it stay in view. */
const keep = (at: number, length: number, room: number) => Math.min(room - 40, Math.max(40 - length, at));
type Mode = 'select' | 'pan' | 'region';
const MODES = [
  { value: 'select', label: 'Select', icon: 'cursor' },
  { value: 'pan', label: 'Move the picture', icon: 'hand' },
  { value: 'region', label: 'Measure an area', icon: 'measure' },
] as const;
const ZOOMS = [
  { value: 'fit', label: 'Fit all' },
  { value: 'width', label: 'Fit width' },
  { value: '0.5', label: '50%' },
  { value: '1', label: '100%' },
  { value: '2', label: '200%' },
  { value: '4', label: '400%' },
];
/** Room around a fitted picture, enough for the label of a box at its edge. */
const EDGE = 24;

/** Pictures on top of each other with zoom, pan, boxes and region selection. All coordinates are image pixels. */
export function Stage({
  layers,
  active,
  size,
  boxes,
  marked,
  selected,
  showAll = false,
  onSelect,
  onPixel,
  onRegion,
  region,
  toolbar,
}: {
  layers: { id: string; url: string; label: string }[];
  active: string;
  size: { width: number; height: number };
  boxes: Box[];
  marked?: Box[];
  selected: string | null;
  showAll?: boolean;
  onSelect: (id: string | null) => void;
  onPixel?: (p: { x: number; y: number } | null) => void;
  onRegion?: (r: Rect | null) => void;
  region?: Rect | null;
  toolbar?: ReactNode;
}) {
  const view = useRef<HTMLDivElement>(null);
  const [t, setT] = useState({ x: 0, y: 0, k: 1 });
  const [mode, setMode] = useState<Mode>('select');
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<{
    x: number;
    y: number;
    tx: number;
    ty: number;
    start: { x: number; y: number };
    moved: boolean;
    pan: boolean;
  } | null>(null);
  const [draft, setDraft] = useState<Rect | null>(null);

  const [broken, setBroken] = useState(false);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  /** How the picture follows the size of its frame, until someone zooms or moves it. */
  const follow = useRef<'fit' | 'width' | null>('fit');

  const fit = useCallback(
    (how: 'fit' | 'width' = 'fit') => {
      const v = view.current;
      if (!v || !size.width) return;
      follow.current = how;
      const wide = (v.clientWidth - 2 * EDGE) / size.width;
      const k = Math.max(
        0.02,
        Math.min(how === 'fit' ? Math.min(wide, (v.clientHeight - 2 * EDGE) / size.height) : wide, 4),
      );
      setT({
        k,
        x: (v.clientWidth - size.width * k) / 2,
        y: how === 'fit' ? (v.clientHeight - size.height * k) / 2 : EDGE,
      });
    },
    [size.width, size.height],
  );
  useLayoutEffect(() => {
    fit();
    const o = new ResizeObserver(() => {
      if (follow.current) fit(follow.current);
    });
    o.observe(view.current!);
    return () => o.disconnect();
  }, [fit]);
  /** Some of the picture always stays in view, so that it cannot get lost. */
  const put = useCallback(
    (f: (c: { x: number; y: number; k: number }) => { x: number; y: number; k: number }) => {
      follow.current = null;
      setT((c) => {
        const [v, n] = [view.current!, f(c)];
        return {
          k: n.k,
          x: keep(n.x, size.width * n.k, v.clientWidth),
          y: keep(n.y, size.height * n.k, v.clientHeight),
        };
      });
    },
    [size.width, size.height],
  );
  const zoom = useCallback(
    (f: number, at?: { x: number; y: number }) =>
      put((c) => {
        const v = view.current!;
        const p = at ?? { x: v.clientWidth / 2, y: v.clientHeight / 2 };
        const k = Math.min(32, Math.max(0.02, c.k * f));
        return { k, x: p.x - ((p.x - c.x) * k) / c.k, y: p.y - ((p.y - c.y) * k) / c.k };
      }),
    [put],
  );
  useEffect(() => {
    const v = view.current!;
    // Not passive, because the page must not scroll or zoom along.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = v.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY / 200), { x: e.clientX - b.left, y: e.clientY - b.top });
      else
        put((c) => ({
          ...c,
          x: c.x - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX),
          y: c.y - (e.shiftKey && !e.deltaX ? 0 : e.deltaY),
        }));
    };
    v.addEventListener('wheel', wheel, { passive: false });
    return () => v.removeEventListener('wheel', wheel);
  }, [zoom, put]);

  const at = (e: { clientX: number; clientY: number }) => {
    const b = view.current!.getBoundingClientRect();
    return { x: (e.clientX - b.left - t.x) / t.k, y: (e.clientY - b.top - t.y) / t.k };
  };
  // The smallest box under the pointer is the one that was meant; of equal ones, the one painted last.
  const bySize = useMemo(
    () => boxes.toReversed().toSorted((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height),
    [boxes],
  );
  const hit = (p: { x: number; y: number }) => bySize.find((b) => inside(b.rect, p.x, p.y))?.id ?? null;
  const down = (e: PointerEvent) => {
    if (e.button > 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size > 1) {
      drag.current = null;
      setDraft(null);
      return;
    }
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      tx: t.x,
      ty: t.y,
      start: at(e),
      moved: false,
      pan: mode === 'pan' || e.button === 1,
    };
  };
  const move = (e: PointerEvent) => {
    const p = at(e);
    const old = fingers.current.get(e.pointerId);
    if (old && fingers.current.size === 2) {
      // Two fingers: zoom around the one that rests.
      const other = [...fingers.current].find(([i]) => i !== e.pointerId)![1];
      const b = view.current!.getBoundingClientRect();
      const [was, is] = [
        Math.hypot(old.x - other.x, old.y - other.y),
        Math.hypot(e.clientX - other.x, e.clientY - other.y),
      ];
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (was > 0) zoom(is / was, { x: other.x - b.left, y: other.y - b.top });
      return;
    }
    onPixel?.(
      p.x >= 0 && p.y >= 0 && p.x < size.width && p.y < size.height ? { x: Math.floor(p.x), y: Math.floor(p.y) } : null,
    );
    const d = drag.current;
    if (!d) {
      setHover(mode === 'select' ? hit(p) : null);
      return;
    }
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 3) d.moved = true;
    if (!d.moved) return;
    if (mode === 'region' && !d.pan)
      setDraft({
        x: Math.min(d.start.x, p.x),
        y: Math.min(d.start.y, p.y),
        width: Math.abs(p.x - d.start.x),
        height: Math.abs(p.y - d.start.y),
      });
    else put((c) => ({ ...c, x: d.tx + e.clientX - d.x, y: d.ty + e.clientY - d.y }));
  };
  const up = (e: PointerEvent) => {
    fingers.current.delete(e.pointerId);
    const d = drag.current;
    drag.current = null;
    if (!d || d.pan) return;
    if (mode === 'region') {
      onRegion?.(d.moved ? draft : null);
      setDraft(null);
    } else if (!d.moved && mode === 'select') onSelect(hit(at(e)));
  };
  const outline = (b: Box, cls: string) => (
    <div
      key={`${cls}${b.id}`}
      className={`box ${cls} ${b.tone ?? 'node'}`}
      style={{ left: b.rect.x * t.k, top: b.rect.y * t.k, width: b.rect.width * t.k, height: b.rect.height * t.k }}
    >
      {b.label && cls !== 'all' && <span>{b.label}</span>}
    </div>
  );
  const shown = boxes.find((b) => b.id === selected);
  const over = hover !== selected ? boxes.find((b) => b.id === hover) : undefined;
  const area = draft ?? region;

  return (
    <div className="stage">
      <div className="bar" role="toolbar" aria-label="View">
        {toolbar}
        <Segmented
          label="What dragging and clicking does"
          iconOnly
          options={onRegion ? MODES : MODES.slice(0, 2)}
          value={mode}
          onChange={setMode}
        />
        <span className="zoom">
          <Button kind="ghost" small icon="minus" tip="Zoom out" onClick={() => zoom(1 / 1.5)} />
          <Select
            label="Zoom"
            hideLabel
            small
            options={ZOOMS}
            value={`${Math.round(t.k * 100)}%`}
            onChange={(v) => {
              if (v === 'fit' || v === 'width') fit(v);
              else zoom(Number(v) / t.k);
            }}
          />
          <Button kind="ghost" small icon="plus" tip="Zoom in" onClick={() => zoom(1.5)} />
        </span>
      </div>
      {/* The only thing with this role: it is moved and zoomed with pointer and keys. */}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={view}
        role="application"
        className={`view ${mode}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={() => {
          setHover(null);
          onPixel?.(null);
        }}
        tabIndex={0}
        aria-label="Preview. Use + and − to zoom and the arrow keys to move."
        onKeyDown={(e) => {
          const step = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[e.key];
          if (step) {
            e.preventDefault();
            put((c) => ({ ...c, x: c.x + step[0]!, y: c.y + step[1]! }));
          }
          if (e.key === '+' || e.key === '=') zoom(1.5);
          if (e.key === '-') zoom(1 / 1.5);
          if (e.key === '0') fit();
          if (e.key === 'Escape') onSelect(null);
        }}
      >
        <div
          className="paper"
          style={{ transform: `translate(${t.x}px, ${t.y}px)`, width: size.width * t.k, height: size.height * t.k }}
        >
          {layers.map((l) => (
            <img
              key={l.id}
              src={l.url}
              alt={l.label}
              draggable={false}
              onError={() => setBroken(true)}
              className={t.k >= 2 ? 'crisp' : ''}
              style={{ visibility: l.id === active ? 'visible' : 'hidden' }}
            />
          ))}
          {showAll && boxes.map((b) => outline(b, 'all'))}
          {marked?.map((b) => outline(b, 'marked'))}
          {over && outline(over, 'hover')}
          {shown && outline(shown, 'selected')}
          {area && outline({ id: 'area', rect: area }, 'area')}
        </div>
        {broken && <p className="broken">A picture could not be loaded. It may have been removed from the store.</p>}
      </div>
    </div>
  );
}
