/**
 * Rally default settings, stored as settings version 1 on first run (they replace the station
 * server's generic `RALLY_DEFAULTS`, which ramp too gently to make 40 s hard). Every number can be changed
 * live from the ambassador settings page; Unity gets them in `welcome` and `settings.update`.
 *
 * The curve: the required step rate starts at 2.5 steps/s and rises 0.125 steps/s every second,
 * so it is 5 at 20 s, 7.5 at 40 s and 8.75 at 50 s. Brisk on-the-spot running is 4 to 5 steps/s
 * and fast-feet drills reach 8 for short bursts, so most people fail between 25 and 45 s. The
 * stamina meter forgives 1.5 s below the required rate (it refills at half speed while the player
 * is above it). The rally always ends at 90 s.
 */
import type { RallySettings } from "@haier/shared";

export const DEFAULT_SETTINGS: RallySettings = {
  station: "rally",
  countdownMs: 3000,
  resultMs: 6000,
  leaderboardMs: 10_000,
  eventStartDate: null,
  panelLockoutMs: 60,
  rateWindowMs: 2000,
  startRequiredHz: 2.5,
  rampHzPerS: 0.125,
  staminaMs: 1500,
  maxDurationMs: 90_000,
};
