import type { StationId } from "@haier/shared/common";
import type { LeaderboardEntry } from "@haier/shared/station-protocol";
import { formatScore } from "./format.ts";

export interface LeaderboardProps {
  station: StationId;
  entries: readonly LeaderboardEntry[];
  title?: string;
  /** This entry is drawn highlighted (the player who just finished). */
  highlightEntryId?: string | null;
  /** `large` is for the TV. */
  size?: "normal" | "large";
  emptyText?: string;
}

export function Leaderboard({
  station,
  entries,
  title,
  highlightEntryId = null,
  size = "normal",
  emptyText = "No scores yet. Be the first!",
}: LeaderboardProps) {
  return (
    <section className={`hpl-board hpl-board--${size}`}>
      {title ? <h2 className="hpl-board__title">{title}</h2> : null}
      {entries.length === 0 ? (
        <p className="hpl-board__empty">{emptyText}</p>
      ) : (
        <ol className="hpl-board__list">
          {entries.map((entry) => (
            <li
              key={entry.entryId}
              className={`hpl-board__row${entry.entryId === highlightEntryId ? " is-highlight" : ""}`}
            >
              <span className="hpl-board__rank">{entry.rank}</span>
              <span className="hpl-board__name">{entry.displayName}</span>
              <span className="hpl-board__score">{formatScore(station, entry.score)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
