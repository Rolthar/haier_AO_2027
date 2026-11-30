/**
 * `pnpm --filter @haier/cloud admin:create -- --email you@example.com [--role admin]`
 *
 * Creates an admin login (the first one, or any other) without the web UI: an `admin_users`
 * row with the role, plus a Better Auth email-and-password account. The password comes from
 * ADMIN_PASSWORD, or a random one is made and printed once. The person sets up their
 * authenticator app on first sign-in. An existing login only gets its role updated.
 *
 * Needs DATABASE_URL, BETTER_AUTH_SECRET and APP_BASE_URL. For production, pass them inline on
 * the command line (never write production secrets into .env.local or a file on a laptop):
 *   DATABASE_URL='…' BETTER_AUTH_SECRET='…' APP_BASE_URL=https://admin.<domain> \
 *     pnpm --filter @haier/cloud admin:create -- --email you@example.com
 */
import { parseArgs } from "node:util";
import { createAdminAccount } from "../src/lib/admin/accounts.ts";
import { createAuth } from "../src/lib/admin/auth-config.ts";
import { isAdminRole } from "../src/lib/admin/roles.ts";
import { randomBase62 } from "../src/lib/crypto.ts";
import { createSql } from "../src/lib/db.ts";

const { values } = parseArgs({
  // pnpm passes a literal "--" through; drop it.
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { email: { type: "string" }, role: { type: "string", default: "admin" } },
  allowPositionals: true,
});
const { DATABASE_URL, BETTER_AUTH_SECRET, APP_BASE_URL, ADMIN_PASSWORD } = process.env;
if (!values.email || !isAdminRole(values.role)) {
  console.error("Usage: admin:create -- --email you@example.com [--role admin|ops|client]");
  process.exit(1);
}
if (!DATABASE_URL || !BETTER_AUTH_SECRET) {
  console.error("DATABASE_URL and BETTER_AUTH_SECRET must be set (see cloud/.env.example)");
  process.exit(1);
}

const password = ADMIN_PASSWORD ?? randomBase62(20);
const sql = createSql(DATABASE_URL, { max: 1 });
try {
  const auth = createAuth({
    sql,
    secret: BETTER_AUTH_SECRET,
    baseURL: APP_BASE_URL ?? "http://localhost:3000",
  });
  const { created } = await createAdminAccount(sql, auth, "cli", {
    email: values.email,
    role: values.role,
    password,
  });
  if (created) {
    console.log(`Created ${values.email.toLowerCase()} (${values.role}).`);
    if (!ADMIN_PASSWORD) console.log(`Starting password (shown once): ${password}`);
    console.log("Sign in at /admin/login and set up an authenticator app.");
  } else {
    console.log(`${values.email.toLowerCase()} already has a login; role set to ${values.role}.`);
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 1 });
}
