"use client";
/**
 * The bench iPad tennis wrapper (docs/PLAN.md, "4. iPad tennis wrapper"): a thin host for the
 * PlayCanvas game that collects nothing.
 *
 * attract → game iframe → thank you (on `game:over`, the "Still playing?" timeout or the hard cap)
 * → reset. Reset probes the internet, then `location.reload()`s; if the internet is down it shows
 * "Game back in a moment" with the iframe removed and reloads once it is back. "Tap to play" and
 * the staff reset probe too, so the screen never shows the browser's own error page.
 *
 * With `config.preload` the game iframe is mounted, hidden, while the attract screen is up, and
 * "Tap to play" reveals that same frame. If the preloaded game reports an error it is dropped and
 * the tap loads the game as it would without preload.
 *
 * A stock PlayCanvas build that posts no messages still works: the iframe's `load` event counts as
 * ready, and the hard cap and the staff reset end the game.
 *
 * Nothing browser-only runs at import or render time: services start in an effect, so this
 * renders on the server inside Next.js.
 */
import { buildTennisGameUrl, type TennisMessage } from "@haier/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type GameTarget,
  type KioskConfig,
  resolveGame,
  resolveTimers,
  validateKioskConfig,
} from "./config.ts";
import { createResetter, type Resetter } from "./connectivity.ts";
import { createGameMessageListener } from "./game-messages.ts";
import { KioskSetupNeeded } from "./KioskSetupNeeded.tsx";
import { type CreateServices, createBrowserServices, type KioskServices } from "./services.ts";
import { createIdleTimer, createTapCounter, type IdleTimer } from "./timers.ts";
import {
  AttractScreen,
  GameFrame,
  IdleOverlay,
  MessageScreen,
  ThankYouScreen,
} from "./ui/screens.tsx";
import { KIOSK_CSS } from "./ui/styles.ts";

export type ResetReason = "completed" | "offline";

export type KioskScreen =
  | { name: "attract" }
  /** `activity`: the game has sent `game:activity`, so the in-game idle check is on. */
  | { name: "game"; sessionId: string; attempt: number; ready: boolean; activity: boolean }
  | { name: "thanks"; score: number | null }
  | { name: "resetting"; reason: ResetReason }
  | { name: "offline" };

const STAFF_TAPS = 5;
const STAFF_WINDOW_MS = 3_000;

export interface TennisKioskProps {
  config: KioskConfig;
}

/** The kiosk. Mount it full screen; it positions itself `fixed` over the whole viewport. */
export function TennisKiosk({ config }: TennisKioskProps) {
  return <KioskApp config={config} createServices={createBrowserServices} />;
}

/**
 * The kiosk with its side effects injectable. Used by tests; apps use `TennisKiosk`. The config is
 * checked first; an unusable one shows the set-up screen with the reason.
 */
export function KioskApp(props: { config: KioskConfig; createServices: CreateServices }) {
  const problem = useMemo(() => {
    try {
      return validateKioskConfig(props.config);
    } catch {
      return "The kiosk config could not be read.";
    }
  }, [props.config]);
  if (problem) return <KioskSetupNeeded reason={problem} />;
  return <KioskRunner config={props.config} createServices={props.createServices} />;
}

function KioskRunner(props: { config: KioskConfig; createServices: CreateServices }) {
  const { config, createServices } = props;
  const timers = useMemo(() => resolveTimers(config), [config]);
  const [screen, setScreen] = useState<KioskScreen>({ name: "attract" });
  const [idleWarning, setIdleWarning] = useState<{ deadline: number } | null>(null);
  /** Resolved against the page's URL once mounted (a same-origin path needs `location`). */
  const [game, setGame] = useState<GameTarget | null>(null);
  /** The game loading behind the attract screen (`config.preload`), or null. */
  const [preload, setPreload] = useState<{ sessionId: string; ready: boolean } | null>(null);
  const preloadRef = useRef(preload);
  preloadRef.current = preload;

  const servicesRef = useRef<KioskServices | null>(null);
  const resetterRef = useRef<Resetter | null>(null);
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const idleRef = useRef<IdleTimer | null>(null);
  const recoveringRef = useRef(false);

  useEffect(() => {
    const services = createServices(config, timers);
    servicesRef.current = services;
    setGame(resolveGame(config.gameUrl, window.location.href));
    setPreload(config.preload ? { sessionId: services.newId(), ready: false } : null);
    return () => {
      resetterRef.current?.stop();
      resetterRef.current = null;
      servicesRef.current = null;
    };
  }, [config, timers, createServices]);

  // No pinch zoom in the wrapper (the game must do the same inside its own frame).
  useEffect(() => {
    const prevent = (e: Event) => e.preventDefault();
    document.addEventListener("gesturestart", prevent);
    return () => document.removeEventListener("gesturestart", prevent);
  }, []);

  /** Probe, then reload; or show the offline screen and keep probing. */
  const recover = useCallback(
    (reason: ResetReason, offlineNow: boolean) => {
      const services = servicesRef.current;
      if (!services || recoveringRef.current) return;
      recoveringRef.current = true;
      setIdleWarning(null);
      setScreen(offlineNow ? { name: "offline" } : { name: "resetting", reason });
      const resetter = createResetter({
        probe: services.probe,
        reload: services.reload,
        onOffline: () => setScreen({ name: "offline" }),
        intervalMs: timers.probeIntervalMs,
      });
      resetterRef.current = resetter;
      void resetter.reset();
    },
    [timers.probeIntervalMs],
  );

  const reset = useCallback((reason: ResetReason) => recover(reason, false), [recover]);

  const startGame = useCallback(() => {
    const services = servicesRef.current;
    if (!services) return;
    const preloaded = preloadRef.current;
    setScreen({
      name: "game",
      sessionId: preloaded?.sessionId ?? services.newId(),
      attempt: 1,
      ready: preloaded?.ready ?? false,
      activity: false,
    });
    // The attract screen can sit for hours, so check the link now. A frame that fails to load
    // still fires `load`, which counts as ready, so without this the browser's error page would
    // stay up until the hard cap.
    void services
      .probe()
      .catch(() => false)
      .then((ok) => {
        if (!ok && screenRef.current.name === "game") recover("offline", true);
      });
  }, [recover]);

  /** Not ready in time (or an error while loading): retry once, then the offline screen. */
  const retryOrOffline = useCallback(() => {
    const current = screenRef.current;
    const services = servicesRef.current;
    if (current.name !== "game" || !services) return;
    if (current.attempt < 2) {
      setScreen({
        name: "game",
        sessionId: services.newId(),
        attempt: current.attempt + 1,
        ready: false,
        activity: false,
      });
    } else {
      recover("offline", true);
    }
  }, [recover]);

  // Updaters, not `screenRef`: `load` and a message can both arrive before React re-renders, and
  // a copy of the stale screen would undo the other's change.
  const markReady = useCallback((sessionId: string) => {
    setScreen((s) =>
      s.name === "game" && s.sessionId === sessionId && !s.ready ? { ...s, ready: true } : s,
    );
    setPreload((p) => (p && p.sessionId === sessionId && !p.ready ? { ...p, ready: true } : p));
  }, []);

  const endGame = useCallback((score: number | null) => {
    setIdleWarning(null);
    setScreen({ name: "thanks", score });
  }, []);

  // --- Game: messages, ready timeout, hard cap, idle -------------------------------------------

  const preloadSession = screen.name === "attract" ? (preload?.sessionId ?? null) : null;
  const gameSession = screen.name === "game" ? screen.sessionId : null;
  /** The session whose messages count: the running game's, or the preloading one's. */
  const listenSession = gameSession ?? preloadSession;
  const gameReady = screen.name === "game" && screen.ready;
  const gameOrigin = game?.origin ?? null;

  useEffect(() => {
    if (!listenSession || !gameOrigin) return;
    const gameSession = listenSession;
    const onMessage = (message: TennisMessage) => {
      const current = screenRef.current;
      if (current.name === "attract") {
        // Preloading: note ready; on an error drop the preload, so the tap loads a fresh game.
        if (message.type === "game:ready") markReady(gameSession);
        else if (message.type === "game:error") setPreload(null);
        return;
      }
      if (current.name !== "game" || current.sessionId !== gameSession) return;
      switch (message.type) {
        case "game:ready":
          markReady(gameSession);
          return;
        case "game:activity":
          setScreen((s) =>
            s.name === "game" && s.sessionId === gameSession && !s.activity
              ? { ...s, activity: true }
              : s,
          );
          idleRef.current?.poke();
          setIdleWarning(null);
          return;
        case "game:over":
          endGame(message.payload.score);
          return;
        case "game:error":
          console.warn(`[kiosk] game error ${message.payload.code}`);
          // `load` usually marks the game ready before its assets load, so a load failure is
          // retried even after ready: the guest has not played yet.
          if (!current.ready || message.payload.code === "LOAD_FAILED") retryOrOffline();
          else endGame(null);
          return;
      }
    };
    const listener = createGameMessageListener(
      {
        allowedOrigins: [gameOrigin],
        expectedSource: () => iframeRef.current?.contentWindow,
        sessionId: gameSession,
      },
      onMessage,
    );
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [listenSession, gameOrigin, markReady, endGame, retryOrOffline]);

  useEffect(() => {
    if (!gameSession || gameReady) return;
    const t = setTimeout(retryOrOffline, timers.readyTimeoutMs);
    return () => clearTimeout(t);
  }, [gameSession, gameReady, timers.readyTimeoutMs, retryOrOffline]);

  // Hard cap. Also what ends a game that never posts `game:over`.
  useEffect(() => {
    if (!gameSession || !gameReady) return;
    const t = setTimeout(() => endGame(null), timers.maxGameMs);
    return () => clearTimeout(t);
  }, [gameSession, gameReady, timers.maxGameMs, endGame]);

  // "Still playing?" Touches inside the game iframe never reach this page (a cross-origin frame
  // keeps its events, and PlayCanvas handles them on its own canvas), so this runs only once the
  // game has sent a `game:activity`. A game that never sends one gets no in-game idle prompt; the
  // hard cap and the game's own `game:over` (outcome `timeout`) cover it.
  const gameActivity = screen.name === "game" && screen.activity;
  useEffect(() => {
    if (!gameSession || !gameReady || !gameActivity) return;
    const idle = createIdleTimer({
      idleMs: timers.gameIdleMs,
      countdownMs: timers.idleCountdownMs,
      onWarn: () => setIdleWarning({ deadline: Date.now() + timers.idleCountdownMs }),
      onExpire: () => endGame(null),
    });
    idleRef.current = idle;
    return () => {
      idle.stop();
      idleRef.current = null;
    };
  }, [gameSession, gameReady, gameActivity, timers.gameIdleMs, timers.idleCountdownMs, endGame]);

  // Thank-you screen, then reset.
  const onThanks = screen.name === "thanks";
  useEffect(() => {
    if (!onThanks) return;
    const t = setTimeout(() => reset("completed"), timers.thankYouMs);
    return () => clearTimeout(t);
  }, [onThanks, timers.thankYouMs, reset]);

  // Staff reset: five taps within 3 s in the staff corner. It probes first like every reset, so a
  // dead link shows "Game back in a moment" rather than Safari's error page (which, in a Home
  // Screen web app under Guided Access, has no way forward). On the offline screen it does nothing
  // more: that screen is already probing and reloads once the link is back.
  const staffTaps = useMemo(
    () => createTapCounter({ taps: STAFF_TAPS, windowMs: STAFF_WINDOW_MS }),
    [],
  );

  return (
    <div className="hk-root" data-screen={screen.name}>
      <style>{KIOSK_CSS}</style>
      {screen.name === "attract" ? (
        <AttractScreen videoUrl={config.attractVideoUrl} onStart={startGame} />
      ) : null}
      {listenSession && game ? (
        // One element for preload and play (same key), so the tap reveals the loaded frame.
        <GameFrame
          key={listenSession}
          src={buildTennisGameUrl(game.url, listenSession)}
          frameRef={iframeRef}
          ready={screen.name === "game" && screen.ready}
          attempt={screen.name === "game" ? screen.attempt : 1}
          hidden={screen.name !== "game"}
          onLoad={() => markReady(listenSession)}
        />
      ) : null}
      {screen.name === "thanks" ? (
        <ThankYouScreen score={screen.score} onDone={() => reset("completed")} />
      ) : null}
      {screen.name === "resetting" ? <MessageScreen title="Getting the next game ready…" /> : null}
      {screen.name === "offline" ? (
        <MessageScreen
          title="Game back in a moment"
          body="Please check with a Haier team member."
        />
      ) : null}
      {idleWarning ? (
        <IdleOverlay
          title="Still playing?"
          deadline={idleWarning.deadline}
          continueLabel="Keep playing"
          onContinue={() => {
            idleRef.current?.poke();
            setIdleWarning(null);
          }}
        />
      ) : null}
      <div
        className="hk-staff"
        data-corner={config.staffCorner ?? "top-right"}
        aria-hidden="true"
        data-testid="staff-corner"
        onPointerDown={() => {
          if (staffTaps.tap()) reset("completed");
        }}
      />
    </div>
  );
}
