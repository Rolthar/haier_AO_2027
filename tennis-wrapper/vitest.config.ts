import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The bridge script imports `playcanvas`; its tests run it on the mock game's stand-in.
    alias: {
      playcanvas: fileURLToPath(new URL("./mock-game/fake-playcanvas.mjs", import.meta.url)),
    },
  },
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    setupFiles: ["test/setup.ts"],
  },
});
