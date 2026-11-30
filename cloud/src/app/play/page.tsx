/**
 * The bench iPad tennis kiosk (`play.<domain>/play?device=bench-1&k=<token>`), mounted from
 * `@haier/tennis-wrapper` (see tennis-wrapper/README.md). The `/play` headers (no referrer,
 * no-store, CSP frame-src for the game origin) are in next.config.ts.
 */
import { KioskSetupNeeded, kioskConfigFromParams, TennisKiosk } from "@haier/tennis-wrapper";
import type { Metadata, Viewport } from "next";
import { getAppContext } from "@/lib/context.ts";
import { logError } from "@/lib/log.ts";
import { tennisKioskBase } from "@/lib/tennis.ts";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Haier Performance Lab",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent" },
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default async function PlayPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  let setup: Awaited<ReturnType<typeof tennisKioskBase>>;
  try {
    setup = await tennisKioskBase(getAppContext());
  } catch (error) {
    logError("Tennis kiosk set-up failed", error);
    return <KioskSetupNeeded reason="The cloud could not load the kiosk settings." />;
  }
  if (!setup.ok) return <KioskSetupNeeded reason={setup.reason} />;
  const config = kioskConfigFromParams(await props.searchParams, setup.base);
  return config ? <TennisKiosk config={config} /> : <KioskSetupNeeded />;
}
