/**
 * Parsing libgpiod v2 `gpiomon` output, and the button's leading-edge lockout.
 *
 * We run `gpiomon --edges=both --event-clock=monotonic --format="%E %S"`, which prints one line
 * per edge such as `falling 12345.678901234`. The parser also accepts the numeric event type
 * (`%e`: 1 rising, 2 falling) and gpiomon's default layout (`12345.678901234\tfalling\t…`).
 *
 * Kernel debounce is not used, because it delays every press. Instead the first edge is taken at
 * its kernel timestamp and edges in the next 80 ms are ignored. If the line settled at a
 * different level during the lockout (a very short tap), `settle()` reports that change.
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
      if (m)
        tsNs = BigInt(m[1] as string) * 1_000_000_000n + BigInt((m[2] as string).padEnd(9, "0"));
    }
  }
  return edge !== null && tsNs !== null ? { edge, tsNs } : null;
}

/** Leading-edge lockout. The button pulls the line low when pressed (`activeLow`). */
export class ButtonDebouncer {
  private pressed = false;
  private lockUntil = -1n;
  private raw: { pressed: boolean; tsNs: bigint } | null = null;
  private readonly lockoutNs: bigint;
  private readonly activeLow: boolean;

  constructor(lockoutMs = LOCKOUT_MS, activeLow = true) {
    this.lockoutNs = BigInt(lockoutMs) * 1_000_000n;
    this.activeLow = activeLow;
  }

  get isPressed(): boolean {
    return this.pressed;
  }

  /** Feeds one edge. Returns the press or release it starts, or null if it is ignored. */
  edge(event: EdgeEvent): ButtonEvent | null {
    const isPress = (event.edge === "falling") === this.activeLow;
    this.raw = { pressed: isPress, tsNs: event.tsNs };
    if (event.tsNs < this.lockUntil || isPress === this.pressed) return null;
    this.pressed = isPress;
    this.lockUntil = event.tsNs + this.lockoutNs;
    return { type: isPress ? "press" : "release", tsNs: event.tsNs };
  }

  /**
   * Call once the lockout has passed. If the last raw edge left the line at another level than
   * the one reported, reports that change (stamped with that edge's time).
   */
  settle(): ButtonEvent | null {
    if (!this.raw || this.raw.pressed === this.pressed) return null;
    this.pressed = this.raw.pressed;
    return { type: this.pressed ? "press" : "release", tsNs: this.raw.tsNs };
  }
}
