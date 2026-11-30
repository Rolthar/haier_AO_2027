/**
 * Starts the Rally station and closes it cleanly on Ctrl+C (WinSW stops the service that way) or
 * SIGTERM. Shared by the production entry (`main.ts`) and the demo (`demo.ts`).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Station } from "@haier/station-server";
import { createRallyStation } from "./app.ts";

export async function serveRally(
  scriptUrl: string,
  beforeClose: () => void = () => {},
): Promise<{ station: Station; port: number }> {
  // The package writes VERSION next to server.mjs; it is the app version unless APP_VERSION is set.
  const versionFile = join(dirname(fileURLToPath(scriptUrl)), "VERSION");
  if (!process.env.APP_VERSION && existsSync(versionFile)) {
    process.env.APP_VERSION = readFileSync(versionFile, "utf8").trim();
  }

  const station = await createRallyStation();
  const port = Number(new URL(await station.listen()).port);
  station.log.info(
    `Rally station on http://localhost:${port}/  (Unity polls http://127.0.0.1:${port}/game/session)`,
  );

  let closing = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (closing) return;
      closing = true;
      station.log.info({ signal }, "shutting down");
      beforeClose();
      station.close().finally(() => process.exit(0));
    });
  }
  return { station, port };
}
