import { getAppContext } from "@/lib/context.ts";
import { safeEqual } from "@/lib/crypto.ts";
import { AppError } from "@/lib/errors.ts";
import { errorResponse, json } from "@/lib/http.ts";
import { applyDeliveryReceipt } from "@/lib/sms/outbox.ts";

export const dynamic = "force-dynamic";

/** Reads a delivery receipt, which ClickSend posts as JSON or as a form. */
async function readReceipt(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  const text = await request.text();
  if (text.length > 64 * 1024) throw new AppError("bad_request", "Body too large");
  if (type.includes("application/json")) {
    const data = JSON.parse(text) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? "")]));
  }
  return Object.fromEntries(new URLSearchParams(text));
}

/**
 * ClickSend delivery receipts. The secret in the path is the only auth ClickSend supports for
 * this hook. Any well-authenticated receipt gets 200 so ClickSend doesn't retry it.
 */
export async function POST(request: Request, { params }: { params: Promise<{ secret: string }> }) {
  const { secret } = await params;
  try {
    const ctx = getAppContext();
    const expected = ctx.config.clicksendWebhookSecret;
    if (!expected || !safeEqual(secret, expected)) throw new AppError("not_found", "Not found");
    let receipt: Record<string, string>;
    try {
      receipt = await readReceipt(request);
    } catch {
      throw new AppError("bad_request", "Unreadable receipt");
    }
    const result = await applyDeliveryReceipt(ctx, {
      providerMessageId: receipt.message_id || undefined,
      reference: receipt.custom_string || undefined,
      status: receipt.status,
      detail: receipt.status_text || receipt.error_text || undefined,
    });
    return json({ ok: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
