import { describe, expect, it, vi } from "vitest";
import { createIdleTimer, createTapCounter } from "../src/timers.ts";
import { installFakeTimers } from "./helpers.ts";

describe("createIdleTimer", () => {
  it("warns after idleMs, then expires after countdownMs", () => {
    installFakeTimers();
    const onWarn = vi.fn();
    const onExpire = vi.fn();
    const timer = createIdleTimer({ idleMs: 60_000, countdownMs: 10_000, onWarn, onExpire });
    vi.advanceTimersByTime(59_999);
    expect(onWarn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onWarn).toHaveBeenCalledTimes(1);
    expect(timer.warning).toBe(true);
    vi.advanceTimersByTime(9_999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("restarts on activity, including during the countdown", () => {
    installFakeTimers();
    const onWarn = vi.fn();
    const onExpire = vi.fn();
    const timer = createIdleTimer({ idleMs: 60_000, countdownMs: 10_000, onWarn, onExpire });
    vi.advanceTimersByTime(50_000);
    timer.poke();
    vi.advanceTimersByTime(50_000);
    expect(onWarn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(onWarn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    timer.poke();
    expect(timer.warning).toBe(false);
    vi.advanceTimersByTime(59_999);
    expect(onExpire).not.toHaveBeenCalled();
    expect(onWarn).toHaveBeenCalledTimes(1);
  });

  it("does nothing after stop", () => {
    installFakeTimers();
    const onWarn = vi.fn();
    const timer = createIdleTimer({ idleMs: 1_000, countdownMs: 1_000, onWarn, onExpire: onWarn });
    timer.stop();
    timer.poke();
    vi.advanceTimersByTime(10_000);
    expect(onWarn).not.toHaveBeenCalled();
  });
});

describe("createTapCounter (staff reset)", () => {
  it("fires on the fifth tap within 3 s", () => {
    let t = 0;
    const counter = createTapCounter({ taps: 5, windowMs: 3_000, now: () => t });
    const results = [0, 500, 1_000, 1_500, 2_000].map((at) => {
      t = at;
      return counter.tap();
    });
    expect(results).toEqual([false, false, false, false, true]);
  });

  it("does not fire when the taps are spread over more than 3 s", () => {
    let t = 0;
    const counter = createTapCounter({ taps: 5, windowMs: 3_000, now: () => t });
    const results = [0, 800, 1_600, 2_400, 3_200].map((at) => {
      t = at;
      return counter.tap();
    });
    expect(results).toEqual([false, false, false, false, false]);
    t = 3_300;
    expect(counter.tap()).toBe(true); // 800..3300 is five taps inside 3 s
  });

  it("starts over after firing", () => {
    let t = 0;
    const counter = createTapCounter({ taps: 5, windowMs: 3_000, now: () => t });
    for (let i = 0; i < 4; i += 1) counter.tap();
    expect(counter.tap()).toBe(true);
    t = 100;
    expect(counter.tap()).toBe(false);
  });
});
