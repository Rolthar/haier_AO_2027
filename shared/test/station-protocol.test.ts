import { describe, expect, it } from "vitest";
import { newUuid } from "../src/common.ts";
import {
  makeMessage,
  parseMessage,
  type ServerMessageOf,
  StationSettingsSchema,
} from "../src/station-protocol.ts";
import { loadFixtures } from "./helpers.ts";

const sessionId = "019ad3c2-7b1e-7c3a-9f2e-3b5d8a1c4e60";

describe("parseMessage", () => {
  it("parses raw JSON text", () => {
    const text = JSON.stringify({ v: 1, type: "game.play", id: newUuid(), sessionId });
    const result = parseMessage(text, "client");
    expect(result.ok && result.message.type).toBe("game.play");
  });

  it("reports bad JSON", () => {
    expect(parseMessage("{not json", "client")).toEqual({
      ok: false,
      reason: "invalid_json",
      error: "Not valid JSON",
    });
  });

  it("reports an unknown type separately, so receivers can ignore it", () => {
    const result = parseMessage({ v: 1, type: "game.launch", id: newUuid() }, "client");
    expect(result).toMatchObject({ ok: false, reason: "unknown_type", type: "game.launch" });
    // A server-only type is unknown when it comes from a client.
    expect(parseMessage({ v: 1, type: "welcome", id: newUuid() }, "client")).toMatchObject({
      reason: "unknown_type",
    });
  });

  it("accepts unknown fields on a known type", () => {
    const result = parseMessage({ v: 1, type: "ping", id: newUuid(), extra: true }, "server");
    expect(result.ok).toBe(true);
  });

  it("checks display names on the wire with the same rules as checkDisplayName", () => {
    const ready = (displayName: string) =>
      parseMessage(
        {
          v: 1,
          type: "welcome",
          id: newUuid(),
          station: "rally",
          settingsVersion: 1,
          settings: {
            station: "rally",
            countdownMs: 3000,
            resultMs: 6000,
            leaderboardMs: 10000,
            panelLockoutMs: 60,
            rateWindowMs: 2000,
            startRequiredHz: 2,
            rampHzPerS: 0.05,
            staminaMs: 1500,
            maxDurationMs: 90000,
          },
          leaderboard: [],
          session: { sessionId, player: { displayName }, settingsVersion: 1, startedAt: null },
        },
        "server",
      ).ok;
    expect(ready("Zoë Nguyễn12")).toBe(true);
    expect(ready("O'Brien")).toBe(true);
    expect(ready("Sam!")).toBe(false);
    expect(ready("--")).toBe(false);
    expect(ready("")).toBe(false);
    expect(ready("Alexandrinaaa")).toBe(false);
  });

  it("rejects a wrong version and a missing id as invalid", () => {
    const id = newUuid();
    expect(parseMessage({ v: 2, type: "ping", id }, "client")).toMatchObject({ reason: "invalid" });
    expect(parseMessage({ v: 2, type: "ping", id }, "client").ok).toBe(false);
    expect(parseMessage({ v: 1, type: "ping" }, "client").ok).toBe(false);
  });

  it("checks the direction", () => {
    const id = newUuid();
    expect(parseMessage({ v: 1, type: "game.play", id, sessionId }, "client").ok).toBe(true);
    expect(parseMessage({ v: 1, type: "game.play", id, sessionId }, "server").ok).toBe(false);
  });

  it("tells ambassador settings.update from the server broadcast", () => {
    const [, fromServer] = loadFixtures("station-protocol/server").find(
      ([t]) => t === "settings.update",
    ) ?? [undefined, undefined];
    const result = parseMessage(fromServer, "server");
    expect(
      result.ok && result.message.type === "settings.update" && result.message.settingsVersion,
    ).toBe(5);
  });

  it("returns readable errors", () => {
    const result = parseMessage({ v: 1, type: "player.set", id: newUuid() }, "client");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("displayName");
  });
});

describe("makeMessage", () => {
  it("adds v and an id", () => {
    const message = makeMessage<ServerMessageOf<"error">>({
      type: "error",
      replyTo: sessionId,
      code: "stale_session",
      message: "That player is no longer queued.",
    });
    expect(message.v).toBe(1);
    expect(parseMessage(message, "server").ok).toBe(true);
  });
});

describe("settings", () => {
  it("rejects a pause range that is the wrong way round", () => {
    const result = StationSettingsSchema.safeParse({
      station: "precision",
      countdownMs: 3000,
      resultMs: 5000,
      leaderboardMs: 10000,
      speedMps: 20,
      zoneMm: 150,
      pauseMinMs: 1800,
      pauseMaxMs: 600,
      calibrationOffsetMs: 2,
    });
    expect(result.success).toBe(false);
  });

  it("accepts an optional event start date, and rejects a malformed one", () => {
    const base = {
      station: "precision",
      countdownMs: 3000,
      resultMs: 5000,
      leaderboardMs: 10000,
      speedMps: 3,
      zoneMm: 150,
      pauseMinMs: 600,
      pauseMaxMs: 1800,
      calibrationOffsetMs: 2,
    };
    expect(StationSettingsSchema.safeParse(base).success).toBe(true);
    expect(StationSettingsSchema.safeParse({ ...base, eventStartDate: null }).success).toBe(true);
    expect(StationSettingsSchema.safeParse({ ...base, eventStartDate: "2027-01-12" }).success).toBe(
      true,
    );
    expect(StationSettingsSchema.safeParse({ ...base, eventStartDate: "12/01/2027" }).success).toBe(
      false,
    );
  });
});
