/**
 * The email outbox (`messages`). A message is sent straight after it is queued
 * (`dispatchMessages`, called from `after()`), and the per-minute sweeper (`sweepOutbox`) claims
 * anything still due with `FOR UPDATE SKIP LOCKED`, so two sweeps never send the same row.
 *
 * A message row holds the address (`to_address`) and the download link (`body`); the email
 * itself (text and HTML, with the link; the photo is never attached) is built at send time.
 * The link holds the token, so `body` is cleared once the message is final.
 *
 * Retries back off from 30 s, doubling, up to 2 h, for up to 24 h (`give_up_at`); then the
 * message is `failed` and shows in admin with Resend and Fix email. `give_up_at` holds for
 * paused messages too.
 *
 * Before each send:
 * - daily total: at `EMAIL_DAILY_CAP` sending pauses, messages stay queued and ops are alerted;
 * - per address: at most `EMAIL_PER_ADDRESS_DAILY` a day (Melbourne day).
 *
 * Every attempt of a message carries the same idempotency key (`photo-email/<message id>`), and
 * Resend answers a repeated key with the first result for 24 hours. So a lost response (timeout,
 * abort, 5xx) is simply retried, and the guest never gets two copies.
 * A Resend 401/403 stops the sweep and alerts ops; the messages stay queued with backoff.
 *
 * Every state change is guarded by `status = 'queued'`, so a message cancelled by Fix email
 * while it was being sent never comes back as `sent`.
 */
import type { AppContext } from "../context.ts";
import type { Db } from "../db.ts";
import { describeError, logError } from "../log.ts";
import { alertOps } from "../ops-alerts.ts";
import { buildPhotoEmail } from "./message.ts";
import type { EmailSendResult } from "./types.ts";

export const RETRY_BASE_S = 30;
export const RETRY_MAX_S = 2 * 60 * 60;
export const GIVE_UP_AFTER_S = 24 * 60 * 60;
/** How long a claimed row stays locked while it is being sent. */
export const LOCK_S = 120;
/** How long a paused message waits before it is looked at again. */
export const PAUSE_RECHECK_S = 5 * 60;
export const SWEEP_BATCH = 50;
/** The event's day (daily caps, admin counts) is the Melbourne day. */
export const EVENT_TIME_ZONE = "Australia/Melbourne";

/** Delay before retry number `attempts` (1 after the first failure): 30 s, 60 s, … 2 h. */
export function retryDelayS(attempts: number): number {
  return Math.min(RETRY_BASE_S * 2 ** Math.max(0, attempts - 1), RETRY_MAX_S);
}

/** The idempotency key Resend gets for every attempt of a message. */
export function emailIdempotencyKey(messageId: string): string {
  return `photo-email/${messageId}`;
}

interface ClaimedMessage {
  id: string;
  photo_id: string | null;
  link_id: string | null;
  to_address: string | null;
  body: string | null;
  attempts: number;
  give_up_at: Date;
  last_error: string | null;
}

export type SendOutcome =
  | "sent"
  | "retry"
  | "failed"
  | "paused"
  | "cancelled"
  | "limit_address"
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

const RETURNING = "id, photo_id, link_id, to_address, body, attempts, give_up_at, last_error";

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
 * Messages sent since midnight Melbourne time, optionally to one address. A message being sent
 * at the same moment by another worker (the `after()` send and the sweeper) is not counted yet,
 * so each concurrent sender can take a limit over by one.
 */
async function countSentToday(db: Db, now: Date, to?: string): Promise<number> {
  const [row] = await db<{ n: number }[]>`
    select count(*)::int as n from messages
    where sent_at >= (date_trunc('day', ${now}::timestamptz at time zone ${EVENT_TIME_ZONE})
                      at time zone ${EVENT_TIME_ZONE})
      ${to === undefined ? db`` : db`and to_address = ${to}`}
  `;
  return row?.n ?? 0;
}

/** Number of emails sent today. Sending is paused once it reaches `EMAIL_DAILY_CAP`. */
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
      sent_at = ${now}, attempts = ${attempts}, provider = ${ctx.email.name},
      provider_message_id = ${providerMessageId},
      locked_until = null, last_error = null, body = null, updated_at = ${now}
    where id = ${id} and status in ('queued', 'cancelled') and sent_at is null
  `;
}

/** Leaves a message queued for another try at `retryAt`. */
async function requeue(
  ctx: AppContext,
  id: string,
  fields: { retryAt: Date; error: string; attempts?: number },
): Promise<void> {
  const now = ctx.now();
  await ctx.sql`
    update messages set next_attempt_at = ${fields.retryAt},
      attempts = coalesce(${fields.attempts ?? null}::int, attempts),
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
  attempts?: number,
): Promise<"retry" | "failed"> {
  if (retryAt.getTime() > message.give_up_at.getTime()) {
    await markFailed(ctx, message.id, error, attempts);
    return "failed";
  }
  await requeue(ctx, message.id, { retryAt, error, attempts });
  return "retry";
}

type PhotoForEmail = { ok: true; expiresAt: Date } | { ok: false; error: string };

/**
 * The link's expiry, read at send time. The photo file is not attached, but it is still read to
 * check it exists, so nobody is emailed a link to a photo that is gone. Null if it is gone.
 */
async function loadPhoto(ctx: AppContext, message: ClaimedMessage): Promise<PhotoForEmail | null> {
  if (!message.photo_id) return { ok: false, error: "no_photo" };
  const [row] = await ctx.sql<
    { storage_path: string; delete_after: Date; expires_at: Date | null; status: string }[]
  >`
    select p.storage_path, p.delete_after, p.status, l.expires_at
    from photos p left join download_links l on l.id = ${message.link_id}
    where p.id = ${message.photo_id}
  `;
  if (!row || row.status === "deleted") return null;
  try {
    // ponytail: reads the whole file (about 500 KB) just to see it exists; add a head/exists
    // call to the storage drivers if email volume ever makes this matter.
    if (!(await ctx.storage.getObject(row.storage_path))) return null;
  } catch (error) {
    return { ok: false, error: `storage: ${describeError(error).slice(0, 80)}` };
  }
  return { ok: true, expiresAt: row.expires_at ?? row.delete_after };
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
  if ((await countSentToday(ctx.sql, now)) >= config.emailDailyCap) {
    const outcome = await retryOrFail(
      ctx,
      message,
      addSeconds(now, PAUSE_RECHECK_S),
      "daily_cap_reached",
    );
    return outcome === "retry" ? "paused" : "failed";
  }
  if ((await countSentToday(ctx.sql, now, message.to_address)) >= config.emailPerAddressDaily) {
    await markFailed(ctx, message.id, "address_daily_limit");
    return "limit_address";
  }

  const attempts = message.attempts + 1;
  const photo = await loadPhoto(ctx, message);
  if (!photo) {
    await markFailed(ctx, message.id, "photo_missing", attempts);
    return "failed";
  }
  if (!photo.ok) {
    return retryOrFail(ctx, message, addSeconds(now, retryDelayS(attempts)), photo.error, attempts);
  }

  let result: EmailSendResult;
  try {
    const content = buildPhotoEmail({
      url: message.body,
      expiresAt: photo.expiresAt,
      privacyPolicyUrl: config.privacyPolicyUrl,
    });
    result = await ctx.email.send({
      to: message.to_address,
      ...content,
      idempotencyKey: emailIdempotencyKey(message.id),
      tags: [{ name: "kind", value: "photo" }],
    });
  } catch (error) {
    result = { ok: false, kind: "retry", error: (error as Error).name };
  }
  if (result.ok) {
    await markSent(ctx, message.id, attempts, result.providerMessageId);
    return "sent";
  }
  const retryAt = addSeconds(ctx.now(), retryDelayS(attempts));
  switch (result.kind) {
    case "permanent":
      await markFailed(ctx, message.id, result.error, attempts);
      return "failed";
    case "auth":
      await retryOrFail(ctx, message, retryAt, result.error, attempts);
      return "auth_failed";
    case "retry":
      return retryOrFail(ctx, message, retryAt, result.error, attempts);
  }
}

function emptyOutcomes(): Record<SendOutcome, number> {
  return {
    sent: 0,
    retry: 0,
    failed: 0,
    paused: 0,
    cancelled: 0,
    limit_address: 0,
    auth_failed: 0,
  };
}

async function alertFor(ctx: AppContext, outcome: SendOutcome): Promise<void> {
  if (outcome === "paused") await alertOps(ctx, "email_paused");
  if (outcome === "auth_failed") await alertOps(ctx, "email_auth_failed");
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
    logError("Email dispatch failed; the sweeper will retry", error);
  }
}

/**
 * The cron sweeper. Once the daily cap pauses sending, the rest of the batch is held without a
 * send; after a Resend 401/403 the rest is released untouched and the sweep stops.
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
  if (paused) await alertOps(ctx, "email_paused");
  if (authFailed) await alertOps(ctx, "email_auth_failed");
  return { claimed: claimed.length, outcomes, paused, authFailed };
}
