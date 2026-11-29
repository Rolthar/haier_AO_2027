import { HeartbeatRequestSchema } from "@haier/shared";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TIMERS } from "../src/config.ts";
import { buildBenchHeartbeat, startHeartbeat } from "../src/heartbeat.ts";
import { installFakeTimers } from "./helpers.ts";

describe("heartbeat", () => {
  it("is sent every 60 s by default, as in the plan", () => {
    expect(DEFAULT_TIMERS.heartbeatIntervalMs).toBe(60_000);
  });

  it("builds a valid bench heartbeat carrying lastError", () => {
    const body = buildBenchHeartbeat(
      {
        state: "attract",
        outboxDepth: 3,
        gameReachable: true,
        lastGameAt: null,
        lastError: "entry storage failed; 1 held in memory",
      },
      "test",
      12_345,
      new Date("2027-01-20T03:15:00.000Z"),
    );
    expect(HeartbeatRequestSchema.parse(body)).toMatchObject({
      kind: "bench",
      outboxDepth: 3,
      uptimeS: 12,
      lastError: "entry storage failed; 1 held in memory",
    });
  });

  it("posts with the bearer token, now and on the interval", async () => {
    installFakeTimers();
    const fetch = vi.fn(async (_u: RequestInfo | URL, _i?: RequestInit) => new Response("{}"));
    const stop = startHeartbeat({
      apiBaseUrl: "https://api.example.com",
      deviceToken: "token-abcdefgh",
      appVersion: "test",
      intervalMs: 60_000,
      getStatus: async () => ({
        state: "attract",
        outboxDepth: 0,
        gameReachable: true,
        lastGameAt: null,
      }),
      fetch,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.example.com/api/v1/device/heartbeat");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer token-abcdefgh");
    stop();
  });
});
