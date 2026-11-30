import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createExportAction } from "../src/app/(site)/admin/actions.ts";
import { consumeExportLink } from "../src/lib/admin/exports.ts";
import { DEV_CONSENT_TEXTS } from "../src/lib/dev-consents.ts";
import { AppError } from "../src/lib/errors.ts";
import { registerPhoto } from "../src/lib/photos.ts";
import { kioskAppVersion } from "../src/lib/tennis.ts";
import {
  createTestContext,
  createTestDb,
  fakeJpeg,
  makeDevice,
  registerRequest,
  type TestContext,
  type TestDb,
} from "./helpers.ts";

let db: TestDb;
let ctx: TestContext;

beforeAll(async () => {
  db = await createTestDb();
  ctx = await createTestContext(db.sql, {
    nodeEnv: "development",
    adminDevBypass: true,
    supabaseUrl: undefined,
    supabaseAnonKey: undefined,
  });
  // Server actions use the process-wide context; point it at the test one.
  (globalThis as { __haierContext?: unknown }).__haierContext = ctx;
});
afterAll(async () => {
  (globalThis as { __haierContext?: unknown }).__haierContext = undefined;
  await ctx.cleanup();
  await db.close();
});

/** The Photo Pi's defaults, read from its Python config so the two can't drift apart. */
function piConsentDefaults(): { version: string; text: string } {
  const source = readFileSync(
    new URL("../../photo/src/photo_station/config.py", import.meta.url),
    "utf8",
  );
  const version = /consent_version: str = "([^"]+)"/.exec(source)?.[1];
  const block = /consent_text: str = \(\n([\s\S]*?)\n\s*\)\n/.exec(source)?.[1];
  const text = [...(block ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("");
  if (!version || !text) throw new Error("could not read the Pi's consent defaults");
  return { version, text };
}

describe("photo consent version", () => {
  it("the seeded photo consent matches the Pi's default version and wording exactly", () => {
    const pi = piConsentDefaults();
    const seeded = DEV_CONSENT_TEXTS.find((c) => c.activation === "photo");
    expect(seeded?.version).toBe(pi.version);
    expect(seeded?.body).toBe(pi.text);
  });

  it("register refuses an unknown consent version with a clear 400", async () => {
    const device = await makeDevice(db.sql, "photo");
    const req = registerRequest(fakeJpeg("v"), { consentVersion: "photo-delivery-v999" });
    const error = await registerPhoto(ctx, device, req).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(400);
    expect((error as AppError).message).toMatch(
      /unknown photo consent version "photo-delivery-v999"/,
    );
    expect(await db.sql`select id from photos where id = ${req.photoId}`).toHaveLength(0);
  });

  it("register links the seeded consent text", async () => {
    const device = await makeDevice(db.sql, "photo");
    const req = registerRequest(fakeJpeg("ok"));
    await registerPhoto(ctx, device, req);
    const [row] = await db.sql`
      select c.version from photos p join consent_texts c on c.id = p.consent_text_id
      where p.id = ${req.photoId}
    `;
    expect(row?.version).toBe("photo-delivery-v1");
  });
});

describe("CSV export from the admin form", () => {
  it("the action hands the browser an unused one-time link, which then works exactly once", async () => {
    const form = new FormData();
    form.set("dataset", "counts");
    const state = await createExportAction({ ok: false, message: null, downloadUrl: null }, form);
    expect(state.ok).toBe(true);
    expect(state.downloadUrl).toMatch(/^\/api\/admin\/export\/[0-9A-Za-z]{32}$/);
    // Nothing on the server followed it: the link is still unused for the browser.
    const [link] = await db.sql`select used_at from export_links order by created_at desc limit 1`;
    expect(link?.used_at).toBeNull();

    const token = state.downloadUrl?.split("/").pop() ?? "";
    const session = { email: ctx.config.adminDevEmail, role: "admin" as const, devBypass: true };
    const file = await consumeExportLink(ctx, session, token);
    expect(file.csv).toContain("day,activation,metric,count");
    await expect(consumeExportLink(ctx, session, token)).rejects.toThrow(/already used/);
  });

  it("rejects an unknown dataset without making a link", async () => {
    const form = new FormData();
    form.set("dataset", "everything");
    const state = await createExportAction({ ok: false, message: null, downloadUrl: null }, form);
    expect(state).toMatchObject({ ok: false, downloadUrl: null });
  });
});

describe("kiosk appVersion", () => {
  it("prefers APP_VERSION, then the commit, then the package version", () => {
    expect(kioskAppVersion({ APP_VERSION: "1.2.3", VERCEL_GIT_COMMIT_SHA: "abc" })).toBe("1.2.3");
    expect(kioskAppVersion({ VERCEL_GIT_COMMIT_SHA: "0123456789abcdef0123" })).toBe("0123456789ab");
    expect(kioskAppVersion({ HAIER_CLOUD_VERSION: "0.1.0" })).toBe("cloud-0.1.0");
    expect(kioskAppVersion({})).not.toBe("dev");
  });
});
