/**
 * The Precision TV page, portrait 1080 × 1920, in a Chromium kiosk on the Pi. It polls the game
 * process's `GET /state` every 100 ms and shows attract mode, the countdown, the result and the
 * leaderboard. It never shows the moving light: the TV lags the strip by 20 to 100 ms, so
 * players must watch the strip. It does play a sound as the light drops, on its own timer.
 */
import { formatScore, Leaderboard } from "@haier/station-ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TvState } from "../src/game.ts";
import lockupUrl from "./lockup.svg";
import attractUrl from "./sounds/attract.mp3";
import clapUrl from "./sounds/clap.mp3";
import dropUrl from "./sounds/drop.ogg";
import failUrl from "./sounds/fail.ogg";
import goUrl from "./sounds/go.ogg";
import hitUrl from "./sounds/hit.mp3";
import tickUrl from "./sounds/tick.ogg";
import { dropDelayMs, type Sound, soundsFor } from "./sounds.ts";

const SOUND_URLS: Record<Sound, string> = {
  tick: tickUrl,
  go: goUrl,
  hit: hitUrl,
  fail: failUrl,
  clap: clapUrl,
};
/** How loud the music is against the game sounds (0 to 1). Tune it on the booth's TV. */
const MUSIC_VOLUME = 0.4;
/** The music during a game, as a share of `MUSIC_VOLUME`. */
const MUSIC_GAME_LEVEL = 0.25;
/** Fade down when a game starts, and back up after it. */
const MUSIC_FADE_MS = 1500;
/**
 * Start the drop sound this long before the light drops, to cancel the TV's own sound delay.
 * Tune it on the booth's TV: raise it if the sound is heard after the light starts to move.
 */
const DROP_LEAD_MS = 80;
/** Overlap of the end of the track with its start when it loops. */
const MUSIC_CROSSFADE_S = 3;
const MUSIC_TICK_MS = 50;

const STAGE_W = 1080;
const STAGE_H = 1920;
const POLL_MS = 100;
/** If the game was unreachable this long, reload the page once it answers (a new build, say). */
const RELOAD_AFTER_DOWN_MS = 10_000;

/** Fits the stage to the screen; turned 90 or 270 degrees, its width and height swap. */
function useStageScale(rotationDeg: number): number {
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const sideways = rotationDeg % 180 !== 0;
    const w = sideways ? STAGE_H : STAGE_W;
    const h = sideways ? STAGE_W : STAGE_H;
    const fitStage = () => setScale(Math.min(window.innerWidth / w, window.innerHeight / h));
    fitStage();
    window.addEventListener("resize", fitStage);
    return () => window.removeEventListener("resize", fitStage);
  }, [rotationDeg]);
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

/**
 * Plays the sounds for each change of state through the TV's speakers. The kiosk's Chromium runs
 * with `--autoplay-policy=no-user-gesture-required`; in a normal browser the page stays silent
 * until it is clicked.
 */
function useSounds(state: TvState | null): void {
  const prev = useRef<TvState | null>(null);
  const players = useRef<Partial<Record<Sound, HTMLAudioElement>>>({});
  const drop = useRef(new Audio(dropUrl));
  const dropTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Fetch the files up front, so the first countdown tick is not late.
  useEffect(() => {
    for (const [name, url] of Object.entries(SOUND_URLS) as [Sound, string][]) {
      const player = new Audio(url);
      player.preload = "auto";
      players.current[name] = player;
    }
  }, []);
  useEffect(() => {
    if (!state) return;
    const delay = dropDelayMs(prev.current, state, DROP_LEAD_MS);
    if (delay !== null) {
      dropTimer.current = setTimeout(() => {
        drop.current.currentTime = 0;
        void drop.current.play().catch(() => {});
      }, delay);
    } else if (state.launchInMs === null) {
      // The try is over, or was aborted before the light dropped.
      clearTimeout(dropTimer.current);
    }
    for (const name of soundsFor(prev.current, state)) {
      const player = players.current[name];
      if (!player) continue;
      player.currentTime = 0;
      void player.play().catch(() => {});
    }
    prev.current = state;
  }, [state]);
}

/**
 * Loops the music all the time. It is at full level while nobody is playing (attract and the
 * leaderboard) and quieter during a game, and crossfades into itself at the loop.
 */
function useAttractMusic(phase: TvState["phase"] | undefined): void {
  const wanted = useRef(false);
  wanted.current = phase === "attract" || phase === "leaderboard";
  useEffect(() => {
    // Two players of the same file: near the end of one, the other starts, and they crossfade.
    const tracks = [new Audio(attractUrl), new Audio(attractUrl)];
    let active = 0;
    let master = 0; // 0 to 1: fades the music down for a game and back up after it
    const timer = setInterval(() => {
      const step = MUSIC_TICK_MS / MUSIC_FADE_MS;
      const target = wanted.current ? 1 : MUSIC_GAME_LEVEL;
      master = master < target ? Math.min(target, master + step) : Math.max(target, master - step);
      const left = (t: HTMLAudioElement) => (t.duration || Infinity) - t.currentTime;
      let cur = tracks[active] as HTMLAudioElement;
      if (left(cur) <= MUSIC_CROSSFADE_S) {
        active = 1 - active;
        cur = tracks[active] as HTMLAudioElement;
        cur.currentTime = 0;
      }
      if (cur.paused) void cur.play().catch(() => {});
      for (const t of tracks) {
        const level = Math.min(1, t.currentTime / MUSIC_CROSSFADE_S, left(t) / MUSIC_CROSSFADE_S);
        t.volume = MUSIC_VOLUME * master * Math.max(0, level);
      }
    }, MUSIC_TICK_MS);
    return () => {
      clearInterval(timer);
      for (const t of tracks) t.pause();
    };
  }, []);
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

/**
 * How to play, in 3 seconds (the game's `TUTORIAL_MS`): a light falls down a strip, the button is
 * pressed as it reaches the red zone, and the zone turns gold. All of it is CSS (`tut-` classes).
 */
function Tutorial({ state }: { state: TvState }) {
  return (
    <div className="tut">
      <p className="tv-name">{state.player}</p>
      <div className="tut-row">
        <div className="tut-strip">
          <div className="tut-zone" />
          <div className="tut-light" />
        </div>
        <div className="tut-steps">
          <p className="tut-step tut-step--1">Watch the light fall</p>
          <div className="tut-button">
            <div className="tut-ring" />
          </div>
          <p className="tut-step tut-step--2">
            Hit the button
            <br />
            in the red zone
          </p>
          <p className="tut-step tut-step--3">
            {state.attempts} tries
            <br />
            Closest wins
          </p>
        </div>
      </div>
    </div>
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
    case "tutorial":
      return <Tutorial state={state} />;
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
  useSounds(state);
  useAttractMusic(state?.phase);
  const rotationDeg = state?.rotationDeg ?? 0;
  const scale = useStageScale(rotationDeg);
  return (
    <div className="tv-viewport">
      <div className="tv-stage" style={{ transform: `rotate(${rotationDeg}deg) scale(${scale})` }}>
        <header className="tv-header">
          <span>HAIER PERFORMANCE LAB</span>
          <span className="tv-header__game">HEAT ZONE</span>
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
        <img
          className="tv-lockup"
          src={lockupUrl}
          alt="AO and Haier: Official TV & Home Appliances Partner"
        />
        {!online || !state?.stationReachable ? (
          <div className="tv-offline" title="Reconnecting" />
        ) : null}
      </div>
    </div>
  );
}
