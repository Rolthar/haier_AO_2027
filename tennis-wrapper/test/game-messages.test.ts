import { describe, expect, it, vi } from "vitest";
import { acceptGameMessage, createGameMessageListener } from "../src/game-messages.ts";
import { GAME_ORIGIN } from "./helpers.ts";

const sessionId = "6f1c2a4e-1b2c-4d3e-8f90-123456789abc";
const gameWindow = {} as MessageEventSource;
const otherWindow = {} as MessageEventSource;

const filter = {
  allowedOrigins: [GAME_ORIGIN],
  expectedSource: () => gameWindow,
  sessionId,
};

function msg(type: string, payload: unknown, overrides: Record<string, unknown> = {}) {
  return { proto: "haier-ao", v: 1, type, sessionId, ts: 1, payload, ...overrides };
}

const ready = msg("game:ready", { buildVersion: "1" });
const over = msg("game:over", { score: 1200, appliance: "fridge", durationMs: 95_000 });

describe("acceptGameMessage", () => {
  it("accepts a valid message from the game iframe on an allowed origin", () => {
    const result = acceptGameMessage(
      { origin: GAME_ORIGIN, source: gameWindow, data: over },
      filter,
    );
    expect(result?.type).toBe("game:over");
  });

  it.each([
    ["a different origin", "https://evil.example.com"],
    ["a lookalike origin", "https://game.example.com.evil.net"],
    ["the right host on http", "http://game.example.com"],
    ["a null origin", "null"],
    ["the right host on another port", "https://game.example.com:8443"],
  ])("rejects %s", (_label, origin) => {
    expect(acceptGameMessage({ origin, source: gameWindow, data: ready }, filter)).toBeNull();
  });

  it("rejects a message from another window, even on the right origin", () => {
    expect(
      acceptGameMessage({ origin: GAME_ORIGIN, source: otherWindow, data: ready }, filter),
    ).toBeNull();
    expect(
      acceptGameMessage({ origin: GAME_ORIGIN, source: null, data: ready }, filter),
    ).toBeNull();
  });

  it("rejects everything while there is no iframe", () => {
    expect(
      acceptGameMessage(
        { origin: GAME_ORIGIN, source: gameWindow, data: ready },
        { ...filter, expectedSource: () => null },
      ),
    ).toBeNull();
  });

  it("rejects another session's message", () => {
    const stale = msg(
      "game:over",
      { score: 1, durationMs: 1 },
      {
        sessionId: "11111111-2222-4333-8444-555555555555",
      },
    );
    expect(
      acceptGameMessage({ origin: GAME_ORIGIN, source: gameWindow, data: stale }, filter),
    ).toBeNull();
  });

  it.each([
    ["a wrong proto", msg("game:ready", {}, { proto: "other" })],
    ["a wrong version", msg("game:ready", {}, { v: 2 })],
    ["an unknown type", msg("game:start", {})],
    ["a bad payload", msg("game:over", { score: -1, durationMs: 1 })],
    ["a string", JSON.stringify(ready)],
    ["null", null],
  ])("rejects %s", (_label, data) => {
    expect(acceptGameMessage({ origin: GAME_ORIGIN, source: gameWindow, data }, filter)).toBeNull();
  });
});

describe("createGameMessageListener", () => {
  it("delivers game:over once per session and ignores repeats", () => {
    const onMessage = vi.fn();
    const listener = createGameMessageListener(filter, onMessage);
    const event = (data: unknown) =>
      ({ origin: GAME_ORIGIN, source: gameWindow, data }) as MessageEvent;
    listener(event(ready));
    listener(event(over));
    listener(event(over));
    listener(event({ ...over, payload: { score: 99_999, durationMs: 1 } }));
    expect(onMessage.mock.calls.map(([m]) => m.type)).toEqual(["game:ready", "game:over"]);
  });
});
