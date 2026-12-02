import { describe, expect, it } from "vitest";
import { tennisKioskConfig } from "../src/lib/tennis.ts";
import { gameCspSource, playHeaders } from "../src/proxy.ts";

describe("/play headers", () => {
  it("frames and probes only a game on another origin", () => {
    expect(playHeaders("https://game.example.com/tennis/index.html")).toEqual({
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy":
        "frame-src https://game.example.com; connect-src 'self' https://game.example.com",
    });
  });

  it("frames only this origin for a self-hosted build at a path", () => {
    expect(playHeaders("/game/index.html")["Content-Security-Policy"]).toBe(
      "frame-src 'self'; connect-src 'self'",
    );
  });

  it("frames nothing when the game URL is unset or unusable", () => {
    for (const bad of [
      undefined,
      "",
      "  ",
      "//evil.example.com/",
      "/\\evil.example.com/",
      "nope",
    ]) {
      expect(playHeaders(bad)["Content-Security-Policy"]).toBe(
        "frame-src 'none'; connect-src 'self'",
      );
    }
    expect(gameCspSource("javascript:alert(1)")).toBeNull();
  });
});

describe("tennisKioskConfig", () => {
  it("takes the game URL and the optional attract video from config, nothing else", () => {
    expect(
      tennisKioskConfig({ tennisGameUrl: "/game/index.html", tennisAttractVideoUrl: undefined }),
    ).toEqual({ ok: true, config: { gameUrl: "/game/index.html" } });
    expect(
      tennisKioskConfig({
        tennisGameUrl: "https://game.example.com/tennis/",
        tennisAttractVideoUrl: "/play/attract.mp4",
      }),
    ).toEqual({
      ok: true,
      config: { gameUrl: "https://game.example.com/tennis/", attractVideoUrl: "/play/attract.mp4" },
    });
  });

  it("says what is missing", () => {
    expect(
      tennisKioskConfig({ tennisGameUrl: undefined, tennisAttractVideoUrl: undefined }),
    ).toEqual({ ok: false, reason: "TENNIS_GAME_URL is not set" });
  });
});
