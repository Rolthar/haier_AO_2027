import { getAppContext } from "@/lib/context.ts";
import { safeEqual } from "@/lib/crypto.ts";
import { AppError } from "@/lib/errors.ts";
import { errorResponse, json } from "@/lib/http.ts";
import { applyDeliveryReceipt } from "@/lib/sms/outbox.ts";
import { parseClickSendReceipt } from "@/lib/sms/receipt.ts";

export const dynamic = "force-dynamic";

/**
 * ClickSend delivery receipts. The secret in the path is the only auth ClickSend supports for
 * this hook, so it shows up in request-path logs (Vercel): keep log access tight, rotate it if
 * logs leak, and scrub the path if Sentry is added. Any authenticated receipt gets 200, so
 * ClickSend doesn't retry it.
 */
export async function POST(request: Request, { params }: { params: Promise<{ secret: string }> }) {
  const { secret } = await params;
  try {
    const ctx = getAppContext();
    const expected = ctx.config.clicksendWebhookSecret;
    if (!expected || !safeEqual(secret, expected)) throw new AppError("not_found", "Not found");
    const receipt = parseClickSendReceipt(
      request.headers.get("content-type"),
      await request.text(),
    );
    if (!receipt) throw new AppError("bad_request", "Unreadable receipt");
    const result = await applyDeliveryReceipt(ctx, receipt);
    return json({ ok: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
