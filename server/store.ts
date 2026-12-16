// SQLite persistence (node:sqlite, no native dependency).
// Tables keep the concepts apart: owned_games (Steam), game_metadata (provider),
// user_game_state + feedback_events (me). Nothing cascades: removing or re-importing
// games never touches metadata, overrides or feedback.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Answers,
  AchievementReport,
  AchievementStats,
  CoverageReport,
  EnrichmentStatus,
  FeedbackEvent,
  FeedbackKind,
  GameMetadata,
  GameOverrides,
  GameRecord,
  OwnedGame,
  PlayMode,
  SyncReport,
} from '../core/types';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS owned_games (
  app_id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  playtime_forever INTEGER,
  playtime_2weeks INTEGER,
  last_played_at INTEGER,
  first_seen_at TEXT NOT NULL,
  last_imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS game_metadata (
  app_id INTEGER PRIMARY KEY,
  provider TEXT,
  provider_id INTEGER,
  genres TEXT NOT NULL DEFAULT '[]',
  themes TEXT NOT NULL DEFAULT '[]',
  modes TEXT NOT NULL DEFAULT '[]',
  raw_modes TEXT NOT NULL DEFAULT '[]',
  summary TEXT,
  cover_image_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','enriched','unmatched','error')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS user_game_state (
  app_id INTEGER PRIMARY KEY,
  hidden INTEGER NOT NULL DEFAULT 0,
  easy_to_stop INTEGER,
  min_session_minutes INTEGER,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  time TEXT NOT NULL,
  effort TEXT NOT NULL,
  mood TEXT NOT NULL,
  mode TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_app ON feedback_events(app_id);
CREATE TABLE IF NOT EXISTS achievements (
  app_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('done','none','private','error')),
  total INTEGER,
  unlocked INTEGER,
  rarest_percent REAL,
  playtime_at_check INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT
);
CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  received INTEGER NOT NULL,
  added INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  message TEXT NOT NULL
);
`;

type Row = Record<string, unknown>;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const json = <T>(v: unknown): T => JSON.parse(String(v)) as T;

export interface IncomingGame {
  appId: number;
  title: string | null;
  playtimeForever: number | null;
  playtime2Weeks: number | null;
  lastPlayedAt: number | null;
}

export interface MetadataResult {
  providerId: number | null;
  genres: string[];
  themes: string[];
  modes: PlayMode[];
  rawModes: string[];
  summary: string | null;
  coverImageId?: string | null;
}

export class Store {
  readonly db: DatabaseSync;

  constructor(path = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
    this.db.exec(SCHEMA);
    this.migrate();
  }

  /** Additive migrations for databases created by older versions. */
  private migrate(): void {
    const cols = new Set(this.db.prepare('PRAGMA table_info(game_metadata)').all().map((c) => String(c.name)));
    if (!cols.has('cover_image_id')) this.db.exec('ALTER TABLE game_metadata ADD COLUMN cover_image_id TEXT');
  }

  close(): void {
    this.db.close();
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---------- settings ----------
  getSetting(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return r ? String(r.value) : null;
  }
  setSetting(key: string, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else
      this.db
        .prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, value);
  }

  /** Wipes everything. Only used for an explicit "start over" / leaving the demo. */
  resetAll(): void {
    this.db.exec(
      'DELETE FROM owned_games; DELETE FROM game_metadata; DELETE FROM user_game_state; DELETE FROM feedback_events; DELETE FROM achievements; DELETE FROM sync_log; DELETE FROM settings;',
    );
  }

  // ---------- owned games ----------
  /**
   * Upsert by App ID. Fields Steam did not supply keep their previous value.
   * Games missing from this response are left alone (never auto-deleted).
   */
  upsertOwnedGames(games: IncomingGame[], at: string): { added: number; updated: number } {
    const exists = this.db.prepare('SELECT 1 FROM owned_games WHERE app_id = ?');
    const upsert = this.db.prepare(`
      INSERT INTO owned_games(app_id, title, playtime_forever, playtime_2weeks, last_played_at, first_seen_at, last_imported_at)
      VALUES(:appId, COALESCE(:title, 'App ' || :appId), :pf, :p2, :lp, :at, :at)
      ON CONFLICT(app_id) DO UPDATE SET
        title = COALESCE(:title, owned_games.title),
        playtime_forever = COALESCE(:pf, owned_games.playtime_forever),
        playtime_2weeks = COALESCE(:p2, owned_games.playtime_2weeks),
        last_played_at = COALESCE(:lp, owned_games.last_played_at),
        last_imported_at = :at`);
    const ensureMeta = this.db.prepare('INSERT OR IGNORE INTO game_metadata(app_id) VALUES(?)');
    return this.tx(() => {
      let added = 0;
      let updated = 0;
      for (const g of games) {
        if (exists.get(g.appId)) updated++;
        else added++;
        upsert.run({
          appId: g.appId,
          title: g.title,
          pf: g.playtimeForever,
          p2: g.playtime2Weeks,
          lp: g.lastPlayedAt,
          at,
        });
        ensureMeta.run(g.appId);
      }
      return { added, updated };
    });
  }

  countGames(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM owned_games').get()!.n);
  }

  logSync(r: SyncReport): void {
    this.db
      .prepare('INSERT INTO sync_log(at, ok, received, added, updated, message) VALUES(?,?,?,?,?,?)')
      .run(r.at, r.ok ? 1 : 0, r.received, r.added, r.updated, r.message);
  }

  lastSync(): SyncReport | null {
    const r = this.db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 1').get();
    if (!r) return null;
    return {
      ok: r.ok === 1,
      at: String(r.at),
      received: Number(r.received),
      added: Number(r.added),
      updated: Number(r.updated),
      message: String(r.message),
    };
  }

  // ---------- metadata / enrichment queue ----------
  /**
   * Next App IDs due for enrichment: pending first, then temporary errors whose backoff
   * expired and unmatched games whose re-check time has come (IGDB adds mappings over time).
   * Previously played games first, so the picker becomes useful early.
   */
  dueForEnrichment(limit: number, nowMs: number, exclude: Iterable<number> = []): number[] {
    const ex = [...exclude];
    const rows = this.db
      .prepare(
        `SELECT m.app_id FROM game_metadata m JOIN owned_games g ON g.app_id = m.app_id
         WHERE (m.status = 'pending' OR (m.status IN ('error', 'unmatched') AND m.next_attempt_at <= ?))
         ${ex.length ? `AND m.app_id NOT IN (${ex.map(() => '?').join(',')})` : ''}
         ORDER BY (m.status = 'pending') DESC, (COALESCE(g.playtime_forever, 0) > 0) DESC, COALESCE(g.last_played_at, 0) DESC,
                  COALESCE(g.playtime_forever, 0) DESC, m.app_id
         LIMIT ?`,
      )
      .all(nowMs, ...ex, limit);
    return rows.map((r) => Number(r.app_id));
  }

  /** Earliest time a temporary error becomes retryable, if any. */
  nextRetryAt(): number | null {
    const r = this.db
      .prepare(
        `SELECT MIN(m.next_attempt_at) AS t FROM game_metadata m JOIN owned_games g ON g.app_id = m.app_id WHERE m.status = 'error'`,
      )
      .get();
    return num(r?.t);
  }

  saveMetadata(appId: number, provider: string, r: MetadataResult, at: string): void {
    this.db
      .prepare(
        `UPDATE game_metadata SET provider = ?, provider_id = ?, genres = ?, themes = ?, modes = ?, raw_modes = ?,
           summary = ?, cover_image_id = ?, status = 'enriched', last_error = NULL, updated_at = ? WHERE app_id = ?`,
      )
      .run(
        provider,
        r.providerId,
        JSON.stringify(r.genres),
        JSON.stringify(r.themes),
        JSON.stringify(r.modes),
        JSON.stringify(r.rawModes),
        r.summary,
        r.coverImageId ?? null,
        at,
        appId,
      );
  }

  /** Cached as unmatched until `recheckAt` (ms), then looked up again. */
  markUnmatched(appId: number, provider: string, recheckAt: number, at: string): void {
    this.db
      .prepare(
        `UPDATE game_metadata SET provider = ?, status = 'unmatched', last_error = NULL, attempts = 0,
           next_attempt_at = ?, updated_at = ? WHERE app_id = ?`,
      )
      .run(provider, recheckAt, at, appId);
  }

  /** Manual "retry lookups": unmatched and failed games go back to the queue now. */
  requeueLookups(): number {
    const r = this.db
      .prepare(
        `UPDATE game_metadata SET status = 'pending', attempts = 0, next_attempt_at = 0, last_error = NULL
         WHERE status IN ('unmatched', 'error')`,
      )
      .run();
    return Number(r.changes);
  }

  markError(appId: number, error: string, nextAttemptAt: number, at: string): void {
    this.db
      .prepare(
        `UPDATE game_metadata SET status = 'error', attempts = attempts + 1, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE app_id = ?`,
      )
      .run(error.slice(0, 500), nextAttemptAt, at, appId);
  }

  attempts(appId: number): number {
    return Number(this.db.prepare('SELECT attempts FROM game_metadata WHERE app_id = ?').get(appId)?.attempts ?? 0);
  }

  coverage(): Omit<CoverageReport, 'running' | 'providerAvailable' | 'providerNote'> {
    const rows = this.db
      .prepare(
        `SELECT COALESCE(m.status, 'pending') AS s, COUNT(*) AS n FROM owned_games g
         LEFT JOIN game_metadata m ON m.app_id = g.app_id GROUP BY s`,
      )
      .all();
    const c = { total: 0, pending: 0, enriched: 0, unmatched: 0, error: 0 };
    for (const r of rows) {
      const n = Number(r.n);
      c[String(r.s) as EnrichmentStatus] += n;
      c.total += n;
    }
    return c;
  }

  // ---------- achievements ----------
  /**
   * Played games whose achievements are due: never checked, played since the last check,
   * or a failed / private check whose retry time has come. Most recently played first.
   */
  dueForAchievements(limit: number, nowMs: number): number[] {
    return this.db
      .prepare(
        `SELECT g.app_id FROM owned_games g LEFT JOIN achievements a ON a.app_id = g.app_id
         WHERE COALESCE(g.playtime_forever, 0) > 0 AND (
           a.app_id IS NULL
           OR (a.status IN ('done', 'none') AND COALESCE(a.playtime_at_check, -1) <> g.playtime_forever)
           OR (a.status IN ('error', 'private') AND a.next_attempt_at <= ?))
         ORDER BY (a.app_id IS NULL) DESC, COALESCE(g.last_played_at, 0) DESC, g.playtime_forever DESC, g.app_id
         LIMIT ?`,
      )
      .all(nowMs, limit)
      .map((r) => Number(r.app_id));
  }

  /** `stats` null = the game has no achievements. */
  saveAchievements(appId: number, stats: AchievementStats | null, at: string): void {
    this.db
      .prepare(
        `INSERT INTO achievements(app_id, status, total, unlocked, rarest_percent, playtime_at_check, attempts, last_error, next_attempt_at, checked_at)
         VALUES(:id, :status, :total, :unlocked, :rarest, (SELECT playtime_forever FROM owned_games WHERE app_id = :id), 0, NULL, 0, :at)
         ON CONFLICT(app_id) DO UPDATE SET status = excluded.status, total = excluded.total, unlocked = excluded.unlocked,
           rarest_percent = excluded.rarest_percent, playtime_at_check = excluded.playtime_at_check, attempts = 0,
           last_error = NULL, next_attempt_at = 0, checked_at = excluded.checked_at`,
      )
      .run({
        id: appId,
        status: stats ? 'done' : 'none',
        total: stats?.total ?? null,
        unlocked: stats?.unlocked ?? null,
        rarest: stats?.rarestPercent ?? null,
        at,
      });
  }

  /** Keeps previously loaded numbers; only the status and retry time change. */
  markAchievementsRetry(appId: number, status: 'error' | 'private', error: string | null, nextAttemptAt: number, at: string): void {
    this.db
      .prepare(
        `INSERT INTO achievements(app_id, status, attempts, last_error, next_attempt_at, checked_at) VALUES(?, ?, 1, ?, ?, ?)
         ON CONFLICT(app_id) DO UPDATE SET status = excluded.status, attempts = achievements.attempts + 1,
           last_error = excluded.last_error, next_attempt_at = excluded.next_attempt_at, checked_at = excluded.checked_at`,
      )
      .run(appId, status, error?.slice(0, 500) ?? null, nextAttemptAt, at);
  }

  achievementAttempts(appId: number): number {
    return Number(this.db.prepare('SELECT attempts FROM achievements WHERE app_id = ?').get(appId)?.attempts ?? 0);
  }

  achievementCoverage(): Omit<AchievementReport, 'running' | 'available' | 'privateProfile' | 'note'> {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS played,
           SUM(a.status IN ('done', 'none')) AS checked,
           SUM(a.status = 'done' AND a.total > 0) AS with_ach,
           SUM(a.app_id IS NULL) AS pending,
           SUM(a.status IN ('error', 'private')) AS errors
         FROM owned_games g LEFT JOIN achievements a ON a.app_id = g.app_id
         WHERE COALESCE(g.playtime_forever, 0) > 0`,
      )
      .get()!;
    return {
      played: Number(r.played),
      checked: Number(r.checked ?? 0),
      withAchievements: Number(r.with_ach ?? 0),
      pending: Number(r.pending ?? 0),
      errors: Number(r.errors ?? 0),
    };
  }

  // ---------- user state ----------
  private ensureUserState(appId: number, at: string): void {
    this.db.prepare('INSERT OR IGNORE INTO user_game_state(app_id, updated_at) VALUES(?, ?)').run(appId, at);
  }

  setHidden(appId: number, hidden: boolean, at: string): void {
    this.ensureUserState(appId, at);
    this.db.prepare('UPDATE user_game_state SET hidden = ?, updated_at = ? WHERE app_id = ?').run(hidden ? 1 : 0, at, appId);
  }

  setOverrides(appId: number, o: GameOverrides, at: string): void {
    this.ensureUserState(appId, at);
    if (o.easyToStop !== undefined)
      this.db
        .prepare('UPDATE user_game_state SET easy_to_stop = ?, updated_at = ? WHERE app_id = ?')
        .run(o.easyToStop ? 1 : 0, at, appId);
    if (o.minSessionMinutes !== undefined)
      this.db
        .prepare('UPDATE user_game_state SET min_session_minutes = ?, updated_at = ? WHERE app_id = ?')
        .run(o.minSessionMinutes, at, appId);
  }

  addFeedback(appId: number, kind: FeedbackKind, answers: Answers, mode: PlayMode | null, at: string): void {
    this.db
      .prepare('INSERT INTO feedback_events(app_id, kind, time, effort, mood, mode, created_at) VALUES(?,?,?,?,?,?,?)')
      .run(appId, kind, answers.time, answers.effort, answers.mood, mode, at);
  }

  feedbackCount(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM feedback_events').get()!.n);
  }

  hiddenGames(): Array<{ appId: number; title: string }> {
    return this.db
      .prepare(
        `SELECT u.app_id, COALESCE(g.title, 'App ' || u.app_id) AS title FROM user_game_state u
         LEFT JOIN owned_games g ON g.app_id = u.app_id WHERE u.hidden = 1 ORDER BY title`,
      )
      .all()
      .map((r) => ({ appId: Number(r.app_id), title: String(r.title) }));
  }

  gameExists(appId: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM owned_games WHERE app_id = ?').get(appId);
  }

  // ---------- read model for ranking ----------
  allRecords(): GameRecord[] {
    const games = this.db.prepare('SELECT * FROM owned_games').all();
    const meta = new Map(this.db.prepare('SELECT * FROM game_metadata').all().map((r) => [Number(r.app_id), r]));
    const users = new Map(this.db.prepare('SELECT * FROM user_game_state').all().map((r) => [Number(r.app_id), r]));
    // Numbers from the last successful check stay valid while a re-check is pending or failed.
    const ach = new Map(
      this.db
        .prepare('SELECT * FROM achievements WHERE total IS NOT NULL AND total > 0')
        .all()
        .map((r) => [
          Number(r.app_id),
          { total: Number(r.total), unlocked: Number(r.unlocked), rarestPercent: num(r.rarest_percent) } as AchievementStats,
        ]),
    );
    const feedback = new Map<number, FeedbackEvent[]>();
    for (const f of this.db.prepare('SELECT * FROM feedback_events ORDER BY id').all()) {
      const appId = Number(f.app_id);
      const list = feedback.get(appId) ?? [];
      list.push({
        appId,
        kind: String(f.kind) as FeedbackKind,
        answers: { time: f.time, effort: f.effort, mood: f.mood } as Answers,
        mode: f.mode === null ? null : (String(f.mode) as PlayMode),
        createdAt: String(f.created_at),
      });
      feedback.set(appId, list);
    }
    return games.map((g) => {
      const appId = Number(g.app_id);
      const m = meta.get(appId);
      const u = users.get(appId);
      return {
        game: toOwnedGame(g),
        metadata: m ? toMetadata(m) : null,
        user: {
          appId,
          hidden: u?.hidden === 1,
          overrides: toOverrides(u),
          feedback: feedback.get(appId) ?? [],
        },
        achievements: ach.get(appId) ?? null,
      };
    });
  }
}

function toOwnedGame(r: Row): OwnedGame {
  return {
    appId: Number(r.app_id),
    title: String(r.title),
    playtimeForever: num(r.playtime_forever),
    playtime2Weeks: num(r.playtime_2weeks),
    lastPlayedAt: num(r.last_played_at) || null,
    lastImportedAt: String(r.last_imported_at),
  };
}

function toMetadata(r: Row): GameMetadata {
  return {
    appId: Number(r.app_id),
    provider: (r.provider ?? 'igdb') as GameMetadata['provider'],
    providerId: num(r.provider_id),
    genres: json(r.genres),
    themes: json(r.themes),
    modes: json(r.modes),
    rawModes: json(r.raw_modes),
    summary: r.summary === null ? null : String(r.summary),
    coverImageId: r.cover_image_id == null ? null : String(r.cover_image_id),
    status: String(r.status) as EnrichmentStatus,
    attempts: Number(r.attempts),
    lastError: r.last_error === null ? null : String(r.last_error),
    updatedAt: r.updated_at === null ? null : String(r.updated_at),
  };
}

function toOverrides(r: Row | undefined): GameOverrides {
  const o: GameOverrides = {};
  if (!r) return o;
  if (r.easy_to_stop !== null) o.easyToStop = r.easy_to_stop === 1;
  if (r.min_session_minutes !== null) o.minSessionMinutes = Number(r.min_session_minutes);
  return o;
}
