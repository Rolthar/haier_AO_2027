import { describe, expect, it } from "vitest";
import { rankEntries, STATION_SCORE_DIRECTION, todayKey } from "../src/ranking.ts";

const entries = [
  { entryId: "a", score: 12.5, playedAt: "2027-01-20T02:00:00Z" },
  { entryId: "b", score: 3.1, playedAt: "2027-01-20T02:05:00Z" },
  { entryId: "c", score: 3.1, playedAt: "2027-01-20T01:00:00Z" },
  { entryId: "d", score: 40, playedAt: "2027-01-20T03:00:00Z" },
];

describe("rankEntries", () => {
  it("ranks lower_better with ties going to the earlier time", () => {
    const ranked = rankEntries(entries, "lower_better");
    expect(ranked.map((e) => [e.entryId, e.rank])).toEqual([
      ["c", 1],
      ["b", 2],
      ["a", 3],
      ["d", 4],
    ]);
  });

  it("ranks higher_better with ties going to the earlier time", () => {
    const ranked = rankEntries(entries, "higher_better");
    expect(ranked.map((e) => e.entryId)).toEqual(["d", "a", "c", "b"]);
  });

  it("applies a limit and leaves the input alone", () => {
    const copy = structuredClone(entries);
    expect(rankEntries(entries, "lower_better", 2)).toHaveLength(2);
    expect(entries).toEqual(copy);
  });

  it("accepts Date values and breaks full ties by entry id", () => {
    const at = new Date("2027-01-20T02:00:00Z");
    const ranked = rankEntries(
      [
        { entryId: "y", score: 1, playedAt: at },
        { entryId: "x", score: 1, playedAt: at },
      ],
      "lower_better",
    );
    expect(ranked.map((e) => e.entryId)).toEqual(["x", "y"]);
  });

  it("sorts NaN scores and invalid dates last, deterministically", () => {
    const messy = [
      { entryId: "nan", score: Number.NaN, playedAt: "2027-01-20T01:00:00Z" },
      { entryId: "bad-date", score: 5, playedAt: "not a date" },
      { entryId: "ok-late", score: 5, playedAt: "2027-01-20T03:00:00Z" },
      { entryId: "best", score: 1, playedAt: "2027-01-20T04:00:00Z" },
      { entryId: "nan-bad", score: Number.NaN, playedAt: "nope" },
    ];
    for (const direction of ["lower_better", "higher_better"] as const) {
      const forward = rankEntries(messy, direction).map((e) => e.entryId);
      const backward = rankEntries([...messy].reverse(), direction).map((e) => e.entryId);
      expect(forward).toEqual(backward);
      expect(forward.slice(-2)).toEqual(["nan", "nan-bad"]);
    }
    expect(rankEntries(messy, "lower_better").map((e) => e.entryId)).toEqual([
      "best",
      "ok-late",
      "bad-date",
      "nan",
      "nan-bad",
    ]);
  });

  it("knows each station's direction", () => {
    expect(STATION_SCORE_DIRECTION).toEqual({ precision: "lower_better", rally: "higher_better" });
  });
});

describe("todayKey", () => {
  it("starts the day at 05:00 Melbourne time (AEDT, UTC+11)", () => {
    // 04:59 and 05:00 on 21 Jan 2027 in Melbourne.
    expect(todayKey(new Date("2027-01-20T17:59:59Z"))).toBe("2027-01-20");
    expect(todayKey(new Date("2027-01-20T18:00:00Z"))).toBe("2027-01-21");
  });

  it("counts a late night session as the same day", () => {
    // 23:30 on 20 Jan and 01:30 on 21 Jan, Melbourne.
    expect(todayKey(new Date("2027-01-20T12:30:00Z"))).toBe("2027-01-20");
    expect(todayKey(new Date("2027-01-20T14:30:00Z"))).toBe("2027-01-20");
  });

  it("crosses month and year boundaries", () => {
    expect(todayKey(new Date("2027-01-31T15:00:00Z"))).toBe("2027-01-31"); // 02:00 1 Feb
    expect(todayKey(new Date("2027-12-31T15:00:00Z"))).toBe("2027-12-31"); // 02:00 1 Jan 2028
  });

  it("uses the local 05:00 boundary across daylight saving changes", () => {
    // Clocks go forward at 02:00 on Sunday 3 Oct 2027 (AEST to AEDT).
    expect(todayKey(new Date("2027-10-02T18:30:00Z"))).toBe("2027-10-03"); // 05:30 AEDT
    expect(todayKey(new Date("2027-10-02T17:30:00Z"))).toBe("2027-10-02"); // 04:30 AEDT
    // Clocks go back at 03:00 on Sunday 4 Apr 2027 (AEDT to AEST).
    expect(todayKey(new Date("2027-04-03T19:00:00Z"))).toBe("2027-04-04"); // 05:00 AEST
    expect(todayKey(new Date("2027-04-03T18:59:00Z"))).toBe("2027-04-03"); // 04:59 AEST
  });
});
