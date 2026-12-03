import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tennisKioskConfig } from "../src/lib/tennis.ts";
import { gameCspSource, gameServedOn, playHeaders, proxy } from "../src/proxy.ts";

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
      "/\t/evil.example.com/",
      "nope",
    ]) {
      expect(playHeaders(bad)["Content-Security-Policy"]).toBe(
        "frame-src 'none'; connect-src 'self'",
      );
    }
    expect(gameCspSource("javascript:alert(1)")).toBeNull();
  });
});

describe("/game/* (a self-hosted export)", () => {
  it("is not served on a separate admin host", () => {
    expect(gameServedOn("admin.example.com", "play.example.com", "admin.example.com")).toBe(false);
    expect(gameServedOn("play.example.com", "play.example.com", "admin.example.com")).toBe(true);
  });

  afterEach(() => vi.unstubAllEnvs());

  it("the proxy answers 404 for it on the admin host only", () => {
    vi.stubEnv("APP_BASE_URL", "https://admin.example.com");
    vi.stubEnv("PLAY_BASE_URL", "https://play.example.com");
    const get = (host: string) =>
      proxy(new NextRequest(`https://${host}/game/index.html`, { headers: { host } })).status;
    expect(get("admin.example.com")).toBe(404);
    expect(get("play.example.com")).toBe(200);
  });

  it("is served everywhere without a separate play host (local development)", () => {
    expect(gameServedOn("localhost:3000", null, "localhost:3000")).toBe(true);
    expect(gameServedOn("localhost:3000", "localhost:3000", "localhost:3000")).toBe(true);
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
