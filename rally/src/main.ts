/**
 * Starts the Rally station server. On the mini PC it runs as a Windows service (WinSW, see
 * `service/rally-station.xml`) from the packaged `server.mjs`.
 *
 * Settings come from the environment: see `loadConfig` in @haier/station-server (`PORT`,
 * `DATA_DIR`, `CLOUD_URL`, `DEVICE_TOKEN`, `APP_VERSION`, `LOG_LEVEL`…) plus `RALLY_UI_DIR`.
 *
 * `--mock-unity` also runs the mock Unity game in this process, for a demo with no Unity.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MockUnity } from "../mock/mock-unity.ts";
import { createRallyStation } from "./app.ts";

// The package writes VERSION next to server.mjs; it is the app version unless APP_VERSION is set.
const versionFile = join(dirname(fileURLToPath(import.meta.url)), "VERSION");
if (!process.env.APP_VERSION && existsSync(versionFile)) {
  process.env.APP_VERSION = readFileSync(versionFile, "utf8").trim();
}

const { station } = await createRallyStation();
const address = await station.listen();
const port = new URL(address).port;
station.log.info(
  `Rally station on http://localhost:${port}/  (Unity polls http://127.0.0.1:${port}/game/session)`,
);

let mock: MockUnity | null = null;
if (process.argv.includes("--mock-unity")) {
  mock = new MockUnity({
    baseUrl: `http://127.0.0.1:${port}`,
    log: (line) => station.log.info(line),
  }).start();
}

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    station.log.info({ signal }, "shutting down");
    mock?.stop();
    station.close().finally(() => process.exit(0));
  });
}
