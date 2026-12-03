/**
 * A Vite dev-server plugin that stands in for the two things the cloud serves next to `/play`:
 *
 * - `GET /api/v1/health` answers 200, for the reload probe.
 * - `/game/*` serves `mock-game/`, as a self-hosted PlayCanvas export under `cloud/public/game/`
 *   would be, for the same-origin case (`?game=same-origin`).
 */
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

export const MOCK_GAME_DIR = fileURLToPath(new URL("../mock-game", import.meta.url));

export const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

/** Reads `path` (URL path relative to `mock-game/`) or returns null. Never leaves the folder. */
export async function readMockGameFile(
  path: string,
): Promise<{ body: Buffer; type: string } | null> {
  const rel = normalize(path === "" || path === "/" ? "index.html" : path.replace(/^\//, ""));
  if (rel.startsWith("..")) return null;
  try {
    const body = await readFile(join(MOCK_GAME_DIR, rel));
    return { body, type: CONTENT_TYPES[extname(rel)] ?? "application/octet-stream" };
  } catch {
    return null;
  }
}

export function kioskDevServer(): Plugin {
  return {
    name: "haier-kiosk-dev-server",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const { pathname } = new URL(req.url ?? "/", "http://localhost");
        if (pathname === "/api/v1/health") {
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (pathname.startsWith("/game/")) {
          const file = await readMockGameFile(pathname.slice("/game/".length));
          if (!file) {
            res.writeHead(404).end();
            return;
          }
          res.writeHead(200, {
            "Content-Type": file.type,
            "Cache-Control": "no-store",
            // As cloud/next.config.ts sends for /game/*: framed by this origin only.
            "Content-Security-Policy": "frame-ancestors 'self'",
          });
          res.end(req.method === "HEAD" ? undefined : file.body);
          return;
        }
        next();
      });
    },
  };
}
