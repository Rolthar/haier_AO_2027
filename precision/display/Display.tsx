/**
 * The Precision TV page, portrait 1080 × 1920, in a Chromium kiosk on the Pi. It shows attract
 * mode, "Next up", the countdown, the result and the leaderboard. It never shows the moving
 * light: the TV lags the strip by 20 to 100 ms, so players must watch the strip.
 */
import { formatScore, Leaderboard, type Snapshot, useStation } from "@haier/station-ui";
import { useEffect, useLayoutEffect, useState } from "react";

const STAGE_W = 1080;
const STAGE_H = 1920;
/** Reload the page if the station has been unreachable this long (a restarted server, say). */
const RELOAD_AFTER_DOWN_MS = 10_000;

function useStageScale(): number {
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const fitStage = () =>
      setScale(Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H));
    fitStage();
    window.addEventListener("resize", fitStage);
    return () => window.removeEventListener("resize", fitStage);
  }, []);
  return scale;
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** When the current countdown began, measured on this page. Restarts on a retry. */
function useCountdownStart(snapshot: Snapshot | null): number | null {
  const [start, setStart] = useState<number | null>(null);
  const key =
    snapshot?.state === "countdown"
      ? `${snapshot.session?.sessionId}:${snapshot.lastResult?.endedAt ?? ""}`
      : null;
  useEffect(() => {
    setStart(key === null ? null : Date.now());
  }, [key]);
  return start;
}

function Attract({ snapshot, now }: { snapshot: Snapshot; now: number }) {
  const showEvent = Math.floor(now / 8000) % 2 === 1 && snapshot.leaderboard.event.length > 0;
  return (
    <div className="tv-attract">
      <h1 className="tv-title">
        Stop the light
        <br />
        in the zone
      </h1>
      <p className="tv-lead">Hit the button when the light reaches the target. Closest wins.</p>
      <Leaderboard
        station="precision"
        size="large"
        title={showEvent ? "Best of the event" : "Today's best"}
        entries={(showEvent ? snapshot.leaderboard.event : snapshot.leaderboard.today).slice(0, 5)}
      />
      <p className="tv-hint">Ask our team to play, or hold the button for 3 seconds</p>
    </div>
  );
}

interface ScreenProps {
  snapshot: Snapshot;
  start: number | null;
  now: number;
  countdownMs: number;
}

function Countdown({ snapshot, start, now, countdownMs }: ScreenProps) {
  const retry =
    snapshot.lastResult?.sessionId === snapshot.session?.sessionId &&
    snapshot.lastResult?.outcome === "too_early";
  const left = start === null ? countdownMs : Math.max(0, countdownMs - (now - start));
  const number = Math.ceil(left / 1000);
  return (
    <div className="tv-center">
      {retry ? <p className="tv-warning">Too early! One more go</p> : null}
      <p className="tv-name">{snapshot.session?.player.displayName}</p>
      <p className={number > 0 ? "tv-count" : "tv-count tv-count--watch"}>
        {number > 0 ? number : "Watch the light"}
      </p>
    </div>
  );
}

function Result({ snapshot }: { snapshot: Snapshot }) {
  const result = snapshot.lastResult;
  if (!result) return null;
  let main: string;
  let sub: string | null = null;
  switch (result.outcome) {
    case "scored":
      main = formatScore("precision", result.score ?? 0);
      sub = result.rank ? `#${result.rank} today` : null;
      break;
    case "too_early":
      main = "Too early!";
      break;
    case "missed":
      main = "Missed!";
      break;
    case "aborted":
      main = "Game stopped";
      break;
  }
  return (
    <div className="tv-center">
      <p className="tv-name">{result.displayName}</p>
      <p className={`tv-score tv-score--${result.outcome}`}>{main}</p>
      {sub ? <p className="tv-rank">{sub}</p> : null}
      {result.outcome === "scored" ? <p className="tv-hint">off the perfect hit</p> : null}
    </div>
  );
}

function Screen(props: ScreenProps) {
  const { snapshot, now } = props;
  switch (snapshot.state) {
    case "idle":
      return <Attract snapshot={snapshot} now={now} />;
    case "ready":
      return (
        <div className="tv-center">
          <p className="tv-label">Next up</p>
          <p className="tv-name tv-name--big">{snapshot.session?.player.displayName}</p>
          <p className="tv-hint">Watch the light strip, not this screen</p>
        </div>
      );
    case "countdown":
      return <Countdown {...props} />;
    case "playing":
      return (
        <div className="tv-center">
          <p className="tv-name">{snapshot.session?.player.displayName}</p>
          <p className="tv-count tv-count--watch">Watch the light</p>
        </div>
      );
    case "result":
      return <Result snapshot={snapshot} />;
    case "leaderboard":
      return (
        <div className="tv-board">
          <Leaderboard
            station="precision"
            size="large"
            title="Today's best"
            entries={snapshot.leaderboard.today}
            highlightEntryId={snapshot.lastResult?.entryId ?? null}
          />
        </div>
      );
  }
}

export function Display() {
  const view = useStation({ role: "display", build: "precision-tv" });
  const scale = useStageScale();
  const now = useNow(100);
  const start = useCountdownStart(view.snapshot);

  useEffect(() => {
    if (view.status === "open" || view.downSince === null) return;
    if (now - view.downSince < RELOAD_AFTER_DOWN_MS) return;
    fetch("/health", { cache: "no-store" })
      .then((res) => res.ok && window.location.reload())
      .catch(() => {});
  }, [now, view.status, view.downSince]);

  return (
    <div className="tv-viewport">
      <div className="tv-stage" style={{ transform: `scale(${scale})` }}>
        <header className="tv-header">
          <span>HAIER PERFORMANCE LAB</span>
          <span className="tv-header__game">PRECISION</span>
        </header>
        <main className="tv-main">
          {view.snapshot ? (
            <Screen
              snapshot={view.snapshot}
              start={start}
              now={now}
              countdownMs={view.settings?.settings.countdownMs ?? 3000}
            />
          ) : (
            <div className="tv-center">
              <p className="tv-label">Starting…</p>
            </div>
          )}
        </main>
        {view.status !== "open" ? <div className="tv-offline" title="Reconnecting" /> : null}
      </div>
    </div>
  );
}
