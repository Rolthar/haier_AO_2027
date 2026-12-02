/**
 * Dev harness: the kiosk (Vite) on http://localhost:5173 and the mock game (a plain static server
 * for `mock-game/`) on http://localhost:5174. Two ports are two origins, so the iframe,
 * `postMessage` origin checks and `event.source` checks all really run. The kiosk's own server
 * also serves the mock game at `/game/`, for the same-origin case (`?game=same-origin`).
 *
 *   pnpm --filter @haier/tennis-wrapper dev
 *
 * Ports: KIOSK_PORT and GAME_PORT. The mock game's bridge only posts to its own origin and the
 * parent origins in its allowlist (`http://localhost:5173` and `http://127.0.0.1:5173`), so
 * change both together.
 */
import { createServer as createHttpServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";
import { readMockGameFile } from "./dev-server.ts";

const kioskPort = Number(process.env.KIOSK_PORT ?? 5173);
const gamePort = Number(process.env.GAME_PORT ?? 5174);
const here = fileURLToPath(new URL(".", import.meta.url));

const game = createHttpServer(async (req, res) => {
  const file = await readMockGameFile(new URL(req.url ?? "/", "http://localhost").pathname);
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    "Content-Type": file.type,
    "Cache-Control": "no-store",
    // What the game's host must send: allow framing by the wrapper's origins only.
    "Content-Security-Policy": `frame-ancestors http://localhost:${kioskPort} http://127.0.0.1:${kioskPort}`,
  });
  res.end(req.method === "HEAD" ? undefined : file.body);
});

await new Promise<void>((resolve) => game.listen(gamePort, "localhost", resolve));

process.env.VITE_GAME_URL ??= `http://localhost:${gamePort}/`;
const kiosk = await createViteServer({
  configFile: join(here, "..", "vite.config.ts"),
  server: { port: kioskPort },
});
await kiosk.listen();

console.log(`Mock game:             http://localhost:${gamePort}/`);
console.log(`Kiosk:                 http://localhost:${kioskPort}/`);
console.log(`Kiosk, same-origin game: http://localhost:${kioskPort}/?game=same-origin`);

const shutdown = async () => {
  game.close();
  await kiosk.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
