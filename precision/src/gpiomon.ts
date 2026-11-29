/**
 * Parsing libgpiod v2 `gpiomon` output, and the button's leading-edge lockout.
 *
 * We run `gpiomon --edges=both --event-clock=monotonic --format="%E %S"`, which prints one line
 * per edge such as `falling 12345.678901234`. The parser also accepts the numeric event type
 * (`%e`: 1 rising, 2 falling) and gpiomon's default layout (`12345.678901234\tfalling\t…`).
 *
 * Kernel debounce is not used, because it delays every press. Instead:
 *
 * - the first edge that changes the level starts an 80 ms lockout and is remembered with its
 *   kernel timestamp;
 * - edges inside the lockout only update the line's last known level;
 * - when the lockout ends (`settle`), the change is reported, stamped with the first edge's
 *   time, but only if the line is still at the new level. A spike shorter than the lockout
 *   (electrical noise) is dropped.
 *
 * So a press is reported 80 ms late but timed exactly; the game allows for that delay.
 */

export type Edge = "rising" | "falling";

export interface EdgeEvent {
  edge: Edge;
  /** Kernel timestamp, monotonic nanoseconds. */
  tsNs: bigint;
}

export interface ButtonEvent {
  type: "press" | "release";
  tsNs: bigint;
}

export const LOCKOUT_MS = 80;

const TIMESTAMP = /^(\d+)\.(\d{1,9})$/;

/** Parses one line of gpiomon output, or returns null for anything else. */
export function parseGpiomonLine(line: string): EdgeEvent | null {
  let edge: Edge | null = null;
  let tsNs: bigint | null = null;
  for (const token of line.trim().split(/\s+/)) {
    const lower = token.toLowerCase();
    if (edge === null && (lower === "rising" || lower === "1")) edge = "rising";
    else if (edge === null && (lower === "falling" || lower === "2")) edge = "falling";
    else if (tsNs === null) {
      const m = TIMESTAMP.exec(token);
      if (m) {
        tsNs = BigInt(m[1] as string) * 1_000_000_000n + BigInt((m[2] as string).padEnd(9, "0"));
      }
    }
  }
  return edge !== null && tsNs !== null ? { edge, tsNs } : null;
}

/** Leading-edge lockout with glitch rejection. The button pulls the line low (`activeLow`). */
export class ButtonDebouncer {
  private pressed = false;
  private level = false;
  private pending: { pressed: boolean; tsNs: bigint } | null = null;
  private readonly lockoutNs: bigint;
  private readonly activeLow: boolean;

  constructor(lockoutMs = LOCKOUT_MS, activeLow = true) {
    this.lockoutNs = BigInt(lockoutMs) * 1_000_000n;
    this.activeLow = activeLow;
  }

  get isPressed(): boolean {
    return this.pressed;
  }

  /** True while a change waits for `settle`. */
  get hasPending(): boolean {
    return this.pending !== null;
  }

  /**
   * Feeds one edge. Returns a change that this edge proves has settled (when it arrives after
   * the lockout of an earlier change that `settle` has not yet been called for), else null.
   */
  edge(event: EdgeEvent): ButtonEvent | null {
    let settled: ButtonEvent | null = null;
    if (this.pending && event.tsNs - this.pending.tsNs >= this.lockoutNs) settled = this.settle();
    this.level = (event.edge === "falling") === this.activeLow;
    if (!this.pending && this.level !== this.pressed) {
      this.pending = { pressed: this.level, tsNs: event.tsNs };
    }
    return settled;
  }

  /** Call when the lockout has passed. Returns the change, or null if it was a glitch. */
  settle(): ButtonEvent | null {
    const p = this.pending;
    if (!p) return null;
    this.pending = null;
    if (this.level !== p.pressed) return null;
    this.pressed = p.pressed;
    return { type: p.pressed ? "press" : "release", tsNs: p.tsNs };
  }
}
