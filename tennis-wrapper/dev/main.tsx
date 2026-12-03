/// <reference types="vite/client" />
/**
 * Standalone dev entry. `http://localhost:5173/` hosts the mock game from its own origin
 * (`VITE_GAME_URL`, the harness sets http://localhost:5174/); `?game=same-origin` hosts it from
 * this origin at `/game/index.html`, as a PlayCanvas export under `cloud/public/game/` would be.
 * The query parameter is a dev-harness switch only; the cloud's `/play` reads no parameters.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { type KioskConfig, TennisKiosk } from "../src/index.ts";

const sameOrigin = new URLSearchParams(window.location.search).get("game") === "same-origin";

const config: KioskConfig = {
  gameUrl: sameOrigin
    ? "/game/index.html"
    : (import.meta.env.VITE_GAME_URL ?? "http://localhost:5174/"),
  attractVideoUrl: import.meta.env.VITE_ATTRACT_VIDEO_URL || undefined,
};

const root = document.getElementById("root");
if (!root) throw new Error("No #root element");

createRoot(root).render(
  <StrictMode>
    <TennisKiosk config={config} />
  </StrictMode>,
);
