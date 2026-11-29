import type { StationId } from "@haier/shared/common";
import type { LastResult } from "@haier/shared/station-protocol";
import { type FormEvent, useEffect, useState } from "react";
import type { Snapshot, StationView } from "./connection.ts";
import { formatScore, STATE_LABELS, STATION_NAMES } from "./format.ts";
import { Leaderboard } from "./Leaderboard.tsx";
import type { UseStation } from "./use-station.ts";

export function ConnectionBanner({ status, downSince }: Pick<StationView, "status" | "downSince">) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (status === "open") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [status]);
  if (status === "open") return null;
  const seconds = downSince ? Math.max(0, Math.round((now - downSince) / 1000)) : 0;
  return (
    <div className="hpl-banner" role="alert">
      Not connected to the station. Reconnecting{seconds > 0 ? ` (${seconds} s)` : ""}…
    </div>
  );
}

export function outcomeText(station: StationId, result: LastResult): string {
  switch (result.outcome) {
    case "scored": {
      const score = formatScore(station, result.score ?? 0);
      return result.rank ? `${score}, #${result.rank} today` : score;
    }
    case "too_early":
      return "Too early!";
    case "missed":
      return "Missed";
    case "aborted":
      return "Aborted";
  }
}

function HealthChips({ station, health }: { station: StationId; health: Snapshot["health"] }) {
  const chips: [string, boolean | null][] = [
    [station === "precision" ? "TV screen" : "Game", health.gameConnected],
    [station === "precision" ? "Button and lights" : "Dance pad", health.inputConnected],
    ["Cloud", health.cloudReachable],
  ];
  return (
    <ul className="hpl-chips">
      {chips.map(([label, ok]) => (
        <li
          key={label}
          className={`hpl-chip ${ok === null ? "is-unknown" : ok ? "is-ok" : "is-bad"}`}
        >
          {label}
        </li>
      ))}
    </ul>
  );
}

function LiveState({ snapshot, view }: { snapshot: Snapshot; view: UseStation }) {
  const { state, session, lastResult, station } = snapshot;
  const name = session?.player.displayName;
  let headline: string = state === "idle" ? "Enter the next player" : STATE_LABELS[state];
  let detail: string | null = null;
  if (state === "ready" && name) headline = `Next up: ${name}`;
  if ((state === "countdown" || state === "playing") && name) {
    headline = `${name} is playing`;
    if (lastResult?.sessionId === session?.sessionId && lastResult?.outcome === "too_early") {
      detail = "Too early. One more go.";
    }
    const game = view.gameState;
    if (station === "rally" && game && game.sessionId === session?.sessionId) {
      detail = `${(game.elapsedMs / 1000).toFixed(1)} s, rate ${game.rate?.toFixed(1) ?? "-"} of ${
        game.required?.toFixed(1) ?? "-"
      }`;
    }
  }
  if ((state === "result" || state === "leaderboard" || state === "idle") && lastResult) {
    if (state !== "idle") headline = lastResult.displayName;
    detail = `${state === "idle" ? `Last: ${lastResult.displayName}, ` : ""}${outcomeText(station, lastResult)}`;
  }
  return (
    <section className={`hpl-live hpl-live--${state}`}>
      <p className="hpl-live__state">{STATE_LABELS[state]}</p>
      <h1 className="hpl-live__headline">{headline}</h1>
      {detail ? <p className="hpl-live__detail">{detail}</p> : null}
      {session?.walkUp ? <p className="hpl-live__detail">Walk-up game</p> : null}
    </section>
  );
}

export function AmbassadorPage({ view }: { view: UseStation }) {
  const { snapshot, lastError } = view;
  const [name, setName] = useState("");
  const [nameRequest, setNameRequest] = useState<string | null>(null);
  const [board, setBoard] = useState<"today" | "event">("today");
  const sessionId = snapshot?.session?.sessionId ?? null;

  // Clear the name field once the server has queued the player.
  useEffect(() => {
    if (sessionId && snapshot?.state === "ready") {
      setName("");
      setNameRequest(null);
    }
  }, [sessionId, snapshot?.state]);

  if (!snapshot) {
    return (
      <main className="hpl-page">
        <ConnectionBanner status={view.status} downSince={view.downSince} />
        <p className="hpl-loading">Connecting to the station…</p>
      </main>
    );
  }

  const { state, station } = snapshot;
  const canSetPlayer = ["idle", "ready", "result", "leaderboard"].includes(state);
  const canAbort = ["ready", "countdown", "playing"].includes(state) && sessionId !== null;
  const canReplay = snapshot.replay !== null && ["idle", "result", "leaderboard"].includes(state);
  const nameError = lastError && lastError.replyTo === nameRequest ? lastError.message : null;
  const otherError =
    lastError && lastError.replyTo !== nameRequest && Date.now() - lastError.at < 8000
      ? lastError.message
      : null;

  const submitName = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setNameRequest(view.send({ type: "player.set", displayName: name }));
  };

  return (
    <main className="hpl-page">
      <ConnectionBanner status={view.status} downSince={view.downSince} />
      <header className="hpl-header">
        <span className="hpl-header__title">{STATION_NAMES[station]}</span>
        <HealthChips station={station} health={snapshot.health} />
      </header>

      <LiveState snapshot={snapshot} view={view} />

      <form className="hpl-name" onSubmit={submitName}>
        <label htmlFor="hpl-name-input">Player's first name or nickname</label>
        <div className="hpl-name__row">
          <input
            id="hpl-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={12}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="words"
            spellCheck={false}
            enterKeyHint="done"
            placeholder="Sam"
            disabled={!canSetPlayer}
          />
          <button type="submit" className="hpl-btn" disabled={!canSetPlayer || !name.trim()}>
            Set player
          </button>
        </div>
        {nameError ? <p className="hpl-error">{nameError}</p> : null}
      </form>

      <div className="hpl-actions">
        <button
          type="button"
          className="hpl-btn hpl-btn--play"
          disabled={state !== "ready" || !sessionId}
          onClick={() => sessionId && view.send({ type: "game.play", sessionId })}
        >
          Play
        </button>
        <button
          type="button"
          className="hpl-btn hpl-btn--abort"
          disabled={!canAbort}
          onClick={() => sessionId && view.send({ type: "game.abort", sessionId })}
        >
          Abort
        </button>
        <button
          type="button"
          className="hpl-btn hpl-btn--replay"
          disabled={!canReplay}
          onClick={() => view.send({ type: "game.replay" })}
        >
          {snapshot.replay ? `Replay ${snapshot.replay.displayName}` : "Replay"}
        </button>
      </div>
      {otherError ? <p className="hpl-error">{otherError}</p> : null}

      <div className="hpl-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={board === "today"}
          className={board === "today" ? "is-active" : ""}
          onClick={() => setBoard("today")}
        >
          Today
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={board === "event"}
          className={board === "event" ? "is-active" : ""}
          onClick={() => setBoard("event")}
        >
          Event
        </button>
      </div>
      <Leaderboard
        station={station}
        entries={board === "today" ? snapshot.leaderboard.today : snapshot.leaderboard.event}
        highlightEntryId={snapshot.lastResult?.entryId ?? null}
      />

      <footer className="hpl-footer">
        <a href="#/settings">Settings</a>
      </footer>
    </main>
  );
}
