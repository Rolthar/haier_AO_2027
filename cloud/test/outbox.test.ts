import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyDeliveryReceipt,
  claimDue,
  dispatchMessages,
  GIVE_UP_AFTER_S,
  receiptStatus,
  retryDelayS,
  sweepOutbox,
} from "../src/lib/sms/outbox.ts";
import {
  createTestContext,
  createTestDb,
  makeDevice,
  type TestContext,
  type TestDb,
  uploadPhoto,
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
      delivered_at: Date | null;
      provider_message_id: string | null;
    }[]
  >`select * from messages where id = ${id}`;
  if (!row) throw new Error("no message");
  return row;
}

async function queued(phone = "+61412345678") {
  const device = await makeDevice(db.sql, "photo");
  const { completed } = await uploadPhoto(ctx, device, { phoneE164: phone });
  const id = completed.dispatch[0];
  if (!id) throw new Error("no message queued");
  return id;
}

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
    ctx.sms.scripted.push(
      { ok: false, retryable: true, error: "http 503" },
      { ok: false, retryable: true, error: "http 503" },
    );
    await dispatchMessages(ctx, [id]);
    let row = await message(id);
    expect(row).toMatchObject({ status: "queued", attempts: 1, last_error: "http 503" });
    expect(row.next_attempt_at.getTime() - ctx.now().getTime()).toBe(30_000);

    // Not due yet.
    expect((await sweepOutbox(ctx)).claimed).toBe(0);
    ctx.clock.advance(30);
    expect((await sweepOutbox(ctx)).outcomes.retry).toBe(1);
    row = await message(id);
    expect(row.attempts).toBe(2);
    expect(row.next_attempt_at.getTime() - ctx.now().getTime()).toBe(60_000);

    ctx.clock.advance(60);
    const result = await sweepOutbox(ctx);
    expect(result.outcomes.sent).toBe(1);
    row = await message(id);
    expect(row).toMatchObject({
      status: "sent",
      attempts: 3,
      last_error: null,
      locked_until: null,
    });
    expect(ctx.sms.sent).toHaveLength(1);
    // Nothing left to do.
    ctx.clock.advance(3600);
    expect((await sweepOutbox(ctx)).claimed).toBe(0);
    expect(ctx.sms.sent).toHaveLength(1);
  });

  it("gives up after 24 hours", async () => {
    const id = await queued();
    for (let i = 0; i < 40; i += 1) {
      ctx.sms.scripted.push({ ok: false, retryable: true, error: "network" });
    }
    await dispatchMessages(ctx, [id]);
    for (let i = 0; i < 40; i += 1) {
      ctx.clock.advance(2 * 60 * 60);
      await sweepOutbox(ctx);
    }
    const row = await message(id);
    expect(row.status).toBe("failed");
    expect(row.last_error).toBe("network");
    // 30+60+…+3840 ≈ 2.1 h, then every 2 h: the last try is before the 24 h mark.
    expect(row.attempts).toBeGreaterThan(10);
    expect(row.attempts).toBeLessThan(GIVE_UP_AFTER_S / 3600);
  });

  it("fails at once on a permanent error", async () => {
    const id = await queued();
    ctx.sms.scripted.push({ ok: false, retryable: false, error: "clicksend: INVALID_RECIPIENT" });
    await dispatchMessages(ctx, [id]);
    expect(await message(id)).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("does not let a locked message be claimed twice (SKIP LOCKED)", async () => {
    const a = await queued("+61412000001");
    const b = await queued("+61412000002");
    const [first, second] = await Promise.all([claimDue(ctx, 1), claimDue(ctx, 1)]);
    const ids = [...(first ?? []), ...(second ?? [])].map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([a, b].sort());
    // Both are locked now, so a third sweep finds nothing.
    expect(await claimDue(ctx, 10)).toHaveLength(0);
    // After the lock expires they can be claimed again.
    ctx.clock.advance(121);
    expect(await claimDue(ctx, 10)).toHaveLength(2);
  });
});

describe("sending limits", () => {
  it("sends at most 3 per number per day", async () => {
    const ids = [await queued(), await queued(), await queued(), await queued()];
    const result = await sweepOutbox(ctx);
    expect(result.outcomes).toMatchObject({ sent: 3, limit_number: 1 });
    const statuses = await Promise.all(ids.map(message));
    expect(statuses.filter((s) => s.status === "failed")[0]?.last_error).toBe("number_daily_limit");
    // Another number is unaffected.
    const other = await queued("+61412999999");
    await dispatchMessages(ctx, [other]);
    expect((await message(other)).status).toBe("sent");
  });

  it("counts the day in Melbourne time", async () => {
    // 2027-01-20 12:59 UTC is 23:59 in Melbourne; a minute later it is the next day.
    ctx.clock.set("2027-01-20T12:30:00.000Z");
    for (let i = 0; i < 3; i += 1) await dispatchMessages(ctx, [await queued()]);
    const blocked = await queued();
    await dispatchMessages(ctx, [blocked]);
    expect((await message(blocked)).last_error).toBe("number_daily_limit");
    ctx.clock.set("2027-01-20T13:01:00.000Z");
    const next = await queued();
    await dispatchMessages(ctx, [next]);
    expect((await message(next)).status).toBe("sent");
  });

  it("pauses at the daily cap and keeps messages queued", async () => {
    ctx.config.smsDailyCap = 2;
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push(await queued(`+6141200010${i}`));
    const result = await sweepOutbox(ctx);
    expect(result.paused).toBe(true);
    expect(result.outcomes).toMatchObject({ sent: 2, paused: 2 });
    const rows = await Promise.all(ids.map(message));
    const waiting = rows.filter((r) => r.status === "queued");
    expect(waiting).toHaveLength(2);
    expect(waiting.every((r) => r.attempts === 0 && r.last_error === "daily_cap_reached")).toBe(
      true,
    );
    // Still paused later the same day.
    ctx.clock.advance(10 * 60);
    expect((await sweepOutbox(ctx)).outcomes.sent).toBe(0);
    // The next Melbourne day, sending resumes.
    ctx.clock.advance(24 * 60 * 60);
    expect((await sweepOutbox(ctx)).outcomes.sent).toBe(2);
  });

  it("only sends to allowed countries", async () => {
    const us = await queued("+12015550123");
    const nz = await queued("+64211234567");
    await dispatchMessages(ctx, [us, nz]);
    expect(await message(us)).toMatchObject({
      status: "failed",
      last_error: "country_not_allowed",
    });
    expect((await message(nz)).status).toBe("sent");
    expect(ctx.sms.sent.map((m) => m.to)).toEqual(["+64211234567"]);
  });
});

describe("delivery receipts", () => {
  it("maps ClickSend statuses", () => {
    expect(receiptStatus("Delivered")).toBe("delivered");
    expect(receiptStatus("Undelivered")).toBe("failed");
    expect(receiptStatus("Queued")).toBe("ignored");
  });

  it("marks a sent message delivered, and never moves it back", async () => {
    const id = await queued();
    await dispatchMessages(ctx, [id]);
    const { provider_message_id } = await message(id);
    const providerMessageId = provider_message_id ?? "";
    expect(await applyDeliveryReceipt(ctx, { providerMessageId, status: "Delivered" })).toEqual({
      matched: true,
      status: "delivered",
    });
    expect((await message(id)).status).toBe("delivered");
    const late = await applyDeliveryReceipt(ctx, { providerMessageId, status: "Undelivered" });
    expect(late.matched).toBe(false);
    expect((await message(id)).status).toBe("delivered");
    expect(
      (await applyDeliveryReceipt(ctx, { providerMessageId: "nope", status: "Delivered" })).matched,
    ).toBe(false);
  });
});
