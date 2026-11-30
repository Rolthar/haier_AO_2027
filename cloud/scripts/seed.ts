/**
 * `pnpm --filter @haier/cloud db:seed`: development data only.
 *
 * - admin users `dev-admin@localhost` (admin), `dev-ops@localhost` (ops), `dev-client@localhost`
 *   (client), or ADMIN_DEV_EMAIL as the admin;
 * - consent texts matching the Photo Pi's default (`photo-delivery-v2`) and the tennis kiosk's
 *   (`tennis-marketing-2027-01`), see src/lib/dev-consents.ts;
 * - devices with fixed, well-known dev tokens (`dev-token-<slug>`), so the Photo Pi, stations and
 *   wrapper can be pointed at a local cloud without copying tokens around.
 *
 * Refuses to run when NODE_ENV=production or against a non-local database: real device tokens
 * are made in admin, real admins with admin:create, real consent texts with consent:add.
 */

import { hashToken } from "../src/lib/crypto.ts";
import { createSql } from "../src/lib/db.ts";
import { DEV_CONSENT_TEXTS, insertConsentTexts } from "../src/lib/dev-consents.ts";
import { DEFAULT_SCOPES, type DeviceKind } from "../src/lib/devices.ts";

if (process.env.NODE_ENV === "production") {
  console.error("db:seed is for development only");
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set (see cloud/.env.example)");
  process.exit(1);
}
// Dev tokens are well known: never put them in a real database by accident.
const host = new URL(url).hostname;
// URL.hostname keeps the brackets on IPv6: postgres://[::1]:5432/haier gives "[::1]".
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && process.env.SEED_ALLOW_REMOTE !== "1") {
  console.error(
    `db:seed only runs against a local database, not ${host} (SEED_ALLOW_REMOTE=1 to override)`,
  );
  process.exit(1);
}

const adminEmail = (process.env.ADMIN_DEV_EMAIL ?? "dev-admin@localhost").toLowerCase();
const admins: [string, string][] = [
  [adminEmail, "admin"],
  ["dev-ops@localhost", "ops"],
  ["dev-client@localhost", "client"],
];

const devices: [string, DeviceKind, string][] = [
  ["precision-1", "station", "Precision Pi"],
  ["rally-1", "station", "Rally mini PC"],
  ["photo-1", "photo", "Photo Pi"],
  ["bench-1", "bench", "Bench iPad 1"],
  ["bench-2", "bench", "Bench iPad 2"],
  ["bench-3", "bench", "Bench iPad 3"],
];

const sql = createSql(url, { max: 1 });
try {
  for (const [email, role] of admins) {
    await sql`
      insert into admin_users (email, role, created_by) values (${email}, ${role}, 'seed')
      on conflict (email) do update set role = excluded.role, disabled_at = null
    `;
  }
  await insertConsentTexts(sql, DEV_CONSENT_TEXTS);
  console.log(`Consent texts: ${DEV_CONSENT_TEXTS.map((c) => c.version).join(", ")}`);
  console.log("Dev device tokens:");
  for (const [slug, kind, label] of devices) {
    const token = `dev-token-${slug}`;
    await sql`
      insert into devices (slug, kind, label, token_hash, scopes, created_by)
      values (${slug}, ${kind}, ${label}, ${hashToken(token)}, ${DEFAULT_SCOPES[kind]}::text[], 'seed')
      on conflict (slug) do update
        set token_hash = excluded.token_hash, scopes = excluded.scopes, revoked_at = null
    `;
    console.log(`  ${slug.padEnd(12)} ${kind.padEnd(8)} ${token}`);
  }
  console.log(`Admin users: ${admins.map(([e, r]) => `${e} (${r})`).join(", ")}`);
} finally {
  await sql.end();
}
