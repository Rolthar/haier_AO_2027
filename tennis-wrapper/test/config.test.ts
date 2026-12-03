import { describe, expect, it } from "vitest";
import { type KioskConfig, resolveGame, validateKioskConfig } from "../src/config.ts";
import { probeChecks } from "../src/services.ts";
import { baseConfig } from "./helpers.ts";

const withConfig = (patch: Partial<KioskConfig>) =>
  validateKioskConfig({ ...baseConfig, ...patch });

const PAGE = "https://play.example.com/";

describe("validateKioskConfig", () => {
  it("accepts an absolute game URL or a same-origin path", () => {
    expect(validateKioskConfig(baseConfig)).toBeNull();
    expect(withConfig({ gameUrl: "/game/index.html" })).toBeNull();
    expect(withConfig({ staffCorner: "bottom-left", healthPath: "/healthz" })).toBeNull();
    expect(withConfig({ attractVideoUrl: "/play/attract.mp4" })).toBeNull();
    expect(withConfig({ attractVideoUrl: "https://cdn.example.com/a.mp4" })).toBeNull();
  });

  it.each<[string, Partial<KioskConfig>, RegExp]>([
    ["an empty game URL", { gameUrl: "" }, /gameUrl/],
    ["a bare host", { gameUrl: "game.example.com" }, /gameUrl/],
    ["a non-http game URL", { gameUrl: "javascript:alert(1)" }, /gameUrl/],
    ["a protocol-relative game URL", { gameUrl: "//evil.example.com/" }, /gameUrl/],
    ["a backslash game URL", { gameUrl: "/\\evil.example.com/" }, /gameUrl/],
    ["a tab hiding a protocol-relative URL", { gameUrl: "/\t/evil.example.com/" }, /gameUrl/],
    ["a newline hiding one", { gameUrl: "/\n/evil.example.com/" }, /gameUrl/],
    ["a game URL with a user name", { gameUrl: "https://u:p@game.example.com/" }, /gameUrl/],
    ["a bad attract video", { attractVideoUrl: "data:video/mp4,x" }, /attractVideoUrl/],
    ["a bad timer", { timers: { readyTimeoutMs: Number.NaN } }, /readyTimeoutMs/],
    ["a negative timer", { timers: { maxGameMs: -1 } }, /maxGameMs/],
    ["a relative health path", { healthPath: "health" }, /healthPath/],
    ["an absolute health URL", { healthPath: "https://x.example.com/health" }, /healthPath/],
    ["an unknown corner", { staffCorner: "middle" as never }, /staffCorner/],
  ])("rejects %s", (_label, patch, reason) => {
    expect(withConfig(patch)).toMatch(reason);
  });
});

describe("resolveGame", () => {
  it("keeps a cross-origin game on its own origin", () => {
    expect(resolveGame("https://game.example.com/t/index.html", PAGE)).toEqual({
      url: "https://game.example.com/t/index.html",
      origin: "https://game.example.com",
      sameOrigin: false,
    });
  });

  it("resolves a path against the page, as same-origin", () => {
    expect(resolveGame("/game/index.html", PAGE)).toEqual({
      url: "https://play.example.com/game/index.html",
      origin: "https://play.example.com",
      sameOrigin: true,
    });
    expect(resolveGame("https://play.example.com/game/", PAGE).sameOrigin).toBe(true);
  });
});

describe("probeChecks", () => {
  it("needs our health endpoint, and any answer from a cross-origin game", () => {
    expect(probeChecks(baseConfig, PAGE, 42)).toEqual([
      { url: "https://play.example.com/api/v1/health", kind: "ok" },
      { url: "https://game.example.com/haier-ao/index.html?_probe=42", kind: "reachable" },
    ]);
  });

  it("needs a 2xx from a same-origin game", () => {
    expect(probeChecks({ gameUrl: "/game/index.html", healthPath: "/healthz" }, PAGE, 7)).toEqual([
      { url: "https://play.example.com/healthz", kind: "ok" },
      { url: "https://play.example.com/game/index.html?_probe=7", kind: "ok" },
    ]);
  });
});
