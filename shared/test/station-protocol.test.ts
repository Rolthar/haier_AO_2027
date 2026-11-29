import { describe, expect, it } from "vitest";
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
    const text = JSON.stringify({ v: 1, type: "game.play", id: crypto.randomUUID(), sessionId });
    const result = parseMessage(text, "client");
    expect(result.ok && result.message.type).toBe("game.play");
  });

  it("reports bad JSON", () => {
    expect(parseMessage("{not json", "client")).toEqual({ ok: false, error: "Not valid JSON" });
  });

  it("rejects an unknown type, a wrong version and a missing id", () => {
    const id = crypto.randomUUID();
    expect(parseMessage({ v: 1, type: "game.launch", id }, "client").ok).toBe(false);
    expect(parseMessage({ v: 2, type: "ping", id }, "client").ok).toBe(false);
    expect(parseMessage({ v: 1, type: "ping" }, "client").ok).toBe(false);
  });

  it("checks the direction", () => {
    const id = crypto.randomUUID();
    expect(parseMessage({ v: 1, type: "session.start", id, sessionId }, "server").ok).toBe(true);
    expect(parseMessage({ v: 1, type: "session.start", id, sessionId }, "client").ok).toBe(false);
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
    const result = parseMessage({ v: 1, type: "player.set", id: crypto.randomUUID() }, "client");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("displayName");
  });
});

describe("makeMessage", () => {
  it("adds v and an id", () => {
    const message = makeMessage<ServerMessageOf<"session.start">>({
      type: "session.start",
      sessionId,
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
});
