/**
 * The fixed settings of the `/play` tennis kiosk, from env and the `consent_texts` table.
 *
 * - Game: TENNIS_GAME_URL (its origin is the only one allowed to post messages and be framed).
 * - Consent: TENNIS_CONSENT_VERSION names a `consent_texts` row (tennis, marketing); its body is
 *   the marketing opt-in label, so the wording stored with each entry is the wording shown.
 *   TENNIS_CONSENT_NOTICE and TENNIS_CONSENT_FULL_TEXT are the collection notice and the full
 *   privacy text. TENNIS_PRIZE_DRAW=1 and TENNIS_PRIZE_DRAW_LABEL turn on the draw tick box.
 */
import type { KioskBaseConfig } from "@haier/tennis-wrapper";
import type { AppContext } from "./context.ts";

/**
 * The version the kiosk reports in its heartbeat: APP_VERSION if set, else the deployed commit
 * (Vercel), else the cloud package version, e.g. `cloud-0.1.0`.
 */
export function kioskAppVersion(env: Record<string, string | undefined> = process.env): string {
  const explicit = env.APP_VERSION?.trim();
  if (explicit) return explicit.slice(0, 64);
  const sha = env.VERCEL_GIT_COMMIT_SHA?.trim();
  if (sha) return sha.slice(0, 12);
  // The literal process.env.HAIER_CLOUD_VERSION is what next.config.ts `env` inlines.
  return `cloud-${env.HAIER_CLOUD_VERSION ?? process.env.HAIER_CLOUD_VERSION ?? "unknown"}`;
}

export type TennisSetup = { ok: true; base: KioskBaseConfig } | { ok: false; reason: string };

export function gameOrigin(gameUrl: string | undefined): string | null {
  if (!gameUrl) return null;
  try {
    return new URL(gameUrl).origin;
  } catch {
    return null;
  }
}

export async function tennisKioskBase(ctx: AppContext): Promise<TennisSetup> {
  const { config } = ctx;
  const origin = gameOrigin(config.tennisGameUrl);
  if (!config.tennisGameUrl || !origin) return { ok: false, reason: "TENNIS_GAME_URL is not set" };
  if (!config.tennisConsentNotice || !config.tennisConsentFullText) {
    return { ok: false, reason: "TENNIS_CONSENT_NOTICE and TENNIS_CONSENT_FULL_TEXT are not set" };
  }
  if (config.tennisPrizeDraw && !config.tennisPrizeDrawLabel) {
    return { ok: false, reason: "TENNIS_PRIZE_DRAW_LABEL is not set" };
  }
  const [consent] = await ctx.sql<{ body: string }[]>`
    select body from consent_texts
    where activation = 'tennis' and purpose = 'marketing' and version = ${config.tennisConsentVersion}
  `;
  if (!consent) {
    return {
      ok: false,
      reason: `No consent_texts row for tennis marketing version ${config.tennisConsentVersion}`,
    };
  }
  return {
    ok: true,
    base: {
      apiBaseUrl: "",
      gameUrl: config.tennisGameUrl,
      allowedGameOrigins: [origin],
      prizeDraw: config.tennisPrizeDraw,
      appVersion: kioskAppVersion(),
      consent: {
        version: config.tennisConsentVersion,
        notice: config.tennisConsentNotice,
        marketingLabel: consent.body,
        fullText: config.tennisConsentFullText,
        prizeDrawLabel: config.tennisPrizeDrawLabel,
        privacyPolicyUrl: config.privacyPolicyUrl,
      },
    },
  };
}
