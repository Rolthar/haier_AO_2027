/**
 * End to end over WebSocket, in mock mode: the ambassador sets a name and presses Play, a mock
 * button press arrives, the result is stored and the leaderboard updates.
 */
import type { PrecisionSettings } from "@haier/shared";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { TestClient } from "../../station/server/test/ws-client.ts";
import { createPrecisionStation, type PrecisionStation } from "../src/app.ts";
import { MockButton } from "../src/button.ts";
import { WALK_UP_HOLD_MS } from "../src/engine.ts";
import { MockPlasmaLink } from "../src/plasma.ts";

const settings: PrecisionSettings = {
  station: "precision",
  countdownMs: 200,
  resultMs: 150,
  leaderboardMs: 150,
  speedMps: 20,
  zoneMm: 150,
  pauseMinMs: 10,
  pauseMaxMs: 10,
  calibrationOffsetMs: 0,
};

let running: PrecisionStation | null = null;
const clients: TestClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await running?.station.close();
  running = null;
});

async function start() {
  const button = new MockButton();
  const plasma = new MockPlasmaLink();
  running = await createPrecisionStation({
    mock: true,
    button,
    plasma,
    defaultSettings: settings,
    serveUi: false,
    keyboard: false,
    logger: pino({ level: "silent" }),
    config: { port: 0, host: "127.0.0.1", dataDir: ":memory:", cloudUrl: null },
  });
  const address = await running.station.listen();
  const amb = await TestClient.open(`${address.replace(/^http/, "ws")}/ws`);
  clients.push(amb);
  amb.send({ type: "hello", role: "ambassador", station: "precision", build: "test", protocol: 1 });
  await amb.next("welcome");
  await amb.next("station.snapshot");
  return { station: running.station, button, plasma, amb, address };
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

describe("Precision station over WebSocket (mock hardware)", () => {
  it("plays a game: name, Play, press, stored result, updated leaderboard", async () => {
    const { station, button, plasma, amb } = await start();

    amb.send({ type: "player.set", displayName: "Sam" });
    const ready = await amb.next("station.snapshot", (m) => m.state === "ready");
    const sessionId = ready.session?.sessionId as string;
    expect(ready.session?.player.displayName).toBe("Sam");

    const launched = nextLine(plasma, "LAUNCH");
    amb.send({ type: "game.play", sessionId });
    await amb.next("station.snapshot", (m) => m.state === "countdown");
    await amb.next("station.snapshot", (m) => m.state === "playing");
    expect(await launched).toBe("LAUNCH 20000 150");

    // Press roughly when the light reaches the zone (about 96 ms after launch).
    await new Promise((r) => setTimeout(r, 90));
    button.press();

    const result = await amb.next("station.snapshot", (m) => m.state === "result");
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
    expect(result.leaderboard.event).toHaveLength(1);
    expect(plasma.sent).toContain(`RESULT ${Math.round(score)}`);

    const stored = station.store.getResult(sessionId);
    expect(stored).toMatchObject({ outcome: "scored", score, settingsVersion: 1 });

    await amb.next("station.snapshot", (m) => m.state === "leaderboard");
    const idle = await amb.next("station.snapshot", (m) => m.state === "idle");
    expect(idle.replay).toEqual({ displayName: "Sam" });
    expect(amb.invalid).toEqual([]);
  });

  it("gives one retry after a too-early press, then ends the game", async () => {
    const { station, button, amb } = await start();
    amb.send({ type: "player.set", displayName: "Ava" });
    const ready = await amb.next("station.snapshot", (m) => m.state === "ready");
    const sessionId = ready.session?.sessionId as string;
    amb.send({ type: "game.play", sessionId });
    await amb.next("station.snapshot", (m) => m.state === "countdown");

    button.press(5);
    const retry = await amb.next(
      "station.snapshot",
      (m) => m.state === "countdown" && m.lastResult?.outcome === "too_early",
    );
    expect(retry.lastResult?.sessionId).toBe(sessionId);

    // Inside the second countdown (200 ms), after the 5 ms tap has been released.
    await new Promise((r) => setTimeout(r, 30));
    button.press(5);
    const result = await amb.next("station.snapshot", (m) => m.state === "result");
    expect(result.lastResult).toMatchObject({ outcome: "too_early", score: null, rank: null });
    expect(station.store.getResult(sessionId)?.outcome).toBe("too_early");
    expect(result.leaderboard.today).toEqual([]);
  });

  it("calls a game with no press missed", async () => {
    const { amb } = await start();
    amb.send({ type: "player.set", displayName: "Kim" });
    const ready = await amb.next("station.snapshot", (m) => m.state === "ready");
    amb.send({ type: "game.play", sessionId: ready.session?.sessionId as string });
    const result = await amb.next("station.snapshot", (m) => m.state === "result", 3000);
    expect(result.lastResult?.outcome).toBe("missed");
  });

  it("starts a Guest game when the button is held for 3 s", async () => {
    const { button, amb } = await start();
    button.press(WALK_UP_HOLD_MS + 100);
    const game = await amb.next("station.snapshot", (m) => m.state === "countdown", 5000);
    expect(game.session).toMatchObject({ player: { displayName: "Guest" }, walkUp: true });
  }, 10_000);

  it("serves /health and the mock button endpoint", async () => {
    const { address, amb } = await start();
    const health = (await (await fetch(`${address}/health`)).json()) as Record<string, unknown>;
    expect(health).toMatchObject({ ok: true, station: "precision", state: "idle" });
    expect(health.health).toMatchObject({ inputConnected: true });

    const res = await fetch(`${address}/mock/button/press`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(amb.invalid).toEqual([]);
  });
});
