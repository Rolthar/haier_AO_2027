/**
 * Admin sessions with real Better Auth on PGlite: a completed TOTP check leaves one session,
 * inactive admins get no session, backup codes are off, and rate limits live in Postgres.
 */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminAccount } from "../src/lib/admin/accounts.ts";
import { type Auth, createAuth } from "../src/lib/admin/auth-config.ts";
import { loadConfig, productionConfigProblems } from "../src/lib/config.ts";
import { createTestContext, createTestDb, type TestContext, type TestDb } from "./helpers.ts";

let db: TestDb;
let ctx: TestContext;
let auth: Auth;
const BASE = "http://localhost:3000";
const PASSWORD = "correct horse battery";

beforeAll(async () => {
  db = await createTestDb();
  ctx = await createTestContext(db.sql);
  auth = createAuth({ sql: db.sql, secret: "x".repeat(32), baseURL: BASE });
});
afterAll(async () => {
  await ctx.cleanup();
  await db.close();
});

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits) from an otpauth:// URI, as an authenticator app does. */
function totpFrom(uri: string): string {
  const secret = new URL(uri).searchParams.get("secret") ?? "";
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "").toUpperCase()) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  }
  const key = Buffer.from(
    Array.from({ length: Math.floor(bits.length / 8) }, (_, i) =>
      Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2),
    ),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = (h[h.length - 1] ?? 0) & 15;
  const n =
    (((h[o] ?? 0) & 127) << 24) |
    ((h[o + 1] ?? 0) << 16) |
    ((h[o + 2] ?? 0) << 8) |
    (h[o + 3] ?? 0);
  return String(n % 1_000_000).padStart(6, "0");
}

function cookieOf(response: Response): Headers {
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return new Headers({ cookie });
}

async function signIn(email: string, password = PASSWORD) {
  const response = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  return { response, headers: cookieOf(response) };
}

async function sessionUser(headers: Headers) {
  const result = await auth.api.getSession({ headers });
  return (result?.user as { email: string; twoFactorEnabled?: boolean } | undefined) ?? null;
}

describe("admin sessions", () => {
  it("setting up two-step signs out a parallel password-only session", async () => {
    await createAdminAccount(db.sql, auth, "test", {
      email: "a@example.com",
      role: "ops",
      password: PASSWORD,
    });
    const laptop = await signIn("a@example.com");
    const other = await signIn("a@example.com");
    expect(await sessionUser(laptop.headers)).not.toBeNull();
    expect(await sessionUser(other.headers)).not.toBeNull();

    const enabled = (await auth.api.enableTwoFactor({
      body: { password: PASSWORD },
      headers: laptop.headers,
    })) as { totpURI: string };
    const verified = await auth.api.verifyTOTP({
      body: { code: totpFrom(enabled.totpURI) },
      headers: laptop.headers,
      asResponse: true,
    });
    expect(verified.status).toBe(200);

    const fresh = cookieOf(verified);
    expect((await sessionUser(fresh))?.twoFactorEnabled).toBe(true);
    // The other password-only session, and the one that was replaced, are gone.
    expect(await sessionUser(other.headers)).toBeNull();
    expect(await sessionUser(laptop.headers)).toBeNull();
    const [count] = await db.sql<{ n: number }[]>`
      select count(*)::int as n from auth_sessions s join auth_users u on u.id = s."userId"
      where u.email = 'a@example.com'
    `;
    expect(count?.n).toBe(1);

    // Signing in again now needs the code: no session from the password alone.
    const again = await signIn("a@example.com");
    const body = (await again.response.json()) as { twoFactorRedirect?: boolean };
    expect(body.twoFactorRedirect).toBe(true);
    expect(await sessionUser(again.headers)).toBeNull();
  });

  it("refuses a session to an admin who is disabled or not on the allowlist", async () => {
    await createAdminAccount(db.sql, auth, "test", {
      email: "b@example.com",
      role: "client",
      password: PASSWORD,
    });
    expect((await signIn("b@example.com")).response.status).toBe(200);
    await db.sql`update admin_users set disabled_at = now() where email = 'b@example.com'`;
    const refused = await signIn("b@example.com");
    expect(refused.response.status).toBe(401);
    expect(await refused.response.json()).toMatchObject({ code: "FAILED_TO_CREATE_SESSION" });
    expect(refused.response.headers.getSetCookie()).toEqual([]);
    await db.sql`delete from admin_users where email = 'b@example.com'`;
    expect((await signIn("b@example.com")).response.status).toBe(401);
  });

  it("backup codes are switched off", async () => {
    for (const path of ["/two-factor/verify-backup-code", "/two-factor/generate-backup-codes"]) {
      const response = await auth.handler(
        new Request(`${BASE}/api/auth${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: BASE },
          body: JSON.stringify({ code: "abc", password: PASSWORD }),
        }),
      );
      expect(response.status).toBe(404);
    }
    // The secret and codes the plugin keeps are encrypted, not plain text.
    const [row] = await db.sql<{ secret: string; backupCodes: string }[]>`
      select secret, "backupCodes" from auth_two_factors limit 1
    `;
    expect(row?.backupCodes).not.toMatch(/^\[/);
  });

  it("rate limits are counted in Postgres (shared by every Vercel instance)", async () => {
    const limited = createAuth({
      sql: db.sql,
      secret: "x".repeat(32),
      baseURL: BASE,
      rateLimitEnabled: true,
    });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const response = await limited.handler(
        new Request(`${BASE}/api/auth/sign-in/email`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: BASE,
            "x-forwarded-for": "203.0.113.7",
          },
          body: JSON.stringify({ email: "nobody@example.com", password: "wrong password!" }),
        }),
      );
      statuses.push(response.status);
    }
    expect(statuses).toContain(429);
    const [row] = await db.sql<{ n: number }[]>`select count(*)::int as n from auth_rate_limits`;
    expect(row?.n).toBeGreaterThan(0);
  });
});

describe("production secrets and origin", () => {
  it("requires long, separate secrets and an https APP_BASE_URL", () => {
    const base = {
      NODE_ENV: "production",
      DATABASE_URL: "postgres://u:p@ep-a-pooler.ap-southeast-2.aws.neon.tech/neondb",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_test",
      EMAIL_FROM: "Haier Performance Lab <photos@example.com.au>",
      RESEND_WEBHOOK_SECRET: "whsec_dGVzdA==",
      STORAGE_DRIVER: "vercel-blob",
      BLOB_READ_WRITE_TOKEN: "t",
      CRON_SECRET: "c",
      BETTER_AUTH_SECRET: "b".repeat(32),
      UPLOAD_SIGNING_SECRET: "u".repeat(32),
      APP_BASE_URL: "https://admin.example.com.au",
    };
    expect(productionConfigProblems(loadConfig(base))).toEqual([]);
    expect(
      productionConfigProblems(loadConfig({ ...base, BETTER_AUTH_SECRET: "short" })),
    ).toContain("BETTER_AUTH_SECRET must be at least 32 characters");
    expect(
      productionConfigProblems(loadConfig({ ...base, UPLOAD_SIGNING_SECRET: undefined })),
    ).toContain("UPLOAD_SIGNING_SECRET must be at least 32 characters");
    for (const appBaseUrl of [undefined, "http://admin.example.com.au"]) {
      expect(productionConfigProblems(loadConfig({ ...base, APP_BASE_URL: appBaseUrl }))).toContain(
        "APP_BASE_URL must be set to the https:// admin origin",
      );
    }
  });
});
