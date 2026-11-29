/**
 * Bench heartbeat: `POST {apiBaseUrl}/api/v1/device/heartbeat` with the shared bench heartbeat
 * schema (state and outbox depth), every `intervalMs` while the page is visible. The response's
 * remote commands are not acted on: remote commands are cut for the wrapper (docs/PLAN.md, "What
 * is cut or deferred").
 */
import { deviceApiPaths, type HeartbeatRequest } from "@haier/shared";

export type BenchHeartbeat = Extract<HeartbeatRequest, { kind: "bench" }>;
export type BenchState = BenchHeartbeat["state"];

export interface BenchStatus {
  state: BenchState;
  outboxDepth: number;
  gameReachable: boolean;
  lastGameAt: string | null;
  lastError?: string;
}

export interface HeartbeatOptions {
  apiBaseUrl: string;
  deviceToken: string;
  appVersion: string;
  intervalMs: number;
  getStatus: () => Promise<BenchStatus>;
  fetch?: typeof fetch;
  /** Milliseconds since the page started, for `uptimeS`. */
  uptimeMs?: () => number;
  now?: () => Date;
}

export function buildBenchHeartbeat(
  status: BenchStatus,
  appVersion: string,
  uptimeMs: number,
  now: Date,
): BenchHeartbeat {
  return {
    kind: "bench",
    sentAt: now.toISOString(),
    appVersion,
    uptimeS: Math.max(0, Math.floor(uptimeMs / 1000)),
    state: status.state,
    outboxDepth: status.outboxDepth,
    gameReachable: status.gameReachable,
    lastGameAt: status.lastGameAt,
    ...(status.lastError ? { lastError: status.lastError.slice(0, 500) } : {}),
  };
}

/** Sends one heartbeat now and then every `intervalMs`. Returns a stop function. */
export function startHeartbeat(options: HeartbeatOptions): () => void {
  const doFetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
  const uptime = options.uptimeMs ?? (() => performance.now());
  const now = options.now ?? (() => new Date());
  const url = `${options.apiBaseUrl.replace(/\/$/, "")}${deviceApiPaths.heartbeat}`;
  let stopped = false;

  const send = async () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const body = buildBenchHeartbeat(
        await options.getStatus(),
        options.appVersion,
        uptime(),
        now(),
      );
      if (stopped) return;
      const response = await doFetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.deviceToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) console.warn(`[heartbeat] HTTP ${response.status}`);
    } catch (error) {
      console.warn(`[heartbeat] failed (${error instanceof Error ? error.name : "error"})`);
    } finally {
      clearTimeout(timeout);
    }
  };

  void send();
  const interval = setInterval(() => void send(), options.intervalMs);
  return () => {
    stopped = true;
    clearInterval(interval);
  };
}
