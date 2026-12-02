/**
 * The bench iPad tennis kiosk (`https://play.<domain>/`, served by this page), mounted from
 * `@haier/tennis-wrapper` (see tennis-wrapper/README.md). It reads env only: no database, no
 * query parameters. The `/play` headers (CSP frame-src for the game, no-store) are set in
 * src/proxy.ts.
 */
import { KioskSetupNeeded, TennisKiosk } from "@haier/tennis-wrapper";
import type { Metadata, Viewport } from "next";
import { loadConfig } from "@/lib/config.ts";
import { logError } from "@/lib/log.ts";
import { tennisKioskConfig } from "@/lib/tennis.ts";

// Read env per request, so a new TENNIS_GAME_URL needs no rebuild.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Haier Performance Lab",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function PlayPage() {
  let setup: ReturnType<typeof tennisKioskConfig>;
  try {
    setup = tennisKioskConfig(loadConfig());
  } catch (error) {
    logError("Tennis kiosk set-up failed", error);
    return <KioskSetupNeeded reason="The cloud could not read the kiosk settings." />;
  }
  return setup.ok ? (
    <TennisKiosk config={setup.config} />
  ) : (
    <KioskSetupNeeded reason={setup.reason} />
  );
}
