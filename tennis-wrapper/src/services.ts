/**
 * Browser side effects the kiosk needs, behind one interface so tests can swap them. Nothing here
 * runs at import time; `createBrowserServices` is called from an effect.
 */
import type { TennisEntry } from "@haier/shared";
import type { KioskConfig, KioskTimers } from "./config.ts";
import { probeReachable, withCacheBuster } from "./connectivity.ts";
import { type BenchStatus, startHeartbeat } from "./heartbeat.ts";
import { EntryOutbox } from "./outbox.ts";

export type LiveStatus = Omit<BenchStatus, "outboxDepth">;

export interface KioskServices {
  /** Stores the entry in the outbox (resolves once it is in IndexedDB), then flushes. */
  enqueueEntry(entry: TennisEntry): Promise<void>;
  /** True when the probe URLs answer. */
  probe(): Promise<boolean>;
  reload(): void;
  newId(): string;
  now(): Date;
  /** Records a finished game for the heartbeat's `lastGameAt` (a timestamp, not personal data). */
  markGameOver(): void;
  lastGameAt(): string | null;
  /** Starts the outbox and the heartbeat. Returns a stop function. */
  start(getStatus: () => LiveStatus, onDepth: (depth: number) => void): () => void;
}

export type CreateServices = (config: KioskConfig, timers: KioskTimers) => KioskServices;

const LAST_GAME_KEY = "haier-tennis:lastGameAt";
const DEFAULT_APP_VERSION = "tennis-wrapper/0.1.0";

export const createBrowserServices: CreateServices = (config, timers) => {
  let onDepth: (depth: number) => void = () => {};
  const outbox = new EntryOutbox({
    apiBaseUrl: config.apiBaseUrl,
    deviceToken: config.deviceToken,
    flushIntervalMs: timers.flushIntervalMs,
    maxBackoffMs: timers.maxBackoffMs,
    onDepth: (depth) => onDepth(depth),
  });
  let lastGameAt: string | null = null;
  try {
    lastGameAt = window.localStorage.getItem(LAST_GAME_KEY);
  } catch {
    lastGameAt = null;
  }

  return {
    enqueueEntry: (entry) => outbox.enqueue(entry),
    probe: () => {
      const urls = config.probeUrls ?? [window.location.href, config.gameUrl];
      const now = Date.now();
      return probeReachable({
        urls: urls.map((url) =>
          withCacheBuster(new URL(url, window.location.href).toString(), now),
        ),
        timeoutMs: timers.probeTimeoutMs,
      });
    },
    reload: () => window.location.reload(),
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
    markGameOver: () => {
      lastGameAt = new Date().toISOString();
      try {
        window.localStorage.setItem(LAST_GAME_KEY, lastGameAt);
      } catch {
        // Storage can be unavailable; the heartbeat then reports this page's games only.
      }
    },
    lastGameAt: () => lastGameAt,
    start(getStatus, depthListener) {
      onDepth = depthListener;
      const stopOutbox = outbox.start();
      const stopHeartbeat = startHeartbeat({
        apiBaseUrl: config.apiBaseUrl,
        deviceToken: config.deviceToken,
        appVersion: config.appVersion ?? DEFAULT_APP_VERSION,
        intervalMs: timers.heartbeatIntervalMs,
        getStatus: async () => ({
          ...getStatus(),
          outboxDepth: await outbox.depth().catch(() => outbox.lastDepth),
        }),
      });
      return () => {
        onDepth = () => {};
        stopOutbox();
        stopHeartbeat();
      };
    },
  };
};
