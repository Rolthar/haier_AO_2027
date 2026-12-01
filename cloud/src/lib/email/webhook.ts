/**
 * Resend webhooks (`POST /api/webhooks/resend`), signed with Svix. The signature is the only
 * auth: there is no secret in the URL.
 *
 * Verification (https://docs.svix.com/receiving/verifying-payloads/how-manual):
 * - headers `svix-id`, `svix-timestamp` (Unix seconds) and `svix-signature` (space-separated
 *   `v1,<base64>` entries, one per active secret);
 * - the key is the base64 part of `RESEND_WEBHOOK_SECRET` after `whsec_`;
 * - the signed content is `<svix-id>.<svix-timestamp>.<raw body>`, HMAC-SHA256;
 * - a timestamp more than 5 minutes from now is refused (replays).
 *
 * Events: `email.delivered` → delivered; `email.bounced` and `email.complained` → bounced (the
 * iPad and admin show "Email bounced" with Fix email); `email.delivery_delayed` is only logged;
 * anything else is ignored. Matched on the Resend email id (`provider_message_id`).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { AppContext } from "../context.ts";

export const WEBHOOK_TOLERANCE_S = 5 * 60;
export const WEBHOOK_MAX_BYTES = 256 * 1024;
/**
 * A delivered or bounced event can arrive before the send result is saved (Resend answered, but
 * `markSent` hasn't stored the email id yet). For this long after the event was signed, an event
 * whose email id is not stored yet is answered 409 so Svix retries it (first retry ~5 s later).
 */
export const WEBHOOK_EARLY_RETRY_S = 2 * 60;

export interface SvixHeaders {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

function secretKey(secret: string): Buffer | null {
  const raw = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  const key = Buffer.from(raw, "base64");
  return key.length > 0 ? key : null;
}

/** The `v1,<base64>` signature Svix would send for this content (for tests and the check). */
export function signWebhook(secret: string, id: string, timestamp: string, body: string): string {
  const key = secretKey(secret);
  if (!key) throw new Error("RESEND_WEBHOOK_SECRET is not a whsec_ secret");
  const digest = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return `v1,${digest}`;
}

export function verifyWebhook(
  secret: string,
  headers: SvixHeaders,
  body: string,
  now: Date,
): VerifyResult {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return { ok: false, reason: "missing svix headers" };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: "bad timestamp" };
  const skew = Math.abs(now.getTime() / 1000 - Number(timestamp));
  if (skew > WEBHOOK_TOLERANCE_S) return { ok: false, reason: "timestamp out of tolerance" };
  const key = secretKey(secret);
  if (!key) return { ok: false, reason: "no secret" };
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  for (const entry of signature.split(" ")) {
    const [version, value] = entry.split(",", 2);
    if (version !== "v1" || !value) continue;
    const given = Buffer.from(value, "base64");
    if (given.length === expected.length && timingSafeEqual(given, expected)) return { ok: true };
  }
  return { ok: false, reason: "no matching signature" };
}

export interface ResendEvent {
  type: string;
  emailId: string | null;
  /** For bounces: Resend's bounce type and subtype, never the bounce message (it can quote the address). */
  detail: string | null;
}

/** Reads a verified webhook body, or null when it isn't a Resend event. */
export function parseResendEvent(body: string): ResendEvent | null {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const event = data as { type?: unknown; data?: unknown };
  if (typeof event.type !== "string") return null;
  const inner = (typeof event.data === "object" && event.data !== null ? event.data : {}) as {
    email_id?: unknown;
    bounce?: { type?: unknown; subType?: unknown };
  };
  const word = (v: unknown) =>
    typeof v === "string" ? v.replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 40) : "";
  const bounce = inner.bounce
    ? [word(inner.bounce.type), word(inner.bounce.subType)].filter(Boolean).join(" ")
    : "";
  return {
    type: event.type,
    emailId: typeof inner.email_id === "string" && inner.email_id ? inner.email_id : null,
    detail: bounce || null,
  };
}

export type EventOutcome = "delivered" | "bounced" | "ignored";

export interface EventResult {
  matched: boolean;
  outcome: EventOutcome;
  /** False when no message has this Resend email id at all (not yet saved, or not ours). */
  known: boolean;
}

/**
 * Applies an event to its message. Delivered only moves a message on from `sent`; bounced (and
 * complained) from `sent` or `delivered`. A message cancelled while it was being sent stays
 * cancelled.
 */
export async function applyResendEvent(ctx: AppContext, event: ResendEvent): Promise<EventResult> {
  const now = ctx.now();
  if (!event.emailId) return { matched: false, outcome: "ignored", known: false };
  const result = await applyTracked(ctx, event, event.emailId, now);
  if (!result) return { matched: false, outcome: "ignored", known: true };
  if (result.matched) return { ...result, known: true };
  const [row] = await ctx.sql`
    select 1 from messages where provider_message_id = ${event.emailId} limit 1
  `;
  return { ...result, known: Boolean(row) };
}

/** Applies a tracked event (delivered, bounced, complained); null for any other event type. */
async function applyTracked(
  ctx: AppContext,
  event: ResendEvent,
  emailId: string,
  now: Date,
): Promise<{ matched: boolean; outcome: EventOutcome } | null> {
  if (event.type === "email.delivered") {
    const rows = await ctx.sql`
      update messages set status = 'delivered', delivered_at = ${now}, updated_at = ${now}
      where provider_message_id = ${emailId} and status = 'sent'
      returning id
    `;
    return { matched: rows.length > 0, outcome: "delivered" };
  }
  if (event.type === "email.bounced" || event.type === "email.complained") {
    const reason =
      event.type === "email.complained"
        ? "complained"
        : `bounced${event.detail ? `: ${event.detail}` : ""}`;
    const rows = await ctx.sql`
      update messages set status = 'bounced', bounced_at = ${now}, last_error = ${reason},
        updated_at = ${now}
      where provider_message_id = ${emailId} and status in ('sent', 'delivered')
      returning id
    `;
    return { matched: rows.length > 0, outcome: "bounced" };
  }
  if (event.type === "email.delivery_delayed") {
    console.info(`[resend-webhook] delivery delayed for ${emailId}`);
  }
  return null;
}
