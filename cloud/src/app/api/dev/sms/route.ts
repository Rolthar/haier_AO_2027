import { getAppContext } from "@/lib/context.ts";
import type { FakeSmsProvider } from "@/lib/sms/fake.ts";

export const dynamic = "force-dynamic";

/**
 * Development only: the messages the fake SMS provider accepted since the server started, newest
 * first, so a developer can open the download link. 404 unless NODE_ENV=development and the fake
 * provider is in use. (The fake never logs bodies or tokens.)
 */
export function GET() {
  const ctx = getAppContext();
  // By name, not instanceof: the shared context may come from another route's bundle.
  if (ctx.config.nodeEnv !== "development" || ctx.sms.name !== "fake") {
    return new Response("Not found", { status: 404 });
  }
  const messages = [...(ctx.sms as FakeSmsProvider).sent].reverse().map((m) => ({
    reference: m.reference,
    to: m.to,
    body: m.body,
  }));
  return Response.json({ messages }, { headers: { "Cache-Control": "no-store" } });
}
