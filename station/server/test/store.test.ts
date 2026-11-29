import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuid } from "@haier/shared";
import { describe, expect, it } from "vitest";
import { Store, type StoredResult } from "../src/store.ts";
import { precisionSettings, rallySettings } from "./helpers.ts";

function addResult(
  store: Store,
  name: string,
  score: number | null,
  playedAt: string,
  day: string,
) {
  const sessionId = newUuid();
  store.insertSession({
    sessionId,
    displayName: name,
    walkUp: false,
    settingsVersion: 1,
    createdAt: playedAt,
    startedAt: playedAt,
  });
  return store.insertResult({
    sessionId,
    entryId: newUuid(),
    displayName: name,
    outcome: score === null ? "missed" : "scored",
    score,
    playedAt,
    day,
    settingsVersion: 1,
    details: null,
  });
}

describe("Store", () => {
  it("ranks Precision lower-is-better, earlier result first on a tie", () => {
    const store = new Store("precision", ":memory:");
    addResult(store, "Late", 5, "2027-01-20T03:00:00.000Z", "2027-01-20");
    const early = addResult(store, "Early", 5, "2027-01-20T02:00:00.000Z", "2027-01-20");
    addResult(store, "Best", 1.5, "2027-01-20T04:00:00.000Z", "2027-01-20");
    addResult(store, "Miss", null, "2027-01-20T04:10:00.000Z", "2027-01-20");
    addResult(store, "Yday", 0.5, "2027-01-19T04:00:00.000Z", "2027-01-19");

    const today = store.leaderboard("2027-01-20");
    expect(today.map((e) => [e.rank, e.displayName])).toEqual([
      [1, "Best"],
      [2, "Early"],
      [3, "Late"],
    ]);
    expect(store.leaderboard(null).map((e) => e.displayName)).toEqual([
      "Yday",
      "Best",
      "Early",
      "Late",
    ]);
    expect(store.rankOf(early, "2027-01-20")).toBe(2);
    expect(store.rankOf(early, null)).toBe(3);
    expect(store.dayStats("2027-01-20")).toEqual({ plays: 4, topScores: [1.5, 5, 5] });
  });

  it("ranks Rally higher-is-better", () => {
    const store = new Store("rally", ":memory:");
    addResult(store, "Short", 10_000, "2027-01-20T02:00:00.000Z", "2027-01-20");
    const long = addResult(store, "Long", 40_000, "2027-01-20T03:00:00.000Z", "2027-01-20");
    expect(store.leaderboard("2027-01-20").map((e) => e.displayName)).toEqual(["Long", "Short"]);
    expect(store.rankOf(long as StoredResult, "2027-01-20")).toBe(1);
  });

  it("keeps settings versions and falls back to defaults for another station", () => {
    const store = new Store("precision", ":memory:");
    expect(store.currentSettings(precisionSettings).version).toBe(1);
    store.saveSettings({ ...precisionSettings, zoneMm: 200 });
    expect(store.currentSettings(precisionSettings)).toMatchObject({
      version: 2,
      settings: { zoneMm: 200 },
    });
    const rally = new Store("rally", ":memory:");
    expect(rally.currentSettings(rallySettings).settings.station).toBe("rally");
  });

  it("backs up to a file and keeps only the newest copies", async () => {
    const dir = mkdtempSync(join(tmpdir(), "station-store-"));
    const store = new Store("precision", join(dir, "station.db"));
    addResult(store, "Sam", 3, "2027-01-20T02:00:00.000Z", "2027-01-20");
    for (const day of ["2027-01-18", "2027-01-19", "2027-01-20"]) {
      await store.backup(join(dir, "backups"), day, 2);
    }
    expect(readdirSync(join(dir, "backups")).sort()).toEqual([
      "precision-2027-01-19.db",
      "precision-2027-01-20.db",
    ]);
    const copy = new Store("precision", join(dir, "backups", "precision-2027-01-20.db"));
    expect(copy.leaderboard(null)).toHaveLength(1);
    copy.close();
    store.close();
  });
});
