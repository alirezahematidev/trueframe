import type { Scene, ScenePart, Transition } from '@pixelforge/shared-types';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';

import { post, useLoad } from './api.ts';
import { Button, Disclosure, Select, Toggle } from './controls.tsx';
import { Icon } from './icons.tsx';
import { actionWords, moves, Play, variantIn, type Played, type Shown, type State } from './play.ts';
import { Empty, Problem } from './ui.tsx';

const SPEEDS = [
  { value: '1', label: 'Real speed' },
  { value: '0.5', label: 'Half speed' },
  { value: '0.25', label: 'Quarter speed' },
] as const;
const SIZES = [
  { value: 'width', label: 'Fit width' },
  { value: 'fit', label: 'Fit all' },
  { value: '0.5', label: '50%' },
  { value: '1', label: '100%' },
] as const;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const partUrl = (design: string, node: string) =>
  `/api/part?design=${encodeURIComponent(design)}&node=${encodeURIComponent(node)}`;
const camel = (p: string) => p.replace(/-(\w)/g, (two) => two[1]!.toUpperCase());
const parts = (p: ScenePart): ScenePart[] => [p, ...p.parts.flatMap(parts)];
/** Runs keyframes. A curve this browser does not know becomes its usual one. */
function run(el: Element, frames: Keyframe[], o: KeyframeAnimationOptions): Animation {
  try {
    return el.animate(frames, o);
  } catch {
    return el.animate(
      frames.map((f) => (f.easing ? { ...f, easing: 'ease' } : f)),
      { ...o, ...(o.easing ? { easing: 'ease' } : {}) },
    );
  }
}

interface Env {
  play: Play;
  state: State;
  design: string;
  speed: number;
  /** Off: nothing moves by itself, and what changes does so at once. */
  moving: boolean;
}

/** Plays the prototype and the animations of a frame, with Figma's own pictures of its layers. */
export function Player({
  design,
  frame,
  toolbar,
  unread,
}: {
  design: string;
  frame: string;
  toolbar: ReactNode;
  unread?: ReactNode;
}) {
  const kept = useRef(new Map<string, HTMLImageElement>());
  // Shown only when it can be drawn at once, so that nothing appears in pieces.
  const load = useCallback(
    async (nodes: string[]): Promise<Played> => {
      const r = await post<Played>('/api/play', { design, nodes });
      const urls = r.scenes.flatMap((s) => parts(s.root).flatMap((p) => (p.picture ? [partUrl(design, p.id)] : [])));
      await Promise.all(
        urls.map((u) => {
          const img = new Image();
          img.src = u;
          kept.current.set(u, img);
          return img.decode().catch(() => undefined);
        }),
      );
      return r;
    },
    [design],
  );
  const {
    data: play,
    error,
    reload,
  } = useLoad(`play ${design} ${frame}`, async () => {
    const p = new Play(frame, load);
    await p.start();
    return p;
  });
  return play ? (
    <Running play={play} design={design} toolbar={toolbar} unread={unread} />
  ) : (
    <div className="stage">
      <div className="bar" role="toolbar" aria-label="Prototype">
        {toolbar}
      </div>
      {error ? (
        <div className="pad">
          <Problem error={error} retry={reload} />
        </div>
      ) : (
        <div className="filler">
          <i className="spin" />
          Figma is drawing what the prototype needs…
        </div>
      )}
    </div>
  );
}

function Running({
  play,
  design,
  toolbar,
  unread,
}: {
  play: Play;
  design: string;
  toolbar: ReactNode;
  unread: ReactNode;
}) {
  const state = useSyncExternalStore(play.subscribe, play.get);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]['value']>('1');
  const [size, setSize] = useState<(typeof SIZES)[number]['value']>('width');
  const [moving, setMoving] = useState(() => !calm());
  const [spots, setSpots] = useState(false);
  useEffect(() => play.pace(Number(speed), moving), [play, speed, moving]);
  useEffect(() => () => play.stop(), [play]);

  const env: Env = { play, state, design, speed: Number(speed), moving };
  const base = play.scenes.get(state.stack[0]!.scene)!;
  const all = [...play.scenes.values()];
  const reacts = all.some((s) => s.hotspots.length);
  const lives = all.some((s) => parts(s.root).some((p) => p.motion));
  const notes = play.notes();
  if (!reacts && !lives)
    return (
      <div className="stage">
        <div className="bar" role="toolbar" aria-label="Prototype">
          {toolbar}
        </div>
        <Empty icon="hotspot" title="Nothing in this frame reacts or moves">
          PixelForge read no prototype connection and no animation in it. {unread}
        </Empty>
      </div>
    );
  return (
    <div className="stage">
      <div className="bar" role="toolbar" aria-label="Prototype">
        {toolbar}
        <span className="toggles">
          <Button kind="ghost" icon="back" tip="Back" disabled={!play.canGoBack} onClick={() => play.back()} />
          <Button kind="ghost" icon="restart" tip="Start again" onClick={() => play.restart()} />
          <Toggle on={spots} onChange={setSpots} icon="hotspot" tip="Show what reacts" />
          <Button
            kind="ghost"
            icon={moving ? 'pause' : 'play'}
            tip={moving ? 'Stop everything that moves by itself' : 'Let it move'}
            onClick={() => setMoving(!moving)}
          />
        </span>
        <span className="zoom selects">
          <Select label="Speed" hideLabel small options={SPEEDS} value={speed} onChange={setSpeed} />
          <Select label="Size" hideLabel small options={SIZES} value={size} onChange={setSize} />
        </span>
      </div>
      <Screen env={env} base={base} size={size} spots={spots} />
      <div className="said">
        <p role="status">
          {state.waiting ? (
            <>
              <i className="spin" />
              <span>Reading “{state.waiting}” from Figma…</span>
            </>
          ) : state.message ? (
            <>
              <Icon name={state.message.tone ?? 'info'} size={14} />
              <span dir="auto">
                {state.message.text}
                {state.message.url && (
                  <>
                    {' '}
                    <a href={state.message.url} target="_blank" rel="noreferrer noopener">
                      Open it
                    </a>
                  </>
                )}
              </span>
            </>
          ) : (
            <>
              <Icon name="info" size={14} />
              <span>
                {!reacts
                  ? moving
                    ? 'Its animations are playing. Nothing in it reacts.'
                    : 'Its animations are stopped. Nothing in it reacts.'
                  : 'Use it as you would the page. A click beside everything shows what reacts.'}
              </span>
            </>
          )}
        </p>
        {notes.length > 0 && (
          <Disclosure
            small
            title={`${notes.length === 1 ? 'One thing is' : `${notes.length} things are`} different from Figma here`}
          >
            <ul className="notes">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </Disclosure>
        )}
      </div>
    </div>
  );
}

const EDGE = 24;
function Screen({
  env,
  base,
  size,
  spots,
}: {
  env: Env;
  base: Scene;
  size: (typeof SIZES)[number]['value'];
  spots: boolean;
}) {
  const { play, state, moving, speed } = env;
  const view = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const v = view.current!;
    const read = () => setRoom({ width: v.clientWidth - 2 * EDGE, height: v.clientHeight - 2 * EDGE });
    read();
    const o = new ResizeObserver(read);
    o.observe(v);
    return () => o.disconnect();
  }, []);
  const wide = room ? room.width / base.width : 1;
  const k = Math.max(
    0.05,
    size === 'width'
      ? Math.min(1, wide)
      : size === 'fit'
        ? Math.min(1, wide, room ? room.height / base.height : 1)
        : Number(size),
  );

  // ---- pointer ----
  const paper = useRef<HTMLDivElement>(null);
  const [points, setPoints] = useState(false);
  /** The topmost layer there, and the place in it. */
  const at = (e: { clientX: number; clientY: number }) => {
    const b = paper.current!.getBoundingClientRect();
    const [x, y] = [(e.clientX - b.left) / k, (e.clientY - b.top) / k];
    const l = state.stack.findLast((s) => {
      const o = play.scenes.get(s.scene);
      return !s.at || (o && x >= s.at.x && y >= s.at.y && x < s.at.x + o.width && y < s.at.y + o.height);
    })!;
    return { key: l.key, x: x - (l.at?.x ?? 0), y: y - (l.at?.y ?? 0) };
  };
  const last = useRef<{ clientX: number; clientY: number } | null>(null);
  const away = () => {
    last.current = null;
    for (const s of state.stack) play.leave(s.key);
    setPoints(false);
  };
  const move = (e: { clientX: number; clientY: number }) => {
    last.current = { clientX: e.clientX, clientY: e.clientY };
    if (state.gone) return;
    const p = at(e);
    for (const s of state.stack) if (s.key !== p.key) play.leave(s.key);
    setPoints(play.move(p.key, p.x, p.y));
  };

  // ---- between two screens ----
  const fresh = useRef<HTMLDivElement>(null);
  const old = useRef<HTMLDivElement>(null);
  const arrive = useEffectEvent(() => play.arrived());
  // The pointer may rest on something of the new screen.
  const look = useEffectEvent(() => {
    if (last.current) move(last.current);
  });
  const screen = state.stack[0]!.key;
  const seen = useRef(screen);
  useEffect(() => {
    if (seen.current === screen) return;
    seen.current = screen;
    view.current!.scrollTop = 0;
  }, [screen]);
  const { gone } = state;
  useLayoutEffect(() => {
    if (!gone) {
      look();
      return;
    }
    if (!moving) {
      arrive();
      return;
    }
    const how = moves(gone.via);
    const o = { duration: gone.via.durationMs / speed, easing: gone.via.easing.css, fill: 'both' as const };
    const running = [
      ...(how.fresh ? [run(fresh.current!, how.fresh, o)] : []),
      ...(how.old && old.current ? [run(old.current, how.old, o)] : []),
    ];
    let live = true;
    void Promise.all(running.map((a) => a.finished)).then(
      () => {
        if (live) arrive();
      },
      () => undefined,
    );
    return () => {
      live = false;
      for (const a of running) a.cancel();
    };
  }, [gone, moving, speed]);
  const { scroll } = state;
  const bring = useEffectEvent((to: NonNullable<State['scroll']>) =>
    view.current!.scrollTo({ top: to.to.y * k, behavior: moving && to.via?.durationMs ? 'smooth' : 'instant' }),
  );
  useEffect(() => {
    if (scroll) bring(scroll);
  }, [scroll]);

  const is = <Stack key={state.stack[0]!.key} ref={fresh} env={env} of={state.stack} now spots={spots || state.hint} />;
  const was = gone && <Stack key={gone.stack[0]!.key} ref={old} env={env} of={gone.stack} now={false} spots={false} />;
  return (
    // A prototype reacts to pointer and keys wherever they are in it. What can be clicked is a button inside.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={view}
      className="view play"
      role="group"
      aria-label={`Prototype of ${base.name}`}
      // It scrolls, and its keys work only while it has the focus.
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'Tab') return;
        if (play.key(e.keyCode)) e.preventDefault();
        else if (e.key === 'Escape' && state.stack.length > 1) {
          e.preventDefault();
          play.close();
        }
      }}
    >
      <div
        ref={paper}
        className="paper"
        style={{
          width: base.width * k,
          height: base.height * k,
          marginInline: `max(${EDGE}px, calc((100% - ${base.width * k}px) / 2))`,
          cursor: points ? 'pointer' : undefined,
        }}
        onPointerMove={(e: PointerEvent) => move(e)}
        onPointerLeave={away}
        onPointerCancel={() => {
          play.cancel();
          away();
        }}
        onPointerDown={(e) => {
          if (e.button || state.gone) return;
          // Letting go beside it counts as well.
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = at(e);
          play.move(p.key, p.x, p.y);
          play.down(p.key, p.x, p.y);
        }}
        onPointerUp={(e) => {
          if (e.button || state.gone) return;
          const p = at(e);
          play.up(p.key, p.x, p.y);
          // A finger is gone when it is lifted.
          if (e.pointerType !== 'mouse') away();
        }}
      >
        <div className="scaled" style={{ width: base.width, height: base.height, scale: String(k) }}>
          {gone?.over ? [is, was] : [was, is]}
        </div>
      </div>
    </div>
  );
}

/** A screen and what is open on it. */
const Stack = ({
  env,
  of,
  now,
  spots,
  ref,
}: {
  env: Env;
  of: Shown[];
  now: boolean;
  spots: boolean;
  ref: RefObject<HTMLDivElement | null>;
}) => (
  <div ref={ref} className="screen" inert={!now}>
    {of.map((l) => (
      <Layer key={l.key} env={env} shown={l} now={now} spots={spots} />
    ))}
  </div>
);
/** A screen or an overlay, with what reacts in it as buttons for the keyboard. */
function Layer({ env, shown, now, spots }: { env: Env; shown: Shown; now: boolean; spots: boolean }) {
  const { play, moving, speed } = env;
  const box = useRef<HTMLDivElement>(null);
  const scene = play.scenes.get(shown.scene);
  // An overlay comes with its own transition, once.
  const open = useEffectEvent(() => {
    const via = shown.at ? shown.via : null;
    if (!via?.durationMs || via.kind === 'instant' || !moving) return undefined;
    return run(box.current!, moves(via).fresh ?? [{ opacity: 0 }, { opacity: 1 }], {
      duration: via.durationMs / speed,
      easing: via.easing.css,
    });
  });
  useLayoutEffect(() => {
    const a = open();
    return () => a?.cancel();
  }, []);
  if (!scene) return null;
  const path = String(shown.key);
  const live = now ? play.live(shown) : [];
  return (
    <div
      ref={box}
      className={shown.at ? 'over' : 'whole'}
      style={{ width: scene.width, height: scene.height, left: shown.at?.x ?? 0, top: shown.at?.y ?? 0 }}
    >
      <Exchanged env={env} slot={path} drawn={scene.id}>
        <Content env={env} scene={scene} path={path} />
      </Exchanged>
      {live.map((h) => {
        const click = h.interactions.find((i) => i.trigger === 'click');
        const place = { left: h.rect.x, top: h.rect.y, width: h.rect.width, height: h.rect.height };
        return click ? (
          <button
            key={h.key}
            type="button"
            className={`spot${spots ? ' lit' : ''}`}
            style={place}
            aria-label={`${h.name}: ${click.actions.map((a) => actionWords(a, name(play, a.destinationId))).join(', ')}`}
            onClick={() => {
              play.press(shown.key, h.key);
              // What was pressed may be gone, and the keyboard with it.
              requestAnimationFrame(() => {
                if (document.activeElement === document.body)
                  document.querySelector<HTMLElement>('.view.play')?.focus({ preventScroll: true });
              });
            }}
          />
        ) : (
          spots && <i key={h.key} className="spot lit" style={place} />
        );
      })}
    </div>
  );
}
const name = (play: Play, id: string | undefined) => {
  if (!id) return null;
  for (const s of play.scenes.values()) if (s.destinations[id]) return s.destinations[id];
  return play.scenes.get(id)?.name ?? null;
};

/** What stands in a slot now. When that changes, one fades into the other. */
function Exchanged({
  env,
  slot,
  drawn,
  children,
}: {
  env: Env;
  slot: string;
  /** The variant that `children` show. */
  drawn: string | null;
  children: ReactNode;
}) {
  const { play, state, moving, speed } = env;
  const s = state.slots[slot];
  const id = variantIn(s, drawn);
  const now = id !== undefined && play.scenes.has(id) ? id : null;
  const [shown, set] = useState<{
    now: string | null;
    old: string | null | undefined;
    via: Transition | null;
    /** Called back while it was still on its way. */
    again: boolean;
  }>({ now, old: undefined, via: null, again: false });
  if (shown.now !== now) {
    const via = s?.via && s.via.kind !== 'instant' && s.via.durationMs && moving ? s.via : null;
    set({ now, old: via ? shown.now : undefined, via, again: shown.old === now });
  }
  const box = useRef<HTMLDivElement>(null);
  /** How far the last one had come in. */
  const last = useRef(1);
  const fade = useEffectEvent((via: Transition, again: boolean) => {
    const [from, to] = ['.was', '.is'].map((c) => box.current!.querySelector(`:scope > ${c}`)!);
    // It goes on from what can be seen now.
    const start = again ? 1 - last.current : 0;
    const o = { duration: via.durationMs / speed, easing: via.easing.css, fill: 'both' as const };
    const running = [
      run(to!, [{ opacity: start }, { opacity: 1 }], o),
      run(from!, [{ opacity: last.current }, { opacity: 0 }], o),
    ];
    let live = true;
    running[0]!.finished.then(
      () => {
        if (live) set((c) => ({ ...c, old: undefined }));
      },
      () => undefined,
    );
    return () => {
      live = false;
      last.current = Number(getComputedStyle(to!).opacity);
      for (const a of running) a.cancel();
    };
  });
  useLayoutEffect(() => (shown.old !== undefined && shown.via ? fade(shown.via, shown.again) : undefined), [shown]);
  const content = (v: string | null, cls: string) => {
    const scene = v === null ? undefined : play.scenes.get(v);
    return (
      <div
        key={v ?? 'drawn'}
        className={`state ${cls}`}
        style={scene ? { width: scene.width, height: scene.height } : { inset: 0 }}
      >
        {scene ? <Content env={env} scene={scene} path={slot} /> : children}
      </div>
    );
  };
  return (
    <div ref={box} className={shown.old === undefined ? 'slot' : 'slot fading'}>
      {shown.old !== undefined && content(shown.old, 'was')}
      {content(shown.now, 'is')}
    </div>
  );
}

function Content({ env, scene, path }: { env: Env; scene: Scene; path: string }) {
  return (
    <>
      <Part env={env} part={scene.root} scene={scene} path={path} from={{ x: 0, y: 0 }} root />
      {scene.slots
        .filter((s) => !s.apart)
        .map((s) => (
          <div key={s.id} className="part" style={place(s.rect, { x: 0, y: 0 })}>
            <Exchanged env={env} slot={`${path}/${s.id}`} drawn={s.shows}>
              {null}
            </Exchanged>
          </div>
        ))}
    </>
  );
}
const place = (r: { x: number; y: number; width: number; height: number }, from: { x: number; y: number }) => ({
  left: r.x - from.x,
  top: r.y - from.y,
  width: r.width,
  height: r.height,
});
function Part({
  env,
  part: p,
  scene,
  path,
  from,
  root = false,
}: {
  env: Env;
  part: ScenePart;
  scene: Scene;
  path: string;
  from: { x: number; y: number };
  root?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const { moving, speed, design } = env;
  const { motion } = p;
  const start = useEffectEvent((m: NonNullable<ScenePart['motion']>) => {
    const endless = m.loop === 'loop' || m.loop === 'boomerang';
    return m.tracks.map((t) => {
      const a = run(
        el.current!,
        t.keyframes.map((f) => ({
          offset: Math.min(1, Math.max(0, f.atMs / m.durationMs)),
          [camel(t.property)]: f.value,
          easing: f.easing.css,
        })),
        {
          duration: m.durationMs,
          iterations: endless ? Infinity : 1,
          direction: m.loop === 'boomerang' ? 'alternate' : 'normal',
          fill: 'both',
        },
      );
      a.playbackRate = speed;
      return a;
    });
  });
  useEffect(() => {
    if (!motion?.durationMs || !moving) return;
    const running = start(motion);
    return () => {
      for (const a of running) a.cancel();
    };
  }, [motion, moving]);
  // It goes on from where it is, only faster or slower.
  useEffect(() => {
    for (const a of el.current!.getAnimations()) a.updatePlaybackRate(speed);
  }, [speed]);
  const look = useMemo(() => {
    const css = Object.fromEntries(Object.entries(p.css ?? {}).map(([k, v]) => [camel(k), v]));
    return { ...css, ...(motion?.transformOrigin ? { transformOrigin: motion.transformOrigin } : {}) } as CSSProperties;
  }, [p.css, motion]);
  const slot = root ? undefined : scene.slots.find((s) => s.id === p.id);
  // The look belongs to what is exchanged, so it goes with it.
  const inside = (
    <div className="look-of" style={look}>
      {p.picture && <img src={partUrl(design, p.id)} alt="" draggable={false} style={place(p.picture, p.rect)} />}
      {p.parts.map((c) => (
        <Part key={c.id} env={env} part={c} scene={scene} path={path} from={p.rect} />
      ))}
    </div>
  );
  return (
    <div
      ref={el}
      className="part"
      data-node={p.id}
      style={{ ...place(p.rect, from), transformOrigin: motion?.transformOrigin ?? undefined }}
    >
      {slot ? (
        <Exchanged env={env} slot={`${path}/${p.id}`} drawn={slot.shows}>
          {inside}
        </Exchanged>
      ) : (
        inside
      )}
    </div>
  );
}
