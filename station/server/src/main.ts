/**
 * Starts a station server. `STATION` is `precision` or `rally`; the rest of the settings come
 * from the environment (see `loadConfig`).
 */
import { StationIdSchema } from "@haier/shared";
import { createStation } from "./station.ts";

const station = StationIdSchema.safeParse(process.env.STATION);
if (!station.success) {
  console.error('Set STATION to "precision" or "rally".');
  process.exit(1);
}

const server = await createStation({ station: station.data });
await server.listen();

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    server.log.info({ signal }, "shutting down");
    server.close().finally(() => process.exit(0));
  });
}
