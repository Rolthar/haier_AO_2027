/// <reference types="vite/client" />
/**
 * Standalone dev entry. Open `http://localhost:5173/?device=bench-dev&k=dev-token-123456`
 * (`pnpm dev` prints it). The consent wording below is development text only; production wording
 * comes from Haier through the cloud page's config.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  type KioskBaseConfig,
  KioskSetupNeeded,
  readKioskConfigFromLocation,
  TennisKiosk,
} from "../src/index.ts";

const gameUrl = import.meta.env.VITE_GAME_URL ?? "http://localhost:5174/";

const base: KioskBaseConfig = {
  apiBaseUrl: "",
  gameUrl,
  allowedGameOrigins: [new URL(gameUrl).origin],
  prizeDraw: import.meta.env.VITE_PRIZE_DRAW === "1",
  appVersion: "tennis-wrapper/dev",
  consent: {
    version: "tennis-dev-0",
    notice:
      "Haier Australia collects your name and email to send you news and offers if you opt in. " +
      "Rootech and Neon Badger help run this activation. You can play without giving details.",
    marketingLabel: "Yes, Haier Australia can email me news and offers. Unsubscribe anytime.",
    prizeDrawLabel: "Enter me in the prize draw. I accept the entry terms.",
    fullText:
      "Development text. Haier Australia is collecting your details at the Haier Performance Lab.\n\n" +
      "We use your first name and email only to send you news and offers if you tick the box, " +
      "and keep them only in that case.\n\n" +
      "Our privacy policy explains how to access or correct your details, and how to complain.",
    privacyPolicyUrl: "https://example.com/privacy",
  },
};

const config = readKioskConfigFromLocation(base);
const root = document.getElementById("root");
if (!root) throw new Error("No #root element");

createRoot(root).render(
  <StrictMode>{config ? <TennisKiosk config={config} /> : <KioskSetupNeeded />}</StrictMode>,
);
