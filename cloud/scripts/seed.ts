/**
 * `pnpm --filter @haier/cloud db:seed`: development data only.
 *
 * - admin users `dev-admin@localhost` (admin), `dev-ops@localhost` (ops), `dev-client@localhost`
 *   (client), or ADMIN_DEV_EMAIL as the admin;
 * - consent texts for the photo delivery and tennis marketing wording;
 * - devices with fixed, well-known dev tokens (`dev-token-<slug>`), so the Photo Pi, stations and
 *   wrapper can be pointed at a local cloud without copying tokens around.
 *
 * Refuses to run when NODE_ENV=production: real device tokens are made in admin.
 */

import { hashToken, sha256Hex } from "../src/lib/crypto.ts";
import { createSql } from "../src/lib/db.ts";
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

const adminEmail = (process.env.ADMIN_DEV_EMAIL ?? "dev-admin@localhost").toLowerCase();
const admins: [string, string][] = [
  [adminEmail, "admin"],
  ["dev-ops@localhost", "ops"],
  ["dev-client@localhost", "client"],
];

const consents = [
  {
    activation: "photo",
    purpose: "delivery",
    version: "photo-delivery-2027-01",
    body: "I am 18 or over and I agree to Haier sending my photo to this number by SMS.",
  },
  {
    activation: "tennis",
    purpose: "marketing",
    version: "tennis-marketing-2027-01",
    // Shown on the bench iPad as the marketing opt-in label (TENNIS_CONSENT_VERSION).
    body: "Yes, Haier Australia can email me news and offers. Unsubscribe anytime.",
  },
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
  for (const c of consents) {
    await sql`
      insert into consent_texts (activation, purpose, version, sha256, body)
      values (${c.activation}, ${c.purpose}, ${c.version}, ${sha256Hex(c.body)}, ${c.body})
      on conflict (activation, purpose, version) do nothing
    `;
  }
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
