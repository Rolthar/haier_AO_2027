import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MockUnity, type MockUnityOptions } from "../mock/mock-unity.ts";
import { FakeStation } from "./fake-station.ts";

const steadyPlayer = { peakHz: 6.5, fatigueHzPerS: 0.05 };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fake(port = 0) {
  const station = new FakeStation();
  const url = await station.listen(port);
  cleanups.push(() => station.close());
  return { station, url };
}

function unity(baseUrl: string, options: MockUnityOptions = {}) {
  const mock = new MockUnity({
    baseUrl,
    speed: 50,
    seed: 7,
    player: steadyPlayer,
    pollMs: 20,
    backoffMs: [20, 40, 80],
    ...options,
  });
  cleanups.push(() => mock.stop());
  return mock;
}

function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), "rally-mock-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "unity", "pending.json");
}

describe("mock Unity client against a fake game API", () => {
  it("polls, starts the session, plays and posts the result", async () => {
    const { station, url } = await fake();
    const mock = unity(url).start();
    const id = station.queue("Sam");

    const [started] = await mock.waitFor("started");
    expect(started).toMatchObject({ id, player: { displayName: "Sam" } });
    expect(station.sessions.get(id)?.status).toBe("playing");

    const [result, response] = await mock.waitFor("resultSaved");
    expect(result.sessionId).toBe(id);
    expect(["too_slow", "cap"]).toContain(result.outcome);
    expect(result.score).toBeGreaterThan(5000);
    expect(response.rank).toBe(1);
    expect(mock.leaderboard[0]).toMatchObject({ displayName: "Sam", score: result.score });
    expect(mock.pendingResults()).toEqual([]);
    await mock.waitFor("phase", (p) => p === "attract");
    // The finished session is never started again.
    expect(station.requests.filter((r) => r.endsWith("/start"))).toHaveLength(1);
  });

  it("retries the result until it gets a 200", async () => {
    const { station, url } = await fake();
    station.failResults = 3;
    const mock = unity(url).start();
    const id = station.queue("Alex");
    const [result] = await mock.waitFor("resultSaved");
    expect(result.sessionId).toBe(id);
    expect(station.requests.filter((r) => r.endsWith("/result"))).toHaveLength(4);
    expect(station.results).toHaveLength(1);
  });

  it("stays in attract mode on a 409 from start", async () => {
    const { station, url } = await fake();
    station.staleOffers = true;
    const id = station.queue("Jo");
    const offered = station.sessions.get(id);
    if (offered) offered.status = "aborted";
    const mock = unity(url).start();
    const [rejected] = await mock.waitFor("rejected");
    expect(rejected).toBe(id);
    await new Promise((r) => setTimeout(r, 100));
    expect(mock.phase).toBe("attract");
    // It is not tried again, however often the poll offers it.
    expect(station.requests.filter((r) => r.endsWith("/start"))).toHaveLength(1);
  });

  it("stops the rally when the docent aborts it (the session leaves the poll)", async () => {
    const { station, url } = await fake();
    const mock = unity(url, { speed: 1 }).start();
    const id = station.queue("Kim");
    await mock.waitFor("started");
    station.abort(id);
    const [aborted] = await mock.waitFor("aborted");
    expect(aborted).toBe(id);
    expect(mock.phase).toBe("attract");
    await new Promise((r) => setTimeout(r, 100));
    expect(mock.pendingResults()).toEqual([]);
    expect(station.requests.filter((r) => r.endsWith("/result"))).toEqual([]);
  });

  it("drops the result on a 409", async () => {
    const { station, url } = await fake();
    // The poll still offers the session, so only the result post finds out.
    station.staleOffers = true;
    const mock = unity(url).start();
    const id = station.queue("Lee");
    await mock.waitFor("started");
    station.abort(id);
    const [dropped, status] = await mock.waitFor("resultDropped", () => true, 10_000);
    expect([dropped.sessionId, status]).toEqual([id, 409]);
    expect(mock.pendingResults()).toEqual([]);
    expect(station.results).toEqual([]);
  });

  it("drops a saved result the station does not know (404) instead of retrying it", async () => {
    const { station, url } = await fake();
    const pendingFile = tempFile();
    mkdirSync(dirname(pendingFile), { recursive: true });
    const stale = { sessionId: randomUUID(), score: 1000, outcome: "too_slow" };
    writeFileSync(pendingFile, JSON.stringify([stale]));
    const mock = unity(url, { pendingFile }).start();
    const [dropped, status] = await mock.waitFor("resultDropped");
    expect([dropped, status]).toEqual([stale, 404]);
    // It no longer blocks the game: the next session plays.
    station.queue("Max");
    await mock.waitFor("started");
    expect(JSON.parse(readFileSync(pendingFile, "utf8"))).toEqual([]);
  });

  it("drops a result the station refuses (400) instead of retrying it", async () => {
    const { station, url } = await fake();
    station.rejectResults = true;
    const mock = unity(url).start();
    station.queue("Ola");
    const [, status] = await mock.waitFor("resultDropped", () => true, 10_000);
    expect(status).toBe(400);
    await new Promise((r) => setTimeout(r, 100));
    expect(station.requests.filter((r) => r.endsWith("/result"))).toHaveLength(1);
  });

  it("plays the same session again after a crash", async () => {
    const { station, url } = await fake();
    const first = unity(url, { speed: 1 }).start();
    const id = station.queue("Noa");
    const [, again] = await first.waitFor("started");
    expect(again).toBe(false);
    first.crash();
    const restarted = unity(url, { speed: 1 }).start();
    const [session, alreadyStarted] = await restarted.waitFor("started");
    expect(session.id).toBe(id);
    expect(alreadyStarted).toBe(true);
  });

  it("keeps a result through a station outage and a Unity restart", async () => {
    const { station, url } = await fake();
    const pendingFile = tempFile();
    const mock = unity(url, { speed: 10, pendingFile }).start();
    const id = station.queue("Riley");
    await mock.waitFor("started");

    // The station goes away mid-rally; Unity finishes and keeps the result.
    const port = station.port;
    await station.close();
    const [result] = await mock.waitFor("finished", () => true, 10_000);
    expect(JSON.parse(readFileSync(pendingFile, "utf8"))).toEqual([result]);
    await mock.waitFor("request", (_m, path, status) => path.endsWith("/result") && !status);

    // Unity restarts too. The station comes back with the same session.
    mock.stop();
    const back = new FakeStation();
    cleanups.push(() => back.close());
    back.sessions.set(id, { id, displayName: "Riley", status: "playing" });
    await back.listen(port);
    const restarted = unity(url, { pendingFile });
    expect(restarted.pendingResults()).toEqual([result]);
    restarted.start();
    const [saved] = await restarted.waitFor("resultSaved");
    expect(saved).toEqual(result);
    expect(back.results).toEqual([{ sessionId: id, score: result.score, outcome: result.outcome }]);
    expect(JSON.parse(readFileSync(pendingFile, "utf8"))).toEqual([]);
  });

  it("keeps polling with backoff while the station is down", async () => {
    const { station, url } = await fake();
    const port = station.port;
    await station.close();
    const mock = unity(url).start();
    await mock.waitFor("request", (_m, _p, status) => status === null);
    expect(mock.stationReachable).toBe(false);

    const back = new FakeStation();
    cleanups.push(() => back.close());
    await back.listen(port);
    back.queue("Max");
    await mock.waitFor("started", () => true, 5000);
    expect(mock.stationReachable).toBe(true);
  });
});
