/**
 * The session state machine:
 *
 *   idle → ready → countdown → playing → result → leaderboard → idle
 *
 * - `player.set` (or Replay) queues a player: idle, ready, result or leaderboard → ready.
 * - Play: ready → countdown. The session is now waiting for the game, which sees it on
 *   `GET /game/session`.
 * - The game's `start`: countdown → playing. Its `result`: playing → result.
 * - result → leaderboard → idle run on the `resultMs` and `leaderboardMs` timers.
 * - Abort: ready, countdown or playing → idle. A started session is stored as aborted, so the
 *   game's `start` and `result` get a 409, and the player is offered for Replay.
 *
 * The core is transport-free: the server turns `onChange` and `onSettings` into WebSocket
 * messages, and the game routes call `gameSession`, `gameStart` and `gameResult`.
 */
import {
  type ClientRole,
  checkDisplayName,
  type GameError,
  type GameResultRequest,
  type GameResultResponse,
  type GameSessionResponse,
  type LastResult,
  type LeaderboardEntry,
  newUuid,
  outcomeHasScore,
  type Player,
  SCORING_OUTCOMES,
  type ServerMessage,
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
  onSettings(settings: SettingsVersion): void;
  broadcast(message: ServerMessage, roles: readonly ClientRole[]): void;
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
  hooks: CoreHooks = {
    onChange: () => {},
    onSettings: () => {},
    broadcast: () => {},
    cloudReachable: () => false,
  };

  private state: StationState = "idle";
  private session: Session | null = null;
  private lastResult: LastResult | null = null;
  private replayPlayer: Player | null = null;
  private settingsVersion: SettingsVersion;
  private timer: NodeJS.Timeout | null = null;
  private sessionTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private day: string;
  private gameSeenAt = 0;
  private gameWasConnected = false;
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
  }

  /** Starts the once-a-second check for a new leaderboard day and for game connection changes. */
  start(): void {
    this.tickTimer = setInterval(() => {
      const day = todayKey(this.now());
      const connected = this.gameConnected;
      if (day !== this.day || connected !== this.gameWasConnected) {
        this.day = day;
        this.gameWasConnected = connected;
        this.changed();
      }
    }, 1000);
    this.tickTimer.unref();
  }

  close(): void {
    this.clearTimer();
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
      health: {
        gameConnected: this.gameConnected,
        inputConnected: null,
        cloudReachable: this.hooks.cloudReachable(),
      },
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
    this.clearTimer();
    this.replayPlayer = null;
    this.armSessionTimer(this.session);
    this.transition("countdown");
    this.log.info({ sessionId }, "play: waiting for the game");
    return ok;
  }

  abort(sessionId: string): CommandResult {
    const session = this.session;
    if (!session || !["ready", "countdown", "playing"].includes(this.state)) {
      return fail("invalid_state", "Nothing to abort.");
    }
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
    this.hooks.onSettings(this.settingsVersion);
    this.changed();
    return ok;
  }

  // -------------------------------------------------------------------------------------------
  // Game API

  /** Records a game request, for `gameConnected`. */
  touchGame(): void {
    this.gameSeenAt = Date.now();
    if (!this.gameWasConnected) {
      this.gameWasConnected = true;
      this.changed();
    }
  }

  /** `GET /game/session`: the waiting or playing session, and today's board. */
  gameSession(): GameSessionResponse {
    const s = this.session;
    const live = s && (this.state === "countdown" || this.state === "playing");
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
  gameStart(sessionId: string): GameReply<{ ok: true }> {
    const done = this.store.getResult(sessionId);
    if (done?.outcome === "aborted")
      return refuse(409, "aborted", "The docent aborted this session.");
    if (done) return { status: 200, body: { ok: true } };
    const stored = this.store.getSession(sessionId);
    if (!stored) return refuse(404, "unknown_session", "No such session.");

    const current = this.session?.sessionId === sessionId ? this.session : null;
    if (current && this.state === "playing") return { status: 200, body: { ok: true } };
    if (current && this.state === "countdown") {
      const startedAt = this.now().toISOString();
      this.store.markStarted(sessionId, startedAt);
      this.session = { ...current, startedAt };
      this.armSessionTimer(this.session);
      this.transition("playing");
      this.log.info({ sessionId }, "game started");
      return { status: 200, body: { ok: true } };
    }
    // A session started before a station restart can still be finished.
    if (!current && stored.startedAt) return { status: 200, body: { ok: true } };
    return refuse(409, "replaced", "Another player is queued now.");
  }

  /** `POST /game/session/{id}/result`. Stored once; repeats get the same answer. */
  gameResult(sessionId: string, request: GameResultRequest): GameReply<GameResultResponse> {
    const done = this.store.getResult(sessionId);
    if (done?.outcome === "aborted") {
      return refuse(409, "aborted", "The docent aborted this session.");
    }
    if (done) return { status: 200, body: this.resultReply(done) };
    const stored = this.store.getSession(sessionId);
    if (!stored) return refuse(404, "unknown_session", "No such session.");

    const current =
      this.session?.sessionId === sessionId &&
      (this.state === "countdown" || this.state === "playing");
    if (!current && !stored.startedAt) {
      return refuse(409, "replaced", "Another player is queued now.");
    }

    const scored = outcomeHasScore(request.outcome);
    if (scored && request.score === null) {
      return refuse(400, "invalid_request", "A scoring outcome needs a score.");
    }
    const playedAt = this.now();
    const saved = this.store.insertResult({
      sessionId,
      entryId: newUuid(),
      displayName: stored.displayName,
      outcome: request.outcome,
      score: scored ? request.score : null,
      playedAt: playedAt.toISOString(),
      day: todayKey(playedAt),
      settingsVersion: stored.settingsVersion,
    });
    const reply = this.resultReply(saved);
    this.log.info(
      { sessionId, outcome: saved.outcome, score: saved.score, rank: reply.rank },
      "result",
    );

    if (current && this.session) {
      this.clearSessionTimer();
      this.lastResult = this.lastResultFor(saved, reply.rank);
      this.replayPlayer = this.session.player;
      this.showResult();
    } else {
      this.changed();
    }
    return { status: 200, body: reply };
  }

  // -------------------------------------------------------------------------------------------
  // Internals

  private resultReply(result: StoredResult): GameResultResponse {
    const scored = SCORING_OUTCOMES.includes(result.outcome) && result.score !== null;
    return {
      rank: scored ? this.store.rankOf(result, result.day) : null,
      entryId: scored ? result.entryId : null,
      leaderboard: this.leaderboardToday(),
    };
  }

  private queuePlayer(displayName: string): CommandResult {
    if (!["idle", "ready", "result", "leaderboard"].includes(this.state)) {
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
    this.clearTimer();
    this.session = session;
    this.replayPlayer = null;
    this.transition("ready");
    return ok;
  }

  private endWithAbort(session: Session, reason: "ambassador" | "timeout"): void {
    const wasLive = this.state !== "ready";
    this.clearTimer();
    this.clearSessionTimer();
    if (wasLive) {
      const playedAt = this.now();
      const saved = this.store.insertResult({
        sessionId: session.sessionId,
        entryId: newUuid(),
        displayName: session.player.displayName,
        outcome: "aborted",
        score: null,
        playedAt: playedAt.toISOString(),
        day: todayKey(playedAt),
        settingsVersion: session.settingsVersion,
      });
      this.lastResult = this.lastResultFor(saved, null);
    }
    this.log.info({ sessionId: session.sessionId, reason }, "session aborted");
    this.replayPlayer = session.player;
    this.session = null;
    this.transition("idle");
  }

  private showResult(): void {
    const { resultMs, leaderboardMs } = this.settingsVersion.settings;
    this.transition("result");
    this.timer = setTimeout(() => {
      this.transition("leaderboard");
      this.timer = setTimeout(() => {
        this.timer = null;
        this.session = null;
        this.transition("idle");
      }, leaderboardMs);
    }, resultMs);
  }

  private armSessionTimer(session: Session): void {
    this.clearSessionTimer();
    this.sessionTimer = setTimeout(() => {
      this.sessionTimer = null;
      if (this.session?.sessionId !== session.sessionId) return;
      this.log.warn({ sessionId: session.sessionId }, "session timed out");
      this.endWithAbort(this.session, "timeout");
    }, this.sessionTimeoutMs);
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

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private clearSessionTimer(): void {
    if (this.sessionTimer) clearTimeout(this.sessionTimer);
    this.sessionTimer = null;
  }
}
