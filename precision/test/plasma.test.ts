import { describe, expect, it } from "vitest";
import { encodeCommand, MockPlasmaLink } from "../src/plasma.ts";

describe("encodeCommand", () => {
  it("encodes each command as one newline-terminated line", () => {
    expect(encodeCommand({ type: "launch", speedMps: 3.5, zoneMm: 150 })).toBe("LAUNCH 3500 150\n");
    expect(encodeCommand({ type: "attract", pattern: 1 })).toBe("ATTRACT 1\n");
    expect(encodeCommand({ type: "result", errorMs: 4.7 })).toBe("RESULT 5\n");
    expect(encodeCommand({ type: "result", errorMs: null })).toBe("RESULT -1\n");
    expect(encodeCommand({ type: "idle" })).toBe("IDLE\n");
    expect(encodeCommand({ type: "hb" })).toBe("HB\n");
  });

  it("rounds and clamps values to what the firmware accepts", () => {
    expect(encodeCommand({ type: "launch", speedMps: 2.0004, zoneMm: 149.6 })).toBe(
      "LAUNCH 2000 150\n",
    );
    expect(encodeCommand({ type: "launch", speedMps: 1000, zoneMm: 99_999 })).toBe(
      "LAUNCH 100000 2000\n",
    );
    expect(encodeCommand({ type: "attract", pattern: 42 })).toBe("ATTRACT 9\n");
    expect(encodeCommand({ type: "result", errorMs: 123_456 })).toBe("RESULT 99999\n");
  });
});

describe("MockPlasmaLink", () => {
  it("records commands but not heartbeats", async () => {
    const link = new MockPlasmaLink();
    const lines: string[] = [];
    link.onLine((l) => lines.push(l));
    expect(await link.send({ type: "hb" })).toBe(true);
    expect(await link.send({ type: "launch", speedMps: 3, zoneMm: 150 })).toBe(true);
    expect(link.sent).toEqual(["LAUNCH 3000 150"]);
    expect(lines).toEqual(["LAUNCH 3000 150"]);
  });
});
