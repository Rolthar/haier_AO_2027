/**
 * Two-step sign-in can't be skipped: "trust this device" is refused on every two-factor route, so
 * no trust cookie is ever set and every later sign-in still asks for the code.
 */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminAccount } from "../src/lib/admin/accounts.ts";
import { type Auth, createAuth } from "../src/lib/admin/auth-config.ts";
import { createTestContext, createTestDb, type TestContext, type TestDb } from "./helpers.ts";

let db: TestDb;
let ctx: TestContext;
let auth: Auth;
const BASE = "http://localhost:3000";
const PASSWORD = "correct horse battery";
const EMAIL = "trust@example.com";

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

function cookies(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

function post(path: string, body: unknown, cookie = ""): Promise<Response> {
  return auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE, cookie },
      body: JSON.stringify(body),
    }),
  );
}

describe("trust this device", () => {
  it("is refused, and the next sign-in still asks for the code", async () => {
    await createAdminAccount(db.sql, auth, "test", {
      email: EMAIL,
      role: "ops",
      password: PASSWORD,
    });

    // Set up two-step.
    const first = await post("/sign-in/email", { email: EMAIL, password: PASSWORD });
    const firstCookie = cookies(first);
    const enabled = (await (
      await post("/two-factor/enable", { password: PASSWORD }, firstCookie)
    ).json()) as { totpURI: string };
    expect(
      (await post("/two-factor/verify-totp", { code: totpFrom(enabled.totpURI) }, firstCookie))
        .status,
    ).toBe(200);

    // Sign in again: the code is asked for. Asking to trust the device is refused.
    const second = await post("/sign-in/email", { email: EMAIL, password: PASSWORD });
    expect(await second.json()).toMatchObject({ twoFactorRedirect: true });
    const pending = cookies(second);
    for (const trustDevice of [true, "yes", 1]) {
      const refused = await post(
        "/two-factor/verify-totp",
        { code: totpFrom(enabled.totpURI), trustDevice },
        pending,
      );
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ code: "TRUST_DEVICE_DISABLED" });
      expect(refused.headers.getSetCookie().join(";")).not.toContain("trust_device");
    }

    // Without it, the code works as normal and no trust cookie is set.
    const ok = await post("/two-factor/verify-totp", { code: totpFrom(enabled.totpURI) }, pending);
    expect(ok.status).toBe(200);
    expect(ok.headers.getSetCookie().join(";")).not.toContain("trust_device");

    // A third sign-in from the same browser still needs the code.
    const third = await post("/sign-in/email", { email: EMAIL, password: PASSWORD }, cookies(ok));
    expect(await third.json()).toMatchObject({ twoFactorRedirect: true });
  });
});
