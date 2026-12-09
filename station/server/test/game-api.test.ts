/**
 * The game API over real HTTP, with the docent on a real ambassador WebSocket.
 */
import {
  GameErrorSchema,
  GameResultResponseSchema,
  GameSessionResponseSchema,
  GameStartResponseSchema,
  gameApiPaths,
} from "@haier/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStation, type Station } from "../src/station.ts";
import { precisionSettings, silentLog } from "./helpers.ts";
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
    station: "precision",
    defaultSettings: precisionSettings,
    config: { port: 0, host: "127.0.0.1", dataDir: ":memory:" },
    staticRoots: [],
    logger: silentLog,
  });
  const http = await station.listen();
  const amb = await TestClient.open(`${http.replace(/^http/, "ws")}/ws`);
  clients.push(amb);
  amb.send({ type: "hello", role: "ambassador", station: "precision", build: "test", protocol: 1 });
  await amb.next("station.snapshot");

  const call = async (method: "GET" | "POST", path: string, body?: unknown) => {
    const res = await fetch(`${http}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };

  /** The docent queues a player and presses Play. Returns the session id. */
  const queueAndPlay = async (name: string) => {
    amb.send({ type: "player.set", displayName: name });
    const ready = await amb.next(
      "station.snapshot",
      (m) => m.state === "ready" && m.session?.player.displayName === name,
    );
    const id = ready.session?.sessionId as string;
    amb.send({ type: "game.play", sessionId: id });
    await amb.next("station.snapshot", (m) => m.state === "waiting");
    return id;
  };
  return { http, amb, call, queueAndPlay, station };
}

describe("game API", () => {
  it("runs a game: poll, start, result, leaderboard", async () => {
    const { amb, call, queueAndPlay } = await start();

    const empty = await call("GET", gameApiPaths.session);
    expect(empty.status).toBe(200);
    expect(GameSessionResponseSchema.parse(empty.body)).toMatchObject({
      session: null,
      settings: { station: "precision" },
      leaderboard: [],
    });

    const id = await queueAndPlay("Sam");
    const waiting = GameSessionResponseSchema.parse((await call("GET", gameApiPaths.session)).body);
    expect(waiting.session).toMatchObject({
      id,
      player: { displayName: "Sam" },
      settings: { station: "precision", speedMps: 3 },
    });

    const started = await call("POST", gameApiPaths.start(id));
    expect(started.status).toBe(200);
    expect(GameStartResponseSchema.parse(started.body)).toEqual({
      ok: true,
      alreadyStarted: false,
    });
    await amb.next("station.snapshot", (m) => m.state === "playing" && m.health.gameConnected);

    const result = await call("POST", gameApiPaths.result(id), { outcome: "scored", score: 4.7 });
    expect(result.status).toBe(200);
    const reply = GameResultResponseSchema.parse(result.body);
    expect(reply.rank).toBe(1);
    expect(reply.leaderboard).toEqual([
      expect.objectContaining({ rank: 1, displayName: "Sam", score: 4.7, entryId: reply.entryId }),
    ]);

    const snap = await amb.next(
      "station.snapshot",
      (m) => m.state === "idle" && m.lastResult?.sessionId === id,
    );
    expect(snap.lastResult).toMatchObject({ sessionId: id, outcome: "scored", rank: 1 });
    expect(snap.leaderboard.today).toHaveLength(1);

    const after = GameSessionResponseSchema.parse((await call("GET", gameApiPaths.session)).body);
    expect(after.session).toBeNull();
    expect(after.leaderboard).toHaveLength(1);
    expect(amb.invalid).toEqual([]);
  });

  it("answers a repeated start and a repeated result the same way, storing once", async () => {
    const { call, queueAndPlay, station } = await start();
    const id = await queueAndPlay("Ava");
    expect((await call("POST", gameApiPaths.start(id))).status).toBe(200);
    expect((await call("POST", gameApiPaths.start(id))).status).toBe(200);
    const first = await call("POST", gameApiPaths.result(id), { outcome: "scored", score: 9.1 });
    const again = await call("POST", gameApiPaths.result(id), { outcome: "scored", score: 1 });
    expect(again).toEqual(first);
    expect(station.store.leaderboard(null).map((e) => e.score)).toEqual([9.1]);
  });

  it("gives 409 to start and result after the docent aborts, and stores nothing", async () => {
    const { amb, call, queueAndPlay, station } = await start();
    const id = await queueAndPlay("Kim");
    await call("POST", gameApiPaths.start(id));
    amb.send({ type: "game.abort", sessionId: id });
    await amb.next("station.snapshot", (m) => m.lastResult?.outcome === "aborted");

    const session = GameSessionResponseSchema.parse((await call("GET", gameApiPaths.session)).body);
    expect(session.session).toBeNull();
    const result = await call("POST", gameApiPaths.result(id), { outcome: "scored", score: 2 });
    expect(result.status).toBe(409);
    expect(GameErrorSchema.parse(result.body).reason).toBe("aborted");
    expect((await call("POST", gameApiPaths.start(id))).status).toBe(409);
    expect(station.store.leaderboard(null)).toEqual([]);
  });

  it("refuses bad requests", async () => {
    const { call, queueAndPlay } = await start();
    const id = await queueAndPlay("Lee");
    expect((await call("POST", gameApiPaths.start("not-a-uuid"))).status).toBe(404);
    const bad = await call("POST", gameApiPaths.result(id), { outcome: "scored", score: null });
    expect(bad.status).toBe(400);
    expect(GameErrorSchema.parse(bad.body).reason).toBe("invalid_request");
  });

  it("refuses requests from another machine", async () => {
    const { station } = await start();
    const res = await station.app.inject({
      method: "GET",
      url: gameApiPaths.session,
      remoteAddress: "192.168.8.20",
    });
    expect(res.statusCode).toBe(403);
    expect(GameErrorSchema.parse(res.json()).reason).toBe("not_loopback");
    const local = await station.app.inject({
      method: "GET",
      url: gameApiPaths.session,
      remoteAddress: "127.0.0.1",
    });
    expect(local.statusCode).toBe(200);
  });

  it("passes the game's device status to the iPad", async () => {
    const { amb, call } = await start();
    await call("GET", `${gameApiPaths.session}?button=ok&plasma=down`);
    const snap = await amb.next("station.snapshot", (m) => m.health.plasma === false);
    expect(snap.health).toMatchObject({ gameConnected: true, button: true, plasma: false });
    expect((await call("GET", `${gameApiPaths.session}?plasma=maybe`)).status).toBe(400);
  });

  it("answers a failing command with an internal error and keeps running", async () => {
    const { amb, station } = await start();
    vi.spyOn(station.core, "setPlayer").mockImplementation(() => {
      throw new Error("boom");
    });
    const id = amb.send({ type: "player.set", displayName: "Sam" });
    const error = await amb.next("error");
    expect(error).toMatchObject({ code: "internal", replyTo: id });
    amb.send({ type: "game.replay" });
    expect((await amb.next("error")).code).toBe("invalid_state");
  });

  it("reports gameConnected and clockSynced on /health", async () => {
    const { call } = await start();
    const before = (await call("GET", "/health")).body as { health: { gameConnected: boolean } };
    expect(before.health.gameConnected).toBe(false);
    await call("GET", gameApiPaths.session);
    const after = (await call("GET", "/health")).body as {
      health: { gameConnected: boolean };
      clockSynced: boolean | null;
    };
    expect(after.health.gameConnected).toBe(true);
    expect(after).toHaveProperty("clockSynced");
  });
});
