/**
 * The settings of the `/play` tennis kiosk, from env only (no database):
 *
 * - TENNIS_GAME_URL: the PlayCanvas build. An absolute URL on another origin (PlayCanvas- or
 *   Neon Badger-hosted), or a path on this site such as `/game/index.html` for an export
 *   self-hosted under `cloud/public/game/`. Its origin is the only one allowed to post messages
 *   to the kiosk and, through the CSP in src/proxy.ts, to be framed.
 * - TENNIS_ATTRACT_VIDEO_URL (optional): the attract screen's muted looping video.
 * - TENNIS_PRELOAD=1 (optional): load the game, hidden, behind the attract screen.
 */
import type { KioskConfig } from "@haier/tennis-wrapper";
import type { AppConfig } from "./config.ts";

export type TennisSetup = { ok: true; config: KioskConfig } | { ok: false; reason: string };

export function tennisKioskConfig(
  config: Pick<AppConfig, "tennisGameUrl" | "tennisAttractVideoUrl"> &
    Partial<Pick<AppConfig, "tennisPreload">>,
): TennisSetup {
  if (!config.tennisGameUrl) return { ok: false, reason: "TENNIS_GAME_URL is not set" };
  return {
    ok: true,
    config: {
      gameUrl: config.tennisGameUrl,
      ...(config.tennisAttractVideoUrl ? { attractVideoUrl: config.tennisAttractVideoUrl } : {}),
      ...(config.tennisPreload ? { preload: true } : {}),
    },
  };
}
