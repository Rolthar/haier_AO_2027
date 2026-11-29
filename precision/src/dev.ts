/**
 * Development: the station server (port 8080) and the Precision game in mock mode (port 8081),
 * in one process. On the Pi they are two services. `PORT` and `GAME_PORT` move them.
 */
import { createLogger, createStation } from "@haier/station-server";
import { createPrecisionGame } from "./app.ts";

const log = createLogger(process.env.LOG_LEVEL ?? "info");
const station = await createStation({
  station: "precision",
  logger: log.child({ app: "station" }),
});
const stationAddress = await station.listen();
const stationPort = new URL(stationAddress).port;

const game = await createPrecisionGame({
  mock: true,
  logger: log.child({ app: "game" }),
  config: {
    stationUrl: `http://127.0.0.1:${stationPort}`,
    host: "0.0.0.0",
  },
});
const gameAddress = await game.listen();
const gamePort = new URL(gameAddress).port;

log.info(
  `Ambassador page: http://localhost:${stationPort}/   TV page: http://localhost:${gamePort}/   ` +
    `dev panel: http://localhost:${gamePort}/mock/`,
);

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    Promise.allSettled([game.close(), station.close()]).finally(() => process.exit(0));
  });
}
