/**
 * Builds the Rally station: the shared station server with `ExternalGameEngine`, and the
 * ambassador UI at `/`. Unity polls the station's local-only game API on
 * `http://127.0.0.1:8080/game/*` (see `mock/game-api.ts`), which the station server provides, so
 * Rally needs no engine code of its own: only its default settings and packaging.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RallySettings } from "@haier/shared";
import {
  createLogger,
  createStation,
  ExternalGameEngine,
  loadConfig,
  type Station,
  type StationConfig,
} from "@haier/station-server";
import type { Logger } from "pino";
import { DEFAULT_SETTINGS } from "./settings.ts";

export interface RallyOptions {
  config?: Partial<StationConfig>;
  logger?: Logger;
  defaultSettings?: RallySettings;
  /** The built ambassador UI. Null serves no UI (tests). Default: see `findUiDir`. */
  uiDir?: string | null;
}

export interface RallyStation {
  station: Station;
  engine: ExternalGameEngine;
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
  const pkg = fileURLToPath(import.meta.resolve("@haier/station-ui/package.json"));
  return join(dirname(pkg), "dist");
}

export async function createRallyStation(options: RallyOptions = {}): Promise<RallyStation> {
  const config = { ...loadConfig(), ...options.config };
  const log = options.logger ?? createLogger(config.logLevel);
  const engine = new ExternalGameEngine();
  const uiDir = options.uiDir === undefined ? findUiDir(import.meta.url) : options.uiDir;
  const station = await createStation({
    station: "rally",
    engine,
    defaultSettings: options.defaultSettings ?? DEFAULT_SETTINGS,
    config,
    logger: log,
    staticRoots: uiDir ? [{ prefix: "/", root: uiDir }] : [],
  });
  return { station, engine };
}
