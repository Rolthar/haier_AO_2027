/**
 * Browser side effects the kiosk needs, behind one interface so tests can swap them. Nothing here
 * runs at import time; `createBrowserServices` is called from an effect.
 */
import { newUuid, type TennisEntry } from "@haier/shared";
import { DEFAULT_HEALTH_PATH, type KioskConfig, type KioskTimers } from "./config.ts";
import { probeReachable, withCacheBuster } from "./connectivity.ts";
import { createEntrySaver, type SaveResult } from "./entry-saver.ts";
import { type BenchStatus, startHeartbeat } from "./heartbeat.ts";
import { EntryOutbox } from "./outbox.ts";

export type LiveStatus = Omit<BenchStatus, "outboxDepth" | "lastError">;

/** What the staff dot shows. */
export interface DeviceHealth {
  outboxDepth: number;
  /** The last send failure (`401 bad token`, `offline`, …) or lost-entry warning; null when fine. */
  lastError: string | null;
}

export interface KioskServices {
  /**
   * Saves the entry: outbox write (retried once), then a direct POST, then an in-memory queue.
   * Only `queued` and `sent` mean it is safe.
   */
  saveEntry(entry: TennisEntry): Promise<SaveResult>;
  /** True when our health endpoint answers 2xx and the game host answers at all. */
  probe(): Promise<boolean>;
  reload(): void;
  newId(): string;
  now(): Date;
  /** Records a finished game for the heartbeat's `lastGameAt` (a timestamp, not personal data). */
  markGameOver(): void;
  lastGameAt(): string | null;
  /** Starts the outbox and the heartbeat. Returns a stop function. */
  start(getStatus: () => LiveStatus, onHealth: (health: DeviceHealth) => void): () => void;
}

export type CreateServices = (config: KioskConfig, timers: KioskTimers) => KioskServices;

const LAST_GAME_KEY = "haier-tennis:lastGameAt";
const DEFAULT_APP_VERSION = "tennis-wrapper/0.1.0";

export function healthUrl(config: Pick<KioskConfig, "apiBaseUrl" | "healthPath">): string {
  return `${config.apiBaseUrl.replace(/\/$/, "")}${config.healthPath ?? DEFAULT_HEALTH_PATH}`;
}

export const createBrowserServices: CreateServices = (config, timers) => {
  let onHealth: (health: DeviceHealth) => void = () => {};
  const health: DeviceHealth = { outboxDepth: 0, lastError: null };
  const outbox = new EntryOutbox({
    apiBaseUrl: config.apiBaseUrl,
    deviceToken: config.deviceToken,
    flushIntervalMs: timers.flushIntervalMs,
    maxBackoffMs: timers.maxBackoffMs,
    onDepth: (depth) => {
      health.outboxDepth = depth;
      publish();
    },
    onFailure: () => publish(),
  });
  const saver = createEntrySaver({
    write: (entry) => outbox.enqueue(entry),
    postDirect: (entry) => outbox.postDirect(entry),
    retryMs: timers.flushIntervalMs,
    onHeld: () => publish(),
  });
  function lastError(): string | null {
    return saver.lastError ?? outbox.lastFailure;
  }
  function publish() {
    health.lastError = lastError();
    onHealth({ ...health });
  }

  let lastGameAt: string | null = null;
  try {
    lastGameAt = window.localStorage.getItem(LAST_GAME_KEY);
  } catch {
    lastGameAt = null;
  }

  return {
    saveEntry: (entry) => saver.save(entry),
    probe: () =>
      probeReachable({
        checks: [
          { url: healthUrl(config), kind: "ok" },
          { url: withCacheBuster(config.gameUrl, Date.now()), kind: "reachable" },
        ],
        timeoutMs: timers.probeTimeoutMs,
      }),
    reload: () => window.location.reload(),
    newId: newUuid,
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
    start(getStatus, healthListener) {
      onHealth = healthListener;
      const stopOutbox = outbox.start();
      const stopHeartbeat = startHeartbeat({
        apiBaseUrl: config.apiBaseUrl,
        deviceToken: config.deviceToken,
        appVersion: config.appVersion ?? DEFAULT_APP_VERSION,
        intervalMs: timers.heartbeatIntervalMs,
        getStatus: async () => {
          const error = lastError();
          return {
            ...getStatus(),
            outboxDepth: await outbox.depth().catch(() => outbox.lastDepth),
            ...(error ? { lastError: error } : {}),
          };
        },
      });
      return () => {
        onHealth = () => {};
        saver.stop();
        stopOutbox();
        stopHeartbeat();
      };
    },
  };
};
