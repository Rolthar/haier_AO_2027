/**
 * Starts the Precision game process. It needs the station server running (port 8080).
 * `--mock` (or `PRECISION_MOCK=1`) uses the mock button and LED controller. Settings come from
 * the environment: `STATION_URL`, `GAME_PORT`, `GAME_HOST`, `BUTTON_LINE_NAME`, `BUTTON_CHIP`,
 * `BUTTON_LINE`, `PLASMA_PATH`, `LOG_LEVEL`.
 */
import { createPrecisionGame } from "./app.ts";

const mock = process.argv.includes("--mock") || process.env.PRECISION_MOCK === "1";
const game = await createPrecisionGame({ mock });
await game.listen();

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    game.log.info({ signal }, "shutting down");
    game.close().finally(() => process.exit(0));
  });
}
