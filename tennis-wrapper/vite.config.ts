import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { kioskDevServer } from "./dev/dev-server.ts";

/**
 * Standalone dev build of the kiosk (`dev/index.html`). The harness (`pnpm dev`) runs this on
 * one port and the mock game on another, so the iframe is really cross-origin; this server also
 * serves the mock game at `/game/` for the same-origin case.
 */
export default defineConfig({
  root: fileURLToPath(new URL("./dev", import.meta.url)),
  plugins: [react(), kioskDevServer()],
  server: {
    port: Number(process.env.KIOSK_PORT ?? 5173),
    strictPort: true,
    host: "localhost",
  },
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
  },
});
