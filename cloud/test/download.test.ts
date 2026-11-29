import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCleanup } from "../src/lib/cleanup.ts";
import { removeByToken, resolveDownloadToken } from "../src/lib/download.ts";
import { applyPhotoCommand, purgePhoto, registerPhoto } from "../src/lib/photos.ts";
import {
  createTestContext,
  createTestDb,
  fakeJpeg,
  makeDevice,
  randomToken,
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

describe("download page token states", () => {
  it("not_found for a malformed token", async () => {
    expect(await resolveDownloadToken(ctx, "short")).toEqual({ state: "not_found" });
    expect(await resolveDownloadToken(ctx, "ab$defghijklmnop")).toEqual({ state: "not_found" });
  });

  it("pending for a well-formed token the cloud has not seen yet (still queued on the booth)", async () => {
    expect(await resolveDownloadToken(ctx, randomToken())).toEqual({ state: "pending" });
  });

  it("pending while registered but not uploaded", async () => {
    const device = await makeDevice(db.sql, "photo");
    const req = registerRequest(fakeJpeg("p"));
    await registerPhoto(ctx, device, req);
    expect(await resolveDownloadToken(ctx, req.linkToken)).toEqual({ state: "pending" });
  });

  it("ready once uploaded", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req } = await uploadPhoto(ctx, device);
    const view = await resolveDownloadToken(ctx, req.linkToken);
    expect(view).toMatchObject({ state: "ready", photoId: req.photoId });
    if (view.state !== "ready") throw new Error("not ready");
    expect(view.expiresAt.toISOString()).toBe("2027-02-28T12:59:59.000Z");
    const url = await ctx.storage.createSignedReadUrl(view.storagePath, 300);
    expect(url).toMatch(/^http:\/\/localhost:3000\/api\/dev\/storage\/read\/photos\//);
  });

  it("revoked after Fix number", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req } = await uploadPhoto(ctx, device);
    await applyPhotoCommand(ctx, { actor: "test" }, req.photoId, {
      type: "fix_number",
      idempotencyKey: uuid(),
      issuedAt: "2027-01-20T01:00:00.000Z",
      phoneE164: "+61400000111",
      adultConfirmed: true,
    });
    expect(await resolveDownloadToken(ctx, req.linkToken)).toEqual({ state: "revoked" });
  });

  it("deleted after Delete my photo, and the file is gone", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req, registered } = await uploadPhoto(ctx, device);
    const photoId = await removeByToken(ctx, req.linkToken, "guest_delete");
    expect(await resolveDownloadToken(ctx, req.linkToken)).toEqual({ state: "deleted" });
    await purgePhoto(ctx, photoId);
    expect(await ctx.storage.getObject(registered.upload?.path ?? "")).toBeNull();
    const [row] =
      await db.sql`select status, phone_e164, deleted_at from photos where id = ${photoId}`;
    expect(row).toMatchObject({ status: "deleted", phone_e164: null });
    const [msg] = await db.sql`select to_address, body from messages where photo_id = ${photoId}`;
    expect(msg).toMatchObject({ to_address: null, body: null });
    // A re-register from the Pi can't bring it back.
    const again = await registerPhoto(ctx, device, req);
    expect(again).toMatchObject({ upload: null, status: { photo: "deleted", linkActive: false } });
  });

  it("Not your photo? deletes it and flags it for ops", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req } = await uploadPhoto(ctx, device);
    const photoId = await removeByToken(ctx, req.linkToken, "not_mine");
    expect(await resolveDownloadToken(ctx, req.linkToken)).toEqual({ state: "deleted" });
    const [row] = await db.sql`select flagged_at, delete_reason from photos where id = ${photoId}`;
    expect(row?.flagged_at).not.toBeNull();
    expect(row?.delete_reason).toBe("not_mine");
    const audit = await db.sql`select actor, action from audit_log where target_id = ${photoId}`;
    expect(audit.map((a) => a.action)).toContain("photo.not_mine");
    // Removing twice is refused: the link is already revoked.
    await expect(removeByToken(ctx, req.linkToken, "guest_delete")).rejects.toThrow();
  });

  it("expired after the expiry date, and cleanup deletes the photo", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req, registered } = await uploadPhoto(ctx, device);
    ctx.clock.set("2027-03-01T00:00:00.000Z");
    expect(await resolveDownloadToken(ctx, req.linkToken)).toEqual({ state: "expired" });
    // Unknown tokens after the retention date can never arrive any more.
    expect(await resolveDownloadToken(ctx, randomToken())).toEqual({ state: "expired" });
    const result = await runCleanup(ctx);
    expect(result.photosPurged).toBeGreaterThan(0);
    expect(await ctx.storage.getObject(registered.upload?.path ?? "")).toBeNull();
    expect(await resolveDownloadToken(ctx, req.linkToken)).toEqual({ state: "expired" });
  });
});

describe("audit log", () => {
  it("is insert-only", async () => {
    await expect(db.sql`update audit_log set actor = 'x'`).rejects.toThrow(/insert-only/);
    await expect(db.sql`delete from audit_log`).rejects.toThrow(/insert-only/);
    await expect(db.sql`truncate audit_log`).rejects.toThrow(/insert-only/);
  });
});
