/** Station server settings that come from the environment rather than the settings page. */
import { join } from "node:path";
import pino, { type Logger } from "pino";

export interface StationConfig {
  /** HTTP and WebSocket port. */
  port: number;
  /** Listen address. `0.0.0.0` so the iPads can reach the station over the booth Wi-Fi. */
  host: string;
  /** Holds `station.db` and `backups/`. `:memory:` keeps everything in memory (tests). */
  dataDir: string;
  /** Cloud base URL for the heartbeat. Unset turns the heartbeat off. */
  cloudUrl: string | null;
  deviceToken: string | null;
  appVersion: string;
  /** Local hour (0 to 23) of the nightly SQLite backup. */
  backupHour: number;
  logLevel: string;
}

function int(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(`Expected an integer, got "${value}"`);
  return n;
}

/** Reads `PORT`, `HOST`, `DATA_DIR`, `CLOUD_URL`, `DEVICE_TOKEN`, `APP_VERSION`, `BACKUP_HOUR`, `LOG_LEVEL`. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): StationConfig {
  const cloudUrl = env.CLOUD_URL?.trim() || null;
  return {
    port: int(env.PORT, 8080),
    host: env.HOST?.trim() || "0.0.0.0",
    dataDir: env.DATA_DIR?.trim() || join(process.cwd(), "data"),
    cloudUrl: cloudUrl ? cloudUrl.replace(/\/+$/, "") : null,
    deviceToken: env.DEVICE_TOKEN?.trim() || null,
    appVersion: env.APP_VERSION?.trim() || "dev",
    backupHour: int(env.BACKUP_HOUR, 4),
    logLevel: env.LOG_LEVEL?.trim() || "info",
  };
}

export function createLogger(level = "info"): Logger {
  return pino({ level, base: undefined, timestamp: pino.stdTimeFunctions.isoTime });
}
