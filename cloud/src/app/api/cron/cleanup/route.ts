import { runCleanup } from "@/lib/cleanup.ts";
import { getAppContext } from "@/lib/context.ts";
import { checkCronSecret, errorResponse, json } from "@/lib/http.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Every 15 minutes (vercel.json): delete expired and removed photos and old export links. */
export async function GET(request: Request) {
  try {
    const ctx = getAppContext();
    checkCronSecret(request, ctx.config.cronSecret);
    return json(await runCleanup(ctx));
  } catch (error) {
    return errorResponse(error);
  }
}
