import type {
  Hotspot,
  Interaction,
  PrototypeAction,
  Rect,
  Scene,
  SceneAction,
  Transition,
} from '@pixelforge/shared-types';

/** Plays a prototype: what is shown, and what a pointer, a key or time does to it. It knows nothing of the page. */

export interface Played {
  scenes: Scene[];
  missing: { id: string; reason: string }[];
}
/** A screen, or an overlay over it. */
export interface Shown {
  key: number;
  scene: string;
  /** Of an overlay, where it stands on the screen. */
  at: { x: number; y: number } | null;
  via: Transition | null;
}
interface Slot {
  /** What it was changed to, for good. */
  base?: string;
  hover?: string;
  press?: string;
  via: Transition | null;
}
export interface Message {
  text: string;
  /** A web address that a click would have opened. */
  url?: string;
  tone?: 'warn';
}
export interface State {
  stack: Shown[];
  /** Left by a transition that still runs. */
  gone: { stack: Shown[]; via: Transition; over: boolean } | null;
  slots: Readonly<Record<string, Slot>>;
  message: Message | null;
  /** What is on its way. */
  waiting: string | null;
  /** The places that react light up for a moment. */
  hint: boolean;
  scroll: { to: Rect; via: Transition | null; turn: number } | null;
}
/** A hotspot where it is now, inside of whatever was exchanged around it. */
export interface Live {
  key: string;
  path: string;
  name: string;
  rect: Rect;
  interactions: Hotspot['interactions'];
}

const TRIGGERS: Record<Interaction['trigger'], string> = {
  click: 'On click',
  hover: 'While hovering',
  press: 'While pressing',
  drag: 'On drag',
  delay: 'After a delay',
  mouse_enter: 'When the pointer enters',
  mouse_leave: 'When the pointer leaves',
  mouse_down: 'When the button goes down',
  mouse_up: 'When the button goes up',
  key: 'On a key',
  media_hit: 'When a video reaches a time',
  media_end: 'When a video ends',
  unknown: 'On something PixelForge does not know',
};
export const triggerWords = (i: Pick<Interaction, 'trigger' | 'delayMs'>) =>
  i.trigger === 'delay' && i.delayMs !== undefined ? `After ${Math.round(i.delayMs)} ms` : TRIGGERS[i.trigger];
export function actionWords(a: Pick<PrototypeAction, 'kind' | 'url'>, to: string | null | undefined): string {
  const name = to ? `“${to}”` : 'a layer that could not be read';
  switch (a.kind) {
    case 'navigate':
      return `goes to ${name}`;
    case 'overlay':
      return `opens ${name} on top`;
    case 'swap_overlay':
      return `exchanges what is open for ${name}`;
    case 'scroll_to':
      return `scrolls to ${name}`;
    case 'change_to':
      return `changes to ${name}`;
    case 'back':
      return 'goes back';
    case 'close':
      return 'closes what is open on top';
    case 'url':
      return `opens ${a.url ?? 'an address'}`;
    case 'set_variable':
      return 'sets a variable';
    case 'set_variable_mode':
      return 'changes the mode of a variable collection';
    case 'conditional':
      return 'depends on a condition';
    case 'media':
      return 'controls a video';
    default:
      return 'does something PixelForge does not know';
  }
}
export const viaWords = (t: Transition | null | undefined): string =>
  !t || !t.durationMs
    ? ''
    : `${t.kind.replaceAll('_', ' ')}${t.direction ? ` to the ${t.direction}` : ''}, ${Math.round(t.durationMs)} ms`;

const inside = (r: Rect, x: number, y: number) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
const around = (a: Rect, b: Rect): Rect => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};
const LEADS = new Set(['navigate', 'overlay', 'swap_overlay', 'change_to']);
const OPPOSITE: Record<string, string> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
const BACK: Record<string, string> = {
  move_in: 'move_out',
  move_out: 'move_in',
  slide_in: 'slide_out',
  slide_out: 'slide_in',
};
/** Going back runs a transition the other way. */
export const reversed = (t: Transition | null): Transition | null =>
  t && {
    ...t,
    kind: BACK[t.kind] ?? t.kind,
    ...(t.direction ? { direction: OPPOSITE[t.direction] ?? t.direction } : {}),
  };
const passing = (s: Slot | undefined) => s?.press ?? s?.hover;
/** The variant that an instance shows now, or undefined while it is as it was drawn, which was as `drawn`. */
export const variantIn = (s: Slot | undefined, drawn: string | null): string | undefined => {
  const now = passing(s) ?? s?.base;
  return now === drawn ? undefined : now;
};

interface Hold {
  layer: number;
  rect: Rect;
  slots: string[];
  end: () => void;
}

export class Play {
  readonly scenes = new Map<string, Scene>();
  readonly #missing = new Map<string, string>();
  readonly #asked = new Set<string>();
  readonly #load: (ids: string[]) => Promise<Played>;
  readonly #first: string;
  readonly #listeners = new Set<() => void>();
  readonly #holds = new Map<string, Hold>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** What time has done already, as long as it is still shown. */
  readonly #fired = new Set<string>();
  #past: Shown[][] = [];
  #state: State;
  #key = 0;
  #over = new Map<number, Set<string>>();
  #down: { layer: number; x: number; y: number; dragged: boolean } | null = null;
  #hint: ReturnType<typeof setTimeout> | undefined;
  #speed = 1;
  /** Nothing runs before somebody watches. */
  #moves = false;

  constructor(first: string, load: (ids: string[]) => Promise<Played>) {
    this.#first = first;
    this.#load = load;
    this.#state = this.#begin();
  }
  #begin(): State {
    return {
      stack: [{ key: ++this.#key, scene: this.#first, at: null, via: null }],
      gone: null,
      slots: {},
      message: null,
      waiting: null,
      hint: false,
      scroll: null,
    };
  }
  readonly get = (): State => this.#state;
  readonly subscribe = (f: () => void) => {
    this.#listeners.add(f);
    return () => {
      this.#listeners.delete(f);
    };
  };
  #set(u: Partial<State>) {
    this.#state = { ...this.#state, ...u };
    this.#clocks();
    for (const f of this.#listeners) f();
  }

  /** Reads the first screen, and whatever it leads to after it. */
  async start(): Promise<void> {
    await this.#fetch([this.#first]);
    this.#set({});
    void this.#ahead();
  }
  async #fetch(ids: string[]): Promise<void> {
    const wanted = ids.filter((id) => !this.#asked.has(id));
    for (const id of wanted) this.#asked.add(id);
    for (let i = 0; i < wanted.length; i += 60)
      try {
        const r = await this.#load(wanted.slice(i, i + 60));
        for (const s of r.scenes) this.scenes.set(s.id, s);
        for (const m of r.missing) this.#missing.set(m.id, m.reason);
      } catch (e) {
        // Another try is a click away.
        for (const id of wanted.slice(i)) this.#asked.delete(id);
        throw e;
      }
  }
  /** What can come next is fetched before anybody asks for it, together. */
  async #ahead(): Promise<void> {
    for (let turn = 0; turn < 4; turn++) {
      const shown = this.#state.stack.flatMap((s) => this.scenes.get(s.scene) ?? []);
      // A variant is only one step in a chain of them, so what follows it is needed soon as well.
      const all = [...shown, ...[...this.scenes.values()].filter((s) => s.type === 'COMPONENT')];
      const next = all.flatMap((s) =>
        s.hotspots.flatMap((h) =>
          h.interactions.flatMap((i) =>
            i.actions.flatMap((a) =>
              LEADS.has(a.kind) && a.destinationId && s.destinations[a.destinationId] !== null ? [a.destinationId] : [],
            ),
          ),
        ),
      );
      const fresh = [...new Set(next)].filter((id) => !this.#asked.has(id));
      if (!fresh.length) return;
      try {
        await this.#fetch(fresh);
      } catch {
        return;
      }
      this.#set({});
    }
  }

  // ---- where things are ----
  /** Everything in a screen or an overlay that reacts now, the topmost last. */
  live(layer: Shown): Live[] {
    const scene = this.scenes.get(layer.scene);
    return scene ? this.#exchanged(scene, String(layer.key), 0, 0) : [];
  }
  #exchanged(scene: Scene, path: string, x: number, y: number): Live[] {
    const own = this.#state.slots[path];
    // This scene may itself stand in for another one that is only pushed aside.
    const at = (h: Hotspot, interactions = h.interactions, rect = h.rect): Live => ({
      key: `${path}|${h.id}`,
      path,
      name: h.name,
      rect: { ...rect, x: rect.x + x, y: rect.y + y },
      interactions,
    });
    const out: Live[] = [];
    const now = variantIn(own, scene.id);
    const variant = now === undefined ? undefined : this.scenes.get(now);
    if (variant) {
      const whole = around(
        { x: 0, y: 0, width: scene.width, height: scene.height },
        { x: 0, y: 0, width: variant.width, height: variant.height },
      );
      const base = own?.base && own.base !== now ? this.scenes.get(own.base) : passing(own) ? scene : undefined;
      for (const h of base?.hotspots ?? []) {
        const kept = this.#left(h, variant);
        if (kept.length) out.push(at(h, kept, whole));
      }
      return [...out, ...this.#inner(variant, path, x, y, at)];
    }
    return this.#inner(scene, path, x, y, at);
  }
  /** What a variant that is shown for a moment leaves to the one beneath it. */
  #left(h: Hotspot, variant: Scene) {
    const has = new Set(variant.hotspots.flatMap((v) => v.interactions.map((i) => i.trigger)));
    return h.interactions.filter((i) => !has.has(i.trigger));
  }
  #inner(scene: Scene, path: string, x: number, y: number, at: (h: Hotspot) => Live): Live[] {
    const changed = scene.slots.flatMap((s) => {
      const key = `${path}/${s.id}`;
      const slot = this.#state.slots[key];
      const id = variantIn(slot, s.shows);
      const v = id === undefined ? undefined : this.scenes.get(id);
      return v ? [{ s, v, key, slot }] : [];
    });
    const out: Live[] = [];
    for (const h of scene.hotspots) {
      const c = changed.find(({ s }) => h.id === s.id || h.id.startsWith(`I${s.id.replace(/^I/, '')};`));
      if (!c) out.push(at(h));
      else if (passing(c.slot) && c.slot?.base === undefined) {
        const kept = this.#left(h, c.v);
        const wide = { x: c.s.rect.x, y: c.s.rect.y, width: c.v.width, height: c.v.height };
        const rect = h.id === c.s.id ? around(h.rect, wide) : h.rect;
        if (kept.length) out.push({ ...at(h), rect: { ...rect, x: rect.x + x, y: rect.y + y }, interactions: kept });
      }
    }
    for (const { s, v, key, slot } of changed) {
      const [dx, dy] = [x + s.rect.x, y + s.rect.y];
      const beneath = passing(slot) && slot?.base !== undefined ? this.scenes.get(slot.base) : undefined;
      for (const h of beneath?.hotspots ?? []) {
        const kept = this.#left(h, v);
        if (kept.length)
          out.push({
            key: `${key}|${h.id}`,
            path: key,
            name: h.name,
            rect: { x: dx, y: dy, width: v.width, height: v.height },
            interactions: kept,
          });
      }
      out.push(
        ...this.#inner(v, key, dx, dy, (h) => ({
          key: `${key}|${h.id}`,
          path: key,
          name: h.name,
          rect: { ...h.rect, x: h.rect.x + dx, y: h.rect.y + dy },
          interactions: h.interactions,
        })),
      );
    }
    return out;
  }
  #layer(key: number) {
    return this.#state.stack.find((s) => s.key === key);
  }
  /** The topmost one there that has this trigger. */
  #hit(layer: number, x: number, y: number, trigger: Interaction['trigger']): Live | undefined {
    const l = this.#layer(layer);
    return l && this.live(l).findLast((h) => inside(h.rect, x, y) && h.interactions.some((i) => i.trigger === trigger));
  }

  // ---- pointer, keys and time ----
  move(layer: number, x: number, y: number): boolean {
    const d = this.#down;
    if (d && !d.dragged && Math.hypot(x - d.x, y - d.y) > 8) {
      d.dragged = true;
      const h = this.#hit(d.layer, d.x, d.y, 'drag');
      if (h) this.#fire(layer, h, 'drag');
    }
    for (const [key, h] of this.#holds)
      if (key.startsWith('hover ') && h.layer === layer && !inside(h.rect, x, y)) this.#release(key);
    const l = this.#layer(layer);
    if (!l) return false;
    const here = this.live(l).filter((h) => inside(h.rect, x, y));
    const before = this.#over.get(layer) ?? new Set<string>();
    this.#over.set(layer, new Set(here.map((h) => h.key)));
    for (const h of this.live(l))
      if (before.has(h.key) && !here.some((n) => n.key === h.key)) this.#fire(layer, h, 'mouse_leave');
    for (const h of here)
      if (!before.has(h.key)) {
        this.#fire(layer, h, 'mouse_enter');
        this.#hold(layer, h, 'hover');
      }
    return here.some((h) =>
      h.interactions.some((i) => ['click', 'press', 'mouse_down', 'mouse_up', 'drag'].includes(i.trigger)),
    );
  }
  leave(layer: number): void {
    for (const [key, h] of this.#holds) if (key.startsWith('hover ') && h.layer === layer) this.#release(key);
    const l = this.#layer(layer);
    const before = this.#over.get(layer);
    this.#over.delete(layer);
    if (l && before) for (const h of this.live(l)) if (before.has(h.key)) this.#fire(layer, h, 'mouse_leave');
  }
  down(layer: number, x: number, y: number): void {
    this.#down = { layer, x, y, dragged: false };
    const press = this.#hit(layer, x, y, 'press');
    const d = this.#hit(layer, x, y, 'mouse_down');
    if (d) this.#fire(layer, d, 'mouse_down');
    if (press) this.#hold(layer, press, 'press');
  }
  up(layer: number, x: number, y: number): void {
    const d = this.#down;
    this.#down = null;
    // What was meant is what is there before letting go ends the press.
    const click = d && d.layer === layer && !d.dragged ? this.#hit(layer, x, y, 'click') : undefined;
    const up = this.#hit(layer, x, y, 'mouse_up');
    for (const key of this.#holds.keys()) if (key.startsWith('press ')) this.#release(key);
    if (up) this.#fire(layer, up, 'mouse_up');
    if (click) this.#fire(layer, click, 'click');
    else if (d && !d.dragged && !up) {
      const top = this.#state.stack.at(-1)!;
      if (top.at && top.key !== layer) this.close();
      else this.#light();
    }
    // Something else may be under the pointer now.
    if (this.#layer(layer)) this.move(layer, x, y);
  }
  /** The pointer was taken away, for example to scroll. */
  cancel(): void {
    this.#down = null;
    for (const key of this.#holds.keys()) if (key.startsWith('press ')) this.#release(key);
    for (const l of this.#state.stack) this.leave(l.key);
  }
  /** The same as a click with the pointer, for one that was reached with the keyboard. */
  press(layer: number, key: string): void {
    const l = this.#layer(layer);
    const h = l && this.live(l).find((x) => x.key === key);
    if (h) this.#fire(layer, h, 'click');
  }
  /** Whether something listens to this key. */
  key(code: number): boolean {
    for (const l of this.#state.stack.toReversed())
      for (const h of this.live(l).toReversed()) {
        const i = h.interactions.find((x) => x.trigger === 'key' && x.keyCodes?.includes(code));
        if (i) {
          for (const a of i.actions) void this.#do(l.key, h, i, a);
          return true;
        }
      }
    return false;
  }
  /** Shows where something reacts, after a click beside it. */
  #light(): void {
    clearTimeout(this.#hint);
    this.#hint = setTimeout(() => this.#set({ hint: false }), 900);
    this.#set({ hint: true });
  }
  /** Runs what waits for time, for as long as it is shown. */
  #clocks(): void {
    const due = new Map<string, () => void>();
    if (this.#moves && !this.#state.gone)
      for (const l of this.#state.stack)
        for (const h of this.live(l))
          for (const i of h.interactions)
            if (i.trigger === 'delay')
              due.set(`${h.key} ${i.delayMs ?? 0}`, () => {
                for (const a of i.actions) void this.#do(l.key, h, i, a);
              });
    for (const [key, t] of this.#timers)
      if (!due.has(key)) {
        clearTimeout(t);
        this.#timers.delete(key);
      }
    for (const key of this.#fired) if (!due.has(key)) this.#fired.delete(key);
    for (const [key, f] of due)
      if (!this.#timers.has(key) && !this.#fired.has(key)) {
        // One that follows at once would never let anything be seen.
        const ms = Math.max(16, Number(key.slice(key.lastIndexOf(' ') + 1)) / this.#speed);
        this.#timers.set(
          key,
          setTimeout(() => {
            this.#timers.delete(key);
            this.#fired.add(key);
            f();
          }, ms),
        );
      }
  }
  pace(speed: number, moving: boolean): void {
    if (speed === this.#speed && moving === this.#moves) return;
    this.#speed = speed;
    this.#moves = moving;
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
    this.#clocks();
  }

  #fire(layer: number, h: Live, trigger: Interaction['trigger']): void {
    for (const i of h.interactions) if (i.trigger === trigger) for (const a of i.actions) void this.#do(layer, h, i, a);
  }
  /** Something that lasts as long as the pointer stays or the button is down. */
  #hold(layer: number, h: Live, trigger: 'hover' | 'press'): void {
    const key = `${trigger} ${h.key}`;
    if (this.#holds.has(key)) return;
    const [ends, slots]: [(() => void)[], string[]] = [[], []];
    for (const i of h.interactions)
      if (i.trigger === trigger)
        for (const a of i.actions) {
          const depth = this.#state.stack.length;
          void this.#do(layer, h, i, a, trigger);
          if (a.kind === 'change_to') {
            const slot = this.#slotOf(h, a);
            slots.push(slot);
            ends.push(() => {
              const s = this.#state.slots[slot];
              if (s?.[trigger] === undefined) return;
              const { [trigger]: _, ...rest } = s;
              this.#set({ slots: { ...this.#state.slots, [slot]: { ...rest, via: a.transition ?? null } } });
            });
          } else if (a.kind === 'overlay' && this.#state.stack.length > depth) {
            const opened = this.#state.stack.at(-1)!.key;
            ends.push(() => this.#set({ stack: this.#state.stack.filter((s) => s.key !== opened) }));
          }
        }
    if (!ends.length) return;
    const l = this.#layer(layer);
    // While it is held, it reaches as far as what is shown instead.
    const rect = (l && this.live(l).find((x) => x.key === h.key)?.rect) ?? h.rect;
    this.#holds.set(key, { layer, rect, slots, end: () => ends.forEach((f) => f()) });
  }
  #release(key: string): void {
    const h = this.#holds.get(key);
    this.#holds.delete(key);
    h?.end();
  }
  readonly #slotOf = (h: Live, a: SceneAction) => (a.owner ? `${h.path}/${a.owner}` : h.path);

  async #do(layer: number, h: Live, i: Interaction, a: SceneAction, passes?: 'hover' | 'press'): Promise<void> {
    const to = a.destinationId;
    const name = to
      ? (this.scenes.get(to)?.name ??
        [...this.scenes.values()].map((s) => s.destinations[to]).find((n) => n !== undefined && n !== null))
      : undefined;
    const via = a.transition ?? null;
    const words = `${triggerWords(i)}, “${h.name}” ${actionWords(a, name)}${via?.durationMs ? ` (${viaWords(via)})` : ''}`;
    if (LEADS.has(a.kind) && to && !this.scenes.has(to)) {
      if (passes) {
        const why = this.#missing.get(to);
        if (why) this.#set({ message: { text: `${words}: ${why}`, tone: 'warn' } });
        return;
      }
      this.#set({ waiting: name ?? to, message: null });
      try {
        this.#asked.delete(to);
        await this.#fetch([to]);
      } catch (e) {
        this.#set({ waiting: null, message: { text: (e as Error).message, tone: 'warn' } });
        return;
      }
      this.#set({ waiting: null });
      if (!this.scenes.has(to)) {
        this.#set({ message: { text: `${words}: ${this.#missing.get(to) ?? 'it could not be read'}`, tone: 'warn' } });
        return;
      }
      if (!this.#layer(layer)) return;
    }
    const s = this.#state;
    const said: Message = { text: words };
    switch (a.kind) {
      case 'change_to': {
        if (!to) break;
        const key = this.#slotOf(h, a);
        // Which instance that is, wherever it is.
        const id = key.slice(key.lastIndexOf('/') + 1);
        const own = [...this.scenes.values()].some((x) => x.slots.some((o) => o.id === id && o.own && o.shows !== to));
        if (own) said.text += '. Shown with the text and theme of the component, not with its own';
        const { hover: _h, press: _p, ...rest } = s.slots[key] ?? { via: null };
        const slot = passes ? { ...s.slots[key], [passes]: to, via } : { ...rest, base: to, via };
        // What held it before has nothing to give back.
        if (!passes) for (const [k, v] of this.#holds) if (v.slots.includes(key)) this.#holds.delete(k);
        // What it was changed to earlier is gone with what it was in.
        const slots = Object.fromEntries(Object.entries(s.slots).filter(([k]) => !k.startsWith(`${key}/`)));
        this.#set({ slots: { ...slots, [key]: slot }, message: said });
        break;
      }
      case 'navigate':
        if (to) this.#go([{ key: ++this.#key, scene: to, at: null, via }], via, true);
        this.#set({ message: said });
        break;
      case 'overlay':
      case 'swap_overlay': {
        if (!to) break;
        const top = s.stack.at(-1)!;
        if (a.kind === 'swap_overlay' && !top.at) {
          this.#go([{ key: ++this.#key, scene: to, at: null, via }], via, false);
          this.#set({ message: said });
          break;
        }
        const [base, o] = [this.scenes.get(s.stack[0]!.scene)!, this.scenes.get(to)!];
        const from = this.#layer(layer)?.at ?? { x: 0, y: 0 };
        const centred = { x: (base.width - o.width) / 2, y: (base.height - o.height) / 2 };
        const at = a.overlayOffset
          ? { x: from.x + h.rect.x + a.overlayOffset.x, y: from.y + h.rect.y + a.overlayOffset.y }
          : a.kind === 'swap_overlay'
            ? top.at!
            : centred;
        const stack = a.kind === 'swap_overlay' ? s.stack.slice(0, -1) : s.stack;
        this.#set({ stack: [...stack, { key: ++this.#key, scene: to, at, via }], message: said });
        break;
      }
      case 'close':
        this.close();
        this.#set({ message: said });
        break;
      case 'back':
        this.back();
        this.#set({ message: said });
        break;
      case 'scroll_to': {
        const place = to && this.scenes.get(this.#layer(layer)?.scene ?? '')?.places[to];
        if (place) this.#set({ scroll: { to: place, via, turn: (s.scroll?.turn ?? 0) + 1 }, message: said });
        else this.#set({ message: { text: `${words}, which is not on this screen`, tone: 'warn' } });
        break;
      }
      case 'url':
        this.#set({
          message: {
            text: words,
            ...(/^https?:\/\//i.test(a.url ?? '') ? { url: a.url! } : { tone: 'warn' as const }),
          },
        });
        break;
      default:
        this.#set({ message: { text: `${words}. That is not played here.`, tone: 'warn' } });
    }
    void this.#ahead();
  }
  #go(stack: Shown[], via: Transition | null, remember: boolean): void {
    if (remember) this.#past.push(this.#state.stack);
    this.#holds.clear();
    this.#over.clear();
    this.#down = null;
    const lasts = via?.durationMs && via.kind !== 'instant';
    this.#set({
      stack,
      scroll: null,
      gone: lasts ? { stack: this.#state.stack, via, over: via.kind === 'move_out' || via.kind === 'slide_out' } : null,
    });
  }
  /** The transition between two screens is over. */
  arrived(): void {
    if (this.#state.gone) this.#set({ gone: null });
  }

  get canGoBack(): boolean {
    return this.#state.stack.length > 1 || this.#past.length > 0;
  }
  close(): void {
    if (this.#state.stack.length > 1) this.#set({ stack: this.#state.stack.slice(0, -1), message: null });
  }
  back(): void {
    if (this.#state.stack.length > 1) {
      this.close();
      return;
    }
    const to = this.#past.pop();
    if (!to) return;
    // Its instances are as they were left.
    this.#go(to, reversed(this.#state.stack[0]!.via), false);
    void this.#ahead();
  }
  restart(): void {
    this.#past = [];
    this.#holds.clear();
    this.#over.clear();
    clearTimeout(this.#hint);
    this.#set(this.#begin());
    void this.#ahead();
  }
  stop(): void {
    clearTimeout(this.#hint);
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
    this.#moves = false;
  }
  /** What is different here from how Figma plays it. */
  notes(): string[] {
    const all = [...this.scenes.values()];
    const kinds = new Set(all.flatMap((s) => s.hotspots.flatMap((h) => h.interactions.flatMap((i) => i.actions))));
    const some = (f: (a: SceneAction) => boolean) => [...kinds].some(f);
    return [
      ...new Set([
        ...(some((a) => a.transition?.kind === 'smart_animate')
          ? ['Smart animate is shown as a cross-fade, with its real duration and curve.']
          : []),
        ...(some((a) => !!a.transition && !a.transition.easing.exact)
          ? ['Figma does not publish the numbers of its named curves, so those are close to it, not the same.']
          : []),
        ...(some((a) => a.kind === 'overlay' && !a.overlayOffset)
          ? [
              'Figma does not tell where these overlays open, nor what closes them. Here they are centred, and a click beside them closes them.',
            ]
          : []),
        ...(some((a) => a.kind === 'change_to')
          ? ['What is around a variant stays in its place, even if the variant has another size.']
          : []),
        ...all.flatMap((s) => s.notes),
      ]),
    ];
  }
}

const FROM: Record<string, [number, number]> = { left: [1, 0], right: [-1, 0], top: [0, 1], bottom: [0, -1] };
/** How the new and the old screen move, as keyframes. */
export function moves(via: Transition): { fresh: Keyframe[] | null; old: Keyframe[] | null } {
  const [x, y] = FROM[via.direction ?? 'left'] ?? [1, 0];
  const to = (k: number): Keyframe => ({ transform: `translate(${x * k}%, ${y * k}%)` });
  switch (via.kind) {
    case 'move_in':
      return { fresh: [to(100), to(0)], old: null };
    case 'slide_in':
      return {
        fresh: [to(100), to(0)],
        old: [
          { ...to(0), opacity: 1 },
          { ...to(-30), opacity: 0.6 },
        ],
      };
    case 'push':
      return { fresh: [to(100), to(0)], old: [to(0), to(-100)] };
    case 'move_out':
      return { fresh: null, old: [to(0), to(-100)] };
    case 'slide_out':
      return {
        fresh: [
          { ...to(30), opacity: 0.6 },
          { ...to(0), opacity: 1 },
        ],
        old: [to(0), to(-100)],
      };
    default:
      return { fresh: [{ opacity: 0 }, { opacity: 1 }], old: null };
  }
}
