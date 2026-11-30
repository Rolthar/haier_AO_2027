/**
 * The Rally step-counting and difficulty rules. The game runs these in Unity (C#, in
 * `rally/unity/Rootech/Rally/Core/`); this TypeScript copy drives the mock Unity client. Both
 * are tested against the same cases, so keep them in step.
 */
import type { RallySettings } from "@haier/shared";

/** Two panels pressed within this time count as one step (a jump). */
export const SIMULTANEOUS_MS = 40;
/** `minStepGapMs` when the settings do not have it. */
export const DEFAULT_MIN_STEP_GAP_MS = 75;
/** The stamina meter refills at this fraction of real time while the player keeps up. */
export const STAMINA_REFILL_RATIO = 0.5;

export interface StepCounterOptions {
  /** Ignore a second press of the same panel within this time (bounce). */
  lockoutMs: number;
  /** Presses of two panels within this time count as one step. */
  simultaneousMs: number;
  /** Steps closer together than this do not count (hand drumming). */
  minGapMs: number;
  /** The step rate is measured over this sliding window. */
  windowMs: number;
}

/**
 * Counts steps from panel presses (rising edges only; the caller never reports a held panel
 * twice). A press counts as a step only if:
 *
 * 1. it is not within `lockoutMs` of the last accepted press of the same panel (bounce),
 * 2. it is on a different panel from the last counted step (one foot tapping does not count),
 * 3. it is not within `simultaneousMs` of the last counted step (a two-panel jump is one step),
 * 4. it is at least `minGapMs` after the last counted step (no one runs faster than about
 *    13 steps a second; hands drumming on the panels do).
 */
export class StepCounter {
  private readonly options: StepCounterOptions;
  private readonly lastPress = new Map<number, number>();
  private readonly times: number[] = [];
  private lastPanel: number | null = null;
  private lastStepAt = Number.NEGATIVE_INFINITY;
  steps = 0;

  constructor(options: StepCounterOptions) {
    this.options = options;
  }

  /** Reports a fresh press of `panel` at `timeMs`. Returns true if it counted as a step. */
  press(panel: number, timeMs: number): boolean {
    const previous = this.lastPress.get(panel);
    if (previous !== undefined && timeMs - previous < this.options.lockoutMs) return false;
    this.lastPress.set(panel, timeMs);
    if (panel === this.lastPanel) return false;
    const gap = Math.max(this.options.simultaneousMs, this.options.minGapMs);
    if (timeMs - this.lastStepAt < gap) return false;
    this.lastPanel = panel;
    this.lastStepAt = timeMs;
    this.steps++;
    this.times.push(timeMs);
    return true;
  }

  /** Steps per second over the window that ends at `nowMs`. */
  rate(nowMs: number): number {
    const from = nowMs - this.options.windowMs;
    while (this.times.length > 0 && (this.times[0] as number) <= from) this.times.shift();
    return this.times.length / (this.options.windowMs / 1000);
  }

  reset(): void {
    this.lastPress.clear();
    this.times.length = 0;
    this.lastPanel = null;
    this.lastStepAt = Number.NEGATIVE_INFINITY;
    this.steps = 0;
  }
}

export type RallyEnd = "too_slow" | "cap";

export interface RallyTick {
  /** Required step rate now, steps per second. */
  required: number;
  /** Stamina left, from 0 (empty) to 1 (full). */
  stamina: number;
  /** Set once the rally is over. */
  ended: RallyEnd | null;
}

/**
 * The required rate over time, the stamina meter and the hard cap.
 *
 * - `required(t) = startRequiredHz + rampHzPerS * t`.
 * - For the first `rateWindowMs` the rate window is still filling, so stamina does not drain.
 * - After that, stamina drains in real time while the rate is below the required rate, and
 *   refills at half speed while it is at or above it. `staminaMs` is therefore how long a player
 *   may stay under the required rate. The rally ends when stamina is empty (`too_slow`).
 * - It always ends at `maxDurationMs` (`cap`).
 */
export class RallyDifficulty {
  private readonly settings: RallySettings;
  private staminaLeftMs: number;
  private lastElapsedMs = 0;
  private endedBy: RallyEnd | null = null;

  constructor(settings: RallySettings) {
    this.settings = settings;
    this.staminaLeftMs = settings.staminaMs;
  }

  required(elapsedMs: number): number {
    const { startRequiredHz, rampHzPerS } = this.settings;
    return startRequiredHz + (rampHzPerS * Math.max(0, elapsedMs)) / 1000;
  }

  /** Advances to `elapsedMs` (time since the rally went live) with the current step rate. */
  update(elapsedMs: number, rate: number): RallyTick {
    const { staminaMs, maxDurationMs, rateWindowMs } = this.settings;
    const required = this.required(elapsedMs);
    if (this.endedBy === null) {
      const dt = Math.max(0, elapsedMs - this.lastElapsedMs);
      this.lastElapsedMs = Math.max(this.lastElapsedMs, elapsedMs);
      if (elapsedMs >= rateWindowMs) {
        if (rate < required) this.staminaLeftMs -= dt;
        else
          this.staminaLeftMs = Math.min(staminaMs, this.staminaLeftMs + dt * STAMINA_REFILL_RATIO);
      }
      if (elapsedMs >= maxDurationMs) this.endedBy = "cap";
      else if (this.staminaLeftMs <= 0) this.endedBy = "too_slow";
    }
    return {
      required,
      stamina: staminaMs > 0 ? Math.max(0, this.staminaLeftMs) / staminaMs : 0,
      ended: this.endedBy,
    };
  }

  /** The rally's duration (the score), capped at `maxDurationMs`. */
  durationMs(elapsedMs: number): number {
    return Math.min(Math.round(elapsedMs), this.settings.maxDurationMs);
  }
}
