import { PhotoRegisterResponseSchema } from "@haier/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashToken } from "../src/lib/crypto.ts";
import { resolveDownloadToken } from "../src/lib/download.ts";
import { dispatchMessages, sweepOutbox } from "../src/lib/email/outbox.ts";
import { AppError } from "../src/lib/errors.ts";
import {
  applyPhotoCommand,
  completePhoto,
  getPhotoStatuses,
  registerPhoto,
} from "../src/lib/photos.ts";
import {
  createTestContext,
  createTestDb,
  emailsFor,
  fakeJpeg,
  linkTokenOf,
  makeDevice,
  registerRequest,
  type TestContext,
  type TestDb,
  uploadPhoto,
  uuid,
} from "./helpers.ts";

let db: TestDb;
let ctx: TestContext;

beforeAll(async () => {
  db = await createTestDb();
  ctx = await createTestContext(db.sql);
});
afterAll(async () => {
  await ctx.cleanup();
  await db.close();
});

async function errorCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  return error instanceof AppError ? error.code : error;
}

function countMessages(photoId: string) {
  return db.sql<{ n: number }[]>`
    select count(*)::int as n from messages where photo_id = ${photoId}
  `.then((r) => r[0]?.n ?? 0);
}

describe("register", () => {
  it("is idempotent and returns an upload URL until the file is uploaded", async () => {
    const device = await makeDevice(db.sql, "photo");
    const file = fakeJpeg("a");
    const req = registerRequest(file);
    const first = await registerPhoto(ctx, device, req);
    const second = await registerPhoto(ctx, device, req);
    expect(PhotoRegisterResponseSchema.parse(first)).toBeTruthy();
    expect(first.status).toMatchObject({
      photo: "registered",
      delivery: "none",
      linkActive: true,
    });
    expect(first.status.emailMasked).toBe("k•••@example.com");
    expect(second.upload?.path).toBe(first.upload?.path);
    const rows = await db.sql`select id, link_token_hash from photos where id = ${req.photoId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.link_token_hash).toBe(hashToken(req.linkToken));
  });

  it("refuses the same photo id from another device", async () => {
    const a = await makeDevice(db.sql, "photo");
    const b = await makeDevice(db.sql, "photo");
    const req = registerRequest(fakeJpeg("b"));
    await registerPhoto(ctx, a, req);
    expect(await errorCode(registerPhoto(ctx, b, req))).toBe("conflict");
  });

  it("returns no upload URL once uploaded", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req } = await uploadPhoto(ctx, device);
    const again = await registerPhoto(ctx, device, req);
    expect(again.upload).toBeNull();
    expect(again.status.photo).toBe("uploaded");
  });
});

describe("complete", () => {
  it("checks that the file is there and matches", async () => {
    const device = await makeDevice(db.sql, "photo");
    const file = fakeJpeg("c");
    const req = registerRequest(file);
    const registered = await registerPhoto(ctx, device, req);
    const body = { sha256: req.sha256, bytes: req.bytes };
    expect(await errorCode(completePhoto(ctx, device, req.photoId, body))).toBe("conflict");
    await ctx.storage.putObject(registered.upload?.path ?? "", fakeJpeg("tampered"));
    expect(await errorCode(completePhoto(ctx, device, req.photoId, body))).toBe("conflict");
    expect(
      await errorCode(completePhoto(ctx, device, req.photoId, { ...body, bytes: req.bytes + 1 })),
    ).toBe("conflict");
    expect(await errorCode(completePhoto(ctx, device, uuid(), body))).toBe("not_found");
    expect(await countMessages(req.photoId)).toBe(0);
  });

  it("creates one link and one email, and repeats make no duplicates and no second email", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req, completed, file } = await uploadPhoto(ctx, device);
    expect(completed.status).toMatchObject({
      photo: "uploaded",
      delivery: "queued",
      linkActive: true,
    });
    expect(completed.dispatch).toHaveLength(1);

    const repeat = await completePhoto(ctx, device, req.photoId, {
      sha256: req.sha256,
      bytes: req.bytes,
    });
    expect(repeat.dispatch).toEqual([]);
    expect(await countMessages(req.photoId)).toBe(1);
    const links =
      await db.sql`select token_hash from download_links where photo_id = ${req.photoId}`;
    expect(links).toHaveLength(1);
    expect(links[0]?.token_hash).toBe(hashToken(req.linkToken));

    await dispatchMessages(ctx, completed.dispatch);
    await dispatchMessages(ctx, completed.dispatch);
    await sweepOutbox(ctx);
    const sent = emailsFor(ctx, completed.dispatch[0]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("kim@example.com");
    expect(sent[0]?.subject).toBe("Your Haier Performance Lab photo");
    expect(sent[0]?.text).toContain(`https://p.haierlab.com.au/${req.linkToken}`);
    expect(sent[0]?.text).toContain("until 28 February 2027");
    // The framed photo itself is attached, read from storage at send time.
    expect(sent[0]?.attachments).toHaveLength(1);
    expect(sent[0]?.attachments?.[0]?.filename).toBe("haier-performance-lab.jpg");
    expect(Buffer.from(sent[0]?.attachments?.[0]?.content ?? []).equals(Buffer.from(file))).toBe(
      true,
    );
    const [status] = await getPhotoStatuses(db.sql, [req.photoId], ctx.now());
    expect(status?.delivery).toBe("sent");
    // The plain-text token is gone from the photo row once it is in the email.
    const [row] = await db.sql`select link_token_pending from photos where id = ${req.photoId}`;
    expect(row?.link_token_pending).toBeNull();
  });

  it("refuses a photo without an email address (delivery is by email only)", async () => {
    const device = await makeDevice(db.sql, "photo");
    const req = registerRequest(fakeJpeg("no-email"), { email: undefined });
    expect(await errorCode(registerPhoto(ctx, device, req))).toBe("bad_request");
    const rows = await db.sql`select id from photos where id = ${req.photoId}`;
    expect(rows).toHaveLength(0);
  });
});

describe("fix email", () => {
  it("revokes the old link, makes a new one and queues a new email", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req, completed } = await uploadPhoto(ctx, device);
    await dispatchMessages(ctx, completed.dispatch);

    const cmd = {
      type: "fix_email" as const,
      idempotencyKey: uuid(),
      issuedAt: "2027-01-20T01:05:00.000Z",
      email: "kim.fixed@example.com",
      adultConfirmed: true as const,
    };
    const who = { actor: `device:${device.slug}`, deviceId: device.id };
    const result = await applyPhotoCommand(ctx, who, req.photoId, cmd);
    expect(result.response.result).toBe("applied");
    expect(result.response.status).toMatchObject({
      delivery: "queued",
      emailMasked: "k•••@example.com",
      linkActive: true,
    });
    expect(result.dispatch).toHaveLength(1);

    // The old token no longer opens the photo.
    expect((await resolveDownloadToken(ctx, req.linkToken)).state).toBe("revoked");

    await dispatchMessages(ctx, result.dispatch);
    const sent = ctx.email.sent.at(-1);
    expect(sent?.to).toBe("kim.fixed@example.com");
    const newToken = linkTokenOf(sent);
    expect(newToken).not.toBe(req.linkToken);
    expect((await resolveDownloadToken(ctx, newToken)).state).toBe("ready");

    const active = await db.sql`
      select count(*)::int as n from download_links where photo_id = ${req.photoId} and revoked_at is null
    `;
    expect(active[0]?.n).toBe(1);

    // Repeating the same command does nothing more.
    const again = await applyPhotoCommand(ctx, who, req.photoId, cmd);
    expect(again.response.result).toBe("duplicate");
    expect(again.dispatch).toEqual([]);
    expect(await countMessages(req.photoId)).toBe(2);
  });

  it("cancels a queued email to the wrong address", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req, completed } = await uploadPhoto(ctx, device);
    const result = await applyPhotoCommand(ctx, { actor: "admin:ops@example.com" }, req.photoId, {
      type: "fix_email",
      idempotencyKey: uuid(),
      issuedAt: "2027-01-20T01:05:00.000Z",
      email: "someone@example.co.nz",
      adultConfirmed: true,
    });
    const [old] =
      await db.sql`select status from messages where id = ${completed.dispatch[0] ?? ""}`;
    expect(old?.status).toBe("cancelled");
    expect(result.dispatch).toHaveLength(1);
  });

  it("before upload, swaps the token so complete sends the new link to the new address", async () => {
    const device = await makeDevice(db.sql, "photo");
    const file = fakeJpeg("pre");
    const req = registerRequest(file);
    const registered = await registerPhoto(ctx, device, req);
    const result = await applyPhotoCommand(
      ctx,
      { actor: `device:${device.slug}`, deviceId: device.id },
      req.photoId,
      {
        type: "fix_email",
        idempotencyKey: uuid(),
        issuedAt: "2027-01-20T01:05:00.000Z",
        email: "pre.upload@example.com",
        adultConfirmed: true,
      },
    );
    expect(result.dispatch).toEqual([]);
    expect((await resolveDownloadToken(ctx, req.linkToken)).state).toBe("revoked");

    await ctx.storage.putObject(registered.upload?.path ?? "", file);
    const completed = await completePhoto(ctx, device, req.photoId, {
      sha256: req.sha256,
      bytes: req.bytes,
    });
    await dispatchMessages(ctx, completed.dispatch);
    const sent = ctx.email.sent.at(-1);
    expect(sent?.to).toBe("pre.upload@example.com");
    const token = linkTokenOf(sent);
    expect(token).not.toBe(req.linkToken);
    expect((await resolveDownloadToken(ctx, token)).state).toBe("ready");
    expect((await resolveDownloadToken(ctx, req.linkToken)).state).toBe("revoked");
  });

  it("refuses a photo of another device", async () => {
    const a = await makeDevice(db.sql, "photo");
    const b = await makeDevice(db.sql, "photo");
    const { req } = await uploadPhoto(ctx, a);
    const code = await errorCode(
      applyPhotoCommand(ctx, { actor: "device:b", deviceId: b.id }, req.photoId, {
        type: "resend",
        idempotencyKey: uuid(),
        issuedAt: "2027-01-20T01:05:00.000Z",
      }),
    );
    expect(code).toBe("not_found");
  });
});

describe("resend", () => {
  it("sends a fresh link (the old one stops), once per idempotency key", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req, completed } = await uploadPhoto(ctx, device, { email: "resend@example.com" });
    await dispatchMessages(ctx, completed.dispatch);
    const firstToken = linkTokenOf(ctx.email.sent.at(-1));
    // The sent link (with its token) is not kept.
    const [stored] =
      await db.sql`select body from messages where id = ${completed.dispatch[0] ?? ""}`;
    expect(stored?.body).toBeNull();
    const cmd = {
      type: "resend" as const,
      idempotencyKey: uuid(),
      issuedAt: "2027-01-20T01:06:00.000Z",
    };
    const who = { actor: `device:${device.slug}`, deviceId: device.id };
    const result = await applyPhotoCommand(ctx, who, req.photoId, cmd);
    expect(result.dispatch).toHaveLength(1);
    await dispatchMessages(ctx, result.dispatch);
    const secondToken = linkTokenOf(ctx.email.sent.at(-1));
    expect(ctx.email.sent.at(-1)?.to).toBe("resend@example.com");
    expect(secondToken).not.toBe(firstToken);
    expect((await resolveDownloadToken(ctx, firstToken)).state).toBe("revoked");
    expect((await resolveDownloadToken(ctx, secondToken)).state).toBe("ready");
    const again = await applyPhotoCommand(ctx, who, req.photoId, cmd);
    expect(again.response.result).toBe("duplicate");
    expect(await countMessages(req.photoId)).toBe(2);
  });
});

describe("status", () => {
  it("returns only this device's photos", async () => {
    const a = await makeDevice(db.sql, "photo");
    const b = await makeDevice(db.sql, "photo");
    const { req } = await uploadPhoto(ctx, a);
    expect(await getPhotoStatuses(db.sql, [req.photoId], ctx.now(), a.id)).toHaveLength(1);
    expect(await getPhotoStatuses(db.sql, [req.photoId], ctx.now(), b.id)).toHaveLength(0);
  });
});
