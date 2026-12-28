import { PixelForgeError } from '@pixelforge/shared-types';
import { z } from 'zod';
import { FigmaLimiter, type Tier } from './limiter.ts';

export class FigmaApiError extends PixelForgeError {
  readonly status: number;
  constructor(status: number, code: string, message: string, hint?: string) {
    super(code, message, hint);
    this.name = 'FigmaApiError';
    this.status = status;
  }
}

export interface FigmaClientOptions {
  token: string;
  /** `pat` for personal access tokens, `oauth` for bearer tokens. */
  tokenType?: 'pat' | 'oauth';
  baseUrl?: string;
  fetch?: typeof fetch;
  maxRetries?: number;
  /** Keeps requests below Figma's limits. Without one, this client only counts its own. */
  limiter?: FigmaLimiter;
  /** Longest wait worth sitting through. Figma can ask for days on low-tier seats. */
  maxRetryWaitMs?: number;
  timeoutMs?: number;
  concurrency?: number;
  /** Hosts that rendered images may be downloaded from, besides Figma's own. */
  extraAssetHosts?: string[];
}

const FileHead = z.looseObject({ name: z.string(), version: z.string(), lastModified: z.string() });
const FileMeta = z.looseObject({ file: z.looseObject({ name: z.string(), version: z.string(), last_touched_at: z.string().optional() }) });
const Images = z.looseObject({ err: z.string().nullish(), images: z.record(z.string(), z.string().nullable()) });
const ImageFills = z.looseObject({ meta: z.looseObject({ images: z.record(z.string(), z.string()) }) });
const Versions = z.looseObject({
  versions: z.array(z.looseObject({ id: z.string(), created_at: z.string(), label: z.string().nullish(), description: z.string().nullish() })),
  pagination: z.looseObject({ next_page: z.string().nullish() }).nullish(),
});
const ComponentPlace = z.looseObject({ meta: z.looseObject({ file_key: z.string().regex(/^[0-9A-Za-z]{10,40}$/), node_id: z.string() }) });
const Comments = z.looseObject({ comments: z.array(z.looseObject({ id: z.string(), message: z.string() })) });

export interface ImageRequest { ids: string[]; scale?: number; format?: 'png' | 'svg' | 'jpg' | 'pdf'; version?: string; useAbsoluteBounds?: boolean }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** An address this does not know counts as the most limited kind. */
const tierOf = (path: string): Tier => (/^\/v1\/files\/[^/]+\/meta$/.test(path) ? 3 : /^\/v1\/files\/[^/]+\/(images|versions|comments|variables)\b/.test(path) ? 2 : 1);
const clock = (at: number) => { const d = new Date(at); return `${at - Date.now() > 12 * 3_600_000 ? `${d.toISOString().slice(0, 10)} ` : ''}${d.toTimeString().slice(0, 8)}`; };

/** Lets a few requests run at once. Each kind has its own, so that one waiting for its turn holds up none of another kind. */
class Lanes {
  #active = 0;
  readonly #queue: (() => void)[] = [];
  readonly #size: number;
  constructor(size: number) { this.#size = size; }
  async run<T>(f: () => Promise<T>): Promise<T> {
    if (this.#active >= this.#size) await new Promise<void>((r) => this.#queue.push(r));
    else this.#active++;
    try {
      return await f();
    } finally {
      const next = this.#queue.shift();
      if (next) next(); // Hands over its place, so `#active` stays the same.
      else this.#active--;
    }
  }
}
interface Counted { tier: Tier; file: string }

export class FigmaClient {
  readonly #o: Required<Omit<FigmaClientOptions, 'extraAssetHosts'>>;
  readonly #assetHosts: string[];
  readonly #inFlight = new Map<string, Promise<Uint8Array>>();
  readonly #account: string;
  readonly #lanes: Record<Tier | 0, Lanes>;

  constructor(o: FigmaClientOptions) {
    this.#o = {
      tokenType: 'pat', baseUrl: 'https://api.figma.com', fetch: globalThis.fetch, maxRetries: 4,
      maxRetryWaitMs: 60_000, timeoutMs: 120_000, concurrency: 4, ...o, limiter: o.limiter ?? new FigmaLimiter(),
    };
    this.#assetHosts = o.extraAssetHosts ?? [];
    this.#account = FigmaLimiter.account(o.token);
    const lanes = () => new Lanes(this.#o.concurrency);
    this.#lanes = { 0: lanes(), 1: lanes(), 2: lanes(), 3: lanes() };
  }

  /** What the limits leave of this minute, and how long Figma asked not to be called. */
  usage() { return this.#o.limiter.usage(this.#account); }

  /** Waits for a place within the limits. Every attempt needs one, also a repeated one. */
  async #turn({ tier, file }: Counted): Promise<void> {
    const { limiter, maxRetryWaitMs } = this.#o;
    for (;;) {
      const t = limiter.take(this.#account, tier, file, maxRetryWaitMs);
      if (!t.taken) throw this.#limited(t.why === 'figma', Date.now() + t.waitMs, t.limit);
      if (!t.waitMs) return;
      await sleep(t.waitMs);
      // Figma may have refused another request in the meantime.
      if (!limiter.blockedUntil(this.#account, tier, file)) return;
    }
  }
  #limited(byFigma: boolean, until: number, limit?: number): FigmaApiError {
    const low = this.usage().seat === 'low';
    return byFigma
      ? new FigmaApiError(429, 'figma_rate_limited', `Figma's rate limit was reached. It asked not to be called before ${clock(until)}, so PixelForge does not.`,
        low ? 'This token belongs to a View or Collab seat, whose limits are very low. A Dev or Full seat raises them. Designs that were read before can still be used.' : 'Designs that were read before can still be used.')
      : new FigmaApiError(429, 'figma_rate_limited', `PixelForge sends Figma at most ${limit} such requests a minute, and too many are waiting already. There is room again at ${clock(until)}.`,
        'Ask for less at once: one frame instead of many, and the designId of a design that was read already.');
  }

  async #fetchWithRetry(url: string, headers: Record<string, string>, counted?: Counted): Promise<Uint8Array> {
    for (let attempt = 0; ; attempt++) {
      const last = attempt >= this.#o.maxRetries;
      const backoff = Math.min(500 * 2 ** attempt, 8000) * (0.75 + Math.random() / 2);
      let res: Response;
      let body: Uint8Array;
      if (counted) await this.#turn(counted);
      try {
        res = await this.#o.fetch(url, { headers, signal: AbortSignal.timeout(this.#o.timeoutMs), redirect: 'error' });
        body = new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        if (last) throw new FigmaApiError(0, 'figma_unreachable', `Could not reach Figma: ${(e as Error).message}`);
        await sleep(backoff);
        continue;
      }
      if (res.ok) return body;
      if (res.status === 429) {
        const asked = Number(res.headers.get('retry-after') ?? NaN) * 1000;
        const wait = Number.isFinite(asked) && asked >= 0 ? asked : backoff * 10;
        if (!counted) {
          if (last || wait > this.#o.maxRetryWaitMs) throw this.#limited(true, Date.now() + wait);
          await sleep(wait);
          continue;
        }
        this.#o.limiter.block(this.#account, counted.tier, counted.file, wait, { plan: res.headers.get('x-figma-plan-tier'), seat: res.headers.get('x-figma-rate-limit-type') });
        if (last) throw this.#limited(true, Date.now() + wait);
        continue; // Taking the next turn waits as long as Figma asked, or gives up.
      }
      if (res.status >= 500 && !last) {
        await sleep(backoff);
        continue;
      }
      throw this.#failure(res.status, new TextDecoder().decode(body));
    }
  }

  #failure(status: number, text: string): FigmaApiError {
    let detail = text.slice(0, 300);
    try {
      const j = JSON.parse(text) as { err?: unknown; message?: unknown };
      detail = String(j.err ?? j.message ?? detail);
    } catch { /* not JSON: keep the text */ }
    if (status === 401 || (status === 403 && /token|credential/i.test(detail))) {
      return new FigmaApiError(status, 'figma_unauthorized', `Figma rejected the token: ${detail}`, 'Create a personal access token with the file_content:read scope. Set it as FIGMA_TOKEN, or in the settings of the dashboard.');
    }
    if (status === 403) return new FigmaApiError(status, 'figma_forbidden', `Figma denied access: ${detail}`, 'The token lacks a scope, or its user cannot open this file.');
    if (status === 404) return new FigmaApiError(status, 'figma_not_found', `Figma found no such file: ${detail}`, 'Check the link, and that the token\'s user can open the file.');
    return new FigmaApiError(status, 'figma_error', `Figma answered ${status}: ${detail}`);
  }

  /** The raw body, so callers can keep exactly what Figma sent. */
  getRaw(path: string, query: Record<string, string | number | boolean | undefined> = {}): Promise<Uint8Array> {
    const url = new URL(path, this.#o.baseUrl);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    const key = url.href;
    const running = this.#inFlight.get(key);
    if (running) return running;
    const headers: Record<string, string> = this.#o.tokenType === 'oauth'
      ? { authorization: `Bearer ${this.#o.token}` } : { 'x-figma-token': this.#o.token };
    const counted = { tier: tierOf(url.pathname), file: url.pathname.split('/')[3] ?? '' };
    const p = this.#lanes[counted.tier].run(() => this.#fetchWithRetry(key, headers, counted)).finally(() => this.#inFlight.delete(key));
    this.#inFlight.set(key, p);
    return p;
  }

  async #json<S extends z.ZodType>(schema: S, path: string, query?: Record<string, string | number | boolean | undefined>): Promise<z.infer<S>> {
    const body = JSON.parse(new TextDecoder().decode(await this.getRaw(path, query))) as unknown;
    const r = schema.safeParse(body);
    if (!r.success) throw new FigmaApiError(200, 'figma_unexpected_response', `Unexpected response from ${path}: ${z.prettifyError(r.error)}`);
    return r.data;
  }

  /** Current name and version, from the cheapest endpoint the token may use. */
  async getFileHead(fileKey: string): Promise<{ name: string; version: string; lastModified: string | null }> {
    try {
      const { file } = await this.#json(FileMeta, `/v1/files/${fileKey}/meta`);
      return { name: file.name, version: file.version, lastModified: file.last_touched_at ?? null };
    } catch (e) {
      // `/meta` needs its own scope; the file endpoint does not.
      if (!(e instanceof FigmaApiError) || e.code !== 'figma_forbidden') throw e;
      const f = await this.#json(FileHead, `/v1/files/${fileKey}`, { depth: 1 });
      return { name: f.name, version: f.version, lastModified: f.lastModified };
    }
  }
  getFile(fileKey: string, q: { depth?: number; version?: string; geometry?: boolean } = {}) {
    return this.getRaw(`/v1/files/${fileKey}`, { depth: q.depth, version: q.version, geometry: q.geometry ? 'paths' : undefined });
  }
  getNodes(fileKey: string, ids: string[], q: { version?: string; depth?: number } = {}) {
    // `geometry=paths` is what makes Figma include transforms and unrotated sizes.
    return this.getRaw(`/v1/files/${fileKey}/nodes`, { ids: ids.join(','), version: q.version, depth: q.depth, geometry: 'paths' });
  }
  getLocalVariables(fileKey: string) { return this.getRaw(`/v1/files/${fileKey}/variables/local`); }

  async renderImages(fileKey: string, r: ImageRequest): Promise<Record<string, string | null>> {
    const res = await this.#json(Images, `/v1/images/${fileKey}`, {
      ids: r.ids.join(','), scale: r.scale ?? 1, format: r.format ?? 'png', version: r.version,
      use_absolute_bounds: r.useAbsoluteBounds ?? false,
    });
    if (res.err) throw new FigmaApiError(200, 'figma_render_failed', `Figma could not render the image: ${res.err}`);
    return res.images;
  }
  async getImageFills(fileKey: string): Promise<Record<string, string>> {
    return (await this.#json(ImageFills, `/v1/files/${fileKey}/images`)).meta.images;
  }
  /** The file and layer of a component that a library offers. Needs the scope library_assets:read. */
  async getComponent(key: string): Promise<{ fileKey: string; nodeId: string }> {
    const { meta } = await this.#json(ComponentPlace, `/v1/components/${encodeURIComponent(key)}`);
    return { fileKey: meta.file_key, nodeId: meta.node_id };
  }
  async getComments(fileKey: string) { return (await this.#json(Comments, `/v1/files/${fileKey}/comments`)).comments; }

  async getVersions(fileKey: string, max = 100) {
    const out: z.infer<typeof Versions>['versions'] = [];
    let before: string | undefined;
    while (out.length < max) {
      const page = await this.#json(Versions, `/v1/files/${fileKey}/versions`, { page_size: 50, before });
      out.push(...page.versions);
      const next = page.pagination?.next_page;
      const cursor = next ? new URL(next).searchParams.get('before') : null;
      // An unchanged cursor would loop forever.
      if (!cursor || cursor === before || page.versions.length === 0) break;
      before = cursor;
    }
    return out.slice(0, max);
  }

  /** Downloads a render or image fill. The token is never sent to these hosts. */
  async download(url: string): Promise<Uint8Array> {
    const u = new URL(url);
    const own = u.protocol === 'https:' && (u.hostname.endsWith('.figma.com') || u.hostname.endsWith('.amazonaws.com'));
    if (!own && !this.#assetHosts.includes(u.host)) {
      throw new PixelForgeError('blocked_host', `Refusing to download an asset from ${u.host}`);
    }
    return this.#lanes[0].run(() => this.#fetchWithRetry(url, {}));
  }
}
