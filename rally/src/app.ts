/**
 * The Rally station: the generic station server (`createStation({ station: "rally" })`) with
 * the ambassador UI at `/`. Rally's settings are the server's `RALLY_DEFAULTS`. Unity is a separate process that polls the
 * station's local-only game API (`gameApiPaths` in `@haier/shared`) on `http://127.0.0.1:8080`.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RallySettings } from "@haier/shared";
import {
  createStation,
  type Station,
  type StationConfig,
  stationUiDist,
} from "@haier/station-server";
import type { Logger } from "pino";

export interface RallyOptions {
  config?: Partial<StationConfig>;
  logger?: Logger;
  defaultSettings?: RallySettings;
  /** The built ambassador UI. Null serves no UI (tests). Default: see `findUiDir`. */
  uiDir?: string | null;
}

/**
 * Where the ambassador UI is: `RALLY_UI_DIR`, else `ui/` next to the running script (the
 * packaged `server.mjs`), else the workspace build of `@haier/station-ui`.
 */
export function findUiDir(scriptUrl: string, env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.RALLY_UI_DIR?.trim();
  if (fromEnv) return fromEnv;
  const beside = join(dirname(fileURLToPath(scriptUrl)), "ui");
  if (existsSync(join(beside, "index.html"))) return beside;
  return stationUiDist();
}

export function createRallyStation(options: RallyOptions = {}): Promise<Station> {
  const uiDir = options.uiDir === undefined ? findUiDir(import.meta.url) : options.uiDir;
  return createStation({
    station: "rally",
    ...(options.defaultSettings ? { defaultSettings: options.defaultSettings } : {}),
    staticRoots: uiDir ? [{ prefix: "/", root: uiDir }] : [],
    ...(options.config ? { config: options.config } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });
}
