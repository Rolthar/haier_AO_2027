import { describe, expect, it } from "vitest";
import {
  GameResultRequestSchema,
  GameSessionQuerySchema,
  GameSessionResponseSchema,
  gameApiPaths,
} from "../src/game-api.ts";
import { outcomeHasScore } from "../src/station-protocol.ts";

describe("game API", () => {
  it("builds the three paths", () => {
    expect(gameApiPaths.session).toBe("/game/session");
    expect(gameApiPaths.start("abc")).toBe("/game/session/abc/start");
    expect(gameApiPaths.result("abc")).toBe("/game/session/abc/result");
  });

  it("requires a score for scoring outcomes only", () => {
    expect(outcomeHasScore("scored")).toBe(true);
    expect(outcomeHasScore("too_slow")).toBe(true);
    expect(outcomeHasScore("cap")).toBe(true);
    expect(outcomeHasScore("missed")).toBe(false);
    expect(GameResultRequestSchema.safeParse({ outcome: "scored", score: null }).success).toBe(
      false,
    );
    expect(GameResultRequestSchema.safeParse({ outcome: "cap", score: 90000 }).success).toBe(true);
    expect(GameResultRequestSchema.safeParse({ outcome: "too_early", score: null }).success).toBe(
      true,
    );
    expect(GameResultRequestSchema.safeParse({ outcome: "aborted", score: null }).success).toBe(
      false,
    );
    expect(GameResultRequestSchema.safeParse({ outcome: "fault", score: null }).success).toBe(true);
    expect(GameResultRequestSchema.safeParse({ outcome: "scored", score: -1 }).success).toBe(false);
  });

  it("takes optional device status in the session query", () => {
    expect(GameSessionQuerySchema.safeParse({}).success).toBe(true);
    expect(GameSessionQuerySchema.safeParse({ button: "ok", plasma: "down" }).success).toBe(true);
    expect(GameSessionQuerySchema.safeParse({ plasma: "maybe" }).success).toBe(false);
  });

  it("accepts an empty session with a leaderboard", () => {
    expect(GameSessionResponseSchema.safeParse({ session: null, leaderboard: [] }).success).toBe(
      true,
    );
  });
});
