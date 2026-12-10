/**
 * End to end in mock mode: a real station server in-process, the ambassador on its WebSocket,
 * and the Precision game process polling the game API with a mock button and LED link.
 */
import type { PrecisionSettings } from "@haier/shared";
import { createStation, type Station } from "@haier/station-server";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestClient } from "../../station/server/test/ws-client.ts";
import { createPrecisionGame, type PrecisionGameApp } from "../src/app.ts";
import { MockButton } from "../src/button.ts";
import type { TvState } from "../src/game.ts";
import { MockPlasmaLink } from "../src/plasma.ts";

const settings: PrecisionSettings = {
  station: "precision",
  countdownMs: 300,
  resultMs: 300,
  leaderboardMs: 300,
  speedMps: 20,
  zoneMm: 150,
  pauseMinMs: 10,
  pauseMaxMs: 10,
  calibrationOffsetMs: 0,
};
const log = pino({ level: "silent" });

let station: Station | null = null;
let game: PrecisionGameApp | null = null;
const clients: TestClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await game?.close();
  await station?.close();
  game = null;
  station = null;
});

/** One try per game unless a test asks for more, so the single-try tests stay short. */
async function start(overrides: Partial<PrecisionSettings> = {}, tries = 1) {
  station = await createStation({
    station: "precision",
    defaultSettings: { ...settings, ...overrides },
    config: { port: 0, host: "127.0.0.1", dataDir: ":memory:" },
    staticRoots: [],
    logger: log,
  });
  const stationUrl = await station.listen();
  const button = new MockButton();
  const plasma = new MockPlasmaLink();
  game = await createPrecisionGame({
    mock: true,
    button,
    plasma,
    serveUi: false,
    keyboard: false,
    pollMs: 50,
    tries,
    tryResultMs: 100,
    zoneMoveMs: 20,
    tutorialMs: 20,
    logger: log,
    config: { stationUrl, port: 0, host: "127.0.0.1" },
  });
  const gameUrl = await game.listen();

  const amb = await TestClient.open(`${stationUrl.replace(/^http/, "ws")}/ws`);
  clients.push(amb);
  amb.send({ type: "hello", role: "ambassador", station: "precision", build: "test", protocol: 1 });
  await amb.next("station.snapshot");

  const tv = async () => (await (await fetch(`${gameUrl}/state`)).json()) as TvState;
  const play = async (name: string) => {
    amb.send({ type: "player.set", displayName: name });
    const ready = await amb.next("station.snapshot", (m) => m.state === "ready");
    const sessionId = ready.session?.sessionId as string;
    amb.send({ type: "game.play", sessionId });
    return sessionId;
  };
  return { station, button, plasma, amb, tv, play, gameUrl };
}

function nextLine(plasma: MockPlasmaLink, prefix: string): Promise<string> {
  return new Promise((resolve) => {
    const off = plasma.onLine((line) => {
      if (line.startsWith(prefix)) {
        off();
        resolve(line);
      }
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Precision game against the station server (mock hardware)", () => {
  it("turns the TV page when the display rotation setting changes", async () => {
    const { amb, tv } = await start();
    expect((await tv()).rotationDeg).toBe(0);
    amb.send({
      type: "settings.set",
      settings: { ...settings, displayRotationDeg: 180 },
    });
    await vi.waitFor(async () => expect((await tv()).rotationDeg).toBe(180));
  });

  it("plays a game: poll, start, launch, press, result, leaderboard", async () => {
    const { station, button, plasma, amb, tv, play } = await start();

    const launched = nextLine(plasma, "LAUNCH");
    const sessionId = await play("Sam");
    // The game polls, starts the session, and the station moves to playing.
    const playing = await amb.next(
      "station.snapshot",
      (m) => m.state === "playing" && m.health.gameConnected,
    );
    expect(playing.health).toMatchObject({ button: true, plasma: true });
    // The zone slides to its place first; then the countdown starts.
    // The game opens with the "how to play" animation, then the countdown.
    await vi.waitFor(async () => expect((await tv()).phase).toBe("tutorial"));
    await vi.waitFor(async () => expect((await tv()).phase).toBe("countdown"));
    expect((await tv()).player).toBe("Sam");
    expect(await launched).toBe("LAUNCH 20000 150");

    // Press roughly when the light reaches the zone (about 96 ms after launch).
    await sleep(90);
    button.press();

    const result = await amb.next(
      "station.snapshot",
      (m) => m.state === "idle" && m.lastResult?.sessionId === sessionId,
    );
    expect(result.lastResult).toMatchObject({
      sessionId,
      displayName: "Sam",
      outcome: "scored",
      rank: 1,
    });
    const score = result.lastResult?.score as number;
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThan(100);
    expect(result.leaderboard.today).toEqual([
      expect.objectContaining({ rank: 1, displayName: "Sam", score }),
    ]);
    expect(plasma.sent).toContain(`RESULT ${Math.round(score)}`);
    expect(station.store.getResult(sessionId)).toMatchObject({ outcome: "scored", score });

    // The TV shows the result, then the leaderboard with the new entry highlighted.
    await sleep(50);
    const shown = await tv();
    expect(shown.phase).toBe("result");
    expect(shown.result).toMatchObject({ outcome: "scored", score, rank: 1 });
    await sleep(settings.resultMs);
    const board = await tv();
    expect(board.phase).toBe("leaderboard");
    expect(board.leaderboard[0]?.entryId).toBe(board.highlightEntryId);
    expect(amb.invalid).toEqual([]);
  });

  it("plays three tries, moves the zone and flashes the countdown, and scores the best try", async () => {
    const { station, button, plasma, amb, tv, play } = await start({}, 3);
    const sessionId = await play("Ava");
    await amb.next("station.snapshot", (m) => m.state === "playing");

    // A press before the light is moving is ignored: it does not use up the try.
    await sleep(100);
    button.press(5);
    await sleep(20);
    expect(await tv()).toMatchObject({ attempt: 1, attempts: 3, tries: [] });
    expect(plasma.sent.filter((l) => l.startsWith("RESULT "))).toEqual([]);
    expect(station.store.getResult(sessionId)).toBeNull();

    // Press about when the light reaches the zone.
    for (const attempt of [1, 2, 3]) {
      await nextLine(plasma, "LAUNCH");
      expect((await tv()).attempt).toBe(attempt);
      await sleep(40);
      button.press(5);
      await sleep(20);
    }

    const result = await amb.next("station.snapshot", (m) => m.lastResult?.sessionId === sessionId);
    const shown = await tv();
    expect(shown.tries).toHaveLength(3);
    const scored = shown.tries.filter((t): t is number => t !== null);
    expect(scored).toHaveLength(3);
    expect(result.lastResult).toMatchObject({ outcome: "scored", score: Math.min(...scored) });

    // Every try got its own zone place in the lower 70% of the strip, and a countdown flash.
    const zones = plasma.sent.filter((l) => l.startsWith("ZONE ")).map((l) => Number(l.slice(5)));
    // Each place is sent twice: once to slide the zone there, then again with the countdown.
    expect(zones).toHaveLength(6);
    expect(zones.filter((_, i) => i % 2 === 0)).toEqual(zones.filter((_, i) => i % 2 === 1));
    // The zone moves before the countdown starts: ZONE and IDLE go out with no COUNT after them.
    const first = plasma.sent.findIndex((l) => l.startsWith("ZONE "));
    expect(plasma.sent.slice(first, first + 3).map((l) => l.split(" ")[0])).toEqual([
      "ZONE",
      "IDLE",
      "ZONE",
    ]);
    for (const z of zones) {
      expect(z).toBeGreaterThanOrEqual(0);
      expect(z).toBeLessThanOrEqual(179);
    }
    expect(plasma.sent.filter((l) => l.startsWith("COUNT "))).toHaveLength(3);
    expect(plasma.sent.find((l) => l.startsWith("COUNT "))).toMatch(/^COUNT \d+ 100$/);
  }, 10_000);

  it("shows a missed last try as its own result before the best try", async () => {
    const { plasma, button, amb, play } = await start({}, 2);
    const sessionId = await play("Cy");
    await nextLine(plasma, "LAUNCH");
    await sleep(40);
    button.press(5);
    // Try 2 gets no press at all.
    await amb.next("station.snapshot", (m) => m.lastResult?.sessionId === sessionId);
    // The strip shows try 1, then the miss of try 2, and only then the best try again.
    const results = plasma.sent.filter((l) => l.startsWith("RESULT "));
    expect(results).toHaveLength(3);
    expect(results[1]).toBe("RESULT -1");
    expect(results[2]).toBe(results[0]);
  }, 10_000);

  it("ignores a press before launch, so a game with only that press is missed", async () => {
    const { station, button, amb, play } = await start({ countdownMs: 300 });
    const sessionId = await play("Bo");
    await amb.next("station.snapshot", (m) => m.state === "playing");
    await sleep(100);
    button.press(5);
    const result = await amb.next("station.snapshot", (m) => m.lastResult?.sessionId === sessionId);
    expect(result.lastResult).toMatchObject({ outcome: "missed", score: null, rank: null });
    expect(station.store.getResult(sessionId)?.outcome).toBe("missed");
    expect(result.leaderboard.today).toEqual([]);
  });

  it("calls a game with no press missed", async () => {
    const { amb, play } = await start();
    await play("Kim");
    const result = await amb.next("station.snapshot", (m) => m.lastResult !== null, 3000);
    expect(result.lastResult?.outcome).toBe("missed");
  });

  it("reports a fault when the LED controller is missing at launch", async () => {
    const { plasma, amb, play } = await start();
    const sessionId = await play("Max");
    await amb.next("station.snapshot", (m) => m.state === "playing");
    plasma.connected = false;
    const shown = await amb.next(
      "station.snapshot",
      (m) => m.lastResult?.sessionId === sessionId && m.health.plasma === false,
      3000,
    );
    expect(shown.lastResult).toMatchObject({ outcome: "fault", score: null, rank: null });
    expect(shown.state).toBe("idle");
  });

  it("stops the run when the docent aborts, and posts nothing", async () => {
    const { station, plasma, amb, tv, play } = await start({ countdownMs: 2000 });
    const sessionId = await play("Lee");
    await amb.next("station.snapshot", (m) => m.state === "playing");
    amb.send({ type: "game.abort", sessionId });
    await amb.next("station.snapshot", (m) => m.state === "idle");
    await sleep(200);
    expect((await tv()).phase).toBe("attract");
    expect(plasma.sent.at(-1)).toBe("ATTRACT 1");
    expect(station.store.getResult(sessionId)?.outcome).toBe("aborted");
  });

  it("serves its health and the mock button", async () => {
    const { gameUrl } = await start();
    const health = (await (await fetch(`${gameUrl}/health`)).json()) as Record<string, unknown>;
    expect(health).toMatchObject({ ok: true, buttonConnected: true, plasmaConnected: true });
    const key = await fetch(`${gameUrl}/key/down`, { method: "POST" });
    expect(key.status).toBe(200);
    expect((await fetch(`${gameUrl}/key/up`, { method: "POST" })).status).toBe(200);
    const res = await fetch(`${gameUrl}/mock/button/press`, { method: "POST" });
    expect(res.status).toBe(200);
    const panel = await fetch(`${gameUrl}/mock/plasma`);
    expect(await panel.json()).toMatchObject({ lines: [] });
  });
});
