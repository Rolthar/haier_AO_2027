/**
 * Leaderboard ranking and the leaderboard day. Both stations rank the same way: best score first,
 * and on a tie the earlier result wins.
 */
import type { StationId } from "./common.ts";

export type ScoreDirection = "lower_better" | "higher_better";

/** Precision scores the error in ms; Rally scores how long the rally lasted. */
export const STATION_SCORE_DIRECTION: Record<StationId, ScoreDirection> = {
  precision: "lower_better",
  rally: "higher_better",
};

export interface RankableEntry {
  score: number;
  /** ISO timestamp or Date of the result. */
  playedAt: string | Date;
  /** Last tie-break when score and time are equal, so the order is stable. */
  entryId?: string;
}

export type Ranked<T> = T & { rank: number };

function timeOf(value: string | Date): number {
  return typeof value === "string" ? Date.parse(value) : value.getTime();
}

/** Sort comparator: negative when `a` ranks above `b`. */
export function compareEntries(
  a: RankableEntry,
  b: RankableEntry,
  direction: ScoreDirection,
): number {
  if (a.score !== b.score) {
    return direction === "lower_better" ? a.score - b.score : b.score - a.score;
  }
  const byTime = timeOf(a.playedAt) - timeOf(b.playedAt);
  if (byTime !== 0) return byTime;
  const idA = a.entryId ?? "";
  const idB = b.entryId ?? "";
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

/**
 * Returns a new array, best first, with `rank` 1, 2, 3… (no shared ranks, because ties are broken
 * by time). `limit` keeps only the top N.
 */
export function rankEntries<T extends RankableEntry>(
  entries: readonly T[],
  direction: ScoreDirection,
  limit?: number,
): Ranked<T>[] {
  const ranked = [...entries]
    .sort((a, b) => compareEntries(a, b, direction))
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
  return limit === undefined ? ranked : ranked.slice(0, limit);
}

export const LEADERBOARD_TIME_ZONE = "Australia/Melbourne";
/** A leaderboard day runs from 05:00 to 05:00 Melbourne time, so late sessions count as one day. */
export const LEADERBOARD_DAY_START_HOUR = 5;

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: LEADERBOARD_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

/**
 * The leaderboard day for a moment, as `YYYY-MM-DD` in Melbourne time, where the day starts at
 * 05:00. Correct across daylight saving changes.
 */
export function todayKey(at: Date = new Date()): string {
  const parts: Record<string, string> = {};
  for (const part of dayFormatter.formatToParts(at)) parts[part.type] = part.value;
  const year = Number(parts.year);
  const month = Number(parts.month);
  let day = Number(parts.day);
  if (Number(parts.hour) < LEADERBOARD_DAY_START_HOUR) day -= 1;
  // Date.UTC handles day 0 (the last day of the previous month).
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}
