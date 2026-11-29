/**
 * The SMS outbox (`messages`). A message is sent straight after it is queued (`dispatchMessages`,
 * called from `after()`), and the per-minute sweeper (`sweepOutbox`) claims anything still due
 * with `FOR UPDATE SKIP LOCKED`, so two sweeps never send the same row.
 *
 * Retries back off from 30 s, doubling, up to 2 h, for up to 24 h; then the message is `failed`
 * and shows in admin with Resend and Edit number.
 *
 * Sending limits, checked before each send:
 * - countries: only numbers from `SMS_ALLOWED_COUNTRIES`;
 * - per number: at most `SMS_PER_NUMBER_DAILY` a day (Melbourne day);
 * - daily total: at `SMS_DAILY_CAP` sending pauses until the next day, and messages stay queued.
 */
import { parsePhone } from "@haier/shared";
import type { AppContext } from "../context.ts";
import type { Db } from "../db.ts";

export const RETRY_BASE_S = 30;
export const RETRY_MAX_S = 2 * 60 * 60;
export const GIVE_UP_AFTER_S = 24 * 60 * 60;
/** How long a claimed row stays locked while it is being sent. */
export const LOCK_S = 120;
/** How long a paused message waits before it is looked at again. */
export const PAUSE_RECHECK_S = 5 * 60;
export const SWEEP_BATCH = 50;
export const SMS_TIME_ZONE = "Australia/Melbourne";

/** Delay before retry number `attempts` (1 after the first failure): 30 s, 60 s, … 2 h. */
export function retryDelayS(attempts: number): number {
  return Math.min(RETRY_BASE_S * 2 ** Math.max(0, attempts - 1), RETRY_MAX_S);
}

interface ClaimedMessage {
  id: string;
  to_address: string | null;
  body: string | null;
  attempts: number;
  give_up_at: Date;
}

export type SendOutcome =
  | "sent"
  | "retry"
  | "failed"
  | "paused"
  | "cancelled"
  | "limit_number"
  | "blocked_country";

export interface SweepResult {
  claimed: number;
  outcomes: Record<SendOutcome, number>;
  paused: boolean;
}

function addSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000);
}

async function claimById(ctx: AppContext, id: string): Promise<ClaimedMessage | null> {
  const now = ctx.now();
  const [row] = await ctx.sql<ClaimedMessage[]>`
    update messages set locked_until = ${addSeconds(now, LOCK_S)}
    where id = ${id}
      and status = 'queued'
      and next_attempt_at <= ${now}
      and (locked_until is null or locked_until < ${now})
    returning id, to_address, body, attempts, give_up_at
  `;
  return row ?? null;
}

/** Claims up to `limit` due messages in one statement. Rows another sweep holds are skipped. */
export async function claimDue(ctx: AppContext, limit = SWEEP_BATCH): Promise<ClaimedMessage[]> {
  const now = ctx.now();
  return ctx.sql<ClaimedMessage[]>`
    update messages m set locked_until = ${addSeconds(now, LOCK_S)}
    from (
      select id from messages
      where status = 'queued'
        and next_attempt_at <= ${now}
        and (locked_until is null or locked_until < ${now})
      order by next_attempt_at
      limit ${limit}
      for update skip locked
    ) due
    where m.id = due.id
    returning m.id, m.to_address, m.body, m.attempts, m.give_up_at
  `;
}

/**
 * Messages sent since midnight Melbourne time, optionally to one number. A send that runs at the
 * same moment in another worker is not counted, so a limit can be overshot by one in a race.
 */
async function countSentToday(db: Db, now: Date, to?: string): Promise<number> {
  const [row] = await db<{ n: number }[]>`
    select count(*)::int as n from messages
    where sent_at >= (date_trunc('day', ${now}::timestamptz at time zone ${SMS_TIME_ZONE})
                      at time zone ${SMS_TIME_ZONE})
      ${to === undefined ? db`` : db`and to_address = ${to}`}
  `;
  return row?.n ?? 0;
}

/** Number of SMS sent today. Sending is paused once it reaches `SMS_DAILY_CAP`. */
export async function sentToday(ctx: AppContext): Promise<number> {
  return countSentToday(ctx.sql, ctx.now());
}

async function finish(
  ctx: AppContext,
  id: string,
  outcome: SendOutcome,
  fields: { attempts?: number; error?: string; providerMessageId?: string; retryAt?: Date },
): Promise<void> {
  const now = ctx.now();
  switch (outcome) {
    case "sent":
      await ctx.sql`
        update messages set status = 'sent', sent_at = ${now}, attempts = ${fields.attempts ?? 0},
          provider = ${ctx.sms.name}, provider_message_id = ${fields.providerMessageId ?? null},
          locked_until = null, last_error = null, updated_at = ${now}
        where id = ${id}
      `;
      return;
    case "retry":
    case "paused":
      await ctx.sql`
        update messages set next_attempt_at = ${fields.retryAt ?? now},
          attempts = coalesce(${fields.attempts ?? null}::int, attempts),
          locked_until = null, last_error = ${fields.error ?? null}, updated_at = ${now}
        where id = ${id}
      `;
      return;
    case "cancelled":
      await ctx.sql`
        update messages set status = 'cancelled', locked_until = null, updated_at = ${now}
        where id = ${id}
      `;
      return;
    case "failed":
    case "limit_number":
    case "blocked_country":
      await ctx.sql`
        update messages set status = 'failed', failed_at = ${now},
          attempts = coalesce(${fields.attempts ?? null}::int, attempts),
          locked_until = null, last_error = ${fields.error ?? outcome}, updated_at = ${now}
        where id = ${id}
      `;
      return;
  }
}

/** Checks the limits and sends one claimed message. */
async function sendClaimed(ctx: AppContext, message: ClaimedMessage): Promise<SendOutcome> {
  const { config } = ctx;
  const now = ctx.now();
  if (!message.to_address || !message.body) {
    await finish(ctx, message.id, "cancelled", {});
    return "cancelled";
  }
  const parsed = parsePhone(message.to_address);
  const country = parsed.ok ? parsed.country : undefined;
  if (!country || !config.smsAllowedCountries.includes(country)) {
    await finish(ctx, message.id, "blocked_country", { error: "country_not_allowed" });
    return "blocked_country";
  }
  if ((await countSentToday(ctx.sql, now)) >= config.smsDailyCap) {
    await finish(ctx, message.id, "paused", {
      retryAt: addSeconds(now, PAUSE_RECHECK_S),
      error: "daily_cap_reached",
    });
    return "paused";
  }
  if ((await countSentToday(ctx.sql, now, message.to_address)) >= config.smsPerNumberDaily) {
    await finish(ctx, message.id, "limit_number", { error: "number_daily_limit" });
    return "limit_number";
  }

  const attempts = message.attempts + 1;
  let result: Awaited<ReturnType<AppContext["sms"]["send"]>>;
  try {
    result = await ctx.sms.send({
      to: message.to_address,
      body: message.body,
      reference: message.id,
    });
  } catch (error) {
    result = { ok: false, retryable: true, error: (error as Error).message };
  }
  if (result.ok) {
    await finish(ctx, message.id, "sent", {
      attempts,
      providerMessageId: result.providerMessageId,
    });
    return "sent";
  }
  const retryAt = addSeconds(ctx.now(), retryDelayS(attempts));
  if (!result.retryable || retryAt.getTime() > message.give_up_at.getTime()) {
    await finish(ctx, message.id, "failed", { attempts, error: result.error });
    return "failed";
  }
  await finish(ctx, message.id, "retry", { attempts, error: result.error, retryAt });
  return "retry";
}

function emptyOutcomes(): Record<SendOutcome, number> {
  return {
    sent: 0,
    retry: 0,
    failed: 0,
    paused: 0,
    cancelled: 0,
    limit_number: 0,
    blocked_country: 0,
  };
}

/** Sends the given messages now, if they are still due. Used straight after queueing. */
export async function dispatchMessages(ctx: AppContext, ids: string[]): Promise<SendOutcome[]> {
  const outcomes: SendOutcome[] = [];
  for (const id of ids) {
    const message = await claimById(ctx, id);
    if (message) outcomes.push(await sendClaimed(ctx, message));
  }
  return outcomes;
}

/** Wraps `dispatchMessages` for `after()`: logs failures instead of throwing. */
export async function dispatchInBackground(ctx: AppContext, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    await dispatchMessages(ctx, ids);
  } catch (error) {
    console.error("SMS dispatch failed; the sweeper will retry", error);
  }
}

/** The cron sweeper. Stops early once the daily cap pauses sending. */
export async function sweepOutbox(ctx: AppContext, limit = SWEEP_BATCH): Promise<SweepResult> {
  const claimed = await claimDue(ctx, limit);
  const outcomes = emptyOutcomes();
  let paused = false;
  for (const message of claimed) {
    if (paused) {
      await finish(ctx, message.id, "paused", {
        retryAt: addSeconds(ctx.now(), PAUSE_RECHECK_S),
        error: "daily_cap_reached",
      });
      outcomes.paused += 1;
      continue;
    }
    const outcome = await sendClaimed(ctx, message);
    outcomes[outcome] += 1;
    if (outcome === "paused") paused = true;
  }
  return { claimed: claimed.length, outcomes, paused };
}

export type ReceiptStatus = "delivered" | "failed" | "ignored";

/** Maps a ClickSend delivery receipt status to ours. */
export function receiptStatus(status: string | undefined): ReceiptStatus {
  const s = (status ?? "").trim().toLowerCase();
  if (s === "delivered") return "delivered";
  if (["undelivered", "failed", "rejected", "expired", "cancelled"].includes(s)) return "failed";
  return "ignored";
}

/** Applies a delivery receipt. Only moves a message forward from `sent`. */
export async function applyDeliveryReceipt(
  ctx: AppContext,
  receipt: { providerMessageId?: string; reference?: string; status?: string; detail?: string },
): Promise<{ matched: boolean; status: ReceiptStatus }> {
  const status = receiptStatus(receipt.status);
  if (status === "ignored") return { matched: false, status };
  const now = ctx.now();
  const byProvider = receipt.providerMessageId ?? null;
  const byReference =
    receipt.reference && /^[0-9a-f-]{36}$/i.test(receipt.reference) ? receipt.reference : null;
  if (!byProvider && !byReference) return { matched: false, status };
  const where = byProvider
    ? ctx.sql`provider_message_id = ${byProvider}`
    : ctx.sql`id = ${byReference}`;
  const rows =
    status === "delivered"
      ? await ctx.sql`
          update messages set status = 'delivered', delivered_at = ${now}, updated_at = ${now}
          where ${where} and status = 'sent' returning id
        `
      : await ctx.sql`
          update messages set status = 'failed', failed_at = ${now}, updated_at = ${now},
            last_error = ${`receipt: ${receipt.detail ?? receipt.status ?? ""}`.slice(0, 200)}
          where ${where} and status = 'sent' returning id
        `;
  return { matched: rows.length > 0, status };
}
