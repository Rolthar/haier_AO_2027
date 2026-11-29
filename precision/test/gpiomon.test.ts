import { describe, expect, it } from "vitest";
import { ButtonDebouncer, parseGpiomonLine } from "../src/gpiomon.ts";

const ms = (n: number) => BigInt(n) * 1_000_000n;
const at = (base: bigint, offsetMs: number) => base + ms(offsetMs);

describe("parseGpiomonLine", () => {
  it("parses our --format output", () => {
    expect(parseGpiomonLine("falling 12345.678901234")).toEqual({
      edge: "falling",
      tsNs: 12_345_678_901_234n,
    });
    expect(parseGpiomonLine("rising 7.000000001\n")).toEqual({
      edge: "rising",
      tsNs: 7_000_000_001n,
    });
  });

  it("accepts the numeric event type and gpiomon's default layout", () => {
    expect(parseGpiomonLine("2 100.5")).toEqual({ edge: "falling", tsNs: 100_500_000_000n });
    expect(parseGpiomonLine("1 100.000000002")).toEqual({ edge: "rising", tsNs: 100_000_000_002n });
    expect(parseGpiomonLine('20455.123456789\tfalling\t"GPIO21"\t21')).toEqual({
      edge: "falling",
      tsNs: 20_455_123_456_789n,
    });
  });

  it("ignores anything else", () => {
    expect(parseGpiomonLine("")).toBeNull();
    expect(parseGpiomonLine("gpiomon: unable to request lines")).toBeNull();
    expect(parseGpiomonLine("falling")).toBeNull();
    expect(parseGpiomonLine("12.5")).toBeNull();
  });
});

describe("ButtonDebouncer (80 ms leading-edge lockout, glitch rejection)", () => {
  const t0 = 1_000_000_000_000n;
  const fall = (t: bigint) => ({ edge: "falling" as const, tsNs: t });
  const rise = (t: bigint) => ({ edge: "rising" as const, tsNs: t });

  it("reports a press at its first edge's time once the line has stayed low", () => {
    const d = new ButtonDebouncer(80);
    expect(d.edge(fall(t0))).toBeNull();
    expect(d.hasPending).toBe(true);
    for (const [i, e] of [rise, fall, rise, fall].entries()) {
      expect(d.edge(e(at(t0, i + 1)))).toBeNull();
    }
    expect(d.settle()).toEqual({ type: "press", tsNs: t0 });
    expect(d.isPressed).toBe(true);
    expect(d.settle()).toBeNull();
  });

  it("drops a spike that is gone when the lockout ends", () => {
    const d = new ButtonDebouncer(80);
    d.edge(fall(t0));
    d.edge(rise(at(t0, 2)));
    expect(d.settle()).toBeNull();
    expect(d.isPressed).toBe(false);
  });

  it("reports the release, then the next press", () => {
    const d = new ButtonDebouncer(80);
    d.edge(fall(t0));
    d.settle();
    d.edge(rise(at(t0, 150)));
    d.edge(fall(at(t0, 160)));
    d.edge(rise(at(t0, 170)));
    expect(d.settle()).toEqual({ type: "release", tsNs: at(t0, 150) });
    d.edge(fall(at(t0, 300)));
    expect(d.settle()).toEqual({ type: "press", tsNs: at(t0, 300) });
  });

  it("settles from a later edge when settle was not called in time", () => {
    const d = new ButtonDebouncer(80);
    d.edge(fall(t0));
    // The release arrives after the lockout: it proves the press, then starts its own change.
    expect(d.edge(rise(at(t0, 120)))).toEqual({ type: "press", tsNs: t0 });
    expect(d.settle()).toEqual({ type: "release", tsNs: at(t0, 120) });
  });

  it("ignores an edge that does not change the level", () => {
    const d = new ButtonDebouncer(80);
    d.edge(rise(t0));
    expect(d.hasPending).toBe(false);
    expect(d.settle()).toBeNull();
  });

  it("supports an active-high button", () => {
    const d = new ButtonDebouncer(80, false);
    d.edge(rise(t0));
    expect(d.settle()).toEqual({ type: "press", tsNs: t0 });
  });
});
