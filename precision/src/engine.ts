/**
 * The Precision game engine, in-process.
 *
 * Play: countdown (`countdownMs`, shown on the TV) → `playing` → a random pause → `LAUNCH` to the
 * Plasma. The launch time is taken once the command has drained to the USB port; the press is
 * judged against `target = launch + calibration offset + distance / speed` (see `judge.ts`).
 *
 * - A press before launch is too early. The first one gets a retry (back to countdown); the
 *   second ends the game.
 * - No press before the light has left the strip is a miss.
 * - Holding the button for 3 s while no game is running starts a walk-up game.
 */
import type { PrecisionSettings, Session, StationSettings, StationState } from "@haier/shared";
import type {
  AbortReason,
  EngineContext,
  EngineHealth,
  EngineResult,
  GameEngine,
} from "@haier/station-server";
import type { Button, ButtonEvent } from "./button.ts";
import { judgePress, missDeadlineNs, randomPauseMs, STRIP, type StripGeometry } from "./judge.ts";
import type { PlasmaLink } from "./plasma.ts";

export const WALK_UP_HOLD_MS = 3000;
const ATTRACT_PATTERN = 1;

type Phase = "countdown" | "pause" | "launching" | "running";

interface Run {
  sessionId: string;
  settings: PrecisionSettings;
  attempt: number;
  phase: Phase;
  launchNs: bigint | null;
}

export interface PrecisionEngineOptions {
  button: Button;
  plasma: PlasmaLink;
  geometry?: StripGeometry;
  random?: () => number;
  now?: () => bigint;
}

export class PrecisionEngine implements GameEngine {
  private ctx: EngineContext | null = null;
  private run: Run | null = null;
  private timer: NodeJS.Timeout | null = null;
  private holdTimer: NodeJS.Timeout | null = null;
  private readonly button: Button;
  private readonly plasma: PlasmaLink;
  private readonly geometry: StripGeometry;
  private readonly random: () => number;
  private readonly now: () => bigint;

  constructor(options: PrecisionEngineOptions) {
    this.button = options.button;
    this.plasma = options.plasma;
    this.geometry = options.geometry ?? STRIP;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? (() => process.hrtime.bigint());
  }

  attach(ctx: EngineContext): void {
    this.ctx = ctx;
    this.button.onEvent((event) => this.onButton(event));
    this.button.onStatus(() => ctx.healthChanged());
    this.plasma.onStatus(() => {
      ctx.healthChanged();
      // A reconnected controller starts blank; show what the station is doing.
      if (this.plasma.connected) this.stateChanged(ctx.current().state);
    });
    this.button.start();
    this.plasma.start();
  }

  health(): EngineHealth {
    return {
      gameConnected: null,
      inputConnected: this.plasma.connected && this.button.connected !== false,
    };
  }

  async close(): Promise<void> {
    this.clearTimer();
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.button.stop();
    await this.plasma.stop();
  }

  // -------------------------------------------------------------------------------------------
  // Station → engine

  start(session: Session, settings: StationSettings): void {
    if (settings.station !== "precision")
      throw new Error("PrecisionEngine needs Precision settings");
    this.cancelHold();
    this.run = {
      sessionId: session.sessionId,
      settings,
      attempt: 1,
      phase: "countdown",
      launchNs: null,
    };
    this.beginAttempt(this.run);
  }

  abort(sessionId: string, _reason: AbortReason): void {
    if (this.run?.sessionId !== sessionId) return;
    this.endRun();
    void this.plasma.send({ type: "idle" });
  }

  stateChanged(state: StationState): void {
    if (state === "idle" || state === "leaderboard") {
      void this.plasma.send({ type: "attract", pattern: ATTRACT_PATTERN });
    } else if (state === "ready") {
      void this.plasma.send({ type: "idle" });
    }
  }

  // -------------------------------------------------------------------------------------------
  // The game

  private get context(): EngineContext {
    if (!this.ctx) throw new Error("PrecisionEngine used before attach()");
    return this.ctx;
  }

  private beginAttempt(run: Run): void {
    run.phase = "countdown";
    run.launchNs = null;
    void this.plasma.send({ type: "idle" });
    this.after(run.settings.countdownMs, () => {
      this.context.enterPlaying(run.sessionId);
      run.phase = "pause";
      this.after(randomPauseMs(run.settings, this.random), () => void this.launch(run));
    });
  }

  private async launch(run: Run): Promise<void> {
    run.phase = "launching";
    const sent = await this.plasma.send({
      type: "launch",
      speedMps: run.settings.speedMps,
      zoneMm: run.settings.zoneMm,
    });
    if (this.run !== run || run.phase !== "launching") return;
    if (!sent) {
      this.context.log.error("LED controller not connected at launch, aborting the game");
      this.endRun();
      this.context.abort(run.sessionId, "error");
      return;
    }
    run.launchNs = this.now();
    run.phase = "running";
    const waitMs =
      Number(missDeadlineNs(run.launchNs, run.settings, this.geometry) - this.now()) / 1e6;
    this.after(Math.max(0, waitMs), () => this.finish(run, { outcome: "missed", score: null }));
  }

  private onButton(event: ButtonEvent): void {
    if (event.type === "release") {
      this.cancelHold();
      return;
    }
    const run = this.run;
    if (!run) {
      this.armHold();
      return;
    }
    const judgement =
      run.phase === "running"
        ? judgePress(event.tsNs, run.launchNs, run.settings, this.geometry)
        : ({ outcome: "too_early" } as const);
    if (judgement.outcome === "scored") {
      this.finish(run, { outcome: "scored", score: judgement.errorMs });
      return;
    }
    if (run.attempt === 1) {
      this.clearTimer();
      run.attempt = 2;
      void this.plasma.send({ type: "result", errorMs: null });
      this.context.retry(run.sessionId, "too_early");
      this.beginAttempt(run);
      return;
    }
    this.finish(run, { outcome: "too_early", score: null });
  }

  private finish(run: Run, result: EngineResult): void {
    if (this.run !== run) return;
    this.endRun();
    void this.plasma.send({ type: "result", errorMs: result.score });
    this.context.finish(run.sessionId, result);
  }

  private endRun(): void {
    this.clearTimer();
    this.run = null;
  }

  private armHold(): void {
    this.cancelHold();
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      if (!this.run) this.context.walkUp();
    }, WALK_UP_HOLD_MS);
  }

  private cancelHold(): void {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  private after(ms: number, fn: () => void): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      fn();
    }, ms);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
