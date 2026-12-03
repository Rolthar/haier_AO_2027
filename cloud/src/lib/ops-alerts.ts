/**
 * Alerts for the on-site ops team: an email to OPS_ALERT_EMAIL through the same provider
 * (outside the outbox and its limits), at most one an hour across all kinds, plus a banner in
 * admin. Every alert is recorded, sent or not, so the banner still shows when the email is rate
 * limited (or when Resend itself is refusing us).
 */
import type { AppContext } from "./context.ts";
import { buildOpsEmail } from "./email/message.ts";
import { logError } from "./log.ts";

export type OpsAlertKind = "email_paused" | "email_auth_failed";

export const OPS_ALERT_INTERVAL_S = 60 * 60;

const TEXT: Record<OpsAlertKind, (ctx: AppContext) => string> = {
  email_paused: (ctx) =>
    `Haier Lab ops: photo emails paused, daily cap of ${ctx.config.emailDailyCap} reached. Messages stay queued. Check admin.`,
  email_auth_failed: () =>
    "Haier Lab ops: Resend refused our API key (401/403). Photo emails are not being sent. Check admin.",
};

export interface OpsAlertResult {
  /** False when the same kind was already recorded in the last hour. */
  recorded: boolean;
  /** False when an alert email already went out in the last hour, or no address is set. */
  emailSent: boolean;
}

export async function alertOps(ctx: AppContext, kind: OpsAlertKind): Promise<OpsAlertResult> {
  const now = ctx.now();
  const message = TEXT[kind](ctx);
  const since = new Date(now.getTime() - OPS_ALERT_INTERVAL_S * 1000);
  const [recent] = await ctx.sql<{ same: number; emailed: number }[]>`
    select count(*) filter (where kind = ${kind})::int as same,
      count(*) filter (where email_attempted)::int as emailed
    from ops_alerts where created_at > ${since}
  `;
  // The same condition is re-detected every minute by the sweeper: record it once an hour.
  if ((recent?.same ?? 0) > 0) return { recorded: false, emailSent: false };
  console.warn(`[ops-alert] ${kind}`);
  const to = ctx.config.opsAlertEmail;
  const attempt = Boolean(to) && (recent?.emailed ?? 0) === 0;
  const [row] = await ctx.sql<{ id: string }[]>`
    insert into ops_alerts (kind, message, created_at, email_attempted)
    values (${kind}, ${message}, ${now}, ${attempt})
    returning id
  `;
  if (!attempt || !to || !row) return { recorded: true, emailSent: false };
  try {
    const result = await ctx.email.send({
      to,
      ...buildOpsEmail(message),
      idempotencyKey: `ops-alert/${row.id}`,
      tags: [{ name: "kind", value: "ops_alert" }],
    });
    await ctx.sql`
      update ops_alerts set sent_at = ${result.ok ? ctx.now() : null},
        error = ${result.ok ? null : result.error}
      where id = ${row.id}
    `;
    return { recorded: true, emailSent: result.ok };
  } catch (error) {
    logError("Ops alert email failed", error);
    return { recorded: true, emailSent: false };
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
