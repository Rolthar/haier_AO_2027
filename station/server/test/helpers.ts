import type { PrecisionSettings, RallySettings } from "@haier/shared";
import pino from "pino";

export const silentLog = pino({ level: "silent" });

export const precisionSettings: PrecisionSettings = {
  station: "precision",
  countdownMs: 3000,
  resultMs: 5000,
  leaderboardMs: 8000,
  speedMps: 3,
  zoneMm: 150,
  pauseMinMs: 600,
  pauseMaxMs: 1800,
  calibrationOffsetMs: 2,
};

export const rallySettings: RallySettings = {
  station: "rally",
  countdownMs: 3000,
  resultMs: 5000,
  leaderboardMs: 8000,
  panelLockoutMs: 60,
  rateWindowMs: 2000,
  startRequiredHz: 2,
  rampHzPerS: 0.1,
  staminaMs: 2000,
  maxDurationMs: 120_000,
};
