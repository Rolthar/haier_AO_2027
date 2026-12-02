// @vitest-environment node
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TennisKiosk } from "../src/index.ts";
import { baseConfig } from "./helpers.ts";

describe("server rendering (Next.js)", () => {
  it("imports and renders with no browser globals, for both kinds of game URL", () => {
    expect(typeof window).toBe("undefined");
    expect(renderToString(<TennisKiosk config={baseConfig} />)).toContain("Tap to play");
    expect(renderToString(<TennisKiosk config={{ gameUrl: "/game/index.html" }} />)).toContain(
      "Tap to play",
    );
  });

  it("renders the attract video only when one is set", () => {
    expect(renderToString(<TennisKiosk config={baseConfig} />)).not.toContain("<video");
    const html = renderToString(
      <TennisKiosk config={{ ...baseConfig, attractVideoUrl: "/play/attract.mp4" }} />,
    );
    expect(html).toContain('src="/play/attract.mp4"');
    expect(html).toMatch(/<video[^>]*muted/);
  });
});
