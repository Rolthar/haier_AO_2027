/**
 * The Vercel-only stack: uploads through our own route, images through our own route, the
 * Sydney region check, and the admin guard (Better Auth). Storage is the local fake; nothing
 * calls Vercel.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as imageRoute } from "../src/app/(site)/p/[token]/image/route.ts";
import { PUT as uploadRoute } from "../src/app/api/v1/device/photos/[id]/upload/route.ts";
import { decideAccess, evaluateAdminAccess } from "../src/lib/admin/access.ts";
import {
  createAdminAccount,
  resetAdminTwoFactor,
  setAdminPassword,
} from "../src/lib/admin/accounts.ts";
import { createAuth } from "../src/lib/admin/auth-config.ts";
import { databaseRegionProblem, loadConfig, productionConfigProblems } from "../src/lib/config.ts";
import { sha256Hex } from "../src/lib/crypto.ts";
import { removeByToken } from "../src/lib/download.ts";
import { applyPhotoCommand, completePhoto, registerPhoto } from "../src/lib/photos.ts";
import {
  createTestContext,
  createTestDb,
  fakeJpeg,
  makeDevice,
  registerRequest,
  type TestContext,
  type TestDb,
  uuid,
} from "./helpers.ts";

let db: TestDb;
let ctx: TestContext;

beforeAll(async () => {
  db = await createTestDb();
  ctx = await createTestContext(db.sql);
  // Route handlers use the process-wide context; point it at the test one.
  (globalThis as { __haierContext?: unknown }).__haierContext = ctx;
});
afterAll(async () => {
  (globalThis as { __haierContext?: unknown }).__haierContext = undefined;
  await ctx.cleanup();
  await db.close();
});

function put(url: string, body: Uint8Array, headers: Record<string, string> = {}) {
  const params = { params: Promise.resolve({ id: new URL(url).pathname.split("/").at(-2) ?? "" }) };
  return uploadRoute(
    new Request(url, {
      method: "PUT",
      body: Buffer.from(body),
      headers: { "Content-Type": "image/jpeg", ...headers },
    }),
    params,
  );
}

async function registered(email = "vs400@example.com") {
  const device = await makeDevice(db.sql, "photo");
  const file = fakeJpeg(uuid());
  const req = registerRequest(file, { email });
  const res = await registerPhoto(ctx, device, req);
  if (!res.upload) throw new Error("no upload");
  return { device, file, req, upload: res.upload };
}

describe("upload route", () => {
  it("register returns our own signed upload URL, valid for 2 hours", async () => {
    const { req, upload } = await registered();
    const url = new URL(upload.signedUrl);
    expect(url.origin).toBe("http://localhost:3000");
    expect(url.pathname).toBe(`/api/v1/device/photos/${req.photoId}/upload`);
    expect(url.searchParams.get("sig")).toMatch(/^[0-9a-f]{64}$/);
    expect(new Date(upload.expiresAt).getTime() - ctx.now().getTime()).toBe(2 * 60 * 60 * 1000);
  });

  it("stores the file with the signed URL (no device token), like the Pi", async () => {
    const { file, upload } = await registered();
    const response = await put(upload.signedUrl, file);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, stored: "created" });
    expect(await ctx.storage.getObject(upload.path)).toEqual(file);
  });

  it("the signed URL is the only way in: a device bearer token alone is refused", async () => {
    const { device, file, upload } = await registered();
    const bare = upload.signedUrl.split("?")[0] ?? "";
    expect((await put(bare, file, { Authorization: `Bearer ${device.token}` })).status).toBe(401);
  });

  it("refuses a missing, tampered, wrong-photo or expired signature", async () => {
    const { file, upload, req } = await registered();
    const bare = upload.signedUrl.split("?")[0] ?? "";
    expect((await put(bare, file)).status).toBe(401);
    const tampered = upload.signedUrl.replace(
      /sig=([0-9a-f])/,
      (_m, c) => `sig=${c === "0" ? "1" : "0"}`,
    );
    expect((await put(tampered, file)).status).toBe(401);
    const { upload: other } = await registered();
    const swapped = other.signedUrl.replace(other.signedUrl.split("/").at(-2) ?? "", req.photoId);
    expect((await put(swapped, file)).status).toBe(401);
    ctx.clock.advance(2 * 60 * 60 + 1);
    expect((await put(upload.signedUrl, file)).status).toBe(401);
    ctx.clock.advance(-(2 * 60 * 60 + 1));
  });

  it("refuses with 400 (so the Pi registers again) a file of the wrong size or hash", async () => {
    const { file, upload } = await registered();
    const bigger = new Uint8Array(file.byteLength + 1);
    const smaller = file.slice(0, file.byteLength - 1);
    const wrongHash = new Uint8Array(file);
    wrongHash[10] = (wrongHash[10] ?? 0) ^ 0xff;
    for (const body of [bigger, smaller, wrongHash]) {
      const response = await put(upload.signedUrl, body);
      expect(response.status).toBe(400);
      // The Pi reads a 400 mentioning "Duplicate" or "already exists" as success: never say so.
      expect(await response.text()).not.toMatch(/Duplicate|already exists/);
    }
    expect(await ctx.storage.getObject(upload.path)).toBeNull();
    expect((await put(upload.signedUrl, file)).status).toBe(200);
  });

  it("never overwrites: a repeat PUT is fine, a different file is refused", async () => {
    const { file, upload } = await registered();
    expect((await put(upload.signedUrl, file)).status).toBe(200);
    const repeat = await put(upload.signedUrl, file);
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toMatchObject({ stored: "exists" });
    const other = fakeJpeg("other").slice(0, file.byteLength);
    expect((await put(upload.signedUrl, other)).status).toBe(400);
    expect(await ctx.storage.getObject(upload.path)).toEqual(file);
  });

  it("complete still rejects a bad stored file, deletes it, and the Pi can upload again", async () => {
    const { device, file, req, upload } = await registered();
    const wrong = new Uint8Array(file);
    wrong[10] = (wrong[10] ?? 0) ^ 0xff;
    // A file damaged in storage (the upload route itself would refuse it).
    await ctx.storage.putObject(upload.path, wrong);
    await expect(
      completePhoto(ctx, device, req.photoId, { sha256: req.sha256, bytes: req.bytes }),
    ).rejects.toThrow(/upload it again/);
    expect(await ctx.storage.getObject(upload.path)).toBeNull();
    expect((await put(upload.signedUrl, file)).status).toBe(200);
    const done = await completePhoto(ctx, device, req.photoId, {
      sha256: sha256Hex(file),
      bytes: file.byteLength,
    });
    expect(done.status.photo).toBe("uploaded");
    // After complete, a late repeat PUT changes nothing.
    expect(await (await put(upload.signedUrl, file)).json()).toMatchObject({
      stored: "already_uploaded",
    });
  });
});

describe("image route", () => {
  async function uploaded(email: string) {
    const r = await registered(email);
    await put(r.upload.signedUrl, r.file);
    await completePhoto(ctx, r.device, r.req.photoId, { sha256: r.req.sha256, bytes: r.req.bytes });
    return r;
  }
  const get = (token: string, query = "") =>
    imageRoute(new Request(`http://localhost:3000/p/${token}/image${query}`), {
      params: Promise.resolve({ token }),
    });

  it("streams the photo for a live link, privately", async () => {
    const { file, req } = await uploaded("vs401@example.com");
    const response = await get(req.linkToken);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(file);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("content-disposition")).toMatch(/^inline/);
    const download = await get(req.linkToken, "?download=1");
    expect(download.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("404s for a revoked, deleted, expired, unknown or not-yet-uploaded link", async () => {
    const revoked = await uploaded("vs402@example.com");
    await applyPhotoCommand(ctx, { actor: "test" }, revoked.req.photoId, {
      type: "fix_email",
      idempotencyKey: uuid(),
      issuedAt: "2027-01-20T01:00:00.000Z",
      email: "vs409@example.com",
      adultConfirmed: true,
    });
    expect((await get(revoked.req.linkToken)).status).toBe(404);

    const deleted = await uploaded("vs403@example.com");
    await removeByToken(ctx, deleted.req.linkToken, "guest_delete");
    expect((await get(deleted.req.linkToken)).status).toBe(404);

    const pending = await registered("vs404@example.com");
    expect((await get(pending.req.linkToken)).status).toBe(404);
    expect((await get("AAAAAAAAAAAAAAAA")).status).toBe(404);

    const expired = await uploaded("vs405@example.com");
    expect((await get(expired.req.linkToken)).status).toBe(200);
    const saved = ctx.clock.t;
    ctx.clock.set("2027-03-01T00:00:00.000Z");
    const response = await get(expired.req.linkToken);
    ctx.clock.t = saved;
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("Sydney region check", () => {
  const sydney =
    "postgres://u:p@ep-cool-name-a1b2c3d4-pooler.ap-southeast-2.aws.neon.tech/neondb?sslmode=require";
  it("accepts a Neon host in ap-southeast-2 and refuses any other", () => {
    expect(databaseRegionProblem(sydney)).toBeNull();
    expect(
      databaseRegionProblem(
        "postgresql://u:p@ep-cool-name-a1b2c3d4.ap-southeast-2.aws.neon.tech:5432/db",
      ),
    ).toBeNull();
    // Newer Neon projects put a cell label before the region.
    expect(
      databaseRegionProblem(
        "postgres://u:p@ep-steep-mode-a1b2c3d4-pooler.c-2.ap-southeast-2.aws.neon.tech/neondb",
      ),
    ).toBeNull();
    for (const bad of [
      "postgres://u:p@ep-x-pooler.c-2.us-east-1.aws.neon.tech/neondb",
      "postgres://u:p@ep-x.evil.ap-southeast-2.aws.neon.tech/neondb",
      "postgres://u:p@ep-x-pooler.us-east-1.aws.neon.tech/neondb",
      "postgres://u:p@ap-southeast-2.evil.example.com/db",
      "postgres://u:p@ep-ap-southeast-2-x.us-east-1.aws.neon.tech/db",
      "postgres://u:p@x.ap-southeast-2.aws.neon.tech.evil.example.com/db",
      "postgres://u:p@user@evil.example.com/ep-x.ap-southeast-2.aws.neon.tech",
    ]) {
      expect(databaseRegionProblem(bad), bad).toMatch(/Sydney/);
    }
    expect(
      databaseRegionProblem(
        "postgres://u:p@ep-a.ap-southeast-2.aws.neon.tech:5432,evil.example.com:5432/db",
      ),
    ).toMatch(/single host/);
    expect(databaseRegionProblem("not a url")).toMatch(/postgres:\/\//);
    expect(databaseRegionProblem(undefined)).toMatch(/not set/);
  });

  it("applies in production only", () => {
    const usEast = "postgres://u:p@ep-x-pooler.us-east-1.aws.neon.tech/neondb";
    const problems = productionConfigProblems(
      loadConfig({ NODE_ENV: "production", DATABASE_URL: usEast }),
    );
    expect(problems.some((p) => p.includes("Sydney"))).toBe(true);
    expect(
      productionConfigProblems(loadConfig({ NODE_ENV: "development", DATABASE_URL: usEast })),
    ).toEqual([]);
    expect(
      productionConfigProblems(loadConfig({ NODE_ENV: "test", DATABASE_URL: usEast })),
    ).toEqual([]);
  });
});

describe("admin auth guard", () => {
  it("needs a session, then the allowlist, then two-factor, then the role", async () => {
    await db.sql`insert into admin_users (email, role) values ('client@example.com', 'client')`;
    expect(await evaluateAdminAccess(ctx, null)).toEqual({ ok: false, reason: "login" });
    expect(
      await evaluateAdminAccess(ctx, { email: "stranger@example.com", twoFactorEnabled: true }),
    ).toEqual({ ok: false, reason: "not_allowed" });
    expect(
      await evaluateAdminAccess(ctx, { email: "client@example.com", twoFactorEnabled: false }),
    ).toEqual({ ok: false, reason: "mfa" });
    const ok = await evaluateAdminAccess(ctx, {
      email: "Client@Example.com",
      twoFactorEnabled: true,
    });
    expect(ok).toMatchObject({
      ok: true,
      session: { email: "client@example.com", role: "client" },
    });

    expect(decideAccess({ ok: false, reason: "login" }, "client")).toMatchObject({
      ok: false,
      redirect: "/admin/login?reason=login",
      status: 401,
    });
    expect(decideAccess({ ok: false, reason: "mfa" }, "client")).toMatchObject({
      redirect: "/admin/mfa",
      status: 401,
    });
    expect(decideAccess(ok, "ops")).toMatchObject({ ok: false, status: 403 });
    expect(decideAccess(ok, "client")).toMatchObject({ ok: true });
  });

  it("a real Better Auth sign-in without two-factor is sent to set it up; disabling locks out", async () => {
    const auth = createAuth({
      sql: db.sql,
      secret: "test-secret-0123456789",
      baseURL: "http://localhost:3000",
    });
    const { created } = await createAdminAccount(db.sql, auth, "test", {
      email: "Ops.Person@example.com",
      role: "ops",
      password: "correct horse battery",
    });
    expect(created).toBe(true);
    // Sign-up is off: nobody can make an account through the public API.
    await expect(
      auth.api.signUpEmail({
        body: { email: "intruder@example.com", password: "long enough password", name: "x" },
      }),
    ).rejects.toThrow();
    await expect(
      auth.api.signInEmail({
        body: { email: "ops.person@example.com", password: "wrong password!" },
      }),
    ).rejects.toThrow();

    const signIn = await auth.api.signInEmail({
      body: { email: "ops.person@example.com", password: "correct horse battery" },
      asResponse: true,
    });
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user.email).toBe("ops.person@example.com");
    const check = await evaluateAdminAccess(ctx, {
      email: session?.user.email ?? "",
      twoFactorEnabled: Boolean(
        (session?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled,
      ),
    });
    expect(check).toEqual({ ok: false, reason: "mfa" });

    // A new password signs them out everywhere.
    await setAdminPassword(db.sql, auth, "test", "ops.person@example.com", "another long password");
    expect(await auth.api.getSession({ headers: new Headers({ cookie }) })).toBeNull();
    await resetAdminTwoFactor(db.sql, "test", "ops.person@example.com");
    const audits = await db.sql`
      select action from audit_log where target_id = 'ops.person@example.com' order by id
    `;
    expect(audits.map((a) => a.action)).toEqual([
      "admin_user.create",
      "admin_user.set_password",
      "admin_user.reset_2fa",
    ]);
  });
});
