import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as health } from "../src/app/api/v1/health/route.ts";
import { consumeExportLink, createExportLink } from "../src/lib/admin/exports.ts";
import { parsePhotoSearch, searchPhotoQueue } from "../src/lib/admin/queries.ts";
import type { AdminSession } from "../src/lib/admin/roles.ts";
import { loadConfig, productionConfigProblems } from "../src/lib/config.ts";
import { createContext } from "../src/lib/context.ts";
import { sha256Hex } from "../src/lib/crypto.ts";
import { FakeEmailProvider } from "../src/lib/email/fake.ts";
import { completePhoto, registerPhoto } from "../src/lib/photos.ts";
import { playHeaders } from "../src/proxy.ts";
import {
  createTestContext,
  createTestDb,
  fakeJpeg,
  makeDevice,
  registerRequest,
  type TestContext,
  type TestDb,
  uploadPhoto,
} from "./helpers.ts";

let db: TestDb;
let ctx: TestContext;
const ops: AdminSession = { email: "ops@example.com", role: "ops", devBypass: false };
const client: AdminSession = { email: "haier@example.com", role: "client", devBypass: false };

beforeAll(async () => {
  db = await createTestDb();
  ctx = await createTestContext(db.sql);
});
afterAll(async () => {
  await ctx.cleanup();
  await db.close();
});

// ------------------------------------------------------------------------------------------

describe("production misconfiguration", () => {
  it("refuses fakes in production", () => {
    const fakes = loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x" });
    expect(productionConfigProblems(fakes)).toEqual(
      expect.arrayContaining([
        "EMAIL_PROVIDER must be resend",
        "RESEND_API_KEY and EMAIL_FROM are required",
        "RESEND_WEBHOOK_SECRET (whsec_…) is required",
        "STORAGE_DRIVER must be vercel-blob",
        "BLOB_READ_WRITE_TOKEN is required",
        "BETTER_AUTH_SECRET must be at least 32 characters",
        "UPLOAD_SIGNING_SECRET must be at least 32 characters",
        "APP_BASE_URL must be set to the https:// admin origin",
        "CRON_SECRET is required",
      ]),
    );
    expect(() => createContext({ config: fakes, sql: db.sql })).toThrow(/Server misconfigured/);
    const good = loadConfig({
      NODE_ENV: "production",
      DATABASE_URL:
        "postgres://u:p@ep-cool-name-a1b2c3d4-pooler.ap-southeast-2.aws.neon.tech/neondb?sslmode=require",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_test",
      EMAIL_FROM: "Haier Performance Lab <photos@example.com.au>",
      RESEND_WEBHOOK_SECRET: "whsec_dGVzdA==",
      STORAGE_DRIVER: "vercel-blob",
      BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_x",
      BETTER_AUTH_SECRET: "b".repeat(32),
      UPLOAD_SIGNING_SECRET: "u".repeat(32),
      APP_BASE_URL: "https://admin.example.com.au",
      CRON_SECRET: "c",
    });
    expect(productionConfigProblems(good)).toEqual([]);
    expect(productionConfigProblems(loadConfig({ NODE_ENV: "development" }))).toEqual([]);
  });

  it("the fake provider logs the idempotency key only, never the address, content or token", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fake = new FakeEmailProvider({ log: true });
    await fake.send({
      to: "kim.secret@example.com",
      subject: "s",
      text: "secret https://p.x/AbCdEfGhIjKlMnOp",
      html: "<p>secret https://p.x/AbCdEfGhIjKlMnOp</p>",
      idempotencyKey: "photo-email/id-1",
    });
    const logged = info.mock.calls.flat().join(" ");
    info.mockRestore();
    expect(logged).toContain("photo-email/id-1");
    expect(logged).not.toContain("AbCdEfGhIjKlMnOp");
    expect(logged).not.toContain("kim.secret");
  });
});

describe("storage", () => {
  it("deletes a bad upload so the Pi can upload again (uploads never overwrite)", async () => {
    const device = await makeDevice(db.sql, "photo");
    const file = fakeJpeg("good");
    const reg = registerRequest(file);
    const registered = await registerPhoto(ctx, device, reg);
    const path = registered.upload?.path ?? "";
    await ctx.storage.putObject(path, fakeJpeg("truncated"));
    await expect(
      completePhoto(ctx, device, reg.photoId, { sha256: reg.sha256, bytes: reg.bytes }),
    ).rejects.toThrow(/upload it again/);
    expect(await ctx.storage.getObject(path)).toBeNull();
    await ctx.storage.putObject(path, file);
    const done = await completePhoto(ctx, device, reg.photoId, {
      sha256: sha256Hex(file),
      bytes: file.byteLength,
    });
    expect(done.status.photo).toBe("uploaded");
  });
});

describe("admin: search and export datasets", () => {
  it("finds photos by full email address, masked, and audits the search", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req: photo } = await uploadPhoto(ctx, device, { email: "searchme@example.com" });
    expect(parsePhotoSearch("  SearchMe@Example.com ")).toEqual({ email: "searchme@example.com" });
    expect(parsePhotoSearch("searchme")).toBeNull();

    const full = await searchPhotoQueue(ctx, ops, { email: "searchme@example.com" });
    expect(full.map((r) => r.id)).toEqual([photo.photoId]);
    expect(full[0]?.emailMasked).toBe("s•••@example.com");
    expect(await searchPhotoQueue(ctx, ops, { email: "searchyou@example.com" })).toEqual([]);

    const audits = await db.sql`select detail from audit_log where action = 'photo.search'`;
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain("search");
  });

  it("lets the client export counts only, never addresses; delivery is ops and up", async () => {
    const device = await makeDevice(db.sql, "photo");
    await uploadPhoto(ctx, device, { email: "counted@example.com" });
    const counts = await consumeExportLink(
      ctx,
      client,
      await createExportLink(ctx, client, "counts"),
    );
    expect(counts.csv).toContain("photos_with_email");
    expect(counts.csv).not.toContain("counted@example.com");
    await expect(createExportLink(ctx, client, "delivery")).rejects.toThrow(/role/);
    const delivery = await consumeExportLink(
      ctx,
      ops,
      await createExportLink(ctx, ops, "delivery"),
    );
    expect(delivery.csv).not.toContain("counted@example.com");
  });
});

describe("/play and health", () => {
  it("health answers 200 {ok:true} with no-store", async () => {
    const response = health();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends no-referrer, no-store and a CSP for the game origin on /play", () => {
    expect(playHeaders("https://game.example.com/tennis/index.html")).toMatchObject({
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "frame-src https://game.example.com; connect-src 'self' https://game.example.com",
    });
    expect(playHeaders(undefined)["Content-Security-Policy"]).toBe(
      "frame-src 'none'; connect-src 'self'",
    );
  });
});
