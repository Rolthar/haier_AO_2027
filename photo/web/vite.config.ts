import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the page runs on Vite and talks to the photo service on :8080.
const pi = process.env.PHOTO_PI_URL ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, target: "safari16" },
  server: {
    port: 5174,
    proxy: {
      "/api": pi,
      "/stream.mjpg": pi,
      "/snapshot.jpg": pi,
      "/status": pi,
    },
  },
});
