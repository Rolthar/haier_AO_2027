/**
 * Precision judging maths. All times are monotonic nanoseconds (`process.hrtime.bigint()`, the
 * same clock as `gpiomon --event-clock=monotonic`).
 *
 * The light starts at the top LED and runs down the strip at `speedMps`. The target zone is
 * `zoneMm` long, drawn as whole LEDs upward from `zoneStartLed` (a new random place in the middle
 * of the strip for every attempt), and a perfect hit is the light at the centre of the drawn zone:
 *
 *   target = launch + calibration offset + distance / speed
 *
 * where `distance` runs from the top LED to the zone centre. The score is |press − target| in
 * ms, lower is better. The firmware (`firmware/logic.py`) draws the same motion.
 */
import type { PrecisionSettings } from "@haier/shared";

export interface StripGeometry {
  /** LEDs on the strip (two 1 m rolls of 144). */
  leds: number;
  ledsPerM: number;
}

export const STRIP: StripGeometry = { leds: 288, ledsPerM: 144 };

/** After the light leaves the strip, the player has this long before the press counts as missed. */
export const MISS_GRACE_MS = 300;

const NS_PER_MS = 1_000_000;

export function pitchMm(g: StripGeometry): number {
  return 1000 / g.ledsPerM;
}

/** From the top LED to the bottom LED. */
export function runLengthMm(g: StripGeometry): number {
  return (g.leds - 1) * pitchMm(g);
}

/**
 * How many LEDs from the bottom the zone lights: LED i sits i pitches up, so every LED below
 * `zoneMm`. The firmware (`zone_leds` in firmware/logic.py) draws exactly these.
 */
export function zoneLeds(g: StripGeometry, zoneMm: number): number {
  return Math.min(g.leds, Math.max(1, Math.ceil((zoneMm * g.ledsPerM) / 1000)));
}

/** The centre of the drawn zone, above LED 0: halfway between its first and last LED. */
export function zoneCentreMm(g: StripGeometry, zoneMm: number): number {
  return ((zoneLeds(g, zoneMm) - 1) / 2) * pitchMm(g);
}

/** From the top LED to the centre of the drawn target zone. */
export function targetDistanceMm(g: StripGeometry, zoneMm: number, zoneStartLed = 0): number {
  return runLengthMm(g) - zoneStartLed * pitchMm(g) - zoneCentreMm(g, zoneMm);
}

/** The zone stays out of this fraction of the strip at each end. */
export const ZONE_MARGIN = 0.2;

/**
 * A random first LED for the zone, so that the whole zone lies in the middle of the strip
 * (between `ZONE_MARGIN` and 1 - `ZONE_MARGIN` of its length).
 */
export function randomZoneStartLed(
  g: StripGeometry,
  zoneMm: number,
  random: () => number = Math.random,
): number {
  const min = Math.ceil(g.leds * ZONE_MARGIN);
  const max = Math.max(min, Math.floor(g.leds * (1 - ZONE_MARGIN)) - zoneLeds(g, zoneMm));
  return Math.min(max, min + Math.floor(random() * (max - min + 1)));
}

/** mm divided by m/s gives ms. */
export function travelMs(distanceMm: number, speedMps: number): number {
  return distanceMm / speedMps;
}

function msToNs(ms: number): bigint {
  return BigInt(Math.round(ms * NS_PER_MS));
}

/** The moment of a perfect hit. */
export function targetTimeNs(
  launchNs: bigint,
  settings: Pick<PrecisionSettings, "calibrationOffsetMs" | "speedMps" | "zoneMm">,
  g: StripGeometry = STRIP,
  zoneStartLed = 0,
): bigint {
  const ms =
    settings.calibrationOffsetMs +
    travelMs(targetDistanceMm(g, settings.zoneMm, zoneStartLed), settings.speedMps);
  return launchNs + msToNs(ms);
}

/** No press by this moment is a miss: the light has left the strip, plus a short grace. */
export function missDeadlineNs(
  launchNs: bigint,
  settings: Pick<PrecisionSettings, "calibrationOffsetMs" | "speedMps">,
  g: StripGeometry = STRIP,
): bigint {
  const ms =
    settings.calibrationOffsetMs + travelMs(runLengthMm(g), settings.speedMps) + MISS_GRACE_MS;
  return launchNs + msToNs(ms);
}

/** |press − target| in ms, rounded to 0.1 ms. */
export function errorMs(pressNs: bigint, targetNs: bigint): number {
  const diff = pressNs > targetNs ? pressNs - targetNs : targetNs - pressNs;
  return Math.round(Number(diff) / (NS_PER_MS / 10)) / 10;
}

export type Judgement = { outcome: "scored"; errorMs: number } | { outcome: "too_early" };

/** Judges one press against a launch, or a press with no launch yet (too early). */
export function judgePress(
  pressNs: bigint,
  launchNs: bigint | null,
  settings: Pick<PrecisionSettings, "calibrationOffsetMs" | "speedMps" | "zoneMm">,
  g: StripGeometry = STRIP,
  zoneStartLed = 0,
): Judgement {
  if (launchNs === null || pressNs < launchNs) return { outcome: "too_early" };
  return {
    outcome: "scored",
    errorMs: errorMs(pressNs, targetTimeNs(launchNs, settings, g, zoneStartLed)),
  };
}

/** The random pause between the countdown and launch, in whole ms. */
export function randomPauseMs(
  settings: Pick<PrecisionSettings, "pauseMinMs" | "pauseMaxMs">,
  random: () => number = Math.random,
): number {
  const { pauseMinMs: min, pauseMaxMs: max } = settings;
  return Math.round(min + random() * (max - min));
}
