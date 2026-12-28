import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Figma counts requests in three groups. 1: files, nodes, renders. 2: images in a file, versions, comments, variables. 3: a file's name and version. */
export type Tier = 1 | 2 | 3;
export const FIGMA_PLANS = ['starter', 'professional', 'organization', 'enterprise'] as const;
export type FigmaPlan = (typeof FIGMA_PLANS)[number];
/** Requests a minute for a Dev or Full seat, as Figma documents them. Enterprise is not documented there, so it gets what is known to be allowed. */
export const PLAN_LIMITS: Record<FigmaPlan, Record<Tier, number>> = {
  starter: { 1: 10, 2: 25, 3: 50 }, professional: { 1: 15, 2: 50, 3: 100 }, organization: { 1: 20, 2: 100, 3: 150 }, enterprise: { 1: 20, 2: 100, 3: 150 },
};
/** View and Collab seats: these a minute, and at most 20 of the first group a month, which only Figma can count. */
const LOW_SEAT: Record<Tier, number> = { 1: 5, 2: 5, 3: 10 };
/** A little over a minute, since requests do not take equally long to arrive. */
const WINDOW_MS = 61_000;
/** Longer waits are about one plan, and a person's files can be on several. */
const ONE_FILE_FROM_MS = 10 * 60_000;

export interface FigmaUsage {
  tiers: { tier: Tier; limit: number; used: number }[];
  /** Until when Figma asked not to be called. `file` is null where that holds for every file. */
  blocked: { tier: Tier; file: string | null; until: string }[];
  /** What Figma last said about the token, if it ever refused a request. */
  plan: string | null; seat: 'low' | 'high' | null;
}

/**
 * Keeps an account below Figma's limits. Figma counts per person, not per program, so every PixelForge on this machine
 * shares one file: an agent, the dashboard and a second project cannot together do what one of them may not.
 */
export class FigmaLimiter {
  readonly #db: DatabaseSync;
  readonly #limits: () => Record<Tier, number>;

  constructor(o: { path?: string; limits?: Record<Tier, number> | (() => Record<Tier, number>) } = {}) {
    const { path = ':memory:', limits = PLAN_LIMITS.starter } = o;
    this.#limits = typeof limits === 'function' ? limits : () => limits;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(path, { timeout: 5000 });
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.#db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS calls (account TEXT NOT NULL, tier INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS calls_at ON calls (account, tier, at);
      CREATE TABLE IF NOT EXISTS blocks (account TEXT NOT NULL, tier INTEGER NOT NULL, file TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (account, tier, file));
      CREATE TABLE IF NOT EXISTS accounts (account TEXT PRIMARY KEY, plan TEXT, seat TEXT);`);
  }

  /** What stands for a token here. The token cannot be found from it. */
  static account(token: string): string { return createHash('sha256').update(`pixelforge figma ${token}`).digest('hex').slice(0, 32); }

  #locked<T>(run: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try { const r = run(); this.#db.exec('COMMIT'); return r; } catch (e) { this.#db.exec('ROLLBACK'); throw e; }
  }
  #limit(account: string, tier: Tier): number {
    const own = this.#limits()[tier];
    return this.#about(account).seat === 'low' ? Math.min(own, LOW_SEAT[tier]) : own;
  }
  #about(account: string): { plan: string | null; seat: 'low' | 'high' | null } {
    return this.#db.prepare('SELECT plan, seat FROM accounts WHERE account = ?').get(account) as { plan: string | null; seat: 'low' | 'high' | null } | undefined ?? { plan: null, seat: null };
  }

  /** When Figma may be called again, or 0. */
  blockedUntil(account: string, tier: Tier, file: string): number {
    const r = this.#db.prepare("SELECT max(until) AS until FROM blocks WHERE account = ? AND tier = ? AND file IN (?, '') AND until > ?").get(account, tier, file, Date.now()) as { until: number | null };
    return r.until ?? 0;
  }

  /** Takes the next free place and says when it is. Takes none if that is more than `maxWaitMs` away, so waiting requests cannot pile up. */
  take(account: string, tier: Tier, file: string, maxWaitMs: number): { waitMs: number; taken: boolean; why: 'free' | 'budget' | 'figma'; limit: number } {
    return this.#locked(() => {
      const now = Date.now();
      // Places further ahead than anyone may wait come from a clock that was set back.
      this.#db.prepare('DELETE FROM calls WHERE at < ? OR at > ?').run(now - WINDOW_MS, now + 3_600_000);
      this.#db.prepare('DELETE FROM blocks WHERE until <= ?').run(now);
      const limit = this.#limit(account, tier);
      const until = this.blockedUntil(account, tier, file);
      const full = this.#db.prepare('SELECT at FROM calls WHERE account = ? AND tier = ? ORDER BY at DESC LIMIT 1 OFFSET ?').get(account, tier, Math.min(limit, 1e9) - 1) as { at: number } | undefined;
      const budget = full ? full.at + WINDOW_MS : 0;
      const at = Math.max(now, until, budget);
      const taken = at - now <= maxWaitMs;
      if (taken) this.#db.prepare('INSERT INTO calls (account, tier, at) VALUES (?, ?, ?)').run(account, tier, at);
      return { waitMs: at - now, taken, limit, why: at === now ? 'free' : until >= budget ? 'figma' : 'budget' };
    });
  }

  /** Remembers that Figma asked to wait, for every PixelForge on this machine and after a restart. */
  block(account: string, tier: Tier, file: string, waitMs: number, about: { plan?: string | null; seat?: string | null } = {}): void {
    this.#locked(() => {
      const all = waitMs < ONE_FILE_FROM_MS;
      this.#db.prepare('INSERT INTO blocks (account, tier, file, until) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET until = max(until, excluded.until)').run(account, tier, all ? '' : file, Date.now() + waitMs);
      const seat = about.seat === 'low' || about.seat === 'high' ? about.seat : null;
      if (about.plan || seat) this.#db.prepare('INSERT INTO accounts (account, plan, seat) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET plan = coalesce(excluded.plan, plan), seat = coalesce(excluded.seat, seat)').run(account, about.plan?.slice(0, 40) ?? null, seat);
    });
  }

  usage(account: string): FigmaUsage {
    const now = Date.now();
    const used = this.#db.prepare('SELECT count(*) AS n FROM calls WHERE account = ? AND tier = ? AND at > ?');
    const blocked = this.#db.prepare('SELECT tier, file, until FROM blocks WHERE account = ? AND until > ? ORDER BY until DESC').all(account, now) as { tier: Tier; file: string; until: number }[];
    return {
      tiers: ([1, 2, 3] as const).map((tier) => ({ tier, limit: this.#limit(account, tier), used: (used.get(account, tier, now - WINDOW_MS) as { n: number }).n })),
      blocked: blocked.map((b) => ({ tier: b.tier, file: b.file || null, until: new Date(b.until).toISOString() })), ...this.#about(account),
    };
  }
  close(): void { this.#db.close(); }
}
