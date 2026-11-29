/**
 * The game engine plugs a game into the station. The station owns players, sessions, the
 * leaderboard and settings; the engine runs the game itself and reports what happened.
 *
 * - Precision runs its engine in-process (button + LED strip).
 * - Rally uses `ExternalGameEngine`, which speaks the Unity protocol on the loopback-only
 *   `/game` WebSocket.
 */
import type {
  ClientMessage,
  ClientRole,
  LeaderboardEntry,
  ServerMessage,
  Session,
  StationId,
  StationSettings,
  StationState,
} from "@haier/shared";
import type { Logger } from "pino";
import type { ResultOutcome } from "./store.ts";

export type AbortReason = "ambassador" | "interrupted" | "timeout" | "error";

/** What the engine reports when a session ends. */
export interface EngineResult {
  outcome: ResultOutcome;
  /** Required when `outcome` is `scored`; ignored otherwise. */
  score: number | null;
  /** Extra data kept with the result (Rally: steps, peak rate…). */
  details?: Record<string, unknown>;
}

/** What the station replies to a finished session (Rally sends it back as `result.ack`). */
export interface FinishAck {
  sessionId: string;
  outcome: ResultOutcome;
  rank: number | null;
  entryId: string | null;
}

/** The station, as the engine sees it. */
export interface EngineContext {
  readonly station: StationId;
  readonly log: Logger;
  /** The station state and the current session, if any. */
  current(): { state: StationState; session: Session | null };
  settings(): { version: number; settings: StationSettings };
  /** Today's leaderboard, best first. */
  leaderboardToday(): LeaderboardEntry[];
  /** Countdown is over and the game is live. Returns false if the session is not current. */
  enterPlaying(sessionId: string): boolean;
  /**
   * A failed attempt that gets another go (Precision's "too early" retry). The station shows the
   * attempt as the last result and goes back to `countdown`.
   */
  retry(sessionId: string, outcome: ResultOutcome): boolean;
  /**
   * The session ended. Stores the result (idempotent by session id, so a resent result is safe,
   * including one for a session from before a restart) and returns the ack, or null if the
   * session is unknown.
   */
  finish(sessionId: string, result: EngineResult): FinishAck | null;
  /** The engine gave up on the current session (for example Unity disconnected). */
  abort(sessionId: string, reason: AbortReason): boolean;
  /** Walk-up mode: start a "Guest" game (or the queued player's game) with no iPad. */
  walkUp(): boolean;
  /** Input or game health changed; the station sends a new snapshot. */
  healthChanged(): void;
  /** Sends a message to every client with one of these roles. */
  broadcast(message: ServerMessage, roles: readonly ClientRole[]): void;
}

/** A client connected on `/game` (Unity), after its `hello`. */
export interface GameConnection {
  readonly id: string;
  send(message: ServerMessage): void;
  close(): void;
}

export interface EngineHealth {
  /**
   * The game front end is connected (Rally: Unity). Null lets the station decide: it then
   * reports whether a `display` client (Precision's TV page) is connected.
   */
  gameConnected: boolean | null;
  /** Precision: button and LED controller. Rally: the pad. Null if unknown. */
  inputConnected: boolean | null;
}

export interface GameEngine {
  /** Called once, before the station accepts clients. */
  attach(ctx: EngineContext): void;
  /** The ambassador pressed Play (or walk-up started a game). The station is in `countdown`. */
  start(session: Session, settings: StationSettings): void;
  /** The station aborted the session (ambassador, timeout). Not called for `ctx.abort`. */
  abort(sessionId: string, reason: AbortReason): void;
  /** A player is queued and waiting for Play. */
  sessionReady?(session: Session): void;
  /** Every station state change, after it happens. */
  stateChanged?(state: StationState, session: Session | null): void;
  settingsChanged?(version: number, settings: StationSettings): void;
  /** Today's board changed; `highlightEntryId` is the new entry, if any. */
  leaderboardChanged?(entries: LeaderboardEntry[], highlightEntryId: string | null): void;
  /** A `game` client finished its hello (the station has already sent `welcome`). */
  gameConnected?(conn: GameConnection, hello: ClientMessage & { type: "hello" }): void;
  gameMessage?(conn: GameConnection, message: ClientMessage): void;
  gameDisconnected?(conn: GameConnection): void;
  health(): EngineHealth;
  close?(): void | Promise<void>;
}
