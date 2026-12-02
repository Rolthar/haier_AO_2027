/**
 * Browser side effects the kiosk needs, behind one interface so tests can swap them. Nothing here
 * runs at import time; `createBrowserServices` is called from an effect.
 */
import { newUuid } from "@haier/shared";
import { DEFAULT_HEALTH_PATH, type KioskConfig, type KioskTimers, resolveGame } from "./config.ts";
import { type ProbeCheck, probeReachable, withCacheBuster } from "./connectivity.ts";

export interface KioskServices {
  /** True when our health endpoint answers 2xx and the game can be fetched (see `probeChecks`). */
  probe(): Promise<boolean>;
  reload(): void;
  newId(): string;
}

export type CreateServices = (config: KioskConfig, timers: KioskTimers) => KioskServices;

/**
 * What must answer before a reload. A same-origin game must answer 2xx (we can read its status);
 * a game on another origin sends no CORS headers, so any answer to a `no-cors` `HEAD` counts.
 */
export function probeChecks(
  config: Pick<KioskConfig, "gameUrl" | "healthPath">,
  pageUrl: string,
  now: number,
): ProbeCheck[] {
  const game = resolveGame(config.gameUrl, pageUrl);
  return [
    {
      url: new URL(config.healthPath ?? DEFAULT_HEALTH_PATH, pageUrl).toString(),
      kind: "ok",
    },
    { url: withCacheBuster(game.url, now), kind: game.sameOrigin ? "ok" : "reachable" },
  ];
}

export const createBrowserServices: CreateServices = (config, timers) => ({
  probe: () =>
    probeReachable({
      checks: probeChecks(config, window.location.href, Date.now()),
      timeoutMs: timers.probeTimeoutMs,
    }),
  // A full reload is the reset: it drops the game iframe's WebGL context and all its memory,
  // which a new iframe in the same page would not reliably free on iPad Safari.
  reload: () => window.location.reload(),
  newId: newUuid,
});
