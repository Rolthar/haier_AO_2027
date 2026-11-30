/**
 * The session state machine:
 *
 *   idle → ready → waiting → playing → idle
 *
 * - `player.set` (or Replay) queues a player: idle or ready → ready.
 * - Play: ready → waiting. The game sees the session on `GET /game/session`.
 * - The game's `start`: waiting → playing. Its `result`: playing → idle, with the result in
 *   `lastResult`. The game owns the result and leaderboard screens.
 * - Abort: ready, waiting or playing → idle. A waiting or playing session is stored as aborted,
 *   so the game's `start` and `result` get a 409, and the player is offered for Replay.
 * - A session waiting or playing for `sessionTimeoutMs` is aborted.
 * - On startup, the newest started session with no result, younger than `sessionTimeoutMs`, is
 *   restored as playing, so a station restart mid-game loses nothing. Every other unfinished
 *   session is stored as aborted.
 *
 * The core is transport-free: the server turns `onChange` into snapshots, and the game routes
 * call `gameSession`, `gameStart` and `gameResult`.
 */
import {
  checkDisplayName,
  type GameError,
  type GameResultRequest,
  type GameResultResponse,
  type GameSessionQuery,
  type GameSessionResponse,
  type LastResult,
  type LeaderboardEntry,
  newUuid,
  outcomeHasScore,
  type Player,
  type Session,
  type StationId,
  type StationSettings,
  StationSettingsSchema,
  type StationSnapshotMessageSchema,
  type StationState,
  todayKey,
} from "@haier/shared";
import type { Logger } from "pino";
import type { z } from "zod";
import type { SettingsVersion, Store, StoredResult } from "./store.ts";

/** A session stuck waiting or playing for this long is aborted. */
export const DEFAULT_SESSION_TIMEOUT_MS = 15 * 60_000;
/** The game counts as connected while it has polled `/game` within this time. */
export const GAME_SEEN_WITHIN_MS = 3000;

export type SnapshotBody = Omit<z.infer<typeof StationSnapshotMessageSchema>, "v" | "id" | "type">;

export type CommandError = {
  ok: false;
  code: "name_rejected" | "invalid_state" | "stale_session" | "invalid_message";
  message: string;
};
export type CommandResult = { ok: true } | CommandError;

/** A game API answer: the HTTP status and the JSON body. */
export type GameReply<T> = { status: 200; body: T } | { status: 400 | 404 | 409; body: GameError };

export interface StationCoreOptions {
  station: StationId;
  store: Store;
  defaultSettings: StationSettings;
  log: Logger;
  sessionTimeoutMs?: number;
  now?: () => Date;
}

export interface CoreHooks {
  /** The snapshot changed. */
  onChange(): void;
  /** Whether the cloud answered lately. */
  cloudReachable(): boolean;
}

const ok: CommandResult = { ok: true };
const fail = (code: CommandError["code"], message: string): CommandError => ({
  ok: false,
  code,
  message,
});
const refuse = (
  status: 400 | 404 | 409,
  reason: GameError["reason"],
  message: string,
): GameReply<never> => ({ status, body: { reason, message } });

export class StationCore {
  readonly station: StationId;
  readonly store: Store;
  readonly log: Logger;
  hooks: CoreHooks = { onChange: () => {}, cloudReachable: () => false };

  private state: StationState = "idle";
  private session: Session | null = null;
  private lastResult: LastResult | null = null;
  private replayPlayer: Player | null = null;
  private settingsVersion: SettingsVersion;
  private sessionTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private day: string;
  private gameSeenAt = 0;
  private devices: { button: boolean | null; plasma: boolean | null } = {
    button: null,
    plasma: null,
  };
  private lastHealthKey = "";
  private readonly sessionTimeoutMs: number;
  private readonly now: () => Date;

  constructor(options: StationCoreOptions) {
    this.station = options.station;
    this.store = options.store;
    this.log = options.log;
    this.now = options.now ?? (() => new Date());
    this.sessionTimeoutMs = options.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS;
    this.settingsVersion = this.store.currentSettings(options.defaultSettings);
    this.day = todayKey(this.now());
    this.restore();
  }

  /** Starts the once-a-second check for a new leaderboard day and for game health changes. */
  start(): void {
    this.tickTimer = setInterval(() => {
      const day = todayKey(this.now());
      const key = JSON.stringify(this.health());
      if (day !== this.day || key !== this.lastHealthKey) {
        this.day = day;
        this.lastHealthKey = key;
        this.changed();
      }
    }, 1000);
    this.tickTimer.unref();
  }

  close(): void {
    this.clearSessionTimer();
    if (this.tickTimer) clearInterval(this.tickTimer);
  }

  // -------------------------------------------------------------------------------------------
  // Reads

  get currentState(): StationState {
    return this.state;
  }

  get currentSession(): Session | null {
    return this.session;
  }

  get settings(): SettingsVersion {
    return this.settingsVersion;
  }

  get gameConnected(): boolean {
    return Date.now() - this.gameSeenAt < GAME_SEEN_WITHIN_MS;
  }

  leaderboardToday(): LeaderboardEntry[] {
    return this.store.leaderboard(todayKey(this.now()));
  }

  leaderboardEvent(): LeaderboardEntry[] {
    return this.store.leaderboard(null, this.settingsVersion.settings.eventStartDate ?? null);
  }

  health(): SnapshotBody["health"] {
    const connected = this.gameConnected;
    return {
      gameConnected: connected,
      // Device status is only as fresh as the game's last poll.
      button: connected ? this.devices.button : null,
      plasma: connected ? this.devices.plasma : null,
      cloudReachable: this.hooks.cloudReachable(),
    };
  }

  snapshot(): SnapshotBody {
    return {
      station: this.station,
      state: this.state,
      session: this.session,
      lastResult: this.lastResult,
      replay: this.replayPlayer,
      leaderboard: {
        day: todayKey(this.now()),
        today: this.leaderboardToday(),
        event: this.leaderboardEvent(),
      },
      settingsVersion: this.settingsVersion.version,
      settings: this.settingsVersion.settings,
      health: this.health(),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Ambassador commands

  setPlayer(input: string): CommandResult {
    const check = checkDisplayName(input);
    if (!check.ok) return fail("name_rejected", check.message);
    return this.queuePlayer(check.name);
  }

  replay(): CommandResult {
    if (!this.replayPlayer) return fail("invalid_state", "There is no one to replay.");
    return this.queuePlayer(this.replayPlayer.displayName);
  }

  play(sessionId: string): CommandResult {
    if (this.state !== "ready" || !this.session) {
      return fail("invalid_state", "No player is ready.");
    }
    if (this.session.sessionId !== sessionId) {
      return fail("stale_session", "That player is no longer queued.");
    }
    this.replayPlayer = null;
    this.armSessionTimer(this.session, this.sessionTimeoutMs);
    this.transition("waiting");
    this.log.info({ sessionId }, "play: waiting for the game");
    return ok;
  }

  abort(sessionId: string): CommandResult {
    const session = this.session;
    if (!session || this.state === "idle") return fail("invalid_state", "Nothing to abort.");
    if (session.sessionId !== sessionId) {
      return fail("stale_session", "That session is no longer current.");
    }
    this.endWithAbort(session, "ambassador");
    return ok;
  }

  updateSettings(input: StationSettings): CommandResult {
    const parsed = StationSettingsSchema.safeParse(input);
    if (!parsed.success) return fail("invalid_message", "Those settings are not valid.");
    if (parsed.data.station !== this.station) {
      return fail("invalid_message", `These are not ${this.station} settings.`);
    }
    this.settingsVersion = this.store.saveSettings(parsed.data);
    this.log.info({ version: this.settingsVersion.version }, "settings updated");
    this.changed();
    return ok;
  }

  // -------------------------------------------------------------------------------------------
  // Game API

  /** Records a game request, for `gameConnected`. */
  touchGame(): void {
    const was = this.gameConnected;
    this.gameSeenAt = Date.now();
    if (!was) this.changed();
  }

  /** `GET /game/session`: the waiting or playing session, and today's board. */
  gameSession(query: GameSessionQuery = {}): GameSessionResponse {
    const devices = {
      button: query.button === undefined ? null : query.button === "ok",
      plasma: query.plasma === undefined ? null : query.plasma === "ok",
    };
    if (devices.button !== this.devices.button || devices.plasma !== this.devices.plasma) {
      this.devices = devices;
      this.changed();
    }
    const s = this.session;
    const live = s && (this.state === "waiting" || this.state === "playing");
    return {
      session: live
        ? {
            id: s.sessionId,
            player: s.player,
            settings: this.store.getSettings(s.settingsVersion) ?? this.settingsVersion.settings,
          }
        : null,
      leaderboard: this.leaderboardToday(),
    };
  }

  /** `POST /game/session/{id}/start`. */
  gameStart(sessionId: string): GameReply<{ ok: true; alreadyStarted: boolean }> {
    const done = this.store.getResult(sessionId);
    if (done?.outcome === "aborted") {
      return refuse(409, "aborted", "The docent aborted this session.");
    }
    if (done) return { status: 200, body: { ok: true, alreadyStarted: true } };
    if (!this.store.getSession(sessionId)) {
      return refuse(404, "unknown_session", "No such session.");
    }
    const current = this.session?.sessionId === sessionId ? this.session : null;
    if (current && this.state === "playing") {
      return { status: 200, body: { ok: true, alreadyStarted: true } };
    }
    if (current && this.state === "waiting") {
      const startedAt = this.now().toISOString();
      this.store.markStarted(sessionId, startedAt);
      this.session = { ...current, startedAt };
      this.armSessionTimer(this.session, this.sessionTimeoutMs);
      this.transition("playing");
      this.log.info({ sessionId }, "game started");
      return { status: 200, body: { ok: true, alreadyStarted: false } };
    }
    return refuse(409, "replaced", "Another player is queued now.");
  }

  /** `POST /game/session/{id}/result`. Stored once; a repeat returns the current rank. */
  gameResult(sessionId: string, request: GameResultRequest): GameReply<GameResultResponse> {
    const done = this.store.getResult(sessionId);
    if (done?.outcome === "aborted") {
      return refuse(409, "aborted", "The docent aborted this session.");
    }
    if (done) return { status: 200, body: this.resultReply(done) };
    if (!this.store.getSession(sessionId)) {
      return refuse(404, "unknown_session", "No such session.");
    }
    const session = this.session;
    if (session?.sessionId !== sessionId || this.state !== "playing") {
      return refuse(409, "replaced", "This session is not playing.");
    }

    const playedAt = this.now();
    const saved = this.store.insertResult({
      sessionId,
      entryId: newUuid(),
      displayName: session.player.displayName,
      outcome: request.outcome,
      score: outcomeHasScore(request.outcome) ? request.score : null,
      playedAt: playedAt.toISOString(),
      day: todayKey(playedAt),
      settingsVersion: session.settingsVersion,
    });
    const reply = this.resultReply(saved);
    this.log.info(
      { sessionId, outcome: saved.outcome, score: saved.score, rank: reply.rank },
      "result",
    );
    this.clearSessionTimer();
    this.lastResult = this.lastResultFor(saved, reply.rank);
    this.replayPlayer = session.player;
    this.session = null;
    this.transition("idle");
    return { status: 200, body: reply };
  }

  // -------------------------------------------------------------------------------------------
  // Internals

  /** Restores a game that was playing when the station stopped; aborts every other leftover. */
  private restore(): void {
    const unfinished = this.store.unfinishedSessions();
    const newest = unfinished.find((s) => s.startedAt !== null);
    const age = newest?.startedAt ? this.now().getTime() - Date.parse(newest.startedAt) : Infinity;
    const restore = newest && age < this.sessionTimeoutMs ? newest : null;
    for (const s of unfinished) {
      if (s !== restore) this.storeAbort(s.sessionId, s.displayName, s.settingsVersion);
    }
    if (!restore) return;
    this.session = {
      sessionId: restore.sessionId,
      player: { displayName: restore.displayName },
      settingsVersion: restore.settingsVersion,
      startedAt: restore.startedAt,
    };
    this.state = "playing";
    this.armSessionTimer(this.session, this.sessionTimeoutMs - age);
    this.log.warn({ sessionId: restore.sessionId }, "restored a game that was playing at restart");
  }

  private resultReply(result: StoredResult): GameResultResponse {
    const scored = result.score !== null;
    return {
      rank: scored ? this.store.rankOf(result, result.day) : null,
      entryId: scored ? result.entryId : null,
      leaderboard: this.leaderboardToday(),
    };
  }

  private queuePlayer(displayName: string): CommandResult {
    if (this.state !== "idle" && this.state !== "ready") {
      return fail("invalid_state", "Wait for the current game to finish.");
    }
    const session: Session = {
      sessionId: newUuid(),
      player: { displayName },
      settingsVersion: this.settingsVersion.version,
      startedAt: null,
    };
    this.store.insertSession({
      sessionId: session.sessionId,
      displayName,
      settingsVersion: session.settingsVersion,
      createdAt: this.now().toISOString(),
      startedAt: null,
    });
    // A replaced queued player is finished as aborted, so it can never be started.
    if (this.session) {
      const old = this.session;
      this.storeAbort(old.sessionId, old.player.displayName, old.settingsVersion);
    }
    this.session = session;
    this.replayPlayer = null;
    this.transition("ready");
    return ok;
  }

  private storeAbort(
    sessionId: string,
    displayName: string,
    settingsVersion: number,
  ): StoredResult {
    const playedAt = this.now();
    return this.store.insertResult({
      sessionId,
      entryId: newUuid(),
      displayName,
      outcome: "aborted",
      score: null,
      playedAt: playedAt.toISOString(),
      day: todayKey(playedAt),
      settingsVersion,
    });
  }

  private endWithAbort(session: Session, reason: "ambassador" | "timeout"): void {
    this.clearSessionTimer();
    const saved = this.storeAbort(
      session.sessionId,
      session.player.displayName,
      session.settingsVersion,
    );
    // A queued player who never played leaves no result on the iPad.
    if (this.state !== "ready") this.lastResult = this.lastResultFor(saved, null);
    this.log.info({ sessionId: session.sessionId, reason }, "session aborted");
    this.replayPlayer = session.player;
    this.session = null;
    this.transition("idle");
  }

  private armSessionTimer(session: Session, ms: number): void {
    this.clearSessionTimer();
    this.sessionTimer = setTimeout(
      () => {
        this.sessionTimer = null;
        if (this.session?.sessionId !== session.sessionId) return;
        this.log.warn({ sessionId: session.sessionId }, "session timed out");
        this.endWithAbort(this.session, "timeout");
      },
      Math.max(0, ms),
    );
  }

  private lastResultFor(result: StoredResult, rank: number | null): LastResult {
    return {
      sessionId: result.sessionId,
      displayName: result.displayName,
      outcome: result.outcome,
      score: result.score,
      rank,
      entryId: rank === null ? null : result.entryId,
      endedAt: result.playedAt,
    };
  }

  private transition(state: StationState): void {
    this.state = state;
    this.changed();
  }

  private changed(): void {
    this.hooks.onChange();
  }

  private clearSessionTimer(): void {
    if (this.sessionTimer) clearTimeout(this.sessionTimer);
    this.sessionTimer = null;
  }
}
