import { getAppContext } from "@/lib/context.ts";
import type { FakeEmailProvider } from "@/lib/email/fake.ts";

export const dynamic = "force-dynamic";

/**
 * Development only: the emails the fake provider accepted since the server started, newest
 * first, so a developer can read them and open the download link. 404 unless
 * NODE_ENV=development and the fake provider is in use. (The fake never logs addresses, content
 * or tokens.) Add `?html=<index>` to see one email's HTML, as a mail app would show it.
 */
export function GET(request: Request) {
  const ctx = getAppContext();
  // By name, not instanceof: the shared context may come from another route's bundle.
  if (ctx.config.nodeEnv !== "development" || ctx.email.name !== "fake") {
    return new Response("Not found", { status: 404 });
  }
  const sent = [...(ctx.email as FakeEmailProvider).sent].reverse();
  const index = new URL(request.url).searchParams.get("html");
  if (index !== null) {
    const email = sent[Number(index)];
    if (!email) return new Response("Not found", { status: 404 });
    return new Response(email.html, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  const emails = sent.map((m) => ({
    idempotencyKey: m.idempotencyKey,
    to: m.to,
    subject: m.subject,
    text: m.text,
    attachments: (m.attachments ?? []).map((a) => ({
      filename: a.filename,
      bytes: a.content.byteLength,
    })),
  }));
  return Response.json({ emails }, { headers: { "Cache-Control": "no-store" } });
}
