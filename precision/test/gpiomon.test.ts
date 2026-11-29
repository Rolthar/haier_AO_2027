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

describe("ButtonDebouncer (80 ms leading-edge lockout)", () => {
  const t0 = 1_000_000_000_000n;
  const fall = (t: bigint) => ({ edge: "falling" as const, tsNs: t });
  const rise = (t: bigint) => ({ edge: "rising" as const, tsNs: t });

  it("takes the first edge at its own timestamp and ignores bounce", () => {
    const d = new ButtonDebouncer(80);
    expect(d.edge(fall(t0))).toEqual({ type: "press", tsNs: t0 });
    expect(d.edge(rise(at(t0, 1)))).toBeNull();
    expect(d.edge(fall(at(t0, 2)))).toBeNull();
    expect(d.edge(rise(at(t0, 3)))).toBeNull();
    expect(d.edge(fall(at(t0, 4)))).toBeNull();
    expect(d.settle()).toBeNull();
    expect(d.isPressed).toBe(true);
  });

  it("reports the release after the lockout, then the next press", () => {
    const d = new ButtonDebouncer(80);
    d.edge(fall(t0));
    expect(d.edge(rise(at(t0, 150)))).toEqual({ type: "release", tsNs: at(t0, 150) });
    expect(d.edge(fall(at(t0, 160)))).toBeNull();
    expect(d.edge(rise(at(t0, 170)))).toBeNull();
    expect(d.edge(fall(at(t0, 300)))).toEqual({ type: "press", tsNs: at(t0, 300) });
  });

  it("ignores a repeated edge in the same direction", () => {
    const d = new ButtonDebouncer(80);
    d.edge(fall(t0));
    expect(d.edge(fall(at(t0, 200)))).toBeNull();
  });

  it("settles a tap that was released inside the lockout", () => {
    const d = new ButtonDebouncer(80);
    d.edge(fall(t0));
    expect(d.edge(rise(at(t0, 40)))).toBeNull();
    expect(d.settle()).toEqual({ type: "release", tsNs: at(t0, 40) });
    expect(d.isPressed).toBe(false);
    expect(d.settle()).toBeNull();
  });

  it("supports an active-high button", () => {
    const d = new ButtonDebouncer(80, false);
    expect(d.edge(rise(t0))).toEqual({ type: "press", tsNs: t0 });
  });
});
