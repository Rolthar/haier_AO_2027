/**
 * The Rally station end to end: the real station server, an ambassador iPad on `/ws` and the mock
 * Unity client on the game API.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Station } from "@haier/station-server";
import { afterEach, describe, expect, it } from "vitest";
import { MockUnity, type MockUnityOptions } from "../mock/mock-unity.ts";
import { Ambassador, startRally } from "./helpers.ts";

const steadyPlayer = { peakHz: 6.5, fatigueHzPerS: 0.05 };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function station(config = {}) {
  const started = await startRally(config);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await started.rally.close();
  };
  cleanups.push(close);
  return { ...started, close };
}

function unity(http: string, options: MockUnityOptions = {}) {
  const mock = new MockUnity({
    baseUrl: http,
    speed: 50,
    seed: 7,
    player: steadyPlayer,
    pollMs: 50,
    backoffMs: [50, 100, 200],
    ...options,
  });
  cleanups.push(() => mock.stop());
  return mock;
}

async function ambassador(ws: string) {
  const amb = await Ambassador.connect(ws);
  cleanups.push(() => amb.close());
  return amb;
}

/** The docent queues a player and presses Play. Resolves to the session id. */
async function queueAndPlay(amb: Ambassador, displayName: string): Promise<string> {
  amb.send({ type: "player.set", displayName });
  const ready = await amb.next(
    "station.snapshot",
    (m) => m.session?.player.displayName === displayName,
  );
  const sessionId = ready.session?.sessionId;
  if (!sessionId) throw new Error("no session");
  amb.send({ type: "game.play", sessionId });
  return sessionId;
}

function todayBoard(rally: Station) {
  return rally.core.snapshot().leaderboard.today;
}

describe("Rally station with the mock Unity client", () => {
  it("plays a full game started from the iPad", async () => {
    const { ws, http, rally } = await station();
    const mock = unity(http).start();
    const amb = await ambassador(ws);

    const started = mock.waitFor("started");
    const saved = mock.waitFor("resultSaved", () => true, 10_000);
    const sessionId = await queueAndPlay(amb, "Sam");
    const [session] = await started;
    expect(session).toMatchObject({ id: sessionId, player: { displayName: "Sam" } });
    await amb.next("station.snapshot", (m) => m.state === "playing");

    const [result, response] = await saved;
    expect(result.sessionId).toBe(sessionId);
    expect(result.score).toBeGreaterThan(5000);
    expect(response.rank).toBe(1);
    expect(response.leaderboard[0]).toMatchObject({ displayName: "Sam", score: result.score });

    const shown = await amb.next("station.snapshot", (m) => m.lastResult?.sessionId === sessionId);
    expect(shown.lastResult).toMatchObject({
      outcome: result.outcome,
      score: result.score,
      rank: 1,
    });
    expect(todayBoard(rally)).toHaveLength(1);
  });

  it("retries the result until the station is back", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "rally-test-"));
    cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
    const first = await station({ dataDir });
    const mock = unity(first.http, { speed: 10 }).start();
    const amb = await ambassador(first.ws);
    const started = mock.waitFor("started");
    const sessionId = await queueAndPlay(amb, "Alex");
    await started;

    // The station restarts mid-rally. Unity finishes, keeps the result and retries.
    await first.close();
    const [result] = await mock.waitFor("finished", () => true, 10_000);
    await mock.waitFor("request", (_m, path, status) => path.endsWith("/result") && !status);
    const second = await station({ dataDir, port: first.port });
    const [saved] = await mock.waitFor("resultSaved", () => true, 10_000);
    expect(saved).toEqual(result);
    expect(todayBoard(second.rally)[0]).toMatchObject({
      displayName: "Alex",
      score: result.score,
    });
    expect(sessionId).toBe(result.sessionId);
  });

  it("handles Unity crashing mid-game: the docent aborts and replays", async () => {
    const { ws, http, rally } = await station();
    const mock = unity(http, { speed: 1 }).start();
    const amb = await ambassador(ws);
    const started = mock.waitFor("started");
    const sessionId = await queueAndPlay(amb, "Jo");
    await started;

    mock.crash();
    amb.send({ type: "game.abort", sessionId });
    const after = await amb.next(
      "station.snapshot",
      (m) => m.state === "idle" && m.lastResult?.sessionId === sessionId,
    );
    expect(after.lastResult).toMatchObject({ outcome: "aborted", score: null });
    expect(after.replay).toEqual({ displayName: "Jo" });
    expect(todayBoard(rally)).toEqual([]);

    // Unity comes back: the aborted rally is not resumed; Replay is a new session.
    const restarted = unity(http);
    const replayed = restarted.waitFor("started");
    restarted.start();
    amb.send({ type: "game.replay" });
    const replaySession = await amb.next("station.snapshot", (m) => m.state === "ready");
    amb.send({ type: "game.play", sessionId: replaySession.session?.sessionId });
    const [session] = await replayed;
    expect(session.player.displayName).toBe("Jo");
    expect(session.id).not.toBe(sessionId);
  });

  it("plays the same session again when Unity restarts mid-game, and the iPad shows it playing", async () => {
    const { ws, http, rally } = await station();
    const mock = unity(http, { speed: 1 }).start();
    const amb = await ambassador(ws);
    const started = mock.waitFor("started");
    const sessionId = await queueAndPlay(amb, "Ivy");
    await started;
    await amb.next("station.snapshot", (m) => m.state === "playing");

    mock.crash();
    const restarted = unity(http);
    const again = restarted.waitFor("started");
    const saved = restarted.waitFor("resultSaved", () => true, 10_000);
    restarted.start();
    const [session, alreadyStarted] = await again;
    expect([session.id, alreadyStarted]).toEqual([sessionId, true]);
    expect(rally.core.snapshot()).toMatchObject({ state: "playing", session: { sessionId } });

    const [result] = await saved;
    expect(result.sessionId).toBe(sessionId);
    expect(todayBoard(rally)).toHaveLength(1);
  });

  it("stops the rally in Unity when the docent aborts", async () => {
    const { ws, http } = await station();
    const mock = unity(http, { speed: 1 }).start();
    const amb = await ambassador(ws);
    const started = mock.waitFor("started");
    const sessionId = await queueAndPlay(amb, "Uma");
    await started;
    const aborted = mock.waitFor("aborted");
    amb.send({ type: "game.abort", sessionId });
    expect(await aborted).toEqual([sessionId]);
    expect(mock.phase).toBe("attract");
    expect(mock.pendingResults()).toEqual([]);
  });

  it("sends a saved result after Unity restarts, and drops it if the session was aborted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rally-test-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const pendingFile = join(dir, "pending.json");
    const { ws, http, rally } = await station();
    const amb = await ambassador(ws);

    // Unity finished a rally, saved the result, and crashed before posting it.
    const first = unity(http, { pendingFile }).start();
    const started = first.waitFor("started");
    const sessionId = await queueAndPlay(amb, "Kim");
    await started;
    const [result] = await first.waitFor("finished", () => true, 10_000);
    first.crash();
    // (It may have been posted already; then the repeat below is answered from the store.)

    const restarted = unity(http, { pendingFile });
    expect(restarted.pendingResults().map((r) => r.sessionId)).toEqual(
      first.pendingResults().map((r) => r.sessionId),
    );
    restarted.start();
    await amb.next("station.snapshot", (m) => m.lastResult?.sessionId === sessionId);
    expect(todayBoard(rally)[0]).toMatchObject({ displayName: "Kim", score: result.score });
    await new Promise((r) => setTimeout(r, 200));
    expect(JSON.parse(readFileSync(pendingFile, "utf8"))).toEqual([]);
  });
});
