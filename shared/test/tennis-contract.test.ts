import { describe, expect, it } from "vitest";
import { newUuid } from "../src/common.ts";
import { buildTennisGameUrl, isAllowedOrigin, parseTennisMessage } from "../src/tennis-contract.ts";

const sessionId = "7d3f1b2a-9c8e-4d6f-a5b4-3c2d1e0f9a8b";
const over = {
  proto: "haier-ao",
  v: 1,
  type: "game:over",
  sessionId,
  payload: { score: 1200, appliance: "fridge", durationMs: 95000 },
};

describe("parseTennisMessage", () => {
  it("accepts a valid message for the current session", () => {
    expect(parseTennisMessage(over, sessionId)?.type).toBe("game:over");
  });

  it("drops another session's message", () => {
    expect(parseTennisMessage(over, newUuid())).toBeNull();
  });

  it("drops other protocols, versions and junk", () => {
    expect(parseTennisMessage({ ...over, proto: "unity" }, sessionId)).toBeNull();
    expect(parseTennisMessage({ ...over, v: 2 }, sessionId)).toBeNull();
    expect(parseTennisMessage({ ...over, type: "game:start" }, sessionId)).toBeNull();
    expect(parseTennisMessage("game:over", sessionId)).toBeNull();
    expect(parseTennisMessage(null, sessionId)).toBeNull();
  });

  it("accepts the optional game:activity message", () => {
    const activity = { proto: "haier-ao", v: 1, type: "game:activity", sessionId, payload: {} };
    expect(parseTennisMessage(activity, sessionId)?.type).toBe("game:activity");
    expect(parseTennisMessage({ ...activity, payload: undefined }, sessionId)).toBeNull();
  });

  it("requires a whole, non-negative score", () => {
    const payload = { ...over.payload, score: -1 };
    expect(parseTennisMessage({ ...over, payload }, sessionId)).toBeNull();
  });
});

describe("helpers", () => {
  it("adds the session id to the game URL", () => {
    const url = buildTennisGameUrl("https://game.example.com/haier/?lang=en", sessionId);
    expect(url).toBe(`https://game.example.com/haier/?lang=en&session=${sessionId}`);
  });

  it("matches origins exactly", () => {
    const allow = ["https://game.example.com"];
    expect(isAllowedOrigin("https://game.example.com", allow)).toBe(true);
    expect(isAllowedOrigin("https://game.example.com.evil.io", allow)).toBe(false);
    expect(isAllowedOrigin("http://game.example.com", allow)).toBe(false);
  });
});
