import type { StationId } from "@haier/shared/common";
import type { StationState } from "@haier/shared/station-protocol";

/** Precision: error in ms. Rally: rally length in seconds. */
export function formatScore(station: StationId, score: number): string {
  return station === "precision" ? `${score.toFixed(2)} ms` : `${(score / 1000).toFixed(1)} s`;
}

export const STATION_NAMES: Record<StationId, string> = {
  precision: "Precision",
  rally: "Rally",
};

export const STATE_LABELS: Record<StationState, string> = {
  idle: "Waiting for a player",
  ready: "Ready to play",
  waiting: "Starting",
  playing: "Playing",
};

/** `calibrationOffsetMs` → "Calibration offset (ms)". */
export function settingLabel(key: string): string {
  const units: Record<string, string> = {
    Ms: "ms",
    Mps: "m/s",
    Mm: "mm",
    Hz: "Hz",
    HzPerS: "Hz/s",
    Deg: "degrees clockwise",
  };
  const match = /(HzPerS|Ms|Mps|Mm|Hz|Deg)$/.exec(key);
  const base = match ? key.slice(0, -match[0].length) : key;
  const words = base.replace(/([A-Z])/g, " $1").toLowerCase();
  const label = words.charAt(0).toUpperCase() + words.slice(1);
  return match ? `${label} (${units[match[0]]})` : label;
}
