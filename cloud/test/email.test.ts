import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as webhookRoute } from "../src/app/api/webhooks/resend/route.ts";
import { loadConfig } from "../src/lib/config.ts";
import { createEmailProvider } from "../src/lib/context.ts";
import { resolveDownloadToken } from "../src/lib/download.ts";
import { buildPhotoEmail, downloadUrl, formatExpiryDate } from "../src/lib/email/message.ts";
import { dispatchMessages, sweepOutbox } from "../src/lib/email/outbox.ts";
import { RESEND_SEND_URL, ResendProvider } from "../src/lib/email/resend.ts";
import type { EmailSendRequest } from "../src/lib/email/types.ts";
import {
  applyResendEvent,
  parseResendEvent,
  signWebhook,
  verifyWebhook,
} from "../src/lib/email/webhook.ts";
import { applyPhotoCommand, getPhotoStatuses } from "../src/lib/photos.ts";
import {
  createTestContext,
  createTestDb,
  emailsFor,
  linkTokenOf,
  makeDevice,
  type TestContext,
  type TestDb,
  uploadPhoto,
  uuid,
} from "./helpers.ts";

const WEBHOOK_SECRET = `whsec_${Buffer.from("a test signing key, 24b+").toString("base64")}`;

let db: TestDb;
let ctx: TestContext;

beforeAll(async () => {
  db = await createTestDb();
  ctx = await createTestContext(db.sql, { resendWebhookSecret: WEBHOOK_SECRET });
  // Route handlers use the process-wide context; point it at the test one.
  (globalThis as { __haierContext?: unknown }).__haierContext = ctx;
});
afterAll(async () => {
  (globalThis as { __haierContext?: unknown }).__haierContext = undefined;
  await ctx.cleanup();
  await db.close();
});

// ------------------------------------------------------------------------------------------
// Resend provider (stubbed fetch: nothing leaves the process)

const request: EmailSendRequest = {
  to: "kim@example.com",
  subject: "Your Haier Performance Lab photo",
  html: "<p>hi</p>",
  text: "hi",
  attachments: [{ filename: "haier-performance-lab.jpg", content: new Uint8Array([1, 2, 3]) }],
  idempotencyKey: "photo-email/0b8a1f0e-0000-4000-8000-000000000000",
  tags: [{ name: "kind", value: "photo" }],
};

function resend(answer: () => Response | Promise<Response>, replyTo?: string) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const provider = new ResendProvider({
    apiKey: "re_test_key",
    from: "Haier Performance Lab <photos@example.com.au>",
    replyTo,
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      return answer();
    },
  });
  return { provider, calls };
}

const errorBody = (status: number, name: string) =>
  new Response(JSON.stringify({ statusCode: status, name, message: "kim@example.com is bad" }), {
    status,
  });

describe("Resend provider", () => {
  it("posts the documented request shape", async () => {
    const { provider, calls } = resend(
      () => new Response(JSON.stringify({ id: "re-1" }), { status: 200 }),
      "Haier <help@example.com.au>",
    );
    expect(await provider.send(request)).toEqual({ ok: true, providerMessageId: "re-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(RESEND_SEND_URL);
    expect(RESEND_SEND_URL).toBe("https://api.resend.com/emails");
    const init = calls[0]?.init;
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      Authorization: "Bearer re_test_key",
      "Content-Type": "application/json",
      "Idempotency-Key": "photo-email/0b8a1f0e-0000-4000-8000-000000000000",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      from: "Haier Performance Lab <photos@example.com.au>",
      to: ["kim@example.com"],
      subject: "Your Haier Performance Lab photo",
      html: "<p>hi</p>",
      text: "hi",
      reply_to: "Haier <help@example.com.au>",
      attachments: [{ filename: "haier-performance-lab.jpg", content: "AQID" }],
      tags: [{ name: "kind", value: "photo" }],
    });
    // No reply_to unless configured.
    const plain = resend(() => new Response(JSON.stringify({ id: "re-2" })));
    await plain.provider.send(request);
    expect(JSON.parse(String(plain.calls[0]?.init?.body))).not.toHaveProperty("reply_to");
  });

  it("maps failures: retry, auth, permanent", async () => {
    const kind = async (answer: () => Response | Promise<Response>) => {
      const result = await resend(answer).provider.send(request);
      return result.ok ? "ok" : result.kind;
    };
    expect(await kind(() => errorBody(429, "rate_limit_exceeded"))).toBe("retry");
    expect(await kind(() => errorBody(500, "internal_server_error"))).toBe("retry");
    expect(await kind(() => new Response("bad gateway", { status: 502 }))).toBe("retry");
    expect(await kind(() => errorBody(401, "missing_api_key"))).toBe("auth");
    expect(await kind(() => errorBody(403, "invalid_api_key"))).toBe("auth");
    expect(await kind(() => errorBody(422, "validation_error"))).toBe("permanent");
    expect(await kind(() => errorBody(400, "invalid_attachment"))).toBe("permanent");
    expect(await kind(() => errorBody(409, "concurrent_idempotent_requests"))).toBe("retry");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await kind(() => errorBody(409, "invalid_idempotent_request"))).toBe("permanent");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    // A 200 without an id is not proof of sending: retry (the key makes it safe).
    expect(await kind(() => new Response("{}", { status: 200 }))).toBe("retry");
  });

  it("retries network errors and timeouts (the idempotency key makes it safe)", async () => {
    const timeout = resend(() => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    expect(await timeout.provider.send(request)).toEqual({
      ok: false,
      kind: "retry",
      error: "network: TimeoutError",
    });
    const dns = resend(() => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    });
    expect(await dns.provider.send(request)).toMatchObject({ ok: false, kind: "retry" });
  });

  it("never puts Resend's error message (which can quote the address) in the error", async () => {
    const result = await resend(() => errorBody(422, "validation_error")).provider.send(request);
    expect(result).toEqual({ ok: false, kind: "permanent", error: "http 422 validation_error" });
  });
});

describe("email provider choice", () => {
  it("is the fake by default and outside production, even when Resend is asked for", () => {
    expect(createEmailProvider(loadConfig({}), {}).name).toBe("fake");
    const asked = loadConfig({
      NODE_ENV: "development",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_x",
      EMAIL_FROM: "Haier <photos@example.com.au>",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(createEmailProvider(asked, { VITEST: "1" }).name).toBe("fake");
    expect(createEmailProvider({ ...asked, nodeEnv: "production" }, { VITEST: "1" }).name).toBe(
      "fake",
    );
    warn.mockRestore();
    expect(createEmailProvider({ ...asked, nodeEnv: "production" }, {}).name).toBe("resend");
  });
});

// ------------------------------------------------------------------------------------------
// The photo email

describe("photo email content", () => {
  const expiry = new Date("2027-02-28T23:59:59+11:00");

  it("is factual: Haier, the link, the date, privacy and Not your photo, and no attachment", () => {
    const url = downloadUrl("https://p.haierlab.com.au/", "Ab3dE9xQAb3dE9xQ");
    expect(url).toBe("https://p.haierlab.com.au/Ab3dE9xQAb3dE9xQ");
    const email = buildPhotoEmail({
      url,
      expiresAt: expiry,
      privacyPolicyUrl: "https://www.haier.com.au/privacy/",
    });
    expect(email.subject).toBe("Your Haier Performance Lab photo");
    expect(email.html).toContain('src="https://p.haierlab.com.au/haier-ao-lockup.png"');
    for (const part of [email.text, email.html]) {
      expect(part).toContain("Haier Australia");
      expect(part).not.toContain("attached");
      expect(part).toContain(url);
      expect(part).toContain("28 February 2027");
      expect(part).toContain("Australian Open");
      expect(part).toContain("https://www.haier.com.au/privacy/");
      expect(part).toMatch(/Not your photo\?/);
      expect(part).not.toMatch(/offer|unsubscribe|subscribe|discount|promotion/i);
    }
  });

  it("escapes everything it puts in the HTML", () => {
    const email = buildPhotoEmail({
      url: 'https://p.example.com/"><script>x</script>',
      expiresAt: expiry,
      privacyPolicyUrl: "https://www.haier.com.au/privacy/?a=1&b=<2>",
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&quot;&gt;&lt;script&gt;");
    expect(email.html).toContain("a=1&amp;b=&lt;2&gt;");
  });

  it("refuses a non-http link, so bad config is caught when queueing", () => {
    expect(() =>
      buildPhotoEmail({
        url: "javascript:alert(1)",
        expiresAt: expiry,
        privacyPolicyUrl: "https://www.haier.com.au/privacy/",
      }),
    ).toThrow(/http/);
  });

  it("formats the date in Melbourne time", () => {
    expect(formatExpiryDate(expiry)).toBe("28 February 2027");
    expect(formatExpiryDate(new Date("2027-02-28T13:30:00Z"))).toBe("1 March 2027");
  });
});

// ------------------------------------------------------------------------------------------
// Webhook signatures (Svix)

describe("webhook signature", () => {
  const now = new Date("2027-01-20T01:00:00Z");
  const ts = String(Math.floor(now.getTime() / 1000));
  const body = JSON.stringify({ type: "email.delivered", data: { email_id: "re-1" } });
  const headers = (signature: string, timestamp = ts) => ({
    id: "msg_2abc",
    timestamp,
    signature,
  });

  it("accepts a valid signature, also among several", () => {
    const sig = signWebhook(WEBHOOK_SECRET, "msg_2abc", ts, body);
    expect(verifyWebhook(WEBHOOK_SECRET, headers(sig), body, now)).toEqual({ ok: true });
    expect(verifyWebhook(WEBHOOK_SECRET, headers(`v1,AAAA ${sig} v2,BBBB`), body, now)).toEqual({
      ok: true,
    });
  });

  it("matches Svix's own algorithm: HMAC-SHA256 over id.timestamp.body with the decoded key", async () => {
    const { createHmac } = await import("node:crypto");
    const key = Buffer.from(WEBHOOK_SECRET.slice("whsec_".length), "base64");
    const expected = createHmac("sha256", key).update(`msg_2abc.${ts}.${body}`).digest("base64");
    expect(signWebhook(WEBHOOK_SECRET, "msg_2abc", ts, body)).toBe(`v1,${expected}`);
  });

  it("rejects a tampered body, a wrong secret, an old timestamp and missing headers", () => {
    const sig = signWebhook(WEBHOOK_SECRET, "msg_2abc", ts, body);
    expect(verifyWebhook(WEBHOOK_SECRET, headers(sig), body.replace("re-1", "re-2"), now).ok).toBe(
      false,
    );
    const other = `whsec_${Buffer.from("another key entirely!!").toString("base64")}`;
    expect(verifyWebhook(other, headers(sig), body, now).ok).toBe(false);
    const oldTs = String(Number(ts) - 6 * 60);
    const oldSig = signWebhook(WEBHOOK_SECRET, "msg_2abc", oldTs, body);
    expect(verifyWebhook(WEBHOOK_SECRET, headers(oldSig, oldTs), body, now)).toEqual({
      ok: false,
      reason: "timestamp out of tolerance",
    });
    const futureTs = String(Number(ts) + 6 * 60);
    const futureSig = signWebhook(WEBHOOK_SECRET, "msg_2abc", futureTs, body);
    expect(verifyWebhook(WEBHOOK_SECRET, headers(futureSig, futureTs), body, now).ok).toBe(false);
    expect(
      verifyWebhook(WEBHOOK_SECRET, { id: null, timestamp: ts, signature: sig }, body, now).ok,
    ).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------
// Webhook events end to end

function post(body: string, signature?: string, timestamp?: string) {
  const ts = timestamp ?? String(Math.floor(ctx.now().getTime() / 1000));
  const sig = signature ?? signWebhook(WEBHOOK_SECRET, "msg_test", ts, body);
  return webhookRoute(
    new Request("http://localhost:3000/api/webhooks/resend", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "svix-id": "msg_test",
        "svix-timestamp": ts,
        "svix-signature": sig,
      },
    }),
  );
}

async function sentPhoto(email: string) {
  const device = await makeDevice(db.sql, "photo");
  const { req, completed } = await uploadPhoto(ctx, device, { email });
  const id = completed.dispatch[0] ?? "";
  await dispatchMessages(ctx, [id]);
  const [row] = await db.sql<{ provider_message_id: string }[]>`
    select provider_message_id from messages where id = ${id}
  `;
  return { device, req, id, emailId: row?.provider_message_id ?? "" };
}

const event = (type: string, emailId: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type,
    created_at: "2027-01-20T01:00:05.000Z",
    data: { email_id: emailId, to: ["hidden@example.com"], ...extra },
  });

describe("webhook events", () => {
  it("refuses an unsigned or badly signed request with 401", async () => {
    const body = event("email.delivered", "re-x");
    expect((await post(body, "v1,AAAA")).status).toBe(401);
    expect((await post(body, undefined, "1000")).status).toBe(401);
  });

  it("delivered moves a sent message to delivered", async () => {
    const { req, id, emailId } = await sentPhoto("delivered@example.com");
    const response = await post(event("email.delivered", emailId));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      matched: true,
      outcome: "delivered",
      known: true,
    });
    const [row] = await db.sql`select status, delivered_at from messages where id = ${id}`;
    expect(row?.status).toBe("delivered");
    const [status] = await getPhotoStatuses(db.sql, [req.photoId], ctx.now());
    expect(status?.delivery).toBe("delivered");
  });

  it("asks for a retry when an event beats the saved send result, then accepts it", async () => {
    const early = await post(event("email.delivered", "re-not-saved-yet"));
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ retry: true, known: false });

    // Svix retries; by then the send result is stored and the event applies.
    const { id, emailId } = await sentPhoto("early@example.com");
    await db.sql`update messages set provider_message_id = null where id = ${id}`;
    expect((await post(event("email.delivered", emailId))).status).toBe(409);
    await db.sql`update messages set provider_message_id = ${emailId} where id = ${id}`;
    const retried = await post(event("email.delivered", emailId));
    expect(retried.status).toBe(200);
    const [row] = await db.sql`select status from messages where id = ${id}`;
    expect(row?.status).toBe("delivered");
  });

  it("accepts an old event for an email that isn't ours (ops alerts) with 200", async () => {
    const old = String(Math.floor(ctx.now().getTime() / 1000) - 3 * 60);
    const response = await post(event("email.delivered", "re-ops-alert"), undefined, old);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ matched: false, known: false });
  });

  it("ignores delivery_delayed and unknown events with 200", async () => {
    const { id, emailId } = await sentPhoto("delayed@example.com");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    for (const type of ["email.delivery_delayed", "email.opened", "contact.created"]) {
      const response = await post(event(type, emailId));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ outcome: "ignored" });
    }
    expect(info.mock.calls.flat().join(" ")).not.toContain("delayed@example.com");
    info.mockRestore();
    const [row] = await db.sql`select status from messages where id = ${id}`;
    expect(row?.status).toBe("sent");
  });

  it("complained counts as bounced, even after delivered", async () => {
    const { id, emailId } = await sentPhoto("complainer@example.com");
    await applyResendEvent(ctx, { type: "email.delivered", emailId, detail: null });
    await post(event("email.complained", emailId));
    const [row] = await db.sql`select status, last_error from messages where id = ${id}`;
    expect(row).toMatchObject({ status: "bounced", last_error: "complained" });
  });

  it("bounce → bounced → Fix email → a new email to the new address, old link revoked", async () => {
    const { device, req, id, emailId } = await sentPhoto("typo@gmial.com");
    const firstToken = linkTokenOf(emailsFor(ctx, id)[0]);
    const response = await post(
      event("email.bounced", emailId, {
        bounce: { type: "Permanent", subType: "General", message: "typo@gmial.com unknown" },
      }),
    );
    expect(await response.json()).toEqual({
      ok: true,
      matched: true,
      outcome: "bounced",
      known: true,
    });
    const [row] =
      await db.sql`select status, bounced_at, last_error from messages where id = ${id}`;
    expect(row).toMatchObject({ status: "bounced", last_error: "bounced: Permanent General" });
    expect(row?.bounced_at).not.toBeNull();
    // The bounce message (which quotes the address) is not kept.
    expect(JSON.stringify(row)).not.toContain("gmial");
    let [status] = await getPhotoStatuses(db.sql, [req.photoId], ctx.now(), device.id);
    expect(status).toMatchObject({ delivery: "bounced", emailMasked: "t•••@gmial.com" });

    // A late "delivered" can't undo the bounce.
    await post(event("email.delivered", emailId));
    expect((await db.sql`select status from messages where id = ${id}`)[0]?.status).toBe("bounced");

    const fixed = await applyPhotoCommand(
      ctx,
      { actor: `device:${device.slug}`, deviceId: device.id },
      req.photoId,
      {
        type: "fix_email",
        idempotencyKey: uuid(),
        issuedAt: "2027-01-20T01:10:00.000Z",
        email: "typo@gmail.com",
        adultConfirmed: true,
      },
    );
    expect(fixed.response.status).toMatchObject({
      delivery: "queued",
      emailMasked: "t•••@gmail.com",
    });
    await dispatchMessages(ctx, fixed.dispatch);
    const resent = emailsFor(ctx, fixed.dispatch[0]);
    expect(resent).toHaveLength(1);
    expect(resent[0]?.to).toBe("typo@gmail.com");
    expect(resent[0]?.attachments ?? []).toHaveLength(0);
    const newToken = linkTokenOf(resent[0]);
    expect(newToken).not.toBe(firstToken);
    expect((await resolveDownloadToken(ctx, firstToken)).state).toBe("revoked");
    expect((await resolveDownloadToken(ctx, newToken)).state).toBe("ready");
    const [revoked] = await db.sql`
      select revoke_reason from download_links where photo_id = ${req.photoId} and revoked_at is not null
    `;
    expect(revoked?.revoke_reason).toBe("fix_email");
    [status] = await getPhotoStatuses(db.sql, [req.photoId], ctx.now());
    expect(status?.delivery).toBe("sent");
    // The sweeper has nothing left to send.
    expect((await sweepOutbox(ctx)).claimed).toBe(0);
  });

  it("parses only Resend-shaped events", () => {
    expect(parseResendEvent("not json")).toBeNull();
    expect(parseResendEvent("[]")).toBeNull();
    expect(parseResendEvent(JSON.stringify({ data: {} }))).toBeNull();
    expect(parseResendEvent(event("email.delivered", "re-9"))).toEqual({
      type: "email.delivered",
      emailId: "re-9",
      detail: null,
    });
  });
});
