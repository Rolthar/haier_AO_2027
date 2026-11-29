import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** The station server to proxy to in `vite` dev mode. */
const station = process.env.STATION_URL ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    proxy: {
      "/health": station,
      "/ws": { target: station.replace(/^http/, "ws"), ws: true },
    },
  },
});
