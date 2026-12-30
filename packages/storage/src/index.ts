import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TrueframeError } from '@trueframe/shared-types';

export interface Artifact {
  id: string; sessionId: string | null; kind: string; mime: string; sha256: string; bytes: number;
  path: string; meta: Record<string, unknown>; createdAt: string;
}
export type SessionStatus = 'active' | 'completed' | 'cancelled';
export interface Session { id: string; status: SessionStatus; meta: Record<string, unknown>; createdAt: string; updatedAt: string }
export interface Iteration { sessionId: string; number: number; summary: Record<string, unknown>; reportArtifact: string; createdAt: string }
export interface Baseline {
  id: string; name: string; environment: string; version: number; artifactId: string;
  status: 'proposed' | 'approved' | 'superseded'; note: string; createdAt: string; approvedAt: string | null;
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png', 'image/svg+xml': 'svg', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'application/json': 'json', 'application/pdf': 'pdf',
};

export type RunStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
/** One execution of a workflow. `state` is what it needs to continue after an interruption. */
export interface Run {
  id: string; sessionId: string; status: RunStatus; stage: string; input: Record<string, unknown>; state: Record<string, unknown>; error: string | null;
  cancelRequested: boolean; createdAt: string; updatedAt: string;
}
export interface RunEvent { seq: number; runId: string | null; at: string; stage: string; kind: string; message: string; data: Record<string, unknown> }
export interface Approval {
  id: string; runId: string; status: 'pending' | 'approved' | 'rejected' | 'applied'; title: string; detail: Record<string, unknown>; createdAt: string; decidedAt: string | null; decidedBy: string | null;
}
/** `queued`: waits for another one. `done`: the agent ended by itself, which does not say that everything is right. */
export type FixStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped';
/** Differences that a person gave to an agent to correct. */
export interface Fix {
  id: string; /** What they were found in: `run:<id>` or `report:<artifact id>`. */ source: string; status: FixStatus; input: Record<string, unknown>; state: Record<string, unknown>;
  /** The process that started the agent. */
  owner: number; /** The workflow of the agent. */ runId: string | null; error: string | null; createdAt: string; startedAt: string | null; updatedAt: string;
}
export interface OpenedDesign { id: string; fileKey: string; nodeId: string | null; version: string | null; name: string; openedAt: string }
/** What a deletion took away. Files that something else still uses stay, and are not counted. */
export interface Deleted { records: number; files: number; freedBytes: number }

/** What of the records changed, for those who show them. `stored`: any artifact. */
export type Topic = 'designs' | 'runs' | 'reports' | 'snapshots' | 'stored' | 'baselines' | 'links' | 'sessions' | 'projects';
const TOPICS: Record<Topic, string[]> = {
  designs: ['designs'], runs: ['runs', 'approvals', 'fixes'], reports: [], snapshots: [], stored: ['artifacts'], baselines: ['baselines'], links: ['mappings'], sessions: ['sessions', 'iterations'], projects: ['projects'],
};
/** The database counts by itself, so changes made by other processes count too. */
const MARKS = `CREATE TABLE IF NOT EXISTS marks (topic TEXT PRIMARY KEY, n INTEGER NOT NULL);
${Object.entries(TOPICS).map(([topic, tables]) => `INSERT OR IGNORE INTO marks VALUES ('${topic}', 0);
${tables.flatMap((t) => ['INSERT', 'UPDATE', 'DELETE'].map((on) => `CREATE TRIGGER IF NOT EXISTS mark_${t}_${on.toLowerCase()} AFTER ${on} ON ${t} BEGIN UPDATE marks SET n = n + 1 WHERE topic = '${topic}'; END;`)).join('\n')}`).join('\n')}
CREATE TRIGGER IF NOT EXISTS mark_kind AFTER INSERT ON artifacts WHEN NEW.kind IN ('report', 'plugin-snapshot') BEGIN UPDATE marks SET n = n + 1 WHERE topic = CASE NEW.kind WHEN 'report' THEN 'reports' ELSE 'snapshots' END; END;`;

type Row = Record<string, string | number | null>;

const BUSY = 5;
/**
 * SQLite waits for others by itself, except when it turns new data into the kind that several can use. Two that start
 * at the same moment, such as an agent and the dashboard, then stand in each other's way. All of it can be done again.
 */
function patiently(open: () => void): void {
  for (const end = Date.now() + 10_000; ;) {
    try { return open(); } catch (e) {
      if (((e as { errcode?: number }).errcode ?? 0) % 256 !== BUSY || Date.now() > end) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 + Math.random() * 40);
    }
  }
}
/**
 * SQLite for records and a content-addressed folder for bytes. Blobs are never
 * overwritten: the same content always has the same path.
 */
export class Store {
  readonly root: string;
  readonly #db: DatabaseSync;

  constructor(root: string) {
    this.root = resolve(root);
    // Designs and screenshots can be confidential: owner access only.
    mkdirSync(join(this.root, 'blobs'), { recursive: true, mode: 0o700 });
    const db = join(this.root, 'trueframe.db');
    this.#db = new DatabaseSync(db);
    // SQLite gives its side files the same mode.
    chmodSync(db, 0o600);
    patiently(() => this.#db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, sha256 TEXT NOT NULL, mime TEXT NOT NULL, meta TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, status TEXT NOT NULL, meta TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, session_id TEXT, kind TEXT NOT NULL, mime TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, meta TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS artifacts_session ON artifacts (session_id, created_at);
      CREATE TABLE IF NOT EXISTS iterations (session_id TEXT NOT NULL, number INTEGER NOT NULL, summary TEXT NOT NULL, report_artifact TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (session_id, number));
      CREATE TABLE IF NOT EXISTS baselines (id TEXT PRIMARY KEY, name TEXT NOT NULL, environment TEXT NOT NULL, version INTEGER NOT NULL, artifact_id TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL, approved_at TEXT, UNIQUE (name, environment, version));
      CREATE TABLE IF NOT EXISTS mappings (project TEXT NOT NULL, figma_key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (project, figma_key));
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL, stage TEXT NOT NULL, input TEXT NOT NULL, state TEXT NOT NULL, error TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, at TEXT NOT NULL, stage TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_run ON events (run_id, seq);
      CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, status TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT);
      CREATE TABLE IF NOT EXISTS fixes (id TEXT PRIMARY KEY, source TEXT NOT NULL, status TEXT NOT NULL, input TEXT NOT NULL, state TEXT NOT NULL, owner INTEGER NOT NULL, run_id TEXT, error TEXT, created_at TEXT NOT NULL, started_at TEXT, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS fixes_source ON fixes (source, created_at);
      CREATE TABLE IF NOT EXISTS designs (id TEXT PRIMARY KEY, file_key TEXT NOT NULL, node_id TEXT, version TEXT, name TEXT NOT NULL, opened_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects (root TEXT PRIMARY KEY, name TEXT, framework TEXT, seen_at TEXT NOT NULL);
      ${MARKS}
    `));
  }

  close(): void { this.#db.close(); }

  /** Grows with every change to what a topic is about, whoever made it. */
  marks(): Record<Topic, number> { return Object.fromEntries(this.#all('SELECT topic, n FROM marks').map((r) => [r['topic'], r['n']])) as Record<Topic, number>; }

  #get(sql: string, ...a: (string | number | null)[]) { return this.#db.prepare(sql).get(...a) as Row | undefined; }
  #all(sql: string, ...a: (string | number | null)[]) { return this.#db.prepare(sql).all(...a) as Row[]; }
  #run(sql: string, ...a: (string | number | null)[]) { return this.#db.prepare(sql).run(...a); }

  blobPath(sha256: string, mime: string): string {
    return join(this.root, 'blobs', sha256.slice(0, 2), `${sha256}.${EXTENSIONS[mime] ?? 'bin'}`);
  }
  putBlob(data: Uint8Array, mime: string): { sha256: string; path: string } {
    const sha256 = createHash('sha256').update(data).digest('hex');
    const path = this.blobPath(sha256, mime);
    if (!existsSync(path)) {
      mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
      // Written aside and renamed, so a crash cannot leave a truncated blob behind.
      const tmp = `${path}.${randomUUID()}`;
      writeFileSync(tmp, data, { mode: 0o600 });
      renameSync(tmp, path);
    }
    return { sha256, path };
  }

  cacheGet(key: string): { path: string; mime: string; meta: Record<string, unknown>; createdAt: string } | undefined {
    const r = this.#get('SELECT * FROM cache WHERE key = ?', key);
    if (!r) return undefined;
    const path = this.blobPath(String(r['sha256']), String(r['mime']));
    // The folder can be cleaned by hand; treat that as a miss.
    if (!existsSync(path)) return undefined;
    return { path, mime: String(r['mime']), meta: JSON.parse(String(r['meta'])), createdAt: String(r['created_at']) };
  }
  cachePut(key: string, data: Uint8Array, mime: string, meta: Record<string, unknown> = {}): string {
    const b = this.putBlob(data, mime);
    this.#run('INSERT OR REPLACE INTO cache VALUES (?, ?, ?, ?, ?)', key, b.sha256, mime, JSON.stringify(meta), new Date().toISOString());
    return b.path;
  }

  /** Drops the oldest downloads until the rest fit. Recent ones stay, because open designs read them. */
  pruneCache(maxBytes: number, keepNewerThanMs = 3_600_000): { removed: number; freedBytes: number; keptBytes: number } {
    const rows = this.#all('SELECT key, sha256, mime, created_at FROM cache ORDER BY created_at DESC').map((r) => {
      const path = this.blobPath(String(r['sha256']), String(r['mime']));
      return { key: String(r['key']), sha: String(r['sha256']), path, at: Date.parse(String(r['created_at'])), bytes: existsSync(path) ? statSync(path).size : 0 };
    });
    let kept = 0;
    const out = { removed: 0, freedBytes: 0, keptBytes: 0 };
    for (const r of rows) {
      if (kept + r.bytes <= maxBytes || Date.now() - r.at < keepNewerThanMs) { kept += r.bytes; continue; }
      this.#run('DELETE FROM cache WHERE key = ?', r.key);
      out.removed++;
      // The same content may also be an artifact, or cached under another key.
      if (this.#get('SELECT 1 FROM artifacts WHERE sha256 = ? UNION SELECT 1 FROM cache WHERE sha256 = ?', r.sha, r.sha)) continue;
      rmSync(r.path, { force: true });
      out.freedBytes += r.bytes;
    }
    return { ...out, keptBytes: kept };
  }

  /** Deletes records in one step, and then the files nothing points at any more. */
  #delete(take: () => Row[]): Deleted {
    this.#db.exec('BEGIN IMMEDIATE');
    let gone: Row[];
    try { gone = take(); this.#db.exec('COMMIT'); } catch (e) { this.#db.exec('ROLLBACK'); throw e; }
    const out: Deleted = { records: gone.length, files: 0, freedBytes: 0 };
    for (const [path, sha] of new Map(gone.filter((r) => r['sha256']).map((r) => [this.blobPath(String(r['sha256']), String(r['mime'])), String(r['sha256'])]))) {
      if (!existsSync(path) || this.#get('SELECT 1 FROM artifacts WHERE sha256 = ? UNION SELECT 1 FROM cache WHERE sha256 = ?', sha, sha)) continue;
      out.freedBytes += statSync(path).size;
      out.files++;
      rmSync(path, { force: true });
    }
    return out;
  }

  /** Deletes a workflow with everything it recorded. A picture that a baseline uses stays, since baselines are approved by people. */
  deleteRun(id: string): Deleted {
    const { sessionId } = this.getRun(id);
    return this.#delete(() => {
      this.#run('UPDATE artifacts SET session_id = NULL WHERE session_id = ? AND id IN (SELECT artifact_id FROM baselines)', sessionId);
      this.#run('UPDATE fixes SET run_id = NULL WHERE run_id = ?', id);
      return [
        ...this.#all("DELETE FROM fixes WHERE source IN (?, ?) OR source IN (SELECT 'report:' || id FROM artifacts WHERE session_id = ?) RETURNING id", `run:${id}`, `ask:${id}`, sessionId),
        ...this.#all('DELETE FROM artifacts WHERE session_id = ? RETURNING sha256, mime', sessionId),
        ...this.#all('DELETE FROM iterations WHERE session_id = ? RETURNING number', sessionId), ...this.#all('DELETE FROM events WHERE run_id = ? RETURNING seq', id),
        ...this.#all('DELETE FROM approvals WHERE run_id = ? RETURNING id', id), ...this.#all('DELETE FROM runs WHERE id = ? RETURNING id', id), ...this.#all('DELETE FROM sessions WHERE id = ? RETURNING id', sessionId),
      ];
    });
  }
  /** Deletes these artifacts, except those that a baseline uses, and what comparisons in sessions said about them. */
  deleteArtifacts(ids: string[]): Deleted {
    return this.#delete(() => ids.flatMap((id) => [
      ...this.#all('DELETE FROM iterations WHERE report_artifact = ? RETURNING number', id),
      ...this.#all('DELETE FROM fixes WHERE source = ? RETURNING id', `report:${id}`),
      ...this.#all('DELETE FROM artifacts WHERE id = ? AND id NOT IN (SELECT artifact_id FROM baselines) RETURNING sha256, mime', id),
    ]));
  }
  /** Artifacts made from a design, in whatever version it was. */
  designArtifacts(fileKey: string, nodeId: string | null): Artifact[] {
    // The ID of a design is `file@version/node`.
    return this.#all(`SELECT * FROM artifacts WHERE json_extract(meta, '$.designId') LIKE ? ORDER BY created_at, rowid`, `${fileKey}@%`).map((r) => this.#artifact(r))
      .filter((a) => String(a.meta['designId']).replace(/^[^/]*\//, '') === (nodeId ?? 'file'));
  }
  /** Forgets a design in all its versions, and drops what was downloaded of it. What was made from it stays. */
  deleteDesign(fileKey: string, nodeId: string | null): Deleted {
    return this.#delete(() => {
      const gone = this.#all('DELETE FROM designs WHERE file_key = ? AND node_id IS ? RETURNING id', fileKey, nodeId);
      // What the whole file shares goes with its last design.
      const last = !this.#get('SELECT 1 FROM designs WHERE file_key = ?', fileKey);
      const own = `/${nodeId ?? 'file'}`;
      const keys = this.#all(`SELECT key FROM cache WHERE instr(key, ':' || ? || '@') OR key = 'rest:head:' || ?`, fileKey, fileKey).map((r) => String(r['key']))
        .filter((k) => last || k.replace(/^[^/]*(?=\/)/, '').replace(/[?#].*$/, '') === own);
      return [...gone, ...keys.flatMap((k) => this.#all('DELETE FROM cache WHERE key = ? RETURNING sha256, mime', k))];
    });
  }
  forgetProject(root: string): boolean { return this.#run('DELETE FROM projects WHERE root = ?', root).changes > 0; }

  #artifact(r: Row): Artifact {
    return {
      id: String(r['id']), sessionId: r['session_id'] as string | null, kind: String(r['kind']), mime: String(r['mime']),
      sha256: String(r['sha256']), bytes: Number(r['bytes']), path: this.blobPath(String(r['sha256']), String(r['mime'])),
      meta: JSON.parse(String(r['meta'])), createdAt: String(r['created_at']),
    };
  }
  addArtifact(a: { data: Uint8Array; mime: string; kind: string; sessionId?: string | undefined; meta?: Record<string, unknown> }): Artifact {
    if (a.sessionId) this.getSession(a.sessionId);
    const b = this.putBlob(a.data, a.mime);
    const id = `art_${randomUUID()}`;
    this.#run('INSERT INTO artifacts VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, a.sessionId ?? null, a.kind, a.mime, b.sha256,
      a.data.byteLength, JSON.stringify(a.meta ?? {}), new Date().toISOString());
    return this.getArtifact(id);
  }
  /** Makes artifacts part of a session, so that they go with it. Those of another session stay there. */
  adoptArtifacts(sessionId: string, ids: string[]): void { for (const id of ids) this.#run('UPDATE artifacts SET session_id = ? WHERE id = ? AND session_id IS NULL', sessionId, id); }
  /** Stores a file's content as an artifact, then deletes the file. */
  adoptFile(path: string, a: { mime: string; kind: string; sessionId?: string | undefined; meta?: Record<string, unknown> }): Artifact {
    const stored = this.addArtifact({ ...a, data: readFileSync(path) });
    rmSync(path);
    return stored;
  }
  hasArtifact(id: string): boolean { return !!this.#get('SELECT 1 FROM artifacts WHERE id = ?', id); }
  getArtifact(id: string): Artifact {
    const r = this.#get('SELECT * FROM artifacts WHERE id = ?', id);
    if (!r) throw new TrueframeError('artifact_not_found', `No artifact ${id}`);
    return this.#artifact(r);
  }
  recentArtifacts(kind: string, limit = 20): Artifact[] {
    return this.#all('SELECT * FROM artifacts WHERE kind = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', kind, limit).map((r) => this.#artifact(r));
  }
  /** Bytes on disk by kind. Shared content is counted once per record that points at it. */
  usage(): { kind: string; count: number; bytes: number }[] {
    return this.#all('SELECT kind, COUNT(*) AS count, SUM(bytes) AS bytes FROM artifacts GROUP BY kind ORDER BY bytes DESC').map((r) => ({ kind: String(r['kind']), count: Number(r['count']), bytes: Number(r['bytes']) }));
  }
  listArtifacts(sessionId: string): Artifact[] {
    return this.#all('SELECT * FROM artifacts WHERE session_id = ? ORDER BY created_at, rowid', sessionId).map((r) => this.#artifact(r));
  }

  #session(r: Row): Session {
    return { id: String(r['id']), status: r['status'] as SessionStatus, meta: JSON.parse(String(r['meta'])), createdAt: String(r['created_at']), updatedAt: String(r['updated_at']) };
  }
  createSession(meta: Record<string, unknown>): Session {
    const id = `ses_${randomUUID()}`;
    const now = new Date().toISOString();
    this.#run('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)', id, 'active', JSON.stringify(meta), now, now);
    return this.getSession(id);
  }
  getSession(id: string): Session {
    const r = this.#get('SELECT * FROM sessions WHERE id = ?', id);
    if (!r) throw new TrueframeError('session_not_found', `No session ${id}`);
    return this.#session(r);
  }
  listSessions(limit = 50): Session[] { return this.#all('SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?', limit).map((r) => this.#session(r)); }
  /** Rejects sessions that are finished, so a cancelled one cannot keep growing. */
  requireActive(id: string): Session {
    const s = this.getSession(id);
    if (s.status !== 'active') throw new TrueframeError('session_not_active', `Session ${id} is ${s.status}`);
    return s;
  }
  setSessionStatus(id: string, status: SessionStatus): Session {
    this.requireActive(id);
    this.#run('UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?', status, new Date().toISOString(), id);
    return this.getSession(id);
  }

  addIteration(sessionId: string, summary: Record<string, unknown>, reportArtifact: string): Iteration {
    this.requireActive(sessionId);
    const now = new Date().toISOString();
    const r = this.#get(
      `INSERT INTO iterations SELECT ?, COALESCE(MAX(number), 0) + 1, ?, ?, ? FROM iterations WHERE session_id = ? RETURNING number`,
      sessionId, JSON.stringify(summary), reportArtifact, now, sessionId);
    this.#run('UPDATE sessions SET updated_at = ? WHERE id = ?', now, sessionId);
    return { sessionId, number: Number(r?.['number']), summary, reportArtifact, createdAt: now };
  }
  listIterations(sessionId: string): Iteration[] {
    return this.#all('SELECT * FROM iterations WHERE session_id = ? ORDER BY number', sessionId).map((r) => ({
      sessionId, number: Number(r['number']), summary: JSON.parse(String(r['summary'])),
      reportArtifact: String(r['report_artifact']), createdAt: String(r['created_at']),
    }));
  }

  #baseline(r: Row): Baseline {
    return {
      id: String(r['id']), name: String(r['name']), environment: String(r['environment']), version: Number(r['version']),
      artifactId: String(r['artifact_id']), status: r['status'] as Baseline['status'], note: String(r['note']),
      createdAt: String(r['created_at']), approvedAt: r['approved_at'] as string | null,
    };
  }
  /** A proposal changes nothing until {@link approveBaseline} is called. */
  proposeBaseline(b: { name: string; environment: string; artifactId: string; note?: string }): Baseline {
    this.getArtifact(b.artifactId);
    const id = `bas_${randomUUID()}`;
    this.#run(
      `INSERT INTO baselines SELECT ?, ?, ?, COALESCE(MAX(version), 0) + 1, ?, 'proposed', ?, ?, NULL FROM baselines WHERE name = ? AND environment = ?`,
      id, b.name, b.environment, b.artifactId, b.note ?? '', new Date().toISOString(), b.name, b.environment);
    return this.getBaseline(id);
  }
  getBaseline(id: string): Baseline {
    const r = this.#get('SELECT * FROM baselines WHERE id = ?', id);
    if (!r) throw new TrueframeError('baseline_not_found', `No baseline ${id}`);
    return this.#baseline(r);
  }
  approveBaseline(id: string): { approved: Baseline; superseded: Baseline | null } {
    const b = this.getBaseline(id);
    if (b.status !== 'proposed') throw new TrueframeError('baseline_not_proposed', `Baseline ${id} is already ${b.status}`);
    const old = this.approvedBaseline(b.name, b.environment);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      if (old) this.#run(`UPDATE baselines SET status = 'superseded' WHERE id = ?`, old.id);
      this.#run(`UPDATE baselines SET status = 'approved', approved_at = ? WHERE id = ?`, new Date().toISOString(), id);
      this.#db.exec('COMMIT');
    } catch (e) {
      this.#db.exec('ROLLBACK');
      throw e;
    }
    return { approved: this.getBaseline(id), superseded: old ? this.getBaseline(old.id) : null };
  }
  approvedBaseline(name: string, environment: string): Baseline | undefined {
    const r = this.#get(`SELECT * FROM baselines WHERE name = ? AND environment = ? AND status = 'approved'`, name, environment);
    return r && this.#baseline(r);
  }
  listBaselines(name?: string): Baseline[] {
    const rows = name ? this.#all('SELECT * FROM baselines WHERE name = ? ORDER BY environment, version', name)
      : this.#all('SELECT * FROM baselines ORDER BY name, environment, version');
    return rows.map((r) => this.#baseline(r));
  }

  // ---- runs ----
  #run_(r: Row): Run {
    return {
      id: String(r['id']), sessionId: String(r['session_id']), status: r['status'] as RunStatus, stage: String(r['stage']), input: JSON.parse(String(r['input'])), state: JSON.parse(String(r['state'])),
      error: r['error'] as string | null, cancelRequested: r['cancel_requested'] === 1, createdAt: String(r['created_at']), updatedAt: String(r['updated_at']),
    };
  }
  createRun(sessionId: string, input: Record<string, unknown>): Run {
    this.requireActive(sessionId);
    const id = `run_${randomUUID()}`;
    const now = new Date().toISOString();
    this.#run('INSERT INTO runs VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)', id, sessionId, 'running', 'understand', JSON.stringify(input), '{}', now, now);
    return this.getRun(id);
  }
  getRun(id: string): Run {
    const r = this.#get('SELECT * FROM runs WHERE id = ?', id);
    if (!r) throw new TrueframeError('run_not_found', `No run ${id}`);
    return this.#run_(r);
  }
  listRuns(limit = 50): Run[] { return this.#all('SELECT * FROM runs ORDER BY created_at DESC, rowid DESC LIMIT ?', limit).map((r) => this.#run_(r)); }
  updateRun(id: string, u: { status?: RunStatus; stage?: string; state?: Record<string, unknown>; error?: string | null }): Run {
    const r = this.getRun(id);
    this.#run('UPDATE runs SET status = ?, stage = ?, state = ?, error = ?, updated_at = ? WHERE id = ?',
      u.status ?? r.status, u.stage ?? r.stage, JSON.stringify(u.state ?? r.state), u.error === undefined ? r.error : u.error, new Date().toISOString(), id);
    return this.getRun(id);
  }
  /** Takes over a run that is not being worked on. Only one caller can succeed. */
  claimRun(id: string, from: RunStatus[]): boolean {
    this.getRun(id);
    return this.#run(`UPDATE runs SET status = 'running', cancel_requested = 0, error = NULL, updated_at = ? WHERE id = ? AND status IN (${from.map(() => '?').join(',')})`, new Date().toISOString(), id, ...from).changes === 1;
  }
  /** Read by whichever process executes the run. */
  requestCancel(id: string): void { this.getRun(id); this.#run('UPDATE runs SET cancel_requested = 1 WHERE id = ?', id); }

  // ---- fixes ----
  #fix(r: Row): Fix {
    return {
      id: String(r['id']), source: String(r['source']), status: r['status'] as FixStatus, input: JSON.parse(String(r['input'])), state: JSON.parse(String(r['state'])), owner: Number(r['owner']),
      runId: r['run_id'] as string | null, error: r['error'] as string | null, createdAt: String(r['created_at']), startedAt: r['started_at'] as string | null, updatedAt: String(r['updated_at']),
    };
  }
  createFix(source: string, input: Record<string, unknown>, owner: number): Fix {
    const id = `fix_${randomUUID()}`;
    const now = new Date().toISOString();
    this.#run("INSERT INTO fixes VALUES (?, ?, 'queued', ?, '{}', ?, NULL, NULL, ?, NULL, ?)", id, source, JSON.stringify(input), owner, now, now);
    return this.getFix(id);
  }
  getFix(id: string): Fix {
    const r = this.#get('SELECT * FROM fixes WHERE id = ?', id);
    if (!r) throw new TrueframeError('fix_not_found', `No fix ${id}`);
    return this.#fix(r);
  }
  /** The newest first. */
  listFixes(o: { source?: string; open?: boolean; runId?: string } = {}): Fix[] {
    const where = [o.source !== undefined && 'source = ?', o.runId !== undefined && 'run_id = ?', o.open && "status IN ('queued', 'running')"].filter(Boolean);
    return this.#all(`SELECT * FROM fixes ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, rowid DESC LIMIT 200`, ...[o.source, o.runId].filter((x): x is string => x !== undefined)).map((r) => this.#fix(r));
  }
  /** Begins one that waits. One at a time: two agents would change the same files. Whoever asks second gets `false`. */
  claimFix(id: string): boolean {
    const now = new Date().toISOString();
    return this.#run("UPDATE fixes SET status = 'running', started_at = ?, updated_at = ? WHERE id = ? AND status = 'queued' AND NOT EXISTS (SELECT 1 FROM fixes WHERE status = 'running')", now, now, id).changes === 1;
  }
  /** With `from`, only while it is in one of these. Says whether it was changed. */
  updateFix(id: string, u: { status?: FixStatus; input?: Record<string, unknown>; state?: Record<string, unknown>; runId?: string; error?: string | null }, from?: FixStatus[]): boolean {
    const f = this.getFix(id);
    const only = from ?? [f.status];
    return this.#run(`UPDATE fixes SET status = ?, input = ?, state = ?, run_id = ?, error = ?, updated_at = ? WHERE id = ? AND status IN (${only.map(() => '?').join(',')})`,
      u.status ?? f.status, JSON.stringify(u.input ?? f.input), JSON.stringify(u.state ?? f.state), u.runId ?? f.runId, u.error === undefined ? f.error : u.error, new Date().toISOString(), id, ...only).changes === 1;
  }

  addEvent(e: { runId?: string | undefined; stage: string; kind: string; message: string; data?: Record<string, unknown> }): number {
    return Number(this.#run('INSERT INTO events (run_id, at, stage, kind, message, data) VALUES (?, ?, ?, ?, ?, ?)', e.runId ?? null, new Date().toISOString(), e.stage, e.kind, e.message, JSON.stringify(e.data ?? {})).lastInsertRowid);
  }
  listEvents(o: { runId?: string | undefined; after?: number; limit?: number } = {}): RunEvent[] {
    const rows = o.runId ? this.#all('SELECT * FROM events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?', o.runId, o.after ?? 0, o.limit ?? 500)
      : this.#all('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?', o.after ?? 0, o.limit ?? 500);
    return rows.map((r) => ({ seq: Number(r['seq']), runId: r['run_id'] as string | null, at: String(r['at']), stage: String(r['stage']), kind: String(r['kind']), message: String(r['message']), data: JSON.parse(String(r['data'])) }));
  }
  lastEventSeq(): number { return Number(this.#get('SELECT COALESCE(MAX(seq), 0) AS seq FROM events')?.['seq'] ?? 0); }

  #approval(r: Row): Approval {
    return { id: String(r['id']), runId: String(r['run_id']), status: r['status'] as Approval['status'], title: String(r['title']), detail: JSON.parse(String(r['detail'])), createdAt: String(r['created_at']), decidedAt: r['decided_at'] as string | null, decidedBy: r['decided_by'] as string | null };
  }
  requestApproval(runId: string, title: string, detail: Record<string, unknown>): Approval {
    const id = `apr_${randomUUID()}`;
    this.#run(`INSERT INTO approvals VALUES (?, ?, 'pending', ?, ?, ?, NULL, NULL)`, id, runId, title, JSON.stringify(detail), new Date().toISOString());
    return this.getApproval(id);
  }
  getApproval(id: string): Approval {
    const r = this.#get('SELECT * FROM approvals WHERE id = ?', id);
    if (!r) throw new TrueframeError('approval_not_found', `No approval request ${id}`);
    return this.#approval(r);
  }
  listApprovals(o: { runId?: string; status?: Approval['status'] } = {}): Approval[] {
    return this.#all('SELECT * FROM approvals WHERE (? IS NULL OR run_id = ?) AND (? IS NULL OR status = ?) ORDER BY created_at, rowid', o.runId ?? null, o.runId ?? null, o.status ?? null, o.status ?? null).map((r) => this.#approval(r));
  }
  decideApproval(id: string, decision: 'approved' | 'rejected', by: string): Approval {
    this.getApproval(id);
    const { changes } = this.#run(`UPDATE approvals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'`, decision, new Date().toISOString(), by, id);
    if (!changes) throw new TrueframeError('approval_already_decided', `${id} was already decided`);
    return this.getApproval(id);
  }
  markApplied(id: string): void { this.#run(`UPDATE approvals SET status = 'applied' WHERE id = ? AND status = 'approved'`, id); }

  rememberDesign(d: Omit<OpenedDesign, 'openedAt'>): void { this.#run('INSERT OR REPLACE INTO designs VALUES (?, ?, ?, ?, ?, ?)', d.id, d.fileKey, d.nodeId, d.version, d.name, new Date().toISOString()); }
  /** Each design once, in the version it was last opened in. With `versions`, every one it was ever opened in. */
  recentDesigns(limit = 20, o: { versions?: boolean } = {}): OpenedDesign[] {
    // Of a group, SQLite takes the other columns from the row that holds the maximum. Two in one millisecond are told apart by the order they came in.
    return this.#all(`SELECT *, MAX(opened_at || printf('%016d', rowid)) AS last FROM designs GROUP BY ${o.versions ? 'id' : 'file_key, node_id'} ORDER BY last DESC LIMIT ?`, limit).map((r) => ({ id: String(r['id']), fileKey: String(r['file_key']), nodeId: r['node_id'] as string | null, version: r['version'] as string | null, name: String(r['name']), openedAt: String(r['opened_at']) }));
  }
  rememberProject(p: { root: string; name: string | null; framework: string | null }): void { this.#run('INSERT OR REPLACE INTO projects VALUES (?, ?, ?, ?)', p.root, p.name, p.framework, new Date().toISOString()); }
  recentProjects(limit = 20): { root: string; name: string | null; framework: string | null; seenAt: string }[] {
    return this.#all('SELECT * FROM projects ORDER BY seen_at DESC LIMIT ?', limit).map((r) => ({ root: String(r['root']), name: r['name'] as string | null, framework: r['framework'] as string | null, seenAt: String(r['seen_at']) }));
  }

  setMapping(project: string, figmaKey: string, value: Record<string, unknown>): void {
    this.#run('INSERT OR REPLACE INTO mappings VALUES (?, ?, ?, ?)', project, figmaKey, JSON.stringify(value), new Date().toISOString());
  }
  /** Says whether there was one. */
  removeMapping(project: string, figmaKey: string): boolean {
    return this.#run('DELETE FROM mappings WHERE project = ? AND figma_key = ?', project, figmaKey).changes > 0;
  }
  listMappings(project: string): { figmaKey: string; value: Record<string, unknown>; updatedAt: string }[] {
    return this.#all('SELECT * FROM mappings WHERE project = ? ORDER BY updated_at DESC', project).map((r) => ({ figmaKey: String(r['figma_key']), value: JSON.parse(String(r['value'])), updatedAt: String(r['updated_at']) }));
  }
  getMappings(project: string): Map<string, Record<string, unknown>> {
    return new Map(this.#all('SELECT * FROM mappings WHERE project = ?', project).map((r) => [String(r['figma_key']), JSON.parse(String(r['value']))]));
  }
}
