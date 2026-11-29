import { getAppContext } from "@/lib/context.ts";
import { checkCronSecret, errorResponse, json } from "@/lib/http.ts";
import { sweepOutbox } from "@/lib/sms/outbox.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Every minute (vercel.json): send due SMS, with retries and the sending limits. */
export async function GET(request: Request) {
  try {
    const ctx = getAppContext();
    checkCronSecret(request, ctx.config.cronSecret);
    const result = await sweepOutbox(ctx);
    if (result.paused) console.warn("SMS sending paused: daily cap reached");
    if (result.authFailed) console.warn("SMS sending stopped: ClickSend refused our credentials");
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
