/**
 * The Precision TV page, portrait 1080 × 1920, in a Chromium kiosk on the Pi. It polls the game
 * process's `GET /state` every 100 ms and shows attract mode, the countdown, the result and the
 * leaderboard. It never shows the moving light: the TV lags the strip by 20 to 100 ms, so
 * players must watch the strip.
 */
import { formatScore, Leaderboard } from "@haier/station-ui";
import { useEffect, useLayoutEffect, useState } from "react";
import type { TvState } from "../src/game.ts";

const STAGE_W = 1080;
const STAGE_H = 1920;
const POLL_MS = 100;
/** If the game was unreachable this long, reload the page once it answers (a new build, say). */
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

/** The space bar on a keyboard plugged into the Pi presses the button (for testing without it). */
function useSpaceBarButton(): void {
  useEffect(() => {
    const send = (path: string) => (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      e.preventDefault();
      void fetch(path, { method: "POST", keepalive: true }).catch(() => {});
    };
    const down = send("/key/down");
    const up = send("/key/up");
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);
}

/** Polls `/state` on one interval. Reloads the page after a long outage, once. */
function useGameState(): { state: TvState | null; online: boolean } {
  const [state, setState] = useState<TvState | null>(null);
  const [online, setOnline] = useState(false);
  useEffect(() => {
    let lastOk = Date.now();
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      fetch("/state", { cache: "no-store", signal: AbortSignal.timeout(2000) })
        .then((res) => (res.ok ? (res.json() as Promise<TvState>) : Promise.reject()))
        .then((next) => {
          if (Date.now() - lastOk > RELOAD_AFTER_DOWN_MS) {
            clearInterval(timer);
            window.location.reload();
            return;
          }
          lastOk = Date.now();
          setState(next);
          setOnline(true);
        })
        .catch(() => setOnline(false))
        .finally(() => {
          busy = false;
        });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, []);
  return { state, online };
}

function Attract({ state }: { state: TvState }) {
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
        title="Today's best"
        entries={state.leaderboard.slice(0, 5)}
      />
      <p className="tv-hint">Ask our team to play</p>
    </div>
  );
}

/** "Try 2 of 3", and the best score so far. */
function Tries({ state }: { state: TvState }) {
  if (state.attempts <= 1) return null;
  const scored = state.tries.filter((s): s is number => s !== null);
  return (
    <p className="tv-hint">
      Try {state.attempt} of {state.attempts}
      {scored.length > 0 ? `  ·  Best so far ${formatScore("precision", Math.min(...scored))}` : ""}
    </p>
  );
}

function Countdown({ state }: { state: TvState }) {
  const number = Math.ceil((state.countdownLeftMs ?? 0) / 1000);
  return (
    <div className="tv-center">
      <p className="tv-name">{state.player}</p>
      <Tries state={state} />
      <p className={number > 0 ? "tv-count" : "tv-count tv-count--watch"}>
        {number > 0 ? number : "Watch the light"}
      </p>
    </div>
  );
}

function Result({ state }: { state: TvState }) {
  const result = state.result;
  if (!result) return null;
  let main: string;
  switch (result.outcome) {
    case "too_early":
      main = "Too early!";
      break;
    case "missed":
      main = "Missed!";
      break;
    case "fault":
      main = "Sorry, try again";
      break;
    default:
      main = formatScore("precision", result.score ?? 0);
  }
  const scored = result.score !== null;
  return (
    <div className="tv-center">
      <p className="tv-name">{state.player}</p>
      <p className={`tv-score tv-score--${result.outcome}`}>{main}</p>
      {result.rank ? <p className="tv-rank">#{result.rank} today</p> : null}
      {scored ? <p className="tv-hint">off the perfect hit</p> : null}
      {state.attempts > 1 ? (
        <p className="tv-hint">
          {state.tries.length < state.attempts
            ? `Try ${state.tries.length} of ${state.attempts}`
            : `Best of ${state.attempts}:  ${state.tries
                .map((s) => (s === null ? "miss" : formatScore("precision", s)))
                .join("  ·  ")}`}
        </p>
      ) : null}
    </div>
  );
}

function Screen({ state }: { state: TvState }) {
  switch (state.phase) {
    case "attract":
      return <Attract state={state} />;
    case "countdown":
      return <Countdown state={state} />;
    case "watch":
      return (
        <div className="tv-center">
          <p className="tv-name">{state.player}</p>
          <p className="tv-count tv-count--watch">Watch the light</p>
        </div>
      );
    case "result":
      return <Result state={state} />;
    case "leaderboard":
      return (
        <div className="tv-board">
          <Leaderboard
            station="precision"
            size="large"
            title="Today's best"
            entries={state.leaderboard}
            highlightEntryId={state.highlightEntryId}
          />
        </div>
      );
  }
}

export function Display() {
  const { state, online } = useGameState();
  useSpaceBarButton();
  const scale = useStageScale();
  return (
    <div className="tv-viewport">
      <div className="tv-stage" style={{ transform: `scale(${scale})` }}>
        <header className="tv-header">
          <span>HAIER PERFORMANCE LAB</span>
          <span className="tv-header__game">PRECISION</span>
        </header>
        <main className="tv-main">
          {state ? (
            <Screen state={state} />
          ) : (
            <div className="tv-center">
              <p className="tv-label">Starting…</p>
            </div>
          )}
        </main>
        {!online || !state?.stationReachable ? (
          <div className="tv-offline" title="Reconnecting" />
        ) : null}
      </div>
    </div>
  );
}
