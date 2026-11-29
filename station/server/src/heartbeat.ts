/**
 * The optional cloud heartbeat: `POST {CLOUD_URL}/api/v1/device/heartbeat` every 60 s with the
 * device token. It carries health and today's play count and top scores, never names. The game
 * never waits on it.
 */
import { readFileSync, statfsSync } from "node:fs";
import {
  deviceApiPaths,
  HeartbeatResponseSchema,
  StationHeartbeatSchema,
  type StationId,
  todayKey,
} from "@haier/shared";
import type { Logger } from "pino";
import type { z } from "zod";
import type { Store } from "./store.ts";

export const HEARTBEAT_INTERVAL_MS = 60_000;
/** The cloud counts as reachable for this long after a heartbeat succeeds. */
const REACHABLE_FOR_MS = 2.5 * HEARTBEAT_INTERVAL_MS;

export interface HeartbeatOptions {
  cloudUrl: string;
  deviceToken: string | null;
  station: StationId;
  store: Store;
  appVersion: string;
  dataDir: string;
  log: Logger;
  /** Called when reachability changes, so the station can send a new snapshot. */
  onReachableChange: () => void;
  fetch?: typeof fetch;
}

function cpuTempC(): number | undefined {
  try {
    return Number(readFileSync("/sys/class/thermal/thermal_zone0/temp", "utf8")) / 1000;
  } catch {
    return undefined;
  }
}

function diskFreeMb(dir: string): number | undefined {
  try {
    const s = statfsSync(dir);
    return Math.round((s.bavail * s.bsize) / 1_000_000);
  } catch {
    return undefined;
  }
}

export class CloudHeartbeat {
  private timer: NodeJS.Timeout | null = null;
  private lastOkAt = 0;
  private lastError: string | undefined;
  private wasReachable = false;
  private readonly startedAt = Date.now();
  private readonly options: HeartbeatOptions;

  constructor(options: HeartbeatOptions) {
    this.options = options;
  }

  get reachable(): boolean {
    return this.lastOkAt > 0 && Date.now() - this.lastOkAt < REACHABLE_FOR_MS;
  }

  start(): void {
    void this.beat();
    this.timer = setInterval(() => void this.beat(), HEARTBEAT_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  body(): z.infer<typeof StationHeartbeatSchema> {
    const { station, store, appVersion, dataDir } = this.options;
    const day = todayKey();
    const temp = cpuTempC();
    const disk = dataDir === ":memory:" ? undefined : diskFreeMb(dataDir);
    return StationHeartbeatSchema.parse({
      kind: "station",
      station,
      sentAt: new Date().toISOString(),
      appVersion,
      uptimeS: Math.round((Date.now() - this.startedAt) / 1000),
      ...(disk === undefined ? {} : { diskFreeMb: disk }),
      ...(temp === undefined || Number.isNaN(temp) ? {} : { cpuTempC: temp }),
      ...(this.lastError ? { lastError: this.lastError.slice(0, 500) } : {}),
      stats: { day, ...store.dayStats(day) },
    });
  }

  /** Sends one heartbeat. Never throws. */
  async beat(): Promise<boolean> {
    const { cloudUrl, deviceToken, log } = this.options;
    const doFetch = this.options.fetch ?? fetch;
    try {
      const res = await doFetch(`${cloudUrl}${deviceApiPaths.heartbeat}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(deviceToken ? { authorization: `Bearer ${deviceToken}` } : {}),
        },
        body: JSON.stringify(this.body()),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`heartbeat HTTP ${res.status}`);
      const parsed = HeartbeatResponseSchema.safeParse(await res.json());
      if (!parsed.success) throw new Error("heartbeat response did not match the schema");
      for (const command of parsed.data.commands) {
        // No remote commands are acted on at the station in this version.
        log.info({ command }, "cloud command received (not acted on)");
      }
      this.lastOkAt = Date.now();
      this.lastError = undefined;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      log.warn({ err: this.lastError }, "heartbeat failed");
    }
    if (this.reachable !== this.wasReachable) {
      this.wasReachable = this.reachable;
      this.options.onReachableChange();
    }
    return this.reachable;
  }
}
