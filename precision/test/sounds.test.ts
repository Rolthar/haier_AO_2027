import { describe, expect, it } from "vitest";
import { dropDelayMs, soundsFor } from "../display/sounds.ts";
import type { TvState } from "../src/game.ts";

const base: TvState = {
  phase: "attract",
  player: "Sam",
  countdownLeftMs: null,
  launchInMs: null,
  attempt: 1,
  attempts: 3,
  tries: [],
  result: null,
  leaderboard: [],
  highlightEntryId: null,
  stationReachable: true,
  rotationDeg: 0,
};
const at = (patch: Partial<TvState>): TvState => ({ ...base, ...patch });

describe("TV sounds", () => {
  it("ticks once for each countdown number, then sounds for the light", () => {
    const three = at({ phase: "countdown", countdownLeftMs: 2950 });
    const stillThree = at({ phase: "countdown", countdownLeftMs: 2100 });
    const two = at({ phase: "countdown", countdownLeftMs: 1990 });
    const watch = at({ phase: "watch" });
    expect(soundsFor(base, three)).toEqual(["tick"]);
    expect(soundsFor(three, stillThree)).toEqual([]);
    expect(soundsFor(stillThree, two)).toEqual(["tick"]);
    expect(soundsFor(two, watch)).toEqual(["go"]);
    expect(soundsFor(watch, watch)).toEqual([]);
  });

  it("plays a try's result once, with applause for the game's final score", () => {
    const watch = at({ phase: "watch" });
    const hit = at({
      phase: "result",
      tries: [4.2],
      result: { outcome: "scored", score: 4.2, rank: null },
    });
    const miss = at({
      phase: "result",
      tries: [null],
      result: { outcome: "missed", score: null, rank: null },
    });
    const final = at({
      phase: "result",
      tries: [4.2, null, null],
      result: { outcome: "scored", score: 4.2, rank: null },
    });
    expect(soundsFor(watch, hit)).toEqual(["hit"]);
    expect(soundsFor(hit, hit)).toEqual([]);
    expect(soundsFor(watch, miss)).toEqual(["fail"]);
    expect(soundsFor(watch, final)).toEqual(["hit", "clap"]);
  });

  it("times the drop sound once, when the drop time is first known", () => {
    const countdown = at({ phase: "countdown", countdownLeftMs: 50 });
    const waiting = at({ phase: "watch", launchInMs: 900 });
    const stillWaiting = at({ phase: "watch", launchInMs: 800 });
    const dropped = at({ phase: "watch", launchInMs: -30 });
    expect(dropDelayMs(countdown, waiting)).toBe(900);
    expect(dropDelayMs(countdown, waiting, 120)).toBe(780);
    expect(dropDelayMs(waiting, stillWaiting)).toBeNull();
    // The first poll after the countdown came late: play at once.
    expect(dropDelayMs(countdown, dropped)).toBe(0);
    expect(dropDelayMs(waiting, at({ phase: "result" }))).toBeNull();
  });

  it("is silent for the page's first state", () => {
    expect(soundsFor(null, at({ phase: "watch" }))).toEqual([]);
  });
});
