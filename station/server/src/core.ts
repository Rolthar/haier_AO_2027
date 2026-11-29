/**
 * The session state machine:
 *
 *   idle → ready → countdown → playing → result → leaderboard → idle
 *
 * - `player.set` (or Replay) queues a player: idle, ready, result or leaderboard → ready.
 * - Play (or walk-up): ready → countdown. The engine says when the game is live (→ playing),
 *   when an attempt gets a retry (→ countdown) and when it is over (→ result).
 * - result → leaderboard → idle run on the `resultMs` and `leaderboardMs` timers.
 * - Abort: ready, countdown or playing → idle, and the player is offered for Replay.
 *
 * The core is transport-free: the server turns its `onChange` and `onSettings` into WebSocket
 * messages.
 */
import { randomUUID } from "node:crypto";
import {
  type ClientRole,
  checkDisplayName,
  type LastResult,
  type LeaderboardEntry,
  type Player,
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
import type { AbortReason, EngineContext, EngineResult, FinishAck, GameEngine } from "./engine.ts";
import type { ResultOutcome, SettingsVersion, Store, StoredResult } from "./store.ts";

export const GUEST_NAME = "Guest";
/** A session stuck in countdown or playing for this long is aborted with reason `timeout`. */
export const DEFAULT_SESSION_TIMEOUT_MS = 15 * 60_000;

export type SnapshotBody = Omit<z.infer<typeof StationSnapshotMessageSchema>, "v" | "id" | "type">;

export type CommandError = {
  ok: false;
  code: "name_rejected" | "invalid_state" | "stale_session" | "invalid_message";
  message: string;
};
export type CommandResult = { ok: true } | CommandError;

export interface StationCoreOptions {
  station: StationId;
  store: Store;
  engine: GameEngine;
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
  /** Whether a `display` client is connected, and whether the cloud answered lately. */
  links(): { displayConnected: boolean; cloudReachable: boolean };
}

const ok: CommandResult = { ok: true };
const fail = (code: CommandError["code"], message: string): CommandError => ({
  ok: false,
  code,
  message,
});

export class StationCore {
  readonly station: StationId;
  readonly store: Store;
  readonly engine: GameEngine;
  readonly log: Logger;
  hooks: CoreHooks = {
    onChange: () => {},
    onSettings: () => {},
    broadcast: () => {},
    links: () => ({ displayConnected: false, cloudReachable: false }),
  };

  private state: StationState = "idle";
  private session: Session | null = null;
  private lastResult: LastResult | null = null;
  private replayPlayer: Player | null = null;
  private settingsVersion: SettingsVersion;
  private timer: NodeJS.Timeout | null = null;
  private sessionTimer: NodeJS.Timeout | null = null;
  private dayTimer: NodeJS.Timeout | null = null;
  private day: string;
  private readonly sessionTimeoutMs: number;
  private readonly now: () => Date;

  constructor(options: StationCoreOptions) {
    this.station = options.station;
    this.store = options.store;
    this.engine = options.engine;
    this.log = options.log;
    this.now = options.now ?? (() => new Date());
    this.sessionTimeoutMs = options.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS;
    this.settingsVersion = this.store.currentSettings(options.defaultSettings);
    this.day = todayKey(this.now());
  }

  /** Attaches the engine and starts the day-change check (the "today" board resets at 05:00). */
  start(): void {
    this.engine.attach(this.context());
    this.engine.settingsChanged?.(this.settingsVersion.version, this.settingsVersion.settings);
    this.engine.stateChanged?.(this.state, this.session);
    this.dayTimer = setInterval(() => {
      const day = todayKey(this.now());
      if (day !== this.day) {
        this.day = day;
        this.changed();
      }
    }, 30_000);
    this.dayTimer.unref();
  }

  close(): void {
    this.clearTimer();
    this.clearSessionTimer();
    if (this.dayTimer) clearInterval(this.dayTimer);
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

  leaderboardToday(): LeaderboardEntry[] {
    return this.store.leaderboard(todayKey(this.now()));
  }

  snapshot(): SnapshotBody {
    const day = todayKey(this.now());
    const engineHealth = this.engine.health();
    const links = this.hooks.links();
    return {
      station: this.station,
      state: this.state,
      session: this.session,
      lastResult: this.lastResult,
      replay: this.replayPlayer,
      leaderboard: {
        day,
        today: this.store.leaderboard(day),
        event: this.store.leaderboard(null),
      },
      settingsVersion: this.settingsVersion.version,
      health: {
        gameConnected: engineHealth.gameConnected ?? links.displayConnected,
        inputConnected: engineHealth.inputConnected,
        cloudReachable: links.cloudReachable,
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
    this.startSession(this.session);
    return ok;
  }

  abort(sessionId: string, reason: AbortReason = "ambassador"): CommandResult {
    if (!this.session || !["ready", "countdown", "playing"].includes(this.state)) {
      return fail("invalid_state", "Nothing to abort.");
    }
    if (this.session.sessionId !== sessionId) {
      return fail("stale_session", "That session is no longer current.");
    }
    this.endWithAbort(this.session, reason, true);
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
    this.engine.settingsChanged?.(this.settingsVersion.version, this.settingsVersion.settings);
    this.changed();
    return ok;
  }

  /** Walk-up mode: the queued player's game, or a "Guest" game when nobody is queued. */
  walkUp(): boolean {
    if (this.state === "ready" && this.session) {
      this.startSession(this.session);
      return true;
    }
    if (!["idle", "result", "leaderboard"].includes(this.state)) return false;
    this.log.info("walk-up game");
    this.startSession(this.createSession(GUEST_NAME, true));
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Engine reports

  enterPlaying(sessionId: string): boolean {
    if (this.session?.sessionId !== sessionId) return false;
    if (this.state === "playing") return true;
    if (this.state !== "countdown") return false;
    this.transition("playing");
    return true;
  }

  retry(sessionId: string, outcome: ResultOutcome): boolean {
    const session = this.session;
    if (session?.sessionId !== sessionId) return false;
    if (this.state !== "countdown" && this.state !== "playing") return false;
    this.lastResult = {
      sessionId,
      displayName: session.player.displayName,
      outcome,
      score: null,
      rank: null,
      entryId: null,
      endedAt: this.now().toISOString(),
    };
    this.armSessionTimer(session);
    this.transition("countdown");
    return true;
  }

  finish(sessionId: string, result: EngineResult): FinishAck | null {
    const existing = this.store.getResult(sessionId);
    if (existing) return this.ackFor(existing);

    const stored = this.store.getSession(sessionId);
    if (!stored) {
      this.log.warn({ sessionId }, "result for an unknown session");
      return null;
    }
    const scored = result.outcome === "scored";
    if (scored && (result.score === null || !Number.isFinite(result.score) || result.score < 0)) {
      this.log.error({ sessionId, result }, "scored result without a valid score");
      return null;
    }
    const playedAt = this.now();
    const saved = this.store.insertResult({
      sessionId,
      entryId: randomUUID(),
      displayName: stored.displayName,
      outcome: result.outcome,
      score: scored ? result.score : null,
      playedAt: playedAt.toISOString(),
      day: todayKey(playedAt),
      settingsVersion: stored.settingsVersion,
      details: result.details ?? null,
    });
    const ack = this.ackFor(saved);
    this.log.info(
      { sessionId, outcome: saved.outcome, score: saved.score, rank: ack.rank },
      "result",
    );

    const current =
      this.session?.sessionId === sessionId &&
      (this.state === "countdown" || this.state === "playing");
    if (current && this.session) {
      this.clearSessionTimer();
      this.lastResult = this.lastResultFor(saved, ack.rank);
      this.replayPlayer = this.session.player;
      this.showResult();
    }
    if (scored) {
      this.engine.leaderboardChanged?.(this.leaderboardToday(), saved.entryId);
    }
    if (!current && scored) this.changed();
    return ack;
  }

  // -------------------------------------------------------------------------------------------
  // Internals

  private context(): EngineContext {
    return {
      station: this.station,
      log: this.log.child({ component: "engine" }),
      current: () => ({ state: this.state, session: this.session }),
      settings: () => this.settingsVersion,
      leaderboardToday: () => this.leaderboardToday(),
      enterPlaying: (id) => this.enterPlaying(id),
      retry: (id, outcome) => this.retry(id, outcome),
      finish: (id, result) => this.finish(id, result),
      abort: (id, reason) => {
        if (this.session?.sessionId !== id) return false;
        if (!["ready", "countdown", "playing"].includes(this.state)) return false;
        this.endWithAbort(this.session, reason, false);
        return true;
      },
      walkUp: () => this.walkUp(),
      healthChanged: () => this.changed(),
      broadcast: (message, roles) => this.hooks.broadcast(message, roles),
    };
  }

  private queuePlayer(displayName: string): CommandResult {
    if (!["idle", "ready", "result", "leaderboard"].includes(this.state)) {
      return fail("invalid_state", "Wait for the current game to finish.");
    }
    const session = this.createSession(displayName, false);
    this.clearTimer();
    this.session = session;
    this.replayPlayer = null;
    this.transition("ready");
    this.engine.sessionReady?.(session);
    return ok;
  }

  private createSession(displayName: string, walkUp: boolean): Session {
    const session: Session = {
      sessionId: randomUUID(),
      player: { displayName },
      walkUp,
      settingsVersion: this.settingsVersion.version,
      startedAt: null,
    };
    this.store.insertSession({
      sessionId: session.sessionId,
      displayName,
      walkUp,
      settingsVersion: session.settingsVersion,
      createdAt: this.now().toISOString(),
      startedAt: null,
    });
    return session;
  }

  private startSession(session: Session): void {
    this.clearTimer();
    const startedAt = this.now().toISOString();
    this.store.markStarted(session.sessionId, startedAt);
    this.session = { ...session, startedAt };
    this.replayPlayer = null;
    this.armSessionTimer(this.session);
    this.transition("countdown");
    this.log.info({ sessionId: session.sessionId, walkUp: session.walkUp }, "game started");
    this.engine.start(this.session, this.settingsVersion.settings);
  }

  private endWithAbort(session: Session, reason: AbortReason, tellEngine: boolean): void {
    const started = this.state !== "ready";
    this.clearTimer();
    this.clearSessionTimer();
    if (tellEngine && started) this.engine.abort(session.sessionId, reason);
    if (started) {
      const playedAt = this.now();
      const saved = this.store.insertResult({
        sessionId: session.sessionId,
        entryId: randomUUID(),
        displayName: session.player.displayName,
        outcome: "aborted",
        score: null,
        playedAt: playedAt.toISOString(),
        day: todayKey(playedAt),
        settingsVersion: session.settingsVersion,
        details: { reason },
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
      this.endWithAbort(this.session, "timeout", true);
    }, this.sessionTimeoutMs);
  }

  private ackFor(result: StoredResult): FinishAck {
    return {
      sessionId: result.sessionId,
      outcome: result.outcome,
      rank: this.store.rankOf(result, result.day),
      entryId: result.outcome === "scored" ? result.entryId : null,
    };
  }

  private lastResultFor(result: StoredResult, rank: number | null): LastResult {
    return {
      sessionId: result.sessionId,
      displayName: result.displayName,
      outcome: result.outcome,
      score: result.score,
      rank,
      entryId: result.outcome === "scored" ? result.entryId : null,
      endedAt: result.playedAt,
    };
  }

  private transition(state: StationState): void {
    this.state = state;
    this.engine.stateChanged?.(state, this.session);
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
