import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPhotoCommand } from "../src/lib/photos.ts";
import {
  claimDue,
  dispatchMessages,
  inSendWindow,
  nextSendWindow,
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
      unknown_reference: string | null;
    }[]
  >`select * from messages where id = ${id}`;
  if (!row) throw new Error("no message");
  return row;
}

async function queuedPhoto(phone = "+61412345678") {
  const device = await makeDevice(db.sql, "photo");
  const { completed, req } = await uploadPhoto(ctx, device, { phoneE164: phone });
  const id = completed.dispatch[0];
  if (!id) throw new Error("no message queued");
  return { id, photoId: req.photoId };
}

async function queued(phone = "+61412345678") {
  return (await queuedPhoto(phone)).id;
}

const fail = (kind: "retry" | "permanent" | "auth" | "duplicate", error: string) => ({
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

describe("send window", () => {
  it("is 08:00 to 21:00 in the recipient's time zone", () => {
    const melb = "Australia/Melbourne";
    expect(inSendWindow(new Date("2027-01-20T01:00:00Z"), melb, 8, 21)).toBe(true); // 12:00
    expect(inSendWindow(new Date("2027-01-20T10:30:00Z"), melb, 8, 21)).toBe(false); // 21:30
    expect(nextSendWindow(new Date("2027-01-20T10:30:00Z"), melb, 8, 21).toISOString()).toBe(
      "2027-01-20T21:00:00.000Z", // 08:00 on the 21st, Melbourne (UTC+11)
    );
  });
});

describe("sweeper", () => {
  it("retries with backoff and sends once the provider recovers", async () => {
    const id = await queued();
    ctx.sms.scripted.push(fail("retry", "http 429"), fail("retry", "http 429"));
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
    expect(ctx.sms.sent).toHaveLength(1);
    // Each attempt has its own reference.
    expect(ctx.sms.sent[0]?.reference).toBe(`${id}.3`);
    ctx.clock.advance(3600);
    expect((await sweepOutbox(ctx)).claimed).toBe(0);
    expect(ctx.sms.sent).toHaveLength(1);
  });

  it("gives up after 24 hours", async () => {
    const id = await queued();
    for (let i = 0; i < 60; i += 1) ctx.sms.scripted.push(fail("retry", "network"));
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
    ctx.sms.scripted.push(fail("permanent", "clicksend: INVALID_RECIPIENT"));
    await dispatchMessages(ctx, [id]);
    expect(await message(id)).toMatchObject({ status: "failed", attempts: 1, body: null });
  });

  it("does not let a locked message be claimed twice (SKIP LOCKED)", async () => {
    const a = await queued("+61412000001");
    const b = await queued("+61412000002");
    const [first, second] = await Promise.all([claimDue(ctx, 1), claimDue(ctx, 1)]);
    const ids = [...(first ?? []), ...(second ?? [])].map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([a, b].sort());
    expect(await claimDue(ctx, 10)).toHaveLength(0);
    ctx.clock.advance(121);
    expect(await claimDue(ctx, 10)).toHaveLength(2);
  });

  it("holds retries outside 08:00–21:00 until the next morning", async () => {
    ctx.clock.set("2027-01-20T09:55:00Z"); // 20:55 in Melbourne
    const id = await queued();
    ctx.sms.scripted.push(fail("retry", "http 429"));
    await dispatchMessages(ctx, [id]);
    ctx.clock.set("2027-01-20T10:05:00Z"); // 21:05: a retry is held
    const result = await sweepOutbox(ctx);
    expect(result.outcomes.deferred).toBe(1);
    const row = await message(id);
    expect(row.status).toBe("queued");
    expect(row.next_attempt_at.toISOString()).toBe("2027-01-20T21:00:00.000Z");
    ctx.clock.set("2027-01-20T21:00:00Z");
    expect((await sweepOutbox(ctx)).outcomes.sent).toBe(1);
  });

  it("sends a first message straight away, even late at night", async () => {
    ctx.clock.set("2027-01-20T12:30:00Z"); // 23:30 in Melbourne
    const id = await queued();
    await dispatchMessages(ctx, [id]);
    expect((await message(id)).status).toBe("sent");
  });
});

describe("lost responses", () => {
  it("looks a timed-out attempt up and does not send it twice", async () => {
    const id = await queued();
    ctx.sms.scripted.push({ timeout: true, accepted: true });
    await dispatchMessages(ctx, [id]);
    let row = await message(id);
    expect(row).toMatchObject({ status: "queued", unknown_reference: `${id}.1` });
    ctx.clock.advance(30);
    await sweepOutbox(ctx);
    row = await message(id);
    expect(row).toMatchObject({ status: "sent", unknown_reference: null });
    expect(ctx.sms.sent).toHaveLength(1);
    expect(ctx.sms.lookups).toBe(1);
  });

  it("sends again when the timed-out attempt never arrived", async () => {
    const id = await queued();
    ctx.sms.scripted.push({ timeout: true, accepted: false });
    await dispatchMessages(ctx, [id]);
    ctx.clock.advance(30);
    await sweepOutbox(ctx);
    expect((await message(id)).status).toBe("sent");
    expect(ctx.sms.sent.map((m) => m.reference)).toEqual([`${id}.2`]);
  });

  it("waits when the lookup itself fails", async () => {
    const id = await queued();
    ctx.sms.scripted.push({ timeout: true, accepted: false });
    await dispatchMessages(ctx, [id]);
    ctx.sms.lookupError = "history http 503";
    ctx.clock.advance(30);
    await sweepOutbox(ctx);
    expect(await message(id)).toMatchObject({
      status: "queued",
      last_error: "lookup: history http 503",
    });
    expect(ctx.sms.sent).toHaveLength(0);
  });

  it("treats DUPLICATE_MESSAGE as already sent", async () => {
    const id = await queued();
    ctx.sms.scripted.push(fail("duplicate", "clicksend: DUPLICATE_MESSAGE"));
    await dispatchMessages(ctx, [id]);
    expect((await message(id)).status).toBe("sent");
  });

  it("never marks a message sent that Fix number cancelled while it was in flight", async () => {
    const { id, photoId } = await queuedPhoto();
    let fixed: string[] = [];
    // Fix number lands while the provider call is in flight.
    ctx.sms.beforeSend = async () => {
      ctx.sms.beforeSend = null;
      const result = await applyPhotoCommand(ctx, { actor: "test" }, photoId, {
        type: "fix_number",
        idempotencyKey: uuid(),
        issuedAt: "2027-01-20T01:00:00.000Z",
        phoneE164: "+61400000999",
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
  it("sends at most 3 per number per day", async () => {
    const ids = [await queued(), await queued(), await queued(), await queued()];
    const result = await sweepOutbox(ctx);
    expect(result.outcomes).toMatchObject({ sent: 3, limit_number: 1 });
    const statuses = await Promise.all(ids.map(message));
    expect(statuses.filter((s) => s.status === "failed")[0]?.last_error).toBe("number_daily_limit");
    const other = await queued("+61412999999");
    await dispatchMessages(ctx, [other]);
    expect((await message(other)).status).toBe("sent");
  });

  it("counts the day in Melbourne time", async () => {
    ctx.clock.set("2027-01-20T12:30:00.000Z"); // 23:30 in Melbourne
    for (let i = 0; i < 3; i += 1) await dispatchMessages(ctx, [await queued()]);
    const blocked = await queued();
    await dispatchMessages(ctx, [blocked]);
    expect((await message(blocked)).last_error).toBe("number_daily_limit");
    ctx.clock.set("2027-01-20T13:01:00.000Z"); // 00:01 the next day
    const next = await queued();
    await dispatchMessages(ctx, [next]);
    expect((await message(next)).status).toBe("sent");
  });

  it("pauses at the daily cap, alerts ops once an hour, and resumes next morning", async () => {
    ctx.config.smsDailyCap = 2;
    ctx.config.opsAlertPhone = "+61400000000";
    ctx.clock.set("2027-01-20T09:00:00Z"); // 20:00 in Melbourne
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push(await queued(`+6141200010${i}`));
    const result = await sweepOutbox(ctx);
    expect(result.paused).toBe(true);
    expect(result.outcomes).toMatchObject({ sent: 2, paused: 2 });
    const waiting = (await Promise.all(ids.map(message))).filter((r) => r.status === "queued");
    expect(waiting).toHaveLength(2);
    expect(waiting.every((r) => r.attempts === 0 && r.last_error === "daily_cap_reached")).toBe(
      true,
    );

    // One alert SMS to ops, not one per sweep.
    const alerts = () => ctx.sms.sent.filter((m) => m.to === "+61400000000");
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]?.body).toMatch(/daily cap of 2/);
    ctx.clock.advance(10 * 60);
    await sweepOutbox(ctx);
    expect(alerts()).toHaveLength(1);

    // At 08:00 the next morning (21:00 UTC) the new day's cap is free.
    ctx.clock.set("2027-01-20T21:00:00Z");
    expect((await sweepOutbox(ctx)).outcomes.sent).toBe(2);
  });

  it("fails paused messages that pass their give-up time", async () => {
    ctx.config.smsDailyCap = 0;
    const id = await queued();
    await dispatchMessages(ctx, [id]);
    expect((await message(id)).status).toBe("queued");
    ctx.clock.advance(25 * 60 * 60);
    await sweepOutbox(ctx);
    expect(await message(id)).toMatchObject({ status: "failed", last_error: "daily_cap_reached" });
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

describe("ClickSend 401", () => {
  it("stops the sweep, keeps messages queued and alerts ops", async () => {
    ctx.config.opsAlertPhone = "+61400000000";
    const a = await queued("+61412000001");
    const b = await queued("+61412000002");
    // The alert SMS goes through the same (failing) provider.
    ctx.sms.scripted.push(fail("auth", "http 401"), fail("auth", "http 401"));
    const result = await sweepOutbox(ctx);
    expect(result.authFailed).toBe(true);
    expect(result.outcomes.auth_failed).toBe(1);
    const rows = await Promise.all([a, b].map(message));
    expect(rows.every((r) => r.status === "queued")).toBe(true);
    expect(rows.filter((r) => r.attempts === 1)).toHaveLength(1);
    const [alert] = await db.sql`select kind, sms_attempted, error from ops_alerts`;
    expect(alert).toMatchObject({
      kind: "sms_auth_failed",
      sms_attempted: true,
      error: "http 401",
    });
  });
});
