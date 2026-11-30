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
import { recordEntries } from "../src/lib/entries.ts";
import { completePhoto, registerPhoto } from "../src/lib/photos.ts";
import { ClickSendProvider } from "../src/lib/sms/clicksend.ts";
import { FakeSmsProvider } from "../src/lib/sms/fake.ts";
import { applyDeliveryReceipt, dispatchMessages, receiptStatus } from "../src/lib/sms/outbox.ts";
import { parseClickSendReceipt } from "../src/lib/sms/receipt.ts";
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
// ClickSend provider (stubbed fetch: nothing leaves the process)

function clicksend(answer: (url: string) => Response | Promise<Response>) {
  return new ClickSendProvider({
    username: "user",
    apiKey: "key",
    from: "+61400000000",
    fetch: async (url) => answer(String(url)),
  });
}
const req = { to: "+61412345678", body: "hi", reference: "r.1" };
const sendJson = (status: string) =>
  new Response(JSON.stringify({ data: { messages: [{ status, message_id: "m-1" }] } }));

describe("ClickSend outcomes", () => {
  it("maps HTTP and per-message statuses", async () => {
    expect(await clicksend(() => sendJson("SUCCESS")).send(req)).toEqual({
      ok: true,
      providerMessageId: "m-1",
    });
    const kind = async (r: () => Response | Promise<Response>) => {
      const result = await clicksend(r).send(req);
      return result.ok ? "ok" : result.kind;
    };
    expect(await kind(() => new Response("{}", { status: 401 }))).toBe("auth");
    expect(await kind(() => new Response("{}", { status: 429 }))).toBe("retry");
    expect(await kind(() => new Response("{}", { status: 503 }))).toBe("unknown");
    expect(await kind(() => sendJson("DUPLICATE_MESSAGE"))).toBe("duplicate");
    expect(await kind(() => sendJson("INVALID_RECIPIENT"))).toBe("permanent");
    expect(await kind(() => sendJson("INSUFFICIENT_CREDIT"))).toBe("retry");
  });

  it("treats a timeout as unknown, and a DNS failure as safe to retry", async () => {
    const timeout = clicksend(() => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    expect(await timeout.send(req)).toMatchObject({ ok: false, kind: "unknown" });
    const dns = clicksend(() => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    });
    expect(await dns.send(req)).toMatchObject({ ok: false, kind: "retry" });
  });

  it("looks a reference up in the SMS history by exact custom_string", async () => {
    const urls: string[] = [];
    const provider = clicksend((url) => {
      urls.push(url);
      return new Response(
        JSON.stringify({
          data: {
            data: [
              { message_id: "other", custom_string: "r.10" },
              { message_id: "m-7", custom_string: "r.1" },
            ],
          },
        }),
      );
    });
    expect(await provider.lookup("r.1", new Date("2027-01-20T01:00:00Z"))).toEqual({
      found: true,
      providerMessageId: "m-7",
    });
    expect(urls[0]).toContain("/v3/sms/history?");
    expect(urls[0]).toContain("q=custom_string%3Ar.1");
    expect(await provider.lookup("r.2", new Date())).toEqual({ found: false });
    const down = clicksend(() => new Response("{}", { status: 500 }));
    expect(await down.lookup("r.1", new Date())).toEqual({ error: "history http 500" });
  });
});

// ------------------------------------------------------------------------------------------
// Delivery receipts, modelled on ClickSend's documented receipt push fields

const FORM_DELIVERED =
  "timestamp_send=1768870000&timestamp=1768870012&message_id=MSG-1&status=Delivered" +
  "&status_code=201&status_text=Success%3A+Message+received+on+handset.&error_code=&error_text=" +
  "&custom_string=CUSTOM&user_id=1234&subaccount_id=5678&message_type=sms";
const JSON_UNDELIVERED = {
  timestamp_send: "1768870000",
  timestamp: "1768870100",
  message_id: "MSG-2",
  status: "Undelivered",
  status_code: "301",
  status_text: "Failed: Message failed to deliver.",
  error_code: "",
  error_text: "",
  custom_string: "CUSTOM",
  user_id: "1234",
  subaccount_id: "5678",
  message_type: "sms",
};

describe("delivery receipts", () => {
  it("parses form and JSON receipts", () => {
    expect(parseClickSendReceipt("application/x-www-form-urlencoded", FORM_DELIVERED)).toEqual({
      providerMessageId: "MSG-1",
      reference: "CUSTOM",
      status: "Delivered",
      statusCode: "201",
      statusText: "Success: Message received on handset.",
      errorText: undefined,
    });
    expect(
      parseClickSendReceipt("application/json", JSON.stringify(JSON_UNDELIVERED))?.statusCode,
    ).toBe("301");
    expect(parseClickSendReceipt("application/json", "not json")).toBeNull();
  });

  it("maps status, then status_code, then status_text", () => {
    expect(receiptStatus({ status: "Delivered" })).toBe("delivered");
    expect(receiptStatus({ status: "Undelivered" })).toBe("failed");
    expect(receiptStatus({ statusCode: "201" })).toBe("delivered");
    expect(receiptStatus({ statusCode: "301" })).toBe("failed");
    expect(receiptStatus({ statusText: "Success: Message received on handset." })).toBe(
      "delivered",
    );
    expect(receiptStatus({ statusText: "Failed: Message failed to deliver." })).toBe("failed");
    expect(receiptStatus({ status: "Sent", statusCode: "200" })).toBe("ignored");
  });

  it("matches a receipt by provider id or by our per-attempt custom_string", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { completed } = await uploadPhoto(ctx, device, { phoneE164: "+61400100200" });
    const id = completed.dispatch[0] ?? "";
    await dispatchMessages(ctx, [id]);
    const [{ provider_message_id }] = (await db.sql`
      select provider_message_id from messages where id = ${id}
    `) as unknown as [{ provider_message_id: string }];
    const form = FORM_DELIVERED.replace("MSG-1", provider_message_id).replace("CUSTOM", `${id}.1`);
    const receipt = parseClickSendReceipt("application/x-www-form-urlencoded", form);
    expect(await applyDeliveryReceipt(ctx, receipt ?? {})).toEqual({
      matched: true,
      status: "delivered",
    });

    const second = await uploadPhoto(ctx, device, { phoneE164: "+61400100201" });
    const id2 = second.completed.dispatch[0] ?? "";
    await dispatchMessages(ctx, [id2]);
    const failed = parseClickSendReceipt(
      "application/json",
      JSON.stringify({ ...JSON_UNDELIVERED, message_id: "", custom_string: `${id2}.1` }),
    );
    expect(await applyDeliveryReceipt(ctx, failed ?? {})).toMatchObject({ matched: true });
    const [row] = await db.sql`select status, last_error from messages where id = ${id2}`;
    expect(row).toMatchObject({ status: "failed" });
    expect(row?.last_error).toContain("301");
  });
});

// ------------------------------------------------------------------------------------------

describe("production misconfiguration", () => {
  it("refuses fakes in production", () => {
    const fakes = loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x" });
    expect(productionConfigProblems(fakes)).toEqual(
      expect.arrayContaining([
        "SMS_PROVIDER must be clicksend",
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
      SMS_PROVIDER: "clicksend",
      CLICKSEND_USERNAME: "u",
      CLICKSEND_API_KEY: "k",
      CLICKSEND_FROM: "+61400000000",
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

  it("the fake provider logs the reference only, never the number, body or token", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fake = new FakeSmsProvider({ log: true });
    await fake.send({
      to: "+61412345678",
      body: "secret https://p.x/AbCdEfGhIjKlMnOp",
      reference: "id.1",
    });
    const logged = info.mock.calls.flat().join(" ");
    info.mockRestore();
    expect(logged).toContain("id.1");
    expect(logged).not.toContain("AbCdEfGhIjKlMnOp");
    expect(logged).not.toContain("412");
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
  it("finds photos by full number or last 3 digits, masked, and audits the search", async () => {
    const device = await makeDevice(db.sql, "photo");
    const { req: photo } = await uploadPhoto(ctx, device, { phoneE164: "+61411222987" });
    expect(parsePhotoSearch("0411 222 987")).toEqual({ phoneE164: "+61411222987" });
    expect(parsePhotoSearch("987")).toEqual({ last3: "987" });
    expect(parsePhotoSearch("98")).toBeNull();

    const full = await searchPhotoQueue(ctx, ops, { phoneE164: "+61411222987" });
    expect(full.map((r) => r.id)).toEqual([photo.photoId]);
    expect(full[0]?.phoneMasked).toBe("+61 4•• ••• 987");
    const last3 = await searchPhotoQueue(ctx, ops, { last3: "987" });
    expect(last3.map((r) => r.id)).toContain(photo.photoId);
    expect(await searchPhotoQueue(ctx, ops, { phoneE164: "+61411222988" })).toEqual([]);

    const audits = await db.sql`select detail from audit_log where action = 'photo.search'`;
    expect(audits).toHaveLength(3);
    expect(JSON.stringify(audits)).not.toContain("222");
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
