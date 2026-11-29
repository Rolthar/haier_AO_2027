// @vitest-environment node
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { kioskConfigFromParams, TennisKiosk } from "../src/index.ts";
import { baseConfig } from "./helpers.ts";

describe("server rendering (Next.js)", () => {
  it("imports and renders with no browser globals", () => {
    expect(typeof window).toBe("undefined");
    const html = renderToString(<TennisKiosk config={baseConfig} />);
    expect(html).toContain("Tap to play");
  });

  it("builds the config from Next.js searchParams", () => {
    const { deviceId: _d, deviceToken: _t, ...base } = baseConfig;
    expect(kioskConfigFromParams({ device: "Bench-1", k: "abcdefgh123" }, base)).toMatchObject({
      deviceId: "bench-1",
      deviceToken: "abcdefgh123",
    });
    expect(kioskConfigFromParams({ device: ["bench-2"], k: ["abcdefgh123"] }, base)?.deviceId).toBe(
      "bench-2",
    );
    expect(kioskConfigFromParams({ device: "bench-1" }, base)).toBeNull();
    expect(kioskConfigFromParams("?device=bench%201&k=abcdefgh123", base)).toBeNull();
    expect(kioskConfigFromParams("?device=bench-3&k=abcdefgh123", base)?.deviceId).toBe("bench-3");
  });
});
