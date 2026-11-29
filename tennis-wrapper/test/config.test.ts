import { describe, expect, it } from "vitest";
import { type KioskConfig, validateKioskConfig } from "../src/config.ts";
import { healthUrl } from "../src/services.ts";
import { baseConfig } from "./helpers.ts";

const withConfig = (patch: Partial<KioskConfig>) =>
  validateKioskConfig({ ...baseConfig, ...patch });

describe("validateKioskConfig", () => {
  it("accepts a good config", () => {
    expect(validateKioskConfig(baseConfig)).toBeNull();
    expect(withConfig({ apiBaseUrl: "" })).toBeNull();
    expect(withConfig({ staffCorner: "bottom-left", healthPath: "/healthz" })).toBeNull();
  });

  it.each<[string, Partial<KioskConfig>, RegExp]>([
    ["a bad game URL", { gameUrl: "game.example.com" }, /gameUrl/],
    ["a non-http game URL", { gameUrl: "javascript:alert(1)" }, /gameUrl/],
    ["a bad api base", { apiBaseUrl: "api.example.com" }, /apiBaseUrl/],
    ["no allowed origins", { allowedGameOrigins: [] }, /empty/],
    [
      "an origin with a path",
      { allowedGameOrigins: ["https://game.example.com/x"] },
      /exact origins/,
    ],
    [
      "the game's origin missing",
      { allowedGameOrigins: ["https://other.example.com"] },
      /gameUrl's origin/,
    ],
    ["a bad token", { deviceToken: "short" }, /token/],
    ["a bad device id", { deviceId: "Bench 1" }, /device id/],
    [
      "a long consent version",
      { consent: { ...baseConfig.consent, version: "x".repeat(65) } },
      /version/,
    ],
    ["empty consent text", { consent: { ...baseConfig.consent, fullText: " " } }, /required/],
    ["a bad timer", { timers: { readyTimeoutMs: Number.NaN } }, /readyTimeoutMs/],
    ["a negative timer", { timers: { maxGameMs: -1 } }, /maxGameMs/],
    ["a relative health path", { healthPath: "health" }, /healthPath/],
    ["an unknown corner", { staffCorner: "middle" as never }, /staffCorner/],
  ])("rejects %s", (_label, patch, reason) => {
    expect(withConfig(patch)).toMatch(reason);
  });

  it("never puts the token in the reason", () => {
    expect(withConfig({ gameUrl: "nope" })).not.toContain(baseConfig.deviceToken);
  });
});

describe("healthUrl", () => {
  it("is same-origin by default and configurable", () => {
    expect(healthUrl({ apiBaseUrl: "" })).toBe("/api/v1/health");
    expect(healthUrl({ apiBaseUrl: "https://api.example.com/", healthPath: "/healthz" })).toBe(
      "https://api.example.com/healthz",
    );
  });
});
