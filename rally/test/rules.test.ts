import { readFileSync } from "node:fs";
import { RALLY_DEFAULTS } from "@haier/station-server";
import { describe, expect, it } from "vitest";
import { RallyDifficulty, StepCounter, type StepCounterOptions } from "../src/rules.ts";

interface Vectors {
  stepCounter: {
    name: string;
    options: StepCounterOptions;
    presses: [number, number, boolean][];
    rates: [number, number][];
    steps: number;
  }[];
  difficulty: {
    name: string;
    settings: {
      startRequiredHz: number;
      rampHzPerS: number;
      staminaMs: number;
      rateWindowMs: number;
      maxDurationMs: number;
    };
    samples: [number, number, number, number, string | null][];
    durations: [number, number][];
  }[];
}

const vectors = JSON.parse(
  readFileSync(new URL("./vectors/rules.json", import.meta.url), "utf8"),
) as Vectors;

describe("StepCounter (shared vectors)", () => {
  it.each(vectors.stepCounter.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const counter = new StepCounter(c.options);
    for (const [panel, time, counted] of c.presses) {
      expect(counter.press(panel, time), `press ${panel} at ${time}`).toBe(counted);
    }
    for (const [time, rate] of c.rates) expect(counter.rate(time), `rate at ${time}`).toBe(rate);
    expect(counter.steps).toBe(c.steps);
  });

  it("starts again after reset", () => {
    const counter = new StepCounter({
      lockoutMs: 60,
      simultaneousMs: 40,
      minGapMs: 75,
      windowMs: 2000,
    });
    counter.press(0, 0);
    counter.reset();
    expect(counter.steps).toBe(0);
    expect(counter.press(0, 10)).toBe(true);
  });
});

describe("RallyDifficulty (shared vectors)", () => {
  it.each(vectors.difficulty.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const difficulty = new RallyDifficulty({ ...RALLY_DEFAULTS, ...c.settings });
    for (const [elapsed, rate, required, stamina, ended] of c.samples) {
      const tick = difficulty.update(elapsed, rate);
      expect(tick.required, `required at ${elapsed}`).toBeCloseTo(required, 6);
      expect(tick.stamina, `stamina at ${elapsed}`).toBeCloseTo(stamina, 6);
      expect(tick.ended, `ended at ${elapsed}`).toBe(ended);
    }
    for (const [elapsed, duration] of c.durations) {
      expect(difficulty.durationMs(elapsed)).toBe(duration);
    }
  });

  it("makes the default curve hard past 40 s", () => {
    const difficulty = new RallyDifficulty(RALLY_DEFAULTS);
    expect(difficulty.required(0)).toBe(2.5);
    expect(difficulty.required(40_000)).toBe(7.5);
  });
});
