/**
 * The SMS outbox (`messages`). A message is sent straight after it is queued (`dispatchMessages`,
 * called from `after()`), and the per-minute sweeper (`sweepOutbox`) claims anything still due
 * with `FOR UPDATE SKIP LOCKED`, so two sweeps never send the same row.
 *
 * Retries back off from 30 s, doubling, up to 2 h, for up to 24 h (`give_up_at`); then the
 * message is `failed` and shows in admin with Resend and Edit number. `give_up_at` holds for
 * paused and deferred messages too.
 *
 * Before each send:
 * - countries: only numbers from `SMS_ALLOWED_COUNTRIES`;
 * - send window: a backlog send (a retry, or a message held by the daily cap) only goes out
 *   between `SMS_SEND_WINDOW_START_HOUR` and `SMS_SEND_WINDOW_END_HOUR` in the recipient's time
 *   zone, so nobody gets a photo link at 3 am. A first, immediate send is never held;
 * - daily total: at `SMS_DAILY_CAP` sending pauses, messages stay queued and ops are alerted;
 * - per number: at most `SMS_PER_NUMBER_DAILY` a day (Melbourne day).
 *
 * A lost response (timeout, abort, 5xx) leaves the outcome unknown. The attempt's reference is
 * kept, and the next attempt looks it up at the provider and only sends if it is not there.
 * A ClickSend 401 stops the sweep and alerts ops; the messages stay queued with backoff.
 *
 * Every state change is guarded by `status = 'queued'`, so a message cancelled by Fix number
 * while it was being sent never comes back as `sent`. The body (which holds the link token) is
 * cleared once a message is final.
 */
import { parsePhone } from "@haier/shared";
import type { AppContext } from "../context.ts";
import type { Db } from "../db.ts";
import { logError } from "../log.ts";
import { alertOps } from "../ops-alerts.ts";
import type { SmsSendResult } from "./types.ts";

export const RETRY_BASE_S = 30;
export const RETRY_MAX_S = 2 * 60 * 60;
export const GIVE_UP_AFTER_S = 24 * 60 * 60;
/** How long a claimed row stays locked while it is being sent. */
export const LOCK_S = 120;
/** How long a paused message waits before it is looked at again. */
export const PAUSE_RECHECK_S = 5 * 60;
export const SWEEP_BATCH = 50;
export const SMS_TIME_ZONE = "Australia/Melbourne";

/** The recipient's time zone for the send window. Australia uses Melbourne time in v1. */
const COUNTRY_TIME_ZONE: Record<string, string> = {
  AU: "Australia/Melbourne",
  NZ: "Pacific/Auckland",
};

export function recipientTimeZone(country: string | undefined): string {
  return (country && COUNTRY_TIME_ZONE[country]) || SMS_TIME_ZONE;
}

/** Delay before retry number `attempts` (1 after the first failure): 30 s, 60 s, … 2 h. */
export function retryDelayS(attempts: number): number {
  return Math.min(RETRY_BASE_S * 2 ** Math.max(0, attempts - 1), RETRY_MAX_S);
}

function localHour(date: Date, timeZone: string): number {
  const hour = new Intl.DateTimeFormat("en-AU", {
    timeZone,
    hour: "numeric",
    hourCycle: "h23",
  })
    .formatToParts(date)
    .find((p) => p.type === "hour")?.value;
  return Number(hour);
}

export function inSendWindow(date: Date, timeZone: string, start: number, end: number): boolean {
  const hour = localHour(date, timeZone);
  return hour >= start && hour < end;
}

/** The next moment inside the send window, to 15 minutes (works for half-hour zones too). */
export function nextSendWindow(now: Date, timeZone: string, start: number, end: number): Date {
  const step = 15 * 60 * 1000;
  let t = Math.ceil(now.getTime() / step) * step;
  for (let i = 0; i < 4 * 48; i += 1, t += step) {
    if (inSendWindow(new Date(t), timeZone, start, end)) return new Date(t);
  }
  return new Date(now.getTime() + 24 * 3600 * 1000);
}

interface ClaimedMessage {
  id: string;
  to_address: string | null;
  body: string | null;
  attempts: number;
  give_up_at: Date;
  created_at: Date;
  last_error: string | null;
  unknown_reference: string | null;
}

export type SendOutcome =
  | "sent"
  | "retry"
  | "failed"
  | "paused"
  | "deferred"
  | "cancelled"
  | "limit_number"
  | "blocked_country"
  | "auth_failed";

export interface SweepResult {
  claimed: number;
  outcomes: Record<SendOutcome, number>;
  paused: boolean;
  authFailed: boolean;
}

function addSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000);
}

const RETURNING =
  "id, to_address, body, attempts, give_up_at, created_at, last_error, unknown_reference";

async function claimById(ctx: AppContext, id: string): Promise<ClaimedMessage | null> {
  const now = ctx.now();
  const [row] = await ctx.sql<ClaimedMessage[]>`
    update messages set locked_until = ${addSeconds(now, LOCK_S)}
    where id = ${id}
      and status = 'queued'
      and next_attempt_at <= ${now}
      and (locked_until is null or locked_until < ${now})
    returning ${ctx.sql.unsafe(RETURNING)}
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
    returning ${ctx.sql.unsafe(
      RETURNING.split(", ")
        .map((c) => `m.${c}`)
        .join(", "),
    )}
  `;
}

/**
 * Messages sent since midnight Melbourne time, optionally to one number. A message being sent
 * at the same moment by another worker (the `after()` send and the sweeper) is not counted yet,
 * so each concurrent sender can take a limit over by one.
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

/** Marks a message sent. `sent_at` is set even if it was cancelled meanwhile: it really went. */
async function markSent(
  ctx: AppContext,
  id: string,
  attempts: number,
  providerMessageId: string | null,
): Promise<void> {
  const now = ctx.now();
  await ctx.sql`
    update messages set
      status = case when status = 'queued' then 'sent' else status end,
      sent_at = ${now}, attempts = ${attempts}, provider = ${ctx.sms.name},
      provider_message_id = ${providerMessageId}, unknown_reference = null,
      locked_until = null, last_error = null, body = null, updated_at = ${now}
    where id = ${id} and status in ('queued', 'cancelled') and sent_at is null
  `;
}

/** Leaves a message queued for another try at `retryAt`. */
async function requeue(
  ctx: AppContext,
  id: string,
  fields: { retryAt: Date; error: string; attempts?: number; unknownReference?: string | null },
): Promise<void> {
  const now = ctx.now();
  await ctx.sql`
    update messages set next_attempt_at = ${fields.retryAt},
      attempts = coalesce(${fields.attempts ?? null}::int, attempts),
      unknown_reference = ${fields.unknownReference === undefined ? ctx.sql`unknown_reference` : fields.unknownReference},
      locked_until = null, last_error = ${fields.error}, updated_at = ${now}
    where id = ${id} and status = 'queued'
  `;
}

async function markFailed(
  ctx: AppContext,
  id: string,
  error: string,
  attempts?: number,
): Promise<void> {
  const now = ctx.now();
  await ctx.sql`
    update messages set status = 'failed', failed_at = ${now},
      attempts = coalesce(${attempts ?? null}::int, attempts),
      locked_until = null, last_error = ${error}, body = null, updated_at = ${now}
    where id = ${id} and status = 'queued'
  `;
}

async function markCancelled(ctx: AppContext, id: string): Promise<void> {
  const now = ctx.now();
  await ctx.sql`
    update messages set status = 'cancelled', locked_until = null, body = null, updated_at = ${now}
    where id = ${id} and status = 'queued'
  `;
}

/** Requeues for `retryAt`, or fails the message if that is past its give-up time. */
async function retryOrFail(
  ctx: AppContext,
  message: ClaimedMessage,
  retryAt: Date,
  error: string,
  extra: { attempts?: number; unknownReference?: string | null } = {},
): Promise<"retry" | "failed"> {
  if (retryAt.getTime() > message.give_up_at.getTime()) {
    await markFailed(ctx, message.id, error, extra.attempts);
    return "failed";
  }
  await requeue(ctx, message.id, { retryAt, error, ...extra });
  return "retry";
}

/** A message that has waited (retried or held), as opposed to its first, immediate send. */
function isBacklog(message: ClaimedMessage): boolean {
  return message.attempts > 0 || message.last_error !== null;
}

/** Checks the limits and sends one claimed message. */
async function sendClaimed(ctx: AppContext, message: ClaimedMessage): Promise<SendOutcome> {
  const { config } = ctx;
  const now = ctx.now();
  if (!message.to_address || !message.body) {
    await markCancelled(ctx, message.id);
    return "cancelled";
  }
  if (now.getTime() > message.give_up_at.getTime()) {
    await markFailed(ctx, message.id, message.last_error ?? "expired");
    return "failed";
  }
  const parsed = parsePhone(message.to_address);
  const country = parsed.ok ? parsed.country : undefined;
  if (!country || !config.smsAllowedCountries.includes(country)) {
    await markFailed(ctx, message.id, "country_not_allowed");
    return "blocked_country";
  }

  // A previous attempt's outcome was lost: if the provider has it, it was sent.
  if (message.unknown_reference) {
    const found = await ctx.sms.lookup(message.unknown_reference, message.created_at);
    if ("error" in found) {
      const outcome = await retryOrFail(
        ctx,
        message,
        addSeconds(now, retryDelayS(message.attempts)),
        `lookup: ${found.error}`,
      );
      return outcome;
    }
    if (found.found) {
      await markSent(ctx, message.id, message.attempts, found.providerMessageId);
      return "sent";
    }
  }

  const zone = recipientTimeZone(country);
  const { smsWindowStartHour: start, smsWindowEndHour: end } = config;
  if (isBacklog(message) && !inSendWindow(now, zone, start, end)) {
    const outcome = await retryOrFail(
      ctx,
      message,
      nextSendWindow(now, zone, start, end),
      message.last_error ?? "outside_send_window",
    );
    return outcome === "retry" ? "deferred" : "failed";
  }
  if ((await countSentToday(ctx.sql, now)) >= config.smsDailyCap) {
    const outcome = await retryOrFail(
      ctx,
      message,
      addSeconds(now, PAUSE_RECHECK_S),
      "daily_cap_reached",
    );
    return outcome === "retry" ? "paused" : "failed";
  }
  if ((await countSentToday(ctx.sql, now, message.to_address)) >= config.smsPerNumberDaily) {
    await markFailed(ctx, message.id, "number_daily_limit");
    return "limit_number";
  }

  const attempts = message.attempts + 1;
  const reference = `${message.id}.${attempts}`;
  let result: SmsSendResult;
  try {
    result = await ctx.sms.send({ to: message.to_address, body: message.body, reference });
  } catch (error) {
    result = { ok: false, kind: "unknown", error: (error as Error).name };
  }
  if (result.ok) {
    await markSent(ctx, message.id, attempts, result.providerMessageId);
    return "sent";
  }
  const retryAt = addSeconds(ctx.now(), retryDelayS(attempts));
  switch (result.kind) {
    case "duplicate":
      await markSent(ctx, message.id, attempts, null);
      return "sent";
    case "permanent":
      await markFailed(ctx, message.id, result.error, attempts);
      return "failed";
    case "auth":
      await retryOrFail(ctx, message, retryAt, result.error, {
        attempts,
        unknownReference: null,
      });
      return "auth_failed";
    case "unknown":
      return retryOrFail(ctx, message, retryAt, result.error, {
        attempts,
        unknownReference: reference,
      });
    case "retry":
      return retryOrFail(ctx, message, retryAt, result.error, { attempts, unknownReference: null });
  }
}

function emptyOutcomes(): Record<SendOutcome, number> {
  return {
    sent: 0,
    retry: 0,
    failed: 0,
    paused: 0,
    deferred: 0,
    cancelled: 0,
    limit_number: 0,
    blocked_country: 0,
    auth_failed: 0,
  };
}

async function alertFor(ctx: AppContext, outcome: SendOutcome): Promise<void> {
  if (outcome === "paused") await alertOps(ctx, "sms_paused");
  if (outcome === "auth_failed") await alertOps(ctx, "sms_auth_failed");
}

/** Sends the given messages now, if they are still due. Used straight after queueing. */
export async function dispatchMessages(ctx: AppContext, ids: string[]): Promise<SendOutcome[]> {
  const outcomes: SendOutcome[] = [];
  for (const id of ids) {
    const message = await claimById(ctx, id);
    if (!message) continue;
    const outcome = await sendClaimed(ctx, message);
    outcomes.push(outcome);
    await alertFor(ctx, outcome);
    if (outcome === "auth_failed") break;
  }
  return outcomes;
}

/** Wraps `dispatchMessages` for `after()`: logs failures instead of throwing. */
export async function dispatchInBackground(ctx: AppContext, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    await dispatchMessages(ctx, ids);
  } catch (error) {
    logError("SMS dispatch failed; the sweeper will retry", error);
  }
}

/**
 * The cron sweeper. Once the daily cap pauses sending, the rest of the batch is held without a
 * send; after a ClickSend 401 the rest is released untouched and the sweep stops.
 */
export async function sweepOutbox(ctx: AppContext, limit = SWEEP_BATCH): Promise<SweepResult> {
  const claimed = await claimDue(ctx, limit);
  const outcomes = emptyOutcomes();
  let paused = false;
  let authFailed = false;
  for (const message of claimed) {
    if (authFailed) {
      await ctx.sql`update messages set locked_until = null where id = ${message.id}`;
      continue;
    }
    if (paused) {
      const outcome = await retryOrFail(
        ctx,
        message,
        addSeconds(ctx.now(), PAUSE_RECHECK_S),
        "daily_cap_reached",
      );
      outcomes[outcome === "retry" ? "paused" : "failed"] += 1;
      continue;
    }
    const outcome = await sendClaimed(ctx, message);
    outcomes[outcome] += 1;
    if (outcome === "paused") paused = true;
    if (outcome === "auth_failed") authFailed = true;
  }
  if (paused) await alertOps(ctx, "sms_paused");
  if (authFailed) await alertOps(ctx, "sms_auth_failed");
  return { claimed: claimed.length, outcomes, paused, authFailed };
}

export type ReceiptStatus = "delivered" | "failed" | "ignored";

export interface DeliveryReceipt {
  providerMessageId?: string;
  /** Our `custom_string`: `<message id>.<attempt>` (or a bare message id). */
  reference?: string;
  status?: string;
  statusCode?: string;
  statusText?: string;
  errorText?: string;
}

/**
 * Maps a ClickSend delivery receipt to ours, from `status`, then `status_code`, then
 * `status_text`. Codes follow ClickSend's receipt table: 201 is received on the handset; 300 and
 * up are failures (undelivered, expired, rejected). Anything else (queued, sent to carrier) is
 * not final and is ignored. Check against ClickSend's "Create Test SMS Receipt" before go-live.
 */
export function receiptStatus(receipt: DeliveryReceipt | string | undefined): ReceiptStatus {
  const r: DeliveryReceipt =
    typeof receipt === "string" || !receipt ? { status: receipt } : receipt;
  const status = (r.status ?? "").trim().toLowerCase();
  if (status === "delivered") return "delivered";
  if (["undelivered", "failed", "rejected", "expired", "cancelled"].includes(status)) {
    return "failed";
  }
  const code = Number((r.statusCode ?? "").trim());
  if (code === 201) return "delivered";
  if (Number.isInteger(code) && code >= 300 && code < 600) return "failed";
  const text = (r.statusText ?? "").trim().toLowerCase();
  if (text.startsWith("success: message received on handset")) return "delivered";
  if (/^(failed|error|expired|rejected|undelivered)\b/.test(text)) return "failed";
  return "ignored";
}

const UUID_PREFIX = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.\d+)?$/i;

/** Applies a delivery receipt. Only moves a message forward from `sent`. */
export async function applyDeliveryReceipt(
  ctx: AppContext,
  receipt: DeliveryReceipt,
): Promise<{ matched: boolean; status: ReceiptStatus }> {
  const status = receiptStatus(receipt);
  if (status === "ignored") return { matched: false, status };
  const now = ctx.now();
  const byProvider = receipt.providerMessageId || null;
  const byReference = UUID_PREFIX.exec(receipt.reference ?? "")?.[1]?.toLowerCase() ?? null;
  if (!byProvider && !byReference) return { matched: false, status };
  const where = byProvider
    ? byReference
      ? ctx.sql`(provider_message_id = ${byProvider} or (id = ${byReference} and provider_message_id is null))`
      : ctx.sql`provider_message_id = ${byProvider}`
    : ctx.sql`id = ${byReference}`;
  const detail =
    `receipt: ${receipt.statusCode ?? ""} ${receipt.statusText ?? receipt.errorText ?? receipt.status ?? ""}`
      .trim()
      .slice(0, 200);
  const rows =
    status === "delivered"
      ? await ctx.sql`
          update messages set status = 'delivered', delivered_at = ${now}, updated_at = ${now}
          where ${where} and status = 'sent' returning id
        `
      : await ctx.sql`
          update messages set status = 'failed', failed_at = ${now}, updated_at = ${now},
            last_error = ${detail}
          where ${where} and status = 'sent' returning id
        `;
  return { matched: rows.length > 0, status };
}
