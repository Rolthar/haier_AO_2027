/**
 * Which sounds the TV page plays for a change of state. Sound follows what the page shows (the
 * countdown, "Watch the light", a result), never the moving light: the page hears about a press
 * 100 to 200 ms late and the TV adds its own delay, so a sound must not be something to time against.
 */
import type { TvState } from "../src/game.ts";

export type Sound = "tick" | "go" | "hit" | "fail" | "clap";

/**
 * The drop sound is the exception: the game says ahead of time when the light will drop, so the
 * page starts the sound on its own timer. Returns how long to wait, once per try, when the drop
 * time is first known; null otherwise. `leadMs` starts it early, for a TV that delays its sound.
 */
export function dropDelayMs(prev: TvState | null, next: TvState, leadMs = 0): number | null {
  if (next.launchInMs === null || (prev && prev.launchInMs !== null)) return null;
  return Math.max(0, next.launchInMs - leadMs);
}

/** The countdown number on screen (3, 2, 1), or null outside the countdown. */
function countdownNumber(state: TvState): number | null {
  return state.phase === "countdown" ? Math.ceil((state.countdownLeftMs ?? 0) / 1000) : null;
}

/** The sounds to start now. A null `prev` is the page's first state, which stays silent. */
export function soundsFor(prev: TvState | null, next: TvState): Sound[] {
  if (!prev) return [];
  if (next.phase === "countdown") {
    const number = countdownNumber(next);
    return number !== countdownNumber(prev) && number !== null && number > 0 ? ["tick"] : [];
  }
  if (next.phase === "watch") return prev.phase === "watch" ? [] : ["go"];
  if (next.phase === "result" && prev.phase !== "result" && next.result) {
    if (next.result.score === null) return ["fail"];
    // The last try shows the best score of the game: add applause.
    return next.tries.length >= next.attempts ? ["hit", "clap"] : ["hit"];
  }
  return [];
}
