/**
 * Starts the Precision station. `--mock` (or `PRECISION_MOCK=1`) uses the mock button and LED
 * controller, for development without hardware. Other settings come from the environment: see
 * `loadConfig` in @haier/station-server, plus `BUTTON_CHIP`, `BUTTON_LINE` and `PLASMA_PATH`.
 */
import { createPrecisionStation } from "./app.ts";

const mock = process.argv.includes("--mock") || process.env.PRECISION_MOCK === "1";
const { station } = await createPrecisionStation({ mock });
const address = await station.listen();
const port = new URL(address).port;
station.log.info(
  mock
    ? `Precision (mock) on http://localhost:${port}/  TV: /display/  dev panel: /mock/`
    : `Precision on port ${port}`,
);

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    station.log.info({ signal }, "shutting down");
    station.close().finally(() => process.exit(0));
  });
}
