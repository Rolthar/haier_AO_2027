/**
 * Alerts for the on-site ops team: an SMS to OPS_ALERT_PHONE through the same provider (outside
 * the outbox and its limits), at most one an hour across all kinds, plus a banner in admin.
 * Every alert is recorded, sent or not, so the banner still shows when the SMS is rate limited.
 */
import type { AppContext } from "./context.ts";
import { logError } from "./log.ts";

export type OpsAlertKind = "sms_paused" | "sms_auth_failed";

export const OPS_ALERT_INTERVAL_S = 60 * 60;

const TEXT: Record<OpsAlertKind, (ctx: AppContext) => string> = {
  sms_paused: (ctx) =>
    `Haier Lab ops: photo SMS paused, daily cap of ${ctx.config.smsDailyCap} reached. Messages stay queued. Check admin.`,
  sms_auth_failed: () =>
    "Haier Lab ops: ClickSend refused our credentials (401). Photo SMS are not being sent. Check admin.",
};

export interface OpsAlertResult {
  /** False when the same kind was already recorded in the last hour. */
  recorded: boolean;
  /** False when an alert SMS already went out in the last hour, or no phone is set. */
  smsSent: boolean;
}

export async function alertOps(ctx: AppContext, kind: OpsAlertKind): Promise<OpsAlertResult> {
  const now = ctx.now();
  const message = TEXT[kind](ctx);
  const since = new Date(now.getTime() - OPS_ALERT_INTERVAL_S * 1000);
  const [recent] = await ctx.sql<{ same: number; texted: number }[]>`
    select count(*) filter (where kind = ${kind})::int as same,
      count(*) filter (where sms_attempted)::int as texted
    from ops_alerts where created_at > ${since}
  `;
  // The same condition is re-detected every minute by the sweeper: record it once an hour.
  if ((recent?.same ?? 0) > 0) return { recorded: false, smsSent: false };
  console.warn(`[ops-alert] ${kind}`);
  const phone = ctx.config.opsAlertPhone;
  const attempt = Boolean(phone) && (recent?.texted ?? 0) === 0;
  const [row] = await ctx.sql<{ id: string }[]>`
    insert into ops_alerts (kind, message, created_at, sms_attempted)
    values (${kind}, ${message}, ${now}, ${attempt})
    returning id
  `;
  if (!attempt || !phone || !row) return { recorded: true, smsSent: false };
  try {
    const result = await ctx.sms.send({ to: phone, body: message, reference: `ops.${row.id}` });
    await ctx.sql`
      update ops_alerts set sent_at = ${result.ok ? ctx.now() : null},
        error = ${result.ok ? null : result.error}
      where id = ${row.id}
    `;
    return { recorded: true, smsSent: result.ok };
  } catch (error) {
    logError("Ops alert SMS failed", error);
    return { recorded: true, smsSent: false };
  }
}

export interface OpsAlertRow {
  kind: OpsAlertKind;
  message: string;
  createdAt: Date;
  sentAt: Date | null;
}

/** The latest alert of each kind in the last `hours`, newest first, for the admin banner. */
export async function recentOpsAlerts(ctx: AppContext, hours = 6): Promise<OpsAlertRow[]> {
  const since = new Date(ctx.now().getTime() - hours * 3600 * 1000);
  const rows = await ctx.sql<
    { kind: OpsAlertKind; message: string; created_at: Date; sent_at: Date | null }[]
  >`
    select distinct on (kind) kind, message, created_at, sent_at from ops_alerts
    where created_at > ${since}
    order by kind, created_at desc
  `;
  return rows
    .map((r) => ({ kind: r.kind, message: r.message, createdAt: r.created_at, sentAt: r.sent_at }))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}
