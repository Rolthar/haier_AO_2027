import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Builds the TV page (`display/`) to `dist/display`, served by the game process at `/`. */
export default defineConfig({
  root: fileURLToPath(new URL("./display", import.meta.url)),
  base: "./",
  plugins: [react()],
  resolve: { dedupe: ["react", "react-dom"] },
  build: {
    outDir: fileURLToPath(new URL("./dist/display", import.meta.url)),
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/state": "http://127.0.0.1:8081",
    },
  },
});
