/**
 * SQLite storage for one station: versioned settings, sessions (who played) and results (what
 * happened). The leaderboard is read from the results that carry a score.
 */
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  LEADERBOARD_SIZE,
  type LeaderboardEntry,
  type Outcome,
  rankEntries,
  STATION_SCORE_DIRECTION,
  type StationId,
  type StationSettings,
  StationSettingsSchema,
} from "@haier/shared";
import Database from "better-sqlite3";

/** A game outcome, or the docent's Abort. */
export type ResultOutcome = Outcome | "aborted";

export interface StoredSession {
  sessionId: string;
  displayName: string;
  settingsVersion: number;
  createdAt: string;
  startedAt: string | null;
}

export interface StoredResult {
  sessionId: string;
  entryId: string;
  displayName: string;
  outcome: ResultOutcome;
  score: number | null;
  playedAt: string;
  day: string;
  settingsVersion: number;
}

export interface SettingsVersion {
  version: number;
  settings: StationSettings;
}

/**
 * The schema version in SQLite's `user_version`. Nothing is migrated: nothing is deployed yet, so
 * a database with another version is refused, and the fix is to delete it.
 */
export const SCHEMA_VERSION = 2;

const SCHEMA = `
  CREATE TABLE settings (
    version INTEGER PRIMARY KEY,
    json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    session_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    settings_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    started_at TEXT
  );
  CREATE TABLE results (
    session_id TEXT PRIMARY KEY REFERENCES sessions(session_id),
    entry_id TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    outcome TEXT NOT NULL,
    score REAL,
    played_at TEXT NOT NULL,
    day TEXT NOT NULL,
    settings_version INTEGER NOT NULL
  );
  CREATE INDEX results_by_day ON results(day, score);
`;

interface ResultRow {
  session_id: string;
  entry_id: string;
  display_name: string;
  outcome: ResultOutcome;
  score: number | null;
  played_at: string;
  day: string;
  settings_version: number;
}

interface SessionRow {
  session_id: string;
  display_name: string;
  settings_version: number;
  created_at: string;
  started_at: string | null;
}

function toSession(row: SessionRow): StoredSession {
  return {
    sessionId: row.session_id,
    displayName: row.display_name,
    settingsVersion: row.settings_version,
    createdAt: row.created_at,
    startedAt: row.started_at,
  };
}

function toResult(row: ResultRow): StoredResult {
  return {
    sessionId: row.session_id,
    entryId: row.entry_id,
    displayName: row.display_name,
    outcome: row.outcome,
    score: row.score,
    playedAt: row.played_at,
    day: row.day,
    settingsVersion: row.settings_version,
  };
}

export class Store {
  readonly db: Database.Database;
  readonly station: StationId;
  readonly path: string;
  private readonly order: string;
  private readonly better: string;

  constructor(station: StationId, path: string) {
    this.station = station;
    this.path = path;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = FULL");
    this.db.pragma("foreign_keys = ON");
    this.createOrCheckSchema();
    const lower = STATION_SCORE_DIRECTION[station] === "lower_better";
    this.order = `score ${lower ? "ASC" : "DESC"}, played_at ASC, entry_id ASC`;
    // A row ranks above (?score, ?playedAt, ?entryId) when it is better, or equal and earlier.
    this.better = `(score ${lower ? "<" : ">"} @score
      OR (score = @score AND (played_at < @playedAt
        OR (played_at = @playedAt AND entry_id < @entryId))))`;
  }

  private createOrCheckSchema(): void {
    const version = this.db.pragma("user_version", { simple: true }) as number;
    if (version === SCHEMA_VERSION) return;
    const tables = this.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master").get() as {
      n: number;
    };
    if (version !== 0 || tables.n > 0) {
      this.db.close();
      throw new Error(
        `${this.path}: database schema version ${version}, expected ${SCHEMA_VERSION}. ` +
          "Delete DATA_DIR/station.db; schema changed.",
      );
    }
    this.db.transaction(() => {
      this.db.exec(SCHEMA);
      this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
    })();
  }

  close(): void {
    this.db.close();
  }

  // -------------------------------------------------------------------------------------------
  // Settings

  /** The newest settings, inserting `defaults` as version 1 on first run. */
  currentSettings(defaults: StationSettings): SettingsVersion {
    const row = this.db
      .prepare("SELECT version, json FROM settings ORDER BY version DESC LIMIT 1")
      .get() as { version: number; json: string } | undefined;
    if (row) {
      const parsed = StationSettingsSchema.safeParse(JSON.parse(row.json));
      if (parsed.success && parsed.data.station === this.station) {
        return { version: row.version, settings: parsed.data };
      }
    }
    return this.saveSettings(defaults);
  }

  saveSettings(settings: StationSettings): SettingsVersion {
    const info = this.db
      .prepare("INSERT INTO settings (json, created_at) VALUES (?, ?)")
      .run(JSON.stringify(settings), new Date().toISOString());
    return { version: Number(info.lastInsertRowid), settings };
  }

  /** The settings of one version, or null if it is missing or unreadable. */
  getSettings(version: number): StationSettings | null {
    const row = this.db.prepare("SELECT json FROM settings WHERE version = ?").get(version) as
      | { json: string }
      | undefined;
    if (!row) return null;
    const parsed = StationSettingsSchema.safeParse(JSON.parse(row.json));
    return parsed.success ? parsed.data : null;
  }

  // -------------------------------------------------------------------------------------------
  // Sessions and results

  insertSession(session: StoredSession): void {
    this.db
      .prepare(
        `INSERT INTO sessions (session_id, display_name, settings_version, created_at, started_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        session.sessionId,
        session.displayName,
        session.settingsVersion,
        session.createdAt,
        session.startedAt,
      );
  }

  markStarted(sessionId: string, startedAt: string): void {
    this.db
      .prepare("UPDATE sessions SET started_at = ? WHERE session_id = ?")
      .run(startedAt, sessionId);
  }

  getSession(sessionId: string): StoredSession | null {
    const row = this.db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(sessionId) as
      | SessionRow
      | undefined;
    return row ? toSession(row) : null;
  }

  /** Sessions with no result, newest started first, then the never-started ones. */
  unfinishedSessions(): StoredSession[] {
    const rows = this.db
      .prepare(
        `SELECT s.* FROM sessions s LEFT JOIN results r ON r.session_id = s.session_id
         WHERE r.session_id IS NULL
         ORDER BY s.started_at IS NULL, s.started_at DESC, s.created_at DESC`,
      )
      .all() as SessionRow[];
    return rows.map(toSession);
  }

  getResult(sessionId: string): StoredResult | null {
    const row = this.db.prepare("SELECT * FROM results WHERE session_id = ?").get(sessionId) as
      | ResultRow
      | undefined;
    return row ? toResult(row) : null;
  }

  /** Inserts a result unless the session already has one. Returns the stored result. */
  insertResult(result: StoredResult): StoredResult {
    this.db
      .prepare(
        `INSERT INTO results (session_id, entry_id, display_name, outcome, score, played_at, day, settings_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id) DO NOTHING`,
      )
      .run(
        result.sessionId,
        result.entryId,
        result.displayName,
        result.outcome,
        result.score,
        result.playedAt,
        result.day,
        result.settingsVersion,
      );
    return this.getResult(result.sessionId) as StoredResult;
  }

  // -------------------------------------------------------------------------------------------
  // Leaderboard

  /**
   * Top scores, best first. `day` is one leaderboard day; null means the whole event, from
   * `fromDay` on when it is given (results from earlier days, such as rehearsals, are left off).
   */
  leaderboard(
    day: string | null,
    fromDay: string | null = null,
    limit = LEADERBOARD_SIZE,
  ): LeaderboardEntry[] {
    const where = day !== null ? "AND day = @day" : fromDay !== null ? "AND day >= @fromDay" : "";
    const rows = this.db
      .prepare(
        `SELECT entry_id, display_name, score, played_at FROM results
         WHERE score IS NOT NULL ${where}
         ORDER BY ${this.order} LIMIT @limit`,
      )
      .all({ day, fromDay, limit }) as Pick<
      ResultRow,
      "entry_id" | "display_name" | "score" | "played_at"
    >[];
    const entries = rows.map((r) => ({
      entryId: r.entry_id,
      displayName: r.display_name,
      score: r.score ?? 0,
      playedAt: r.played_at,
    }));
    return rankEntries(entries, STATION_SCORE_DIRECTION[this.station]).map((e) => ({
      entryId: e.entryId,
      rank: e.rank,
      displayName: e.displayName,
      score: e.score,
      playedAt: e.playedAt,
    }));
  }

  /** The rank of a scored result on its day's board (or the event board when `day` is null). */
  rankOf(result: StoredResult, day: string | null): number | null {
    if (result.score === null) return null;
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM results
         WHERE score IS NOT NULL ${day === null ? "" : "AND day = @day"} AND ${this.better}`,
      )
      .get({
        day,
        score: result.score,
        playedAt: result.playedAt,
        entryId: result.entryId,
      }) as { n: number };
    return row.n + 1;
  }

  /** Plays (every finished session except aborts) and the top scores for a day, for the cloud. */
  dayStats(day: string): { plays: number; topScores: number[] } {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM results WHERE day = ? AND outcome != 'aborted'")
      .get(day) as { n: number };
    return { plays: row.n, topScores: this.leaderboard(day).map((e) => e.score) };
  }

  // -------------------------------------------------------------------------------------------
  // Backup

  /**
   * Copies the database to `dir/station-<day>.db` with SQLite's online backup, then keeps only
   * the newest `keep` backups.
   */
  async backup(dir: string, day: string, keep = 14): Promise<string> {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${this.station}-${day}.db`);
    await this.db.backup(file);
    const old = readdirSync(dir)
      .filter((f) => f.startsWith(`${this.station}-`) && f.endsWith(".db"))
      .sort()
      .slice(0, -keep);
    for (const f of old) rmSync(join(dir, f), { force: true });
    return file;
  }
}
