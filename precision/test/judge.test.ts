import { describe, expect, it } from "vitest";
import {
  errorMs,
  judgePress,
  MISS_GRACE_MS,
  missDeadlineNs,
  pitchMm,
  randomPauseMs,
  randomZoneStartLed,
  runLengthMm,
  STRIP,
  targetDistanceMm,
  targetTimeNs,
  zoneCentreMm,
  zoneLeds,
} from "../src/judge.ts";

const settings = { calibrationOffsetMs: 2, speedMps: 4, zoneMm: 150 };
const ms = (n: number) => BigInt(Math.round(n * 1e6));

describe("strip geometry", () => {
  it("measures the 288-LED, 144/m strip", () => {
    expect(pitchMm(STRIP)).toBeCloseTo(6.944, 3);
    expect(runLengthMm(STRIP)).toBeCloseTo(1993.06, 2);
    // 150 mm lights 22 LEDs (0 to 21); their centre is 10.5 pitches up.
    expect(zoneLeds(STRIP, 150)).toBe(22);
    expect(zoneCentreMm(STRIP, 150)).toBeCloseTo(72.92, 2);
    expect(targetDistanceMm(STRIP, 150)).toBeCloseTo(1920.14, 2);
    expect(zoneLeds(STRIP, 1)).toBe(1);
    expect(zoneCentreMm(STRIP, 1)).toBe(0);
    expect(zoneLeds(STRIP, 5000)).toBe(288);
  });
});

describe("target time", () => {
  it("is launch + offset + distance / speed", () => {
    const launch = 5_000_000_000n;
    // 1920.14 mm at 4 m/s = 480.03 ms, plus 2 ms offset.
    const target = targetTimeNs(launch, settings);
    expect(Number(target - launch) / 1e6).toBeCloseTo(482.03, 2);
  });

  it("moves with the calibration offset and speed", () => {
    const a = targetTimeNs(0n, { ...settings, calibrationOffsetMs: 0 });
    const b = targetTimeNs(0n, { ...settings, calibrationOffsetMs: 3 });
    expect(Number(b - a) / 1e6).toBeCloseTo(3, 6);
    const slow = targetTimeNs(0n, { ...settings, speedMps: 2 });
    expect(Number(slow) / 1e6).toBeCloseTo(2 + 960.07, 1);
  });

  it("puts the miss deadline after the light leaves the strip", () => {
    const deadline = Number(missDeadlineNs(0n, settings)) / 1e6;
    expect(deadline).toBeCloseTo(2 + 1993.06 / 4 + MISS_GRACE_MS, 1);
    expect(deadline).toBeGreaterThan(Number(targetTimeNs(0n, settings)) / 1e6);
  });
});

describe("judging", () => {
  const launch = 10_000_000_000n;
  const target = targetTimeNs(launch, settings);

  it("scores the absolute error in ms, to 0.01 ms", () => {
    expect(judgePress(target, launch, settings)).toEqual({ outcome: "scored", errorMs: 0 });
    expect(judgePress(target + ms(4.744), launch, settings)).toEqual({
      outcome: "scored",
      errorMs: 4.74,
    });
    expect(judgePress(target - ms(12.356), launch, settings)).toEqual({
      outcome: "scored",
      errorMs: 12.36,
    });
    expect(errorMs(ms(100), ms(99.995))).toBe(0.01);
  });

  it("calls a press before launch, or with no launch, too early", () => {
    expect(judgePress(launch - 1n, launch, settings)).toEqual({ outcome: "too_early" });
    expect(judgePress(launch, null, settings)).toEqual({ outcome: "too_early" });
  });

  it("accepts a press right at launch, scored by its large error", () => {
    const j = judgePress(launch, launch, settings);
    expect(j.outcome).toBe("scored");
    expect(j.outcome === "scored" && j.errorMs).toBeCloseTo(482.0, 1);
  });
});

describe("random pause", () => {
  it("stays within the settings", () => {
    const s = { pauseMinMs: 600, pauseMaxMs: 1800 };
    expect(randomPauseMs(s, () => 0)).toBe(600);
    expect(randomPauseMs(s, () => 0.5)).toBe(1200);
    expect(randomPauseMs(s, () => 0.9999999)).toBe(1800);
    expect(randomPauseMs({ pauseMinMs: 700, pauseMaxMs: 700 })).toBe(700);
  });
});

describe("random zone place", () => {
  it("keeps the whole zone in the lower 70% of the strip", () => {
    // 150 mm is 22 LEDs; the lower 70% of 288 LEDs is LED 0 up to LED 201.
    expect(randomZoneStartLed(STRIP, 150, () => 0)).toBe(0);
    expect(randomZoneStartLed(STRIP, 150, () => 0.9999999)).toBe(201 - 22);
  });

  it("moves the perfect hit earlier by the zone's height above the bottom", () => {
    const moved = targetDistanceMm(STRIP, 150, 100);
    expect(targetDistanceMm(STRIP, 150) - moved).toBeCloseTo(100 * pitchMm(STRIP), 6);
    expect(targetTimeNs(0n, settings, STRIP, 100)).toBeLessThan(targetTimeNs(0n, settings));
  });
});
