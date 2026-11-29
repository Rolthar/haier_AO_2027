import { newUuid, StationSnapshotMessageSchema } from "@haier/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StationCore } from "../src/core.ts";
import { Store } from "../src/store.ts";
import { precisionSettings, rallySettings, silentLog } from "./helpers.ts";

function setup(options: { sessionTimeoutMs?: number; station?: "precision" | "rally" } = {}) {
  const station = options.station ?? "precision";
  const store = new Store(station, ":memory:");
  const core = new StationCore({
    station,
    store,
    defaultSettings: station === "precision" ? precisionSettings : rallySettings,
    log: silentLog,
    ...(options.sessionTimeoutMs === undefined
      ? {}
      : { sessionTimeoutMs: options.sessionTimeoutMs }),
  });
  let changes = 0;
  core.hooks = { ...core.hooks, onChange: () => changes++ };
  core.start();
  return { store, core, changes: () => changes };
}

function sessionId(core: StationCore): string {
  const id = core.currentSession?.sessionId;
  if (!id) throw new Error("no session");
  return id;
}

describe("StationCore state machine", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts idle with settings version 1", () => {
    const { core } = setup();
    expect(core.currentState).toBe("idle");
    expect(core.settings.version).toBe(1);
    expect(core.gameSession().session).toBeNull();
  });

  it("runs idle → ready → countdown → playing → result → leaderboard → idle", () => {
    const { core, changes } = setup();
    expect(core.setPlayer("  Sam ")).toEqual({ ok: true });
    expect(core.currentState).toBe("ready");
    // Not offered to the game until Play.
    expect(core.gameSession().session).toBeNull();

    const id = sessionId(core);
    expect(core.play(id)).toEqual({ ok: true });
    expect(core.currentState).toBe("countdown");
    expect(core.gameSession().session).toMatchObject({
      id,
      player: { displayName: "Sam" },
      settings: { station: "precision" },
    });

    expect(core.gameStart(id)).toEqual({ status: 200, body: { ok: true } });
    expect(core.currentState).toBe("playing");
    expect(core.currentSession?.startedAt).not.toBeNull();

    const result = core.gameResult(id, { outcome: "scored", score: 4.2 });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ rank: 1 });
    expect(core.currentState).toBe("result");
    expect(core.snapshot().lastResult).toMatchObject({ displayName: "Sam", score: 4.2, rank: 1 });
    expect(core.snapshot().leaderboard.today).toHaveLength(1);

    vi.advanceTimersByTime(precisionSettings.resultMs);
    expect(core.currentState).toBe("leaderboard");
    vi.advanceTimersByTime(precisionSettings.leaderboardMs);
    expect(core.currentState).toBe("idle");
    expect(core.snapshot().replay).toEqual({ displayName: "Sam" });
    expect(changes()).toBeGreaterThanOrEqual(6);
  });

  it("produces snapshots that match the shared schema", () => {
    const { core } = setup();
    core.setPlayer("Ava");
    const id = sessionId(core);
    core.play(id);
    core.gameStart(id);
    core.gameResult(id, { outcome: "scored", score: 12.5 });
    const parsed = StationSnapshotMessageSchema.safeParse({
      v: 1,
      type: "station.snapshot",
      id: newUuid(),
      ...core.snapshot(),
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects bad names and commands in the wrong state", () => {
    const { core } = setup();
    expect(core.setPlayer("")).toMatchObject({ ok: false, code: "name_rejected" });
    expect(core.setPlayer("ThisNameIsTooLong")).toMatchObject({ code: "name_rejected" });
    expect(core.play(newUuid())).toMatchObject({ code: "invalid_state" });
    core.setPlayer("Sam");
    expect(core.play(newUuid())).toMatchObject({ code: "stale_session" });
    core.play(sessionId(core));
    expect(core.setPlayer("Ava")).toMatchObject({ code: "invalid_state" });
    expect(core.replay()).toMatchObject({ code: "invalid_state" });
  });

  it("replaces a queued player, and the replaced session cannot start", () => {
    const { core } = setup();
    core.setPlayer("Sam");
    const first = sessionId(core);
    core.setPlayer("Ava");
    expect(core.currentSession?.player.displayName).toBe("Ava");
    expect(core.gameStart(first)).toMatchObject({ status: 409, body: { reason: "replaced" } });
  });

  it("lets the next player be queued during the result", () => {
    const { core } = setup();
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.play(id);
    core.gameStart(id);
    core.gameResult(id, { outcome: "missed", score: null });
    expect(core.currentState).toBe("result");
    core.setPlayer("Ava");
    expect(core.currentState).toBe("ready");
    vi.advanceTimersByTime(60_000);
    expect(core.currentState).toBe("ready");
  });

  it("aborts: stores the abort, refuses start and result with 409, offers Replay", () => {
    const { core, store } = setup();
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.play(id);
    core.gameStart(id);
    expect(core.abort(id)).toEqual({ ok: true });
    expect(core.currentState).toBe("idle");
    expect(store.getResult(id)?.outcome).toBe("aborted");
    expect(core.gameSession().session).toBeNull();
    expect(core.gameStart(id)).toMatchObject({ status: 409, body: { reason: "aborted" } });
    expect(core.gameResult(id, { outcome: "scored", score: 1 })).toMatchObject({
      status: 409,
      body: { reason: "aborted" },
    });
    expect(core.snapshot().leaderboard.today).toEqual([]);
    expect(core.snapshot().replay).toEqual({ displayName: "Sam" });

    expect(core.replay()).toEqual({ ok: true });
    expect(core.currentState).toBe("ready");
    expect(sessionId(core)).not.toBe(id);
  });

  it("cancels a queued player without storing a result", () => {
    const { core, store } = setup();
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.abort(id);
    expect(core.currentState).toBe("idle");
    expect(store.getResult(id)).toBeNull();
  });

  it("is idempotent on start and result, and 404s unknown sessions", () => {
    const { core } = setup();
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.play(id);
    expect(core.gameStart(id).status).toBe(200);
    expect(core.gameStart(id).status).toBe(200);
    const first = core.gameResult(id, { outcome: "scored", score: 3 });
    const again = core.gameResult(id, { outcome: "scored", score: 99 });
    expect(again).toEqual(first);
    expect(core.gameStart(id).status).toBe(200);
    expect(core.snapshot().leaderboard.event.map((e) => e.score)).toEqual([3]);
    expect(core.gameResult(newUuid(), { outcome: "scored", score: 1 }).status).toBe(404);
  });

  it("stores non-scoring outcomes without a score; Rally endings carry one", () => {
    const precision = setup();
    precision.core.setPlayer("Sam");
    const id = sessionId(precision.core);
    precision.core.play(id);
    precision.core.gameStart(id);
    const r = precision.core.gameResult(id, { outcome: "too_early", score: 12 });
    expect(r.body).toMatchObject({ rank: null, entryId: null });
    expect(precision.store.getResult(id)?.score).toBeNull();

    const rally = setup({ station: "rally" });
    rally.core.setPlayer("Ava");
    const rid = sessionId(rally.core);
    rally.core.play(rid);
    rally.core.gameStart(rid);
    expect(rally.core.gameResult(rid, { outcome: "too_slow", score: 31_000 }).body).toMatchObject({
      rank: 1,
    });
  });

  it("times out a stuck session", () => {
    const { core } = setup({ sessionTimeoutMs: 10_000 });
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.play(id);
    vi.advanceTimersByTime(10_000);
    expect(core.currentState).toBe("idle");
    expect(core.gameStart(id).status).toBe(409);
  });

  it("versions settings, keeps the version on the session, and offers it to the game", () => {
    const { core, store } = setup();
    core.setPlayer("Sam");
    expect(core.currentSession?.settingsVersion).toBe(1);
    expect(core.updateSettings({ ...precisionSettings, speedMps: 4 })).toEqual({ ok: true });
    expect(core.settings.version).toBe(2);
    expect(store.currentSettings(precisionSettings)).toMatchObject({
      version: 2,
      settings: { speedMps: 4 },
    });
    core.play(sessionId(core));
    expect(core.gameSession().session?.settings).toMatchObject({ speedMps: 3 });
    expect(core.updateSettings({ ...rallySettings })).toMatchObject({
      ok: false,
      code: "invalid_message",
    });
    expect(
      core.updateSettings({ ...precisionSettings, pauseMinMs: 2000, pauseMaxMs: 1000 }),
    ).toMatchObject({ ok: false });
  });

  it("leaves results before eventStartDate off the event board", () => {
    const { core, store } = setup();
    for (const [day, score] of [
      ["2027-01-05", 1],
      ["2027-01-15", 2],
    ] as const) {
      const sid = newUuid();
      store.insertSession({
        sessionId: sid,
        displayName: "Sam",
        settingsVersion: 1,
        createdAt: `${day}T02:00:00.000Z`,
        startedAt: `${day}T02:00:00.000Z`,
      });
      store.insertResult({
        sessionId: sid,
        entryId: newUuid(),
        displayName: "Sam",
        outcome: "scored",
        score,
        playedAt: `${day}T02:00:00.000Z`,
        day,
        settingsVersion: 1,
      });
    }
    expect(core.leaderboardEvent().map((e) => e.score)).toEqual([1, 2]);
    core.updateSettings({ ...precisionSettings, eventStartDate: "2027-01-12" });
    expect(core.leaderboardEvent().map((e) => e.score)).toEqual([2]);
  });
});
