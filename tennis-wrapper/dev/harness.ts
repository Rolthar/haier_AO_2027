/**
 * Dev harness: the kiosk (Vite, with the mock device API) on http://localhost:5173 and the mock
 * game (a plain static server for `mock-game/`) on http://localhost:5174. Two ports are two
 * origins, so the iframe, `postMessage` origin checks and `event.source` checks all really run.
 *
 *   pnpm --filter @haier/tennis-wrapper dev
 *
 * Ports: KIOSK_PORT and GAME_PORT. The mock game only posts to the parent origins in its own
 * allowlist (`http://localhost:5173` and `http://127.0.0.1:5173`), so change both together.
 */
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";

const kioskPort = Number(process.env.KIOSK_PORT ?? 5173);
const gamePort = Number(process.env.GAME_PORT ?? 5174);
const here = fileURLToPath(new URL(".", import.meta.url));
const mockGameDir = join(here, "..", "mock-game");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const game = createHttpServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const rel = normalize(path === "/" ? "index.html" : path.slice(1));
  if (rel.startsWith("..")) {
    res.writeHead(404).end();
    return;
  }
  try {
    const body = await readFile(join(mockGameDir, rel));
    res.writeHead(200, {
      "Content-Type": TYPES[extname(rel)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
      // What Neon Badger's host must send: allow framing by the wrapper's origins only.
      "Content-Security-Policy": `frame-ancestors http://localhost:${kioskPort} http://127.0.0.1:${kioskPort}`,
    });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    res.writeHead(404).end();
  }
});

await new Promise<void>((resolve) => game.listen(gamePort, "localhost", resolve));

process.env.VITE_GAME_URL ??= `http://localhost:${gamePort}/`;
const kiosk = await createViteServer({
  configFile: join(here, "..", "vite.config.ts"),
  server: { port: kioskPort },
});
await kiosk.listen();

console.log(`Mock game:  http://localhost:${gamePort}/`);
console.log(`Kiosk:      http://localhost:${kioskPort}/?device=bench-dev&k=dev-token-123456`);
console.log(`Mock state: http://localhost:${kioskPort}/__mock/state`);

const shutdown = async () => {
  game.close();
  await kiosk.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
