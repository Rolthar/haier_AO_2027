import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimDue, dispatchMessages, retryDelayS, sweepOutbox } from "../src/lib/email/outbox.ts";
import { applyPhotoCommand } from "../src/lib/photos.ts";
import {
  createTestContext,
  createTestDb,
  emailsFor,
  makeDevice,
  type TestContext,
  type TestDb,
  uploadPhoto,
  uuid,
} from "./helpers.ts";

// A fresh database per test: the sweeper works on the whole outbox.
let db: TestDb;
let ctx: TestContext;

beforeEach(async () => {
  db = await createTestDb();
  ctx = await createTestContext(db.sql);
});
afterEach(async () => {
  await ctx.cleanup();
  await db.close();
});

async function message(id: string) {
  const [row] = await db.sql<
    {
      status: string;
      attempts: number;
      next_attempt_at: Date;
      last_error: string | null;
      locked_until: Date | null;
      sent_at: Date | null;
      body: string | null;
      provider_message_id: string | null;
    }[]
  >`select * from messages where id = ${id}`;
  if (!row) throw new Error("no message");
  return row;
}

async function queuedPhoto(email = "kim@example.com") {
  const device = await makeDevice(db.sql, "photo");
  const { completed, req } = await uploadPhoto(ctx, device, { email });
  const id = completed.dispatch[0];
  if (!id) throw new Error("no message queued");
  return { id, photoId: req.photoId };
}

async function queued(email = "kim@example.com") {
  return (await queuedPhoto(email)).id;
}

const fail = (kind: "retry" | "permanent" | "auth", error: string) => ({
  ok: false as const,
  kind,
  error,
});

describe("retryDelayS", () => {
  it("backs off from 30 s, doubling, up to 2 h", () => {
    expect([1, 2, 3, 4, 5].map(retryDelayS)).toEqual([30, 60, 120, 240, 480]);
    expect(retryDelayS(8)).toBe(3840);
    expect(retryDelayS(9)).toBe(7200);
    expect(retryDelayS(30)).toBe(7200);
  });
});

describe("sweeper", () => {
  it("retries with backoff and sends once the provider recovers", async () => {
    const id = await queued();
    ctx.email.scripted.push(fail("retry", "http 429"), fail("retry", "http 429"));
    await dispatchMessages(ctx, [id]);
    let row = await message(id);
    expect(row).toMatchObject({ status: "queued", attempts: 1, last_error: "http 429" });
    expect(row.next_attempt_at.getTime() - ctx.now().getTime()).toBe(30_000);

    expect((await sweepOutbox(ctx)).claimed).toBe(0);
    ctx.clock.advance(30);
    expect((await sweepOutbox(ctx)).outcomes.retry).toBe(1);
    row = await message(id);
    expect(row.attempts).toBe(2);
    expect(row.next_attempt_at.getTime() - ctx.now().getTime()).toBe(60_000);

    ctx.clock.advance(60);
    expect((await sweepOutbox(ctx)).outcomes.sent).toBe(1);
    row = await message(id);
    expect(row).toMatchObject({
      status: "sent",
      attempts: 3,
      last_error: null,
      locked_until: null,
    });
    // The body holds the link token: cleared once sent.
    expect(row.body).toBeNull();
    expect(emailsFor(ctx, id)).toHaveLength(1);
    expect(ctx.email.calls).toBe(3);
    ctx.clock.advance(3600);
    expect((await sweepOutbox(ctx)).claimed).toBe(0);
    expect(ctx.email.sent).toHaveLength(1);
  });

  it("gives up after 24 hours", async () => {
    const id = await queued();
    for (let i = 0; i < 60; i += 1) ctx.email.scripted.push(fail("retry", "network"));
    await dispatchMessages(ctx, [id]);
    for (let i = 0; i < 40; i += 1) {
      ctx.clock.advance(60 * 60);
      await sweepOutbox(ctx);
    }
    const row = await message(id);
    expect(row.status).toBe("failed");
    expect(row.body).toBeNull();
    expect(row.attempts).toBeGreaterThan(3);
  });

  it("fails at once on a permanent error", async () => {
    const id = await queued();
    ctx.email.scripted.push(fail("permanent", "http 422 validation_error"));
    await dispatchMessages(ctx, [id]);
    expect(await message(id)).toMatchObject({ status: "failed", attempts: 1, body: null });
  });

  it("does not let a locked message be claimed twice (SKIP LOCKED)", async () => {
    const a = await queued("a@example.com");
    const b = await queued("b@example.com");
    const [first, second] = await Promise.all([claimDue(ctx, 1), claimDue(ctx, 1)]);
    const ids = [...(first ?? []), ...(second ?? [])].map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([a, b].sort());
    expect(await claimDue(ctx, 10)).toHaveLength(0);
    ctx.clock.advance(121);
    expect(await claimDue(ctx, 10)).toHaveLength(2);
  });

  it("sends at any hour (no send window for email)", async () => {
    ctx.clock.set("2027-01-20T16:30:00Z"); // 03:30 in Melbourne
    const id = await queued();
    ctx.email.scripted.push(fail("retry", "http 503"));
    await dispatchMessages(ctx, [id]);
    ctx.clock.advance(30);
    expect((await sweepOutbox(ctx)).outcomes.sent).toBe(1);
  });

  it("retries a read error from storage, and fails a message whose photo file is gone", async () => {
    const { id } = await queuedPhoto();
    const original = ctx.storage.getObject.bind(ctx.storage);
    ctx.storage.getObject = async () => {
      throw new Error("blob store unavailable");
    };
    await dispatchMessages(ctx, [id]);
    expect(await message(id)).toMatchObject({ status: "queued", attempts: 1 });
    expect((await message(id)).last_error).toMatch(/^storage: /);
    ctx.storage.getObject = async () => null;
    ctx.clock.advance(30);
    await sweepOutbox(ctx);
    expect(await message(id)).toMatchObject({ status: "failed", last_error: "photo_missing" });
    ctx.storage.getObject = original;
    expect(ctx.email.sent).toHaveLength(0);
  });
});

describe("lost responses", () => {
  it("retries a timed-out attempt with the same idempotency key, so one email goes out", async () => {
    const id = await queued();
    ctx.email.scripted.push({ timeout: true, accepted: true });
    await dispatchMessages(ctx, [id]);
    let row = await message(id);
    expect(row).toMatchObject({ status: "queued", attempts: 1 });
    ctx.clock.advance(30);
    await sweepOutbox(ctx);
    row = await message(id);
    expect(row.status).toBe("sent");
    // Two calls with one key: the provider kept the first and answered the repeat with it.
    expect(ctx.email.calls).toBe(2);
    expect(emailsFor(ctx, id)).toHaveLength(1);
    expect(row.provider_message_id).toBe(emailsFor(ctx, id)[0]?.providerMessageId);
  });

  it("sends when the timed-out attempt never arrived", async () => {
    const id = await queued();
    ctx.email.scripted.push({ timeout: true, accepted: false });
    await dispatchMessages(ctx, [id]);
    ctx.clock.advance(30);
    await sweepOutbox(ctx);
    expect((await message(id)).status).toBe("sent");
    expect(emailsFor(ctx, id)).toHaveLength(1);
  });

  it("never marks a message sent that Fix email cancelled while it was in flight", async () => {
    const { id, photoId } = await queuedPhoto();
    let fixed: string[] = [];
    // Fix email lands while the provider call is in flight.
    ctx.email.beforeSend = async () => {
      ctx.email.beforeSend = null;
      const result = await applyPhotoCommand(ctx, { actor: "test" }, photoId, {
        type: "fix_email",
        idempotencyKey: uuid(),
        issuedAt: "2027-01-20T01:00:00.000Z",
        email: "fixed@example.com",
        adultConfirmed: true,
      });
      fixed = result.dispatch;
    };
    await dispatchMessages(ctx, [id]);
    const old = await message(id);
    expect(old.status).toBe("cancelled");
    expect(old.sent_at).not.toBeNull(); // it did go out, and counts toward the limits
    expect(fixed).toHaveLength(1);
    expect((await message(fixed[0] ?? "")).status).toBe("queued");
  });
});

describe("sending limits", () => {
  it("sends at most 3 per address per day", async () => {
    const ids = [await queued(), await queued(), await queued(), await queued()];
    const result = await sweepOutbox(ctx);
    expect(result.outcomes).toMatchObject({ sent: 3, limit_address: 1 });
    const statuses = await Promise.all(ids.map(message));
    expect(statuses.filter((s) => s.status === "failed")[0]?.last_error).toBe(
      "address_daily_limit",
    );
    const other = await queued("someone.else@example.com");
    await dispatchMessages(ctx, [other]);
    expect((await message(other)).status).toBe("sent");
  });

  it("counts the day in Melbourne time", async () => {
    ctx.clock.set("2027-01-20T12:30:00.000Z"); // 23:30 in Melbourne
    for (let i = 0; i < 3; i += 1) await dispatchMessages(ctx, [await queued()]);
    const blocked = await queued();
    await dispatchMessages(ctx, [blocked]);
    expect((await message(blocked)).last_error).toBe("address_daily_limit");
    ctx.clock.set("2027-01-20T13:01:00.000Z"); // 00:01 the next day
    const next = await queued();
    await dispatchMessages(ctx, [next]);
    expect((await message(next)).status).toBe("sent");
  });

  it("pauses at the daily cap, alerts ops by email once an hour, and resumes next day", async () => {
    ctx.config.emailDailyCap = 2;
    ctx.config.opsAlertEmail = "ops@example.com";
    ctx.clock.set("2027-01-20T09:00:00Z"); // 20:00 in Melbourne
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push(await queued(`guest${i}@example.com`));
    const result = await sweepOutbox(ctx);
    expect(result.paused).toBe(true);
    expect(result.outcomes).toMatchObject({ sent: 2, paused: 2 });
    const waiting = (await Promise.all(ids.map(message))).filter((r) => r.status === "queued");
    expect(waiting).toHaveLength(2);
    expect(waiting.every((r) => r.attempts === 0 && r.last_error === "daily_cap_reached")).toBe(
      true,
    );

    // One alert email to ops, not one per sweep, and no photo attached.
    const alerts = () => ctx.email.sent.filter((m) => m.to === "ops@example.com");
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]?.text).toMatch(/daily cap of 2/);
    expect(alerts()[0]?.attachments ?? []).toHaveLength(0);
    ctx.clock.advance(10 * 60);
    await sweepOutbox(ctx);
    expect(alerts()).toHaveLength(1);
    const [alert] = await db.sql`select kind, email_attempted, sent_at from ops_alerts`;
    expect(alert).toMatchObject({ kind: "email_paused", email_attempted: true });
    expect(alert?.sent_at).not.toBeNull();

    // Midnight in Melbourne (13:00 UTC): the new day's cap is free.
    ctx.clock.set("2027-01-20T13:05:00Z");
    expect((await sweepOutbox(ctx)).outcomes.sent).toBe(2);
  });

  it("fails paused messages that pass their give-up time", async () => {
    ctx.config.emailDailyCap = 0;
    const id = await queued();
    await dispatchMessages(ctx, [id]);
    expect((await message(id)).status).toBe("queued");
    ctx.clock.advance(25 * 60 * 60);
    await sweepOutbox(ctx);
    expect(await message(id)).toMatchObject({ status: "failed", last_error: "daily_cap_reached" });
  });
});

describe("Resend 401/403", () => {
  it("stops the sweep, keeps messages queued and alerts ops", async () => {
    ctx.config.opsAlertEmail = "ops@example.com";
    const a = await queued("a@example.com");
    const b = await queued("b@example.com");
    // The alert email goes through the same (failing) provider.
    ctx.email.scripted.push(fail("auth", "http 401"), fail("auth", "http 401"));
    const result = await sweepOutbox(ctx);
    expect(result.authFailed).toBe(true);
    expect(result.outcomes.auth_failed).toBe(1);
    const rows = await Promise.all([a, b].map(message));
    expect(rows.every((r) => r.status === "queued")).toBe(true);
    expect(rows.filter((r) => r.attempts === 1)).toHaveLength(1);
    const [alert] = await db.sql`select kind, email_attempted, error from ops_alerts`;
    expect(alert).toMatchObject({
      kind: "email_auth_failed",
      email_attempted: true,
      error: "http 401",
    });
  });
});
