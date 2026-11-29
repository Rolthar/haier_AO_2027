import { StationSnapshotMessageSchema } from "@haier/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GUEST_NAME, StationCore } from "../src/core.ts";
import { Store } from "../src/store.ts";
import { FakeEngine, precisionSettings, silentLog } from "./helpers.ts";

function setup(sessionTimeoutMs?: number) {
  const store = new Store("precision", ":memory:");
  const engine = new FakeEngine();
  const core = new StationCore({
    station: "precision",
    store,
    engine,
    defaultSettings: precisionSettings,
    log: silentLog,
    ...(sessionTimeoutMs === undefined ? {} : { sessionTimeoutMs }),
  });
  let changes = 0;
  core.hooks = { ...core.hooks, onChange: () => changes++ };
  core.start();
  return { store, engine, core, changes: () => changes };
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
    expect(core.snapshot().session).toBeNull();
  });

  it("runs the full flow idle → ready → countdown → playing → result → leaderboard → idle", () => {
    const { core, engine, changes } = setup();
    expect(core.setPlayer("  Sam ")).toEqual({ ok: true });
    expect(core.currentState).toBe("ready");
    expect(core.currentSession?.player.displayName).toBe("Sam");

    const id = sessionId(core);
    expect(core.play(id)).toEqual({ ok: true });
    expect(core.currentState).toBe("countdown");
    expect(engine.started).toHaveLength(1);
    expect(engine.started[0]?.startedAt).not.toBeNull();

    expect(engine.ctx.enterPlaying(id)).toBe(true);
    expect(core.currentState).toBe("playing");

    const ack = engine.ctx.finish(id, { outcome: "scored", score: 4.2 });
    expect(ack).toMatchObject({ sessionId: id, outcome: "scored", rank: 1 });
    expect(core.currentState).toBe("result");
    expect(core.snapshot().lastResult).toMatchObject({ displayName: "Sam", score: 4.2, rank: 1 });
    expect(core.snapshot().leaderboard.today).toHaveLength(1);

    vi.advanceTimersByTime(precisionSettings.resultMs);
    expect(core.currentState).toBe("leaderboard");
    vi.advanceTimersByTime(precisionSettings.leaderboardMs);
    expect(core.currentState).toBe("idle");
    expect(core.snapshot().replay).toEqual({ displayName: "Sam" });
    expect(changes()).toBeGreaterThanOrEqual(6);
    expect(engine.states).toEqual([
      "idle",
      "ready",
      "countdown",
      "playing",
      "result",
      "leaderboard",
      "idle",
    ]);
  });

  it("produces snapshots that match the shared schema", () => {
    const { core, engine } = setup();
    core.setPlayer("Ava");
    const id = sessionId(core);
    core.play(id);
    engine.ctx.enterPlaying(id);
    engine.ctx.finish(id, { outcome: "scored", score: 12.5 });
    const parsed = StationSnapshotMessageSchema.safeParse({
      v: 1,
      type: "station.snapshot",
      id: crypto.randomUUID(),
      ...core.snapshot(),
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects bad names and commands in the wrong state", () => {
    const { core } = setup();
    expect(core.setPlayer("")).toMatchObject({ ok: false, code: "name_rejected" });
    expect(core.setPlayer("ThisNameIsTooLong")).toMatchObject({ code: "name_rejected" });
    expect(core.play(crypto.randomUUID())).toMatchObject({ code: "invalid_state" });
    core.setPlayer("Sam");
    expect(core.play(crypto.randomUUID())).toMatchObject({ code: "stale_session" });
    core.play(sessionId(core));
    expect(core.setPlayer("Ava")).toMatchObject({ code: "invalid_state" });
    expect(core.replay()).toMatchObject({ code: "invalid_state" });
  });

  it("replaces a queued player", () => {
    const { core } = setup();
    core.setPlayer("Sam");
    const first = sessionId(core);
    core.setPlayer("Ava");
    expect(core.currentState).toBe("ready");
    expect(sessionId(core)).not.toBe(first);
    expect(core.currentSession?.player.displayName).toBe("Ava");
  });

  it("lets the next player be queued during the result", () => {
    const { core, engine } = setup();
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.play(id);
    engine.ctx.finish(id, { outcome: "missed", score: null });
    expect(core.currentState).toBe("result");
    core.setPlayer("Ava");
    expect(core.currentState).toBe("ready");
    vi.advanceTimersByTime(60_000);
    expect(core.currentState).toBe("ready");
  });

  it("aborts, stores the abort and offers Replay", () => {
    const { core, engine, store } = setup();
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.play(id);
    expect(core.abort(id)).toEqual({ ok: true });
    expect(core.currentState).toBe("idle");
    expect(engine.aborted).toEqual([[id, "ambassador"]]);
    expect(store.getResult(id)?.outcome).toBe("aborted");
    expect(core.snapshot().lastResult?.outcome).toBe("aborted");
    expect(core.snapshot().replay).toEqual({ displayName: "Sam" });

    expect(core.replay()).toEqual({ ok: true });
    expect(core.currentState).toBe("ready");
    expect(core.currentSession?.player.displayName).toBe("Sam");
    expect(sessionId(core)).not.toBe(id);
    expect(core.snapshot().replay).toBeNull();
  });

  it("cancels a queued player without telling the engine", () => {
    const { core, engine } = setup();
    core.setPlayer("Sam");
    core.abort(sessionId(core));
    expect(core.currentState).toBe("idle");
    expect(engine.aborted).toEqual([]);
  });

  it("goes back to countdown on a retry", () => {
    const { core, engine } = setup();
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.play(id);
    expect(engine.ctx.retry(id, "too_early")).toBe(true);
    expect(core.currentState).toBe("countdown");
    expect(core.snapshot().lastResult).toMatchObject({ sessionId: id, outcome: "too_early" });
    engine.ctx.enterPlaying(id);
    engine.ctx.finish(id, { outcome: "too_early", score: null });
    expect(core.currentState).toBe("result");
    expect(core.snapshot().leaderboard.today).toHaveLength(0);
  });

  it("is idempotent on results and ignores unknown sessions", () => {
    const { core, engine } = setup();
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.play(id);
    const first = engine.ctx.finish(id, { outcome: "scored", score: 3 });
    const again = engine.ctx.finish(id, { outcome: "scored", score: 99 });
    expect(again).toEqual(first);
    expect(core.snapshot().leaderboard.event.map((e) => e.score)).toEqual([3]);
    expect(engine.ctx.finish(crypto.randomUUID(), { outcome: "scored", score: 1 })).toBeNull();
  });

  it("walk-up starts a Guest game when idle and the queued game when ready", () => {
    const { core, engine } = setup();
    expect(engine.ctx.walkUp()).toBe(true);
    expect(core.currentState).toBe("countdown");
    expect(core.currentSession).toMatchObject({
      player: { displayName: GUEST_NAME },
      walkUp: true,
    });
    expect(engine.ctx.walkUp()).toBe(false);
    core.abort(sessionId(core));

    core.setPlayer("Sam");
    expect(engine.ctx.walkUp()).toBe(true);
    expect(core.currentSession).toMatchObject({ player: { displayName: "Sam" }, walkUp: false });
  });

  it("times out a stuck session", () => {
    const { core, engine } = setup(10_000);
    core.setPlayer("Sam");
    const id = sessionId(core);
    core.play(id);
    vi.advanceTimersByTime(10_000);
    expect(core.currentState).toBe("idle");
    expect(engine.aborted).toEqual([[id, "timeout"]]);
  });

  it("versions settings and keeps the version on the session", () => {
    const { core, store } = setup();
    core.setPlayer("Sam");
    expect(core.currentSession?.settingsVersion).toBe(1);
    expect(core.updateSettings({ ...precisionSettings, speedMps: 4 })).toEqual({ ok: true });
    expect(core.settings.version).toBe(2);
    expect(store.currentSettings(precisionSettings)).toMatchObject({
      version: 2,
      settings: { speedMps: 4 },
    });
    expect(core.currentSession?.settingsVersion).toBe(1);
    expect(
      core.updateSettings({
        station: "rally",
        countdownMs: 1,
        resultMs: 1,
        leaderboardMs: 1,
        panelLockoutMs: 60,
        rateWindowMs: 2000,
        startRequiredHz: 2,
        rampHzPerS: 0.1,
        staminaMs: 2000,
        maxDurationMs: 1000,
      }),
    ).toMatchObject({ ok: false, code: "invalid_message" });
  });
});
