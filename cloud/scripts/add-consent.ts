/**
 * `pnpm --filter @haier/cloud consent:add -- --version photo-delivery-v2 --text "I am 18 or over …"`
 *
 * Records the exact photo consent wording the Photo Pi shows, under its version. Photo register
 * answers 400 until the Pi's version is on file. An existing version is never changed: new
 * wording needs a new version.
 */
import { parseArgs } from "node:util";
import { createSql } from "../src/lib/db.ts";
import { insertConsentTexts } from "../src/lib/dev-consents.ts";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    version: { type: "string" },
    text: { type: "string" },
  },
});
const { version, text } = values;
if (!version || !text) {
  console.error("Usage: consent:add -- --version <Pi CONSENT_VERSION> --text <wording>");
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const sql = createSql(url, { max: 1 });
try {
  const [existing] = await sql<{ body: string }[]>`
    select body from consent_texts
    where activation = 'photo' and purpose = 'delivery' and version = ${version}
  `;
  if (existing && existing.body !== text) {
    console.error(`Version ${version} already exists with different wording; use a new version.`);
    process.exitCode = 1;
  } else {
    await insertConsentTexts(sql, [
      { activation: "photo", purpose: "delivery", version, body: text },
    ]);
    console.log(existing ? `${version} is already on file.` : `Added photo delivery ${version}.`);
  }
} finally {
  await sql.end({ timeout: 1 });
}
