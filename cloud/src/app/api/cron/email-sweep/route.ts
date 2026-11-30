import { getAppContext } from "@/lib/context.ts";
import { sweepOutbox } from "@/lib/email/outbox.ts";
import { checkCronSecret, errorResponse, json } from "@/lib/http.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Every minute (vercel.json): send due emails, with retries and the sending limits. */
export async function GET(request: Request) {
  try {
    const ctx = getAppContext();
    checkCronSecret(request, ctx.config.cronSecret);
    const result = await sweepOutbox(ctx);
    if (result.paused) console.warn("Email sending paused: daily cap reached");
    if (result.authFailed) console.warn("Email sending stopped: Resend refused our API key");
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
