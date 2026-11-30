import type { PrecisionSettings, RallySettings, StationId, StationSettings } from "@haier/shared";

/** First-run settings for each station; stored as settings version 1. */
export const PRECISION_DEFAULTS: PrecisionSettings = {
  station: "precision",
  countdownMs: 3000,
  resultMs: 6000,
  leaderboardMs: 10_000,
  eventStartDate: null,
  speedMps: 3,
  zoneMm: 150,
  pauseMinMs: 600,
  pauseMaxMs: 1800,
  calibrationOffsetMs: 2,
};

export const RALLY_DEFAULTS: RallySettings = {
  station: "rally",
  countdownMs: 3000,
  resultMs: 6000,
  leaderboardMs: 10_000,
  eventStartDate: null,
  panelLockoutMs: 60,
  minStepGapMs: 75,
  rateWindowMs: 2000,
  startRequiredHz: 2.5,
  rampHzPerS: 0.125,
  staminaMs: 1500,
  maxDurationMs: 90_000,
};

export const DEFAULT_SETTINGS: Record<StationId, StationSettings> = {
  precision: PRECISION_DEFAULTS,
  rally: RALLY_DEFAULTS,
};
