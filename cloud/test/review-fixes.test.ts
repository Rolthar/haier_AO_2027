import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as health } from "../src/app/api/v1/health/route.ts";
import { consumeExportLink, createExportLink } from "../src/lib/admin/exports.ts";
import {
  deleteEntry,
  listLeads,
  parsePhotoSearch,
  searchPhotoQueue,
} from "../src/lib/admin/queries.ts";
import type { AdminSession } from "../src/lib/admin/roles.ts";
import { loadConfig, productionConfigProblems } from "../src/lib/config.ts";
import { createContext } from "../src/lib/context.ts";
import { hashToken, sha256Hex } from "../src/lib/crypto.ts";
import { FakeEmailProvider } from "../src/lib/email/fake.ts";
import { recordEntries } from "../src/lib/entries.ts";
import { completePhoto, registerPhoto } from "../src/lib/photos.ts";
import { tennisKioskBase } from "../src/lib/tennis.ts";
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
  uuid,
} from "./helpers.ts";

let db: TestDb;
let ctx: TestContext;
const admin: AdminSession = { email: "lead@example.com", role: "admin", devBypass: false };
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

describe("admin: search, delete and lead datasets", () => {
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

  it("tombstones an entry: personal data gone, audited, never revived", async () => {
    const bench = await makeDevice(db.sql, "bench");
    const entry = {
      id: uuid(),
      createdAt: "2027-01-20T01:00:00.000Z",
      adultConfirmed: true as const,
      firstName: "Pat",
      email: "pat@example.com",
      consentMarketing: true as const,
      consentVersion: "tennis-marketing-2027-01",
    };
    await recordEntries(ctx, bench, { entries: [entry] });
    await deleteEntry(ctx, admin, entry.id);
    const [row] =
      await db.sql`select first_name, email, deleted_at from entries where id = ${entry.id}`;
    expect(row).toMatchObject({ first_name: null, email: null });
    expect(row?.deleted_at).not.toBeNull();
    expect((await recordEntries(ctx, bench, { entries: [entry] })).stored).toEqual([entry.id]);
    const [again] = await db.sql`select email from entries where id = ${entry.id}`;
    expect(again?.email).toBeNull();
    const [audit] = await db.sql`select actor from audit_log where action = 'entry.delete'`;
    expect(audit?.actor).toBe("admin:lead@example.com");
  });

  it("gives the client marketing leads only; prize-draw entries are admin only", async () => {
    const bench = await makeDevice(db.sql, "bench");
    const base = {
      createdAt: "2027-01-20T01:00:00.000Z",
      adultConfirmed: true as const,
      firstName: "Sam",
      consentVersion: "tennis-marketing-2027-01",
    };
    const marketingId = uuid();
    const drawOnlyId = uuid();
    await recordEntries(ctx, bench, {
      entries: [
        { ...base, id: marketingId, email: "m@example.com", consentMarketing: true },
        {
          ...base,
          id: drawOnlyId,
          email: "d@example.com",
          consentMarketing: false,
          prizeDrawEntry: true,
        },
      ],
    });
    const marketing = (await listLeads(ctx, "marketing")).map((l) => l.id);
    expect(marketing).toContain(marketingId);
    expect(marketing).not.toContain(drawOnlyId);
    expect((await listLeads(ctx, "prize_draw")).map((l) => l.id)).toContain(drawOnlyId);

    const leads = await consumeExportLink(
      ctx,
      client,
      await createExportLink(ctx, client, "leads"),
    );
    expect(leads.csv).toContain("m@example.com");
    expect(leads.csv).not.toContain("d@example.com");
    await expect(createExportLink(ctx, client, "prize_draw")).rejects.toThrow(/role/);
    await expect(createExportLink(ctx, ops, "prize_draw")).rejects.toThrow(/role/);
    const draw = await consumeExportLink(
      ctx,
      admin,
      await createExportLink(ctx, admin, "prize_draw"),
    );
    expect(draw.csv).toContain("d@example.com");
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

  it("builds the kiosk config from env and the consent_texts row", async () => {
    const config = {
      ...ctx.config,
      tennisGameUrl: "https://game.example.com/tennis/",
      tennisConsentVersion: "tennis-test-v1",
      tennisConsentNotice: "Haier collects your details to …",
      tennisConsentFullText: "Full text.\n\nSecond paragraph.",
    };
    const kioskCtx = { ...ctx, config };
    expect(await tennisKioskBase(kioskCtx)).toMatchObject({ ok: false, reason: /consent_texts/ });
    const label = "Yes, Haier Australia can email me news and offers.";
    await db.sql`
      insert into consent_texts (activation, purpose, version, sha256, body)
      values ('tennis', 'marketing', 'tennis-test-v1', ${hashToken(label)}, ${label})
    `;
    const setup = await tennisKioskBase(kioskCtx);
    expect(setup).toMatchObject({
      ok: true,
      base: {
        apiBaseUrl: "",
        gameUrl: "https://game.example.com/tennis/",
        allowedGameOrigins: ["https://game.example.com"],
        consent: { version: "tennis-test-v1", marketingLabel: label },
      },
    });
    expect(
      await tennisKioskBase({ ...ctx, config: { ...config, tennisGameUrl: undefined } }),
    ).toEqual({
      ok: false,
      reason: "TENNIS_GAME_URL is not set",
    });
  });
});
