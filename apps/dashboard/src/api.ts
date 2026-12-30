import type { Change, Topic } from '@trueframe/api';
import type { Page as Paged } from '@trueframe/shared-types';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';

import { embedded } from './editor.ts';
import { signal } from './overlay.tsx';

export class ApiError extends Error {
  readonly code: string;
  readonly hint: string | undefined;
  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch(() => {
    throw new ApiError('offline', 'Trueframe is not answering', 'Is it still running?');
  });
  const v = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; hint?: string } };
  if (!res.ok) throw new ApiError(v.error?.code ?? 'error', v.error?.message ?? `HTTP ${res.status}`, v.error?.hint);
  return v as T;
}
export const get = <T>(path: string) => request<T>('GET', path);
export const post = <T>(path: string, body: unknown = {}) => request<T>('POST', path, body);
export const put = <T>(path: string, body: unknown) => request<T>('PUT', path, body);
/** The same tools that agents use over MCP. */
export const tool = <T>(name: string, args: unknown) => post<T>(`/api/tool/${name}`, args);
/** Reads every page of a list, up to a size a browser can still show. */
export async function all<T>(
  name: string,
  args: object,
  max = 4000,
): Promise<{ items: T[]; total: number; first: Record<string, unknown> }> {
  const items: T[] = [];
  let first: Record<string, unknown> | undefined;
  for (let offset: number | null = 0; offset !== null && items.length < max;) {
    // Each page says where the next one starts.
    const r: Paged<T> = await tool<Paged<T>>(name, { ...args, offset, limit: 200 });
    first ??= r as unknown as Record<string, unknown>;
    items.push(...r.items);
    offset = r.nextOffset;
  }
  return { items, total: Number(first?.['total'] ?? items.length), first: first ?? {} };
}
export const artifactUrl = (id: string) => `/api/artifact/${id}`;

/** The link Trueframe prints holds a one-time key. It is exchanged for a cookie and removed from the address bar. */
let signingIn: Promise<void> | undefined;
/** Once per page: React's development build runs effects twice, and a second call would find the key gone and not wait. */
export const signIn = (): Promise<void> => (signingIn ??= exchangeKey());
async function exchangeKey(): Promise<void> {
  // An editor adds its theme and the page to open.
  const [, key, to = '/'] = /^#key=([\w-]+)(?:&theme=\w+)?(?:&to=(\/.*))?$/.exec(location.hash) ?? [];
  if (!key) return;
  history.replaceState(null, '', `/#${to}`);
  await post('/api/login', { key, embedded });
  // On a busy machine the browser may send the next request before the new cookie takes effect.
  const end = Date.now() + 15_000;
  while (!(await get<{ signedIn: boolean }>('/api/session')).signedIn) {
    if (Date.now() > end)
      throw new ApiError(
        'not-signed-in',
        'The browser did not keep the sign-in',
        'Allow cookies for this address, then open the link that Trueframe printed again.',
      );
    await new Promise((r) => setTimeout(r, 50));
  }
}

export interface Loaded<T> {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean;
  /** Shows what belonged to another key, until its own has come. */
  stale: boolean;
  reload: () => void;
}
/** Loads again when `key` changes, and when something in `live` does. `null` loads nothing. With `keep`, the old data stays
 * until the new has come, instead of a gap. A load must not list in `live` what it changes itself. */
export function useLoad<T>(
  key: string | null,
  load: () => Promise<T>,
  { keep = false, live = [] }: { keep?: boolean; live?: readonly Topic[] } = {},
): Loaded<T> {
  const [state, set] = useState<{ key: string | null; tick: number; data?: T; error?: ApiError }>({
    key: null,
    tick: -1,
  });
  const [tick, bump] = useState(0);
  const run = useEffectEvent(load);
  // While one load runs, any number of changes ask for one more.
  const wait = useRef({ running: false, again: false });
  const reload = useCallback(() => bump((n) => n + 1), []);
  useEffect(() => {
    if (key === null) return;
    let current = true;
    const w = wait.current;
    w.running = true;
    w.again = false;
    const end = () => {
      w.running = false;
      if (w.again) reload();
    };
    run().then(
      (data) => {
        if (!current) return;
        set({ key, tick, data });
        end();
      },
      (error: ApiError) => {
        if (!current) return;
        set((s) => ({ ...(s.key === key || keep ? s : {}), key, tick, error }));
        end();
      },
    );
    return () => {
      current = false;
    };
  }, [key, tick, keep, reload]);
  useLive(live, () => {
    if (wait.current.running) wait.current.again = true;
    else reload();
  });
  const known = key !== null && (state.key === key || keep);
  return {
    data: known ? state.data : undefined,
    error: known ? state.error : undefined,
    loading: key !== null && (state.key !== key || state.tick !== tick),
    stale: known && state.key !== key,
    reload,
  };
}
/** Runs an action and keeps its progress and error. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await f();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export interface RunEvent {
  seq: number;
  runId: string | null;
  at: string;
  stage: string;
  kind: string;
  message: string;
  data: Record<string, unknown>;
}
/** on: connected; off: no answer, trying again; out: Trueframe was started again and wants its new link. */
export const connection = signal<'on' | 'off' | 'out'>('on');
type Listener = (e: RunEvent[]) => void;
const listeners = new Set<Listener>();
const watchers = new Set<(c: Change | null) => void>();
/** One connection for the whole page: a browser allows only six to one address, over all its tabs. */
export function listen(): () => void {
  let es: EventSource | undefined;
  let batch: RunEvent[] = [];
  let [timer, again, done]: [number | undefined, number | undefined, boolean] = [undefined, undefined, false];
  const flush = () => {
    const b = batch;
    batch = [];
    timer = undefined;
    for (const f of listeners) f(b);
  };
  const open = () => {
    es = new EventSource('/api/events');
    // What happened while it was away is not sent again, so everything reads its state anew.
    es.addEventListener('open', () => {
      if (connection.get() !== 'on') {
        connection.set('on');
        flush();
        for (const f of watchers) f(null);
      }
    });
    es.addEventListener('message', (m: MessageEvent<string>) => {
      batch.push(JSON.parse(m.data) as RunEvent);
      timer ??= window.setTimeout(flush, 250);
    });
    es.addEventListener('change', (m: MessageEvent<string>) => {
      const c = JSON.parse(m.data) as Change;
      for (const f of watchers) f(c);
    });
    es.addEventListener('error', () => {
      es?.close();
      void fetch('/api/session')
        .then((r) => r.json() as Promise<{ signedIn: boolean }>)
        .then(
          (s) => s.signedIn,
          () => null,
        )
        .then((signedIn) => {
          if (done) return;
          connection.set(signedIn === false ? 'out' : 'off');
          if (signedIn !== false) again = window.setTimeout(open, 2000);
        });
    });
  };
  open();
  return () => {
    done = true;
    es?.close();
    clearTimeout(timer);
    clearTimeout(again);
  };
}
/** Calls back, at most a few times a second, when something happens: anywhere, or in one run. */
export function useEvents(onEvents: Listener, run?: string): void {
  const call = useEffectEvent(onEvents);
  useEffect(() => {
    // An empty batch means the connection is back.
    const f: Listener = (b) => {
      const mine = run ? b.filter((e) => e.runId === run) : b;
      if (mine.length || !b.length) call(mine);
    };
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  }, [run]);
}

/** Calls back when something of this changed, whoever did it: this page, an agent, an editor. `null`: anything may have,
 * because the connection was away. */
export function useLive(topics: readonly Topic[], onChange: (c: Change | null) => void): void {
  const call = useEffectEvent((c: Change | null) => {
    if (topics.length && (!c || c.topics.some((t) => topics.includes(t)))) onChange(c);
  });
  useEffect(() => {
    const f = (c: Change | null) => call(c);
    watchers.add(f);
    return () => {
      watchers.delete(f);
    };
  }, []);
}

export interface Route {
  page: string;
  id: string | null;
  query: URLSearchParams;
}
const parse = (): Route => {
  const [path = '', q = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [page = '', ...rest] = path.split('/');
  return {
    page: page || 'overview',
    id: rest.join('/') ? decodeURIComponent(rest.join('/')) : null,
    query: new URLSearchParams(q),
  };
};
/** Set while a page holds something unsaved. Asked before another page is shown. */
let guard: { stays: (to: Route) => boolean; leave: () => Promise<boolean> } | null = null;
/** `stays` says which addresses keep what is unsaved. */
export function useGuard(stays: (to: Route) => boolean, on: boolean, leave: () => Promise<boolean>): void {
  const ask = useEffectEvent(leave);
  const kept = useEffectEvent(stays);
  useEffect(() => {
    if (!on) return;
    guard = { stays: (to) => kept(to), leave: () => ask() };
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', unload);
    return () => {
      guard = null;
      removeEventListener('beforeunload', unload);
    };
  }, [on]);
}
export function useRoute(): Route {
  const [r, set] = useState(parse);
  useEffect(() => {
    let here = location.hash;
    const f = () => {
      const [to, g] = [location.hash, guard];
      if (g && !g.stays(parse())) {
        history.replaceState(null, '', here || '#/');
        void g.leave().then((yes) => {
          if (yes) {
            guard = null;
            location.hash = to || '#/';
          }
        });
        return;
      }
      here = to;
      // A new page starts at its top.
      scrollTo(0, 0);
      set(parse());
    };
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return r;
}
export const href = (page: string, id?: string | null, query: Record<string, string | null | undefined> = {}) => {
  const q = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => !!e[1])).toString();
  return `#/${page}${id ? `/${encodeURIComponent(id)}` : ''}${q ? `?${q}` : ''}`;
};
export const go = (...a: Parameters<typeof href>) => {
  location.hash = href(...a);
};
