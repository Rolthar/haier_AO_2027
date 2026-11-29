/**
 * A game engine whose game runs in another process that connects on `ws://127.0.0.1:<port>/game`
 * (Rally's Unity). It speaks the Unity contract in `@haier/shared` (`UNITY_SENDS`,
 * `UNITY_RECEIVES`):
 *
 * - On connect: `welcome` (sent by the hub), then any unacknowledged results in `hello` are stored
 *   and acknowledged, then `leaderboard.update` and, if a player is queued, `session.ready`.
 * - `session.ready`, `session.start`, `session.abort`, `settings.update` and `leaderboard.update`
 *   follow the station.
 * - `game.state` with phase `playing` moves the station to `playing`, and is relayed to the
 *   ambassador iPads. `game.result` is stored (idempotent by session id) and answered with
 *   `result.ack`. `device.status` reports the pad.
 * - If the game disconnects mid-session, the session is aborted as `interrupted`; it is never
 *   resumed, and the iPad offers Replay.
 */
import type {
  ClientMessage,
  GameResultFields,
  LeaderboardEntry,
  Session,
  StationSettings,
} from "@haier/shared";
import type {
  AbortReason,
  EngineContext,
  EngineHealth,
  EngineResult,
  GameConnection,
  GameEngine,
} from "./engine.ts";
import { serverMessage } from "./messages.ts";

/** How a Unity result becomes a station result: the rally's duration is the score. */
export function resultFromGame(r: GameResultFields): EngineResult {
  return {
    outcome: r.endedBy === "abort" ? "aborted" : "scored",
    score: r.endedBy === "abort" ? null : r.durationMs,
    details: { steps: r.steps, peakRate: r.peakRate, endedBy: r.endedBy, flags: r.flags },
  };
}

export class ExternalGameEngine implements GameEngine {
  private ctx: EngineContext | null = null;
  private conn: GameConnection | null = null;
  private padConnected: boolean | null = null;

  attach(ctx: EngineContext): void {
    this.ctx = ctx;
  }

  private get context(): EngineContext {
    if (!this.ctx) throw new Error("ExternalGameEngine used before attach()");
    return this.ctx;
  }

  health(): EngineHealth {
    return { gameConnected: this.conn !== null, inputConnected: this.padConnected };
  }

  // -------------------------------------------------------------------------------------------
  // Station → game

  sessionReady(session: Session): void {
    this.conn?.send(
      serverMessage("session.ready", {
        sessionId: session.sessionId,
        player: session.player,
        settingsVersion: session.settingsVersion,
      }),
    );
  }

  start(session: Session): void {
    if (!this.conn) {
      // Nothing to play on. Abort after the station has finished starting the session.
      queueMicrotask(() => this.context.abort(session.sessionId, "error"));
      return;
    }
    this.conn.send(serverMessage("session.start", { sessionId: session.sessionId }));
  }

  abort(sessionId: string, reason: AbortReason): void {
    this.conn?.send(serverMessage("session.abort", { sessionId, reason }));
  }

  settingsChanged(version: number, settings: StationSettings): void {
    this.conn?.send(serverMessage("settings.update", { settingsVersion: version, settings }));
  }

  leaderboardChanged(entries: LeaderboardEntry[], highlightEntryId: string | null): void {
    this.conn?.send(serverMessage("leaderboard.update", { entries, highlightEntryId }));
  }

  // -------------------------------------------------------------------------------------------
  // Game → station

  gameConnected(conn: GameConnection, hello: ClientMessage & { type: "hello" }): void {
    const ctx = this.context;
    if (this.conn && this.conn !== conn) this.conn.close();
    this.conn = conn;
    for (const pending of hello.pendingResults ?? []) this.acknowledge(conn, pending);
    this.leaderboardChanged(ctx.leaderboardToday(), null);
    const { state, session } = ctx.current();
    if (state === "ready" && session) this.sessionReady(session);
    ctx.healthChanged();
  }

  gameMessage(conn: GameConnection, message: ClientMessage): void {
    const ctx = this.context;
    switch (message.type) {
      case "game.state":
        if (message.phase === "playing" && message.sessionId) ctx.enterPlaying(message.sessionId);
        ctx.broadcast(message, ["ambassador"]);
        break;
      case "game.result":
        this.acknowledge(conn, message);
        break;
      case "device.status":
        if (this.padConnected !== message.padConnected) {
          this.padConnected = message.padConnected;
          ctx.healthChanged();
        }
        break;
      default:
        break;
    }
  }

  gameDisconnected(conn: GameConnection): void {
    if (conn !== this.conn) return;
    const ctx = this.context;
    this.conn = null;
    this.padConnected = null;
    const { state, session } = ctx.current();
    if (session && (state === "countdown" || state === "playing")) {
      ctx.abort(session.sessionId, "interrupted");
    }
    ctx.healthChanged();
  }

  private acknowledge(conn: GameConnection, result: GameResultFields): void {
    const ack = this.context.finish(result.sessionId, resultFromGame(result));
    // An unknown session can never be stored; acknowledge it anyway so the game stops resending.
    conn.send(
      serverMessage("result.ack", {
        sessionId: result.sessionId,
        rank: ack?.rank ?? null,
        entryId: ack?.entryId ?? null,
      }),
    );
  }
}
