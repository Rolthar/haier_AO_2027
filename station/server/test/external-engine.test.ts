import { afterEach, describe, expect, it } from "vitest";
import { ExternalGameEngine } from "../src/external-engine.ts";
import { createStation, type Station } from "../src/station.ts";
import { rallySettings, silentLog } from "./helpers.ts";
import { TestClient } from "./ws-client.ts";

let station: Station | null = null;
const clients: TestClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await station?.close();
  station = null;
});

async function start() {
  station = await createStation({
    station: "rally",
    engine: new ExternalGameEngine(),
    defaultSettings: { ...rallySettings, resultMs: 50, leaderboardMs: 50 },
    config: { port: 0, host: "127.0.0.1", dataDir: ":memory:", cloudUrl: null },
    logger: silentLog,
  });
  const address = await station.listen();
  return address.replace(/^http/, "ws");
}

async function connect(url: string, role: "ambassador" | "game", extra = {}) {
  const client = await TestClient.open(url);
  clients.push(client);
  client.send({ type: "hello", role, station: "rally", build: "test", protocol: 1, ...extra });
  await client.next("welcome");
  return client;
}

describe("ExternalGameEngine (Rally over /game)", () => {
  it("runs a rally driven by the game client", async () => {
    const base = await start();
    const unity = await connect(`${base}/game`, "game");
    await unity.next("leaderboard.update");
    const amb = await connect(`${base}/ws`, "ambassador");
    await amb.next("station.snapshot", (m) => m.health.gameConnected);

    amb.send({ type: "player.set", displayName: "Sam" });
    const ready = await unity.next("session.ready");
    expect(ready.player.displayName).toBe("Sam");

    amb.send({ type: "game.play", sessionId: ready.sessionId });
    await unity.next("session.start", (m) => m.sessionId === ready.sessionId);
    unity.send({
      type: "game.state",
      phase: "playing",
      sessionId: ready.sessionId,
      elapsedMs: 100,
      rate: 3,
      required: 2,
    });
    await amb.next("station.snapshot", (m) => m.state === "playing");
    await amb.next("game.state");

    const result = {
      sessionId: ready.sessionId,
      durationMs: 31_500,
      steps: 120,
      peakRate: 4.5,
      endedBy: "too_slow",
      flags: [],
    };
    unity.send({ type: "game.result", ...result });
    const ack = await unity.next("result.ack");
    expect(ack).toMatchObject({ sessionId: ready.sessionId, rank: 1 });
    const board = await unity.next("leaderboard.update", (m) => m.entries.length === 1);
    expect(board.highlightEntryId).toBe(ack.entryId);

    // A resend after a reconnect is acknowledged the same way and stored once.
    unity.send({ type: "game.result", ...result });
    const again = await unity.next("result.ack");
    expect(again.entryId).toBe(ack.entryId);
    const snap = await amb.next("station.snapshot", (m) => m.state === "result");
    expect(snap.leaderboard.today.map((e) => e.score)).toEqual([31_500]);
    expect(unity.invalid).toEqual([]);
    expect(amb.invalid).toEqual([]);
  });

  it("aborts as interrupted when the game disconnects mid-rally, and stores pending results from hello", async () => {
    const base = await start();
    const unity = await connect(`${base}/game`, "game");
    const amb = await connect(`${base}/ws`, "ambassador");
    amb.send({ type: "player.set", displayName: "Ava" });
    const ready = await unity.next("session.ready");
    amb.send({ type: "game.play", sessionId: ready.sessionId });
    await unity.next("session.start");
    unity.close();
    const snap = await amb.next("station.snapshot", (m) => m.lastResult?.outcome === "aborted");
    expect(snap.state).toBe("idle");
    expect(snap.replay).toEqual({ displayName: "Ava" });
    expect(snap.health.gameConnected).toBe(false);

    // Replay, play, and the game restarts holding a finished result for that session.
    amb.send({ type: "game.replay" });
    const s2 = await amb.next(
      "station.snapshot",
      (m) => m.state === "ready" && m.session?.sessionId !== ready.sessionId,
    );
    const sid = s2.session?.sessionId as string;
    const unity2 = await connect(`${base}/game`, "game", {
      pendingResults: [
        { sessionId: sid, durationMs: 12_000, steps: 40, peakRate: 3, endedBy: "cap", flags: [] },
      ],
    });
    const ack = await unity2.next("result.ack");
    expect(ack.sessionId).toBe(sid);
    expect(ack.rank).toBe(1);
  });

  it("refuses a game hello on /ws", async () => {
    const base = await start();
    const client = await TestClient.open(`${base}/ws`);
    clients.push(client);
    client.send({ type: "hello", role: "game", station: "rally", build: "t", protocol: 1 });
    const error = await client.next("error");
    expect(error.code).toBe("invalid_message");
  });
});
