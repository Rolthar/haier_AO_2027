import { HeartbeatRequestSchema, newUuid, todayKey } from "@haier/shared";
import { describe, expect, it } from "vitest";
import { CloudHeartbeat } from "../src/heartbeat.ts";
import { Store } from "../src/store.ts";
import { silentLog } from "./helpers.ts";

describe("CloudHeartbeat", () => {
  it("posts health and today's counts without names, with the device token", async () => {
    const store = new Store("precision", ":memory:");
    const sessionId = newUuid();
    const now = new Date().toISOString();
    store.insertSession({
      sessionId,
      displayName: "Sam",
      walkUp: false,
      settingsVersion: 1,
      createdAt: now,
      startedAt: now,
    });
    store.insertResult({
      sessionId,
      entryId: newUuid(),
      displayName: "Sam",
      outcome: "scored",
      score: 3.2,
      playedAt: now,
      day: todayKey(),
      settingsVersion: 1,
      details: null,
    });

    const calls: { url: string; init: RequestInit }[] = [];
    let changes = 0;
    const heartbeat = new CloudHeartbeat({
      cloudUrl: "https://cloud.example",
      deviceToken: "secret-token",
      station: "precision",
      store,
      appVersion: "test",
      dataDir: ":memory:",
      log: silentLog,
      onReachableChange: () => changes++,
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return Response.json({ ok: true, serverTime: new Date().toISOString(), commands: [] });
      },
    });

    expect(heartbeat.reachable).toBe(false);
    expect(await heartbeat.beat()).toBe(true);
    expect(changes).toBe(1);
    const call = calls[0];
    if (!call) throw new Error("no heartbeat sent");
    expect(call.url).toBe("https://cloud.example/api/v1/device/heartbeat");
    expect((call.init.headers as Record<string, string>).authorization).toBe("Bearer secret-token");
    const body = JSON.parse(String(call.init.body));
    expect(HeartbeatRequestSchema.safeParse(body).success).toBe(true);
    expect(body.stats).toEqual({ day: todayKey(), plays: 1, topScores: [3.2] });
    expect(JSON.stringify(body)).not.toContain("Sam");
  });

  it("marks the cloud unreachable when the request fails", async () => {
    const heartbeat = new CloudHeartbeat({
      cloudUrl: "https://cloud.example",
      deviceToken: null,
      station: "rally",
      store: new Store("rally", ":memory:"),
      appVersion: "test",
      dataDir: ":memory:",
      log: silentLog,
      onReachableChange: () => {},
      fetch: async () => {
        throw new Error("offline");
      },
    });
    expect(await heartbeat.beat()).toBe(false);
  });
});
