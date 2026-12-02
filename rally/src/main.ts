/**
 * Starts the Rally station server. On the mini PC it runs as a Windows service (WinSW, see
 * `service/rally-station.xml`) from the packaged `server.mjs`, which is built from this file.
 *
 * Settings come from the environment: see `loadConfig` in @haier/station-server (`PORT`,
 * `DATA_DIR`, `APP_VERSION`, `LOG_LEVEL`…) plus `RALLY_UI_DIR`.
 * For a demo with the mock Unity game, run `demo.ts` instead.
 */
import { serveRally } from "./serve.ts";

await serveRally(import.meta.url);
