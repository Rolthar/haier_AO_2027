import type { PrecisionSettings, RallySettings, Session } from "@haier/shared";
import pino from "pino";
import type { AbortReason, EngineContext, EngineHealth, GameEngine } from "../src/engine.ts";

export const silentLog = pino({ level: "silent" });

export const precisionSettings: PrecisionSettings = {
  station: "precision",
  countdownMs: 3000,
  resultMs: 5000,
  leaderboardMs: 8000,
  speedMps: 3,
  zoneMm: 150,
  pauseMinMs: 600,
  pauseMaxMs: 1800,
  calibrationOffsetMs: 2,
};

export const rallySettings: RallySettings = {
  station: "rally",
  countdownMs: 3000,
  resultMs: 5000,
  leaderboardMs: 8000,
  panelLockoutMs: 60,
  rateWindowMs: 2000,
  startRequiredHz: 2,
  rampHzPerS: 0.1,
  staminaMs: 2000,
  maxDurationMs: 120_000,
};

/** An engine that records what the station asks of it; the test drives `ctx` by hand. */
export class FakeEngine implements GameEngine {
  ctx!: EngineContext;
  started: Session[] = [];
  aborted: [string, AbortReason][] = [];
  states: string[] = [];

  attach(ctx: EngineContext): void {
    this.ctx = ctx;
  }
  start(session: Session): void {
    this.started.push(session);
  }
  abort(sessionId: string, reason: AbortReason): void {
    this.aborted.push([sessionId, reason]);
  }
  stateChanged(state: string): void {
    this.states.push(state);
  }
  health(): EngineHealth {
    return { gameConnected: null, inputConnected: true };
  }
}
