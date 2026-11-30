import { getAppContext } from "@/lib/context.ts";
import {
  applyResendEvent,
  parseResendEvent,
  verifyWebhook,
  WEBHOOK_EARLY_RETRY_S,
  WEBHOOK_MAX_BYTES,
} from "@/lib/email/webhook.ts";
import { AppError } from "@/lib/errors.ts";
import { errorResponse, json } from "@/lib/http.ts";

export const dynamic = "force-dynamic";

/**
 * Resend webhooks (delivered, bounced, complained). The Svix signature is the only auth: no
 * secret in the URL, so nothing secret shows in request logs. A verified event gets 200, so
 * Resend doesn't retry it, except a delivered or bounced event for an email id not saved yet
 * that is under `WEBHOOK_EARLY_RETRY_S` old: that gets 409 so it is retried once the send result
 * is stored. An unsigned or badly signed one gets 401.
 */
export async function POST(request: Request) {
  try {
    const ctx = getAppContext();
    const secret = ctx.config.resendWebhookSecret;
    if (!secret) throw new AppError("not_found", "Not found");
    const body = await request.text();
    const timestamp = request.headers.get("svix-timestamp");
    if (body.length > WEBHOOK_MAX_BYTES) throw new AppError("bad_request", "Body too large");
    const verified = verifyWebhook(
      secret,
      {
        id: request.headers.get("svix-id"),
        timestamp,
        signature: request.headers.get("svix-signature"),
      },
      body,
      ctx.now(),
    );
    if (!verified.ok) throw new AppError("unauthorized", "Bad webhook signature");
    const event = parseResendEvent(body);
    if (!event) throw new AppError("bad_request", "Unreadable event");
    const result = await applyResendEvent(ctx, event);
    const ageS = ctx.now().getTime() / 1000 - Number(timestamp);
    if (result.outcome !== "ignored" && !result.known && ageS < WEBHOOK_EARLY_RETRY_S) {
      return json({ ok: false, retry: true, ...result }, 409);
    }
    return json({ ok: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
