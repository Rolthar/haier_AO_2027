/**
 * End to end in mock mode: a real station server in-process, the ambassador on its WebSocket,
 * and the Precision game process polling the game API with a mock button and LED link.
 */
import type { PrecisionSettings } from "@haier/shared";
import { createStation, type Station } from "@haier/station-server";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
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

async function start(overrides: Partial<PrecisionSettings> = {}) {
  station = await createStation({
    station: "precision",
    defaultSettings: { ...settings, ...overrides },
    config: { port: 0, host: "127.0.0.1", dataDir: ":memory:", cloudUrl: null },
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
    expect((await tv()).phase).toBe("countdown");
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

  it("gives one retry after a too-early press, ignoring a double tap, then ends too early", async () => {
    const { station, button, plasma, amb, tv, play } = await start({ countdownMs: 1500 });
    const sessionId = await play("Ava");
    await amb.next("station.snapshot", (m) => m.state === "playing");
    await sleep(100);

    button.press(5);
    await sleep(20);
    const retry = await tv();
    expect(retry).toMatchObject({ phase: "countdown", retry: true });
    expect(plasma.sent).toContain("RESULT -1");
    // IDLE waits for the red flash.
    const idlesBefore = plasma.sent.filter((l) => l === "IDLE").length;

    // A double tap inside the 1 s window is ignored.
    await sleep(50);
    button.press(5);
    await sleep(50);
    expect((await tv()).phase).toBe("countdown");
    expect(station.store.getResult(sessionId)).toBeNull();

    // After the window (and the delayed IDLE), a press before launch ends the game.
    await sleep(1150);
    expect(plasma.sent.filter((l) => l === "IDLE").length).toBeGreaterThan(idlesBefore);
    button.press(5);
    const result = await amb.next("station.snapshot", (m) => m.lastResult?.sessionId === sessionId);
    expect(result.lastResult).toMatchObject({ outcome: "too_early", score: null, rank: null });
    expect(station.store.getResult(sessionId)?.outcome).toBe("too_early");
    expect(result.leaderboard.today).toEqual([]);
  }, 10_000);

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
    const res = await fetch(`${gameUrl}/mock/button/press`, { method: "POST" });
    expect(res.status).toBe(200);
    const panel = await fetch(`${gameUrl}/mock/plasma`);
    expect(await panel.json()).toMatchObject({ lines: [] });
  });
});
