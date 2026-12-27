import { useCallback, useEffect, useEffectEvent, useState } from 'react';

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
    throw new ApiError('offline', 'PixelForge is not answering', 'Is it still running?');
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
export const artifactUrl = (id: string) => `/api/artifact/${id}`;

/** The link PixelForge prints holds a one-time key. It is exchanged for a cookie and removed from the address bar. */
let signingIn: Promise<void> | undefined;
/** Once per page: React's development build runs effects twice, and a second call would find the key gone and not wait. */
export const signIn = (): Promise<void> => (signingIn ??= exchangeKey());
async function exchangeKey(): Promise<void> {
  const key = /^#key=([\w-]+)$/.exec(location.hash)?.[1];
  if (!key) return;
  history.replaceState(null, '', '/#/');
  await post('/api/login', { key });
  // On a busy machine the browser may send the next request before the new cookie takes effect.
  const end = Date.now() + 15_000;
  while (!(await get<{ signedIn: boolean }>('/api/session')).signedIn) {
    if (Date.now() > end)
      throw new ApiError(
        'not-signed-in',
        'The browser did not keep the sign-in',
        'Allow cookies for this address, then open the link that PixelForge printed again.',
      );
    await new Promise((r) => setTimeout(r, 50));
  }
}

export interface Loaded<T> {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean;
  reload: () => void;
}
/** Loads again when `key` changes. `null` loads nothing. With `keep`, the old data stays until the new has come, instead of a gap. */
export function useLoad<T>(key: string | null, load: () => Promise<T>, keep = false): Loaded<T> {
  const [state, set] = useState<{ key: string | null; tick: number; data?: T; error?: ApiError }>({
    key: null,
    tick: -1,
  });
  const [tick, bump] = useState(0);
  const run = useEffectEvent(load);
  useEffect(() => {
    if (key === null) return;
    let live = true;
    run().then(
      (data) => {
        if (live) set({ key, tick, data });
      },
      (error: ApiError) => {
        if (live) set((s) => ({ ...(s.key === key || keep ? s : {}), key, tick, error }));
      },
    );
    return () => {
      live = false;
    };
  }, [key, tick, keep]);
  const reload = useCallback(() => bump((n) => n + 1), []);
  const known = key !== null && (state.key === key || keep);
  return {
    data: known ? state.data : undefined,
    error: known ? state.error : undefined,
    loading: key !== null && (state.key !== key || state.tick !== tick),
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
/** on: connected; off: no answer, trying again; out: PixelForge was started again and wants its new link. */
export const connection = signal<'on' | 'off' | 'out'>('on');
type Listener = (e: RunEvent[]) => void;
const listeners = new Set<Listener>();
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
      }
    });
    es.addEventListener('message', (m: MessageEvent<string>) => {
      batch.push(JSON.parse(m.data) as RunEvent);
      timer ??= window.setTimeout(flush, 250);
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
let guard: { page: string; leave: () => Promise<boolean> } | null = null;
export function useGuard(page: string, on: boolean, leave: () => Promise<boolean>): void {
  const ask = useEffectEvent(leave);
  useEffect(() => {
    if (!on) return;
    guard = { page, leave: () => ask() };
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', unload);
    return () => {
      guard = null;
      removeEventListener('beforeunload', unload);
    };
  }, [page, on]);
}
export function useRoute(): Route {
  const [r, set] = useState(parse);
  useEffect(() => {
    let here = location.hash;
    const f = () => {
      const [to, g] = [location.hash, guard];
      if (g && parse().page !== g.page) {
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
