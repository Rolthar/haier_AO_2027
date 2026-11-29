"use client";
/**
 * The bench iPad tennis wrapper (docs/PLAN.md, "4. iPad tennis wrapper").
 *
 * attract → "Are you 18 or over?" → (adult: form or Skip) → game iframe → thank you → reset.
 * Reset probes the internet, then `location.reload()`s; if the internet is down it shows "Game back
 * in a moment" with the iframe removed and reloads once it is back.
 *
 * Nothing browser-only runs at import or render time: services start in an effect, so this
 * renders on the server inside Next.js.
 */
import { buildTennisGameUrl, type TennisMessage } from "@haier/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type KioskConfig, resolveTimers, validateKioskConfig } from "./config.ts";
import { createResetter, type Resetter } from "./connectivity.ts";
import { buildEntry, type EntryFormValues } from "./entry.ts";
import { createGameMessageListener } from "./game-messages.ts";
import type { BenchState } from "./heartbeat.ts";
import { KioskSetupNeeded } from "./KioskSetupNeeded.tsx";
import {
  type CreateServices,
  createBrowserServices,
  type DeviceHealth,
  type KioskServices,
} from "./services.ts";
import { createIdleTimer, createTapCounter, type IdleTimer } from "./timers.ts";
import { EntryForm } from "./ui/EntryForm.tsx";
import {
  AgeGateScreen,
  AttractScreen,
  GameFrame,
  IdleOverlay,
  MessageScreen,
  ThankYouScreen,
} from "./ui/screens.tsx";
import { KIOSK_CSS } from "./ui/styles.ts";

export type ResetReason = "completed" | "idle" | "timeout" | "staff" | "error" | "offline";

export type KioskScreen =
  | { name: "attract" }
  | { name: "age" }
  /** `entryId` is made once when the form opens, so a double tap can never make two entries. */
  | { name: "form"; entryId: string }
  /** `activity`: the game has sent `game:activity`, so the in-game idle check is on. */
  | { name: "game"; sessionId: string; attempt: number; ready: boolean; activity: boolean }
  | { name: "thanks"; score: number | null }
  | { name: "resetting"; reason: ResetReason }
  | { name: "offline" };

type IdleWarning = { kind: "form" | "game"; deadline: number } | null;

export function benchStateFor(screen: KioskScreen): BenchState {
  switch (screen.name) {
    case "attract":
      return "attract";
    case "age":
    case "form":
      return "form";
    case "game":
      return screen.ready ? "playing" : "loading";
    case "thanks":
    case "resetting":
      return "thanks";
    case "offline":
      return "offline";
  }
}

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
  const [idleWarning, setIdleWarning] = useState<IdleWarning>(null);
  const [entryKept, setEntryKept] = useState(false);
  const [health, setHealth] = useState<DeviceHealth>({ outboxDepth: 0, lastError: null });

  const servicesRef = useRef<KioskServices | null>(null);
  const resetterRef = useRef<Resetter | null>(null);
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const gameReachableRef = useRef(true);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const submittingRef = useRef(false);
  const idleRef = useRef<IdleTimer | null>(null);
  const recoveringRef = useRef(false);

  // Background services: outbox (flushes on load) and heartbeat.
  useEffect(() => {
    const services = createServices(config, timers);
    servicesRef.current = services;
    const stop = services.start(
      () => ({
        state: benchStateFor(screenRef.current),
        gameReachable: gameReachableRef.current,
        lastGameAt: services.lastGameAt(),
      }),
      setHealth,
    );
    return () => {
      stop();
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
        onOffline: () => {
          gameReachableRef.current = false;
          setScreen({ name: "offline" });
        },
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
    setScreen({
      name: "game",
      sessionId: services.newId(),
      attempt: 1,
      ready: false,
      activity: false,
    });
  }, []);

  /** No `game:ready` in time (or an error while loading): retry once, then the offline screen. */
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
      gameReachableRef.current = false;
      recover("offline", true);
    }
  }, [recover]);

  const onAgeAnswer = useCallback(
    (adult: boolean) => {
      const services = servicesRef.current;
      if (adult && services) setScreen({ name: "form", entryId: services.newId() });
      else startGame();
    },
    [startGame],
  );

  const onFormSubmit = useCallback(
    async (values: EntryFormValues) => {
      const services = servicesRef.current;
      const current = screenRef.current;
      if (!services || current.name !== "form" || submittingRef.current) return;
      submittingRef.current = true;
      try {
        const entry = buildEntry(values, {
          id: current.entryId,
          now: services.now(),
          consentVersion: config.consent.version,
          prizeDraw: config.prizeDraw === true,
        });
        if (entry) {
          const result = await services.saveEntry(entry);
          setEntryKept(result === "queued" || result === "sent");
        }
      } catch (error) {
        // Never strand a guest on the form: log (no personal data) and let them play.
        console.error(
          `[kiosk] could not save entry (${error instanceof Error ? error.name : "error"})`,
        );
      }
      startGame();
    },
    [config.consent.version, config.prizeDraw, startGame],
  );

  // --- Game: messages, ready timeout, hard cap, idle -------------------------------------------

  const gameSession = screen.name === "game" ? screen.sessionId : null;
  const gameReady = screen.name === "game" && screen.ready;

  useEffect(() => {
    if (!gameSession) return;
    const onMessage = (message: TennisMessage) => {
      const current = screenRef.current;
      if (current.name !== "game" || current.sessionId !== gameSession) return;
      switch (message.type) {
        case "game:ready":
          gameReachableRef.current = true;
          if (!current.ready) setScreen({ ...current, ready: true });
          return;
        case "game:activity":
          if (!current.activity) setScreen({ ...current, activity: true });
          idleRef.current?.poke();
          setIdleWarning(null);
          return;
        case "game:over":
          servicesRef.current?.markGameOver();
          setIdleWarning(null);
          setScreen({ name: "thanks", score: message.payload.score });
          return;
        case "game:error":
          console.warn(`[kiosk] game error ${message.payload.code}`);
          if (current.ready) {
            setIdleWarning(null);
            setScreen({ name: "thanks", score: null });
          } else {
            retryOrOffline();
          }
          return;
      }
    };
    const listener = createGameMessageListener(
      {
        allowedOrigins: config.allowedGameOrigins,
        expectedSource: () => iframeRef.current?.contentWindow,
        sessionId: gameSession,
      },
      onMessage,
    );
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [gameSession, config.allowedGameOrigins, retryOrOffline]);

  useEffect(() => {
    if (!gameSession || gameReady) return;
    const t = setTimeout(retryOrOffline, timers.readyTimeoutMs);
    return () => clearTimeout(t);
  }, [gameSession, gameReady, timers.readyTimeoutMs, retryOrOffline]);

  useEffect(() => {
    if (!gameSession || !gameReady) return;
    const t = setTimeout(() => reset("timeout"), timers.maxGameMs);
    return () => clearTimeout(t);
  }, [gameSession, gameReady, timers.maxGameMs, reset]);

  // "Still playing?" Touches inside the cross-origin iframe never reach this page, so this runs
  // only once the game has sent a `game:activity`. A game that never sends one gets no in-game
  // idle prompt; the hard cap and the game's own `game:over` (outcome `timeout`) cover it.
  const gameActivity = screen.name === "game" && screen.activity;
  useEffect(() => {
    if (!gameSession || !gameReady || !gameActivity) return;
    const idle = createIdleTimer({
      idleMs: timers.gameIdleMs,
      countdownMs: timers.idleCountdownMs,
      onWarn: () => setIdleWarning({ kind: "game", deadline: Date.now() + timers.idleCountdownMs }),
      onExpire: () => reset("idle"),
    });
    idleRef.current = idle;
    return () => {
      idle.stop();
      idleRef.current = null;
    };
  }, [gameSession, gameReady, gameActivity, timers.gameIdleMs, timers.idleCountdownMs, reset]);

  // "Need more time?" on the age gate and the form.
  const onFormScreens = screen.name === "age" || screen.name === "form";
  useEffect(() => {
    if (!onFormScreens) return;
    const idle = createIdleTimer({
      idleMs: timers.formIdleMs,
      countdownMs: timers.idleCountdownMs,
      onWarn: () => setIdleWarning({ kind: "form", deadline: Date.now() + timers.idleCountdownMs }),
      onExpire: () => reset("idle"),
    });
    idleRef.current = idle;
    const poke = () => {
      idle.poke();
      setIdleWarning(null);
    };
    const events = ["pointerdown", "keydown", "input"] as const;
    for (const type of events) document.addEventListener(type, poke, true);
    return () => {
      idle.stop();
      idleRef.current = null;
      for (const type of events) document.removeEventListener(type, poke, true);
    };
  }, [onFormScreens, timers.formIdleMs, timers.idleCountdownMs, reset]);

  // Thank-you screen, then reset.
  const onThanks = screen.name === "thanks";
  useEffect(() => {
    if (!onThanks) return;
    const t = setTimeout(() => reset("completed"), timers.thankYouMs);
    return () => clearTimeout(t);
  }, [onThanks, timers.thankYouMs, reset]);

  // Staff reset: five taps within 3 s in the staff corner. Always a straight reload, so it also
  // gets staff out of the offline screen.
  const staffTaps = useMemo(
    () => createTapCounter({ taps: STAFF_TAPS, windowMs: STAFF_WINDOW_MS }),
    [],
  );

  return (
    <div className="hk-root" data-screen={screen.name}>
      <style>{KIOSK_CSS}</style>
      {screen.name === "attract" ? (
        <AttractScreen
          videoUrl={config.attractVideoUrl}
          deviceId={config.deviceId}
          outboxDepth={health.outboxDepth}
          lastError={health.lastError}
          onStart={() => setScreen({ name: "age" })}
        />
      ) : null}
      {screen.name === "age" ? <AgeGateScreen onAnswer={onAgeAnswer} /> : null}
      {screen.name === "form" ? (
        <EntryForm
          consent={config.consent}
          prizeDraw={config.prizeDraw === true}
          onSubmit={(values) => void onFormSubmit(values)}
          onSkip={startGame}
        />
      ) : null}
      {screen.name === "game" ? (
        <GameFrame
          key={screen.sessionId}
          src={buildTennisGameUrl(config.gameUrl, screen.sessionId)}
          frameRef={iframeRef}
          ready={screen.ready}
          attempt={screen.attempt}
        />
      ) : null}
      {screen.name === "thanks" ? (
        <ThankYouScreen
          score={screen.score}
          entryKept={entryKept}
          onDone={() => reset("completed")}
        />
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
          title={idleWarning.kind === "game" ? "Still playing?" : "Need more time?"}
          deadline={idleWarning.deadline}
          continueLabel={idleWarning.kind === "game" ? "Keep playing" : "I need more time"}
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
          if (staffTaps.tap()) servicesRef.current?.reload();
        }}
      />
    </div>
  );
}
