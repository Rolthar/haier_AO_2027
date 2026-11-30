/**
 * `pnpm --filter @haier/cloud consent:add -- --activation photo --purpose delivery
 *   --version photo-delivery-v1 --text "I am 18 or over …"`
 *
 * Records the exact consent wording a device shows, under its version. Devices refuse to work
 * (photo register answers 400; /play shows "setup needed") until their version is on file.
 * An existing version is never changed: new wording needs a new version.
 */
import { parseArgs } from "node:util";
import { createSql } from "../src/lib/db.ts";
import { insertConsentTexts } from "../src/lib/dev-consents.ts";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    activation: { type: "string" },
    purpose: { type: "string" },
    version: { type: "string" },
    text: { type: "string" },
  },
});
const { activation, purpose, version, text } = values;
if (
  (activation !== "photo" && activation !== "tennis") ||
  (purpose !== "delivery" && purpose !== "marketing") ||
  !version ||
  !text
) {
  console.error(
    "Usage: consent:add -- --activation photo|tennis --purpose delivery|marketing --version <v> --text <wording>",
  );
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
    where activation = ${activation} and purpose = ${purpose} and version = ${version}
  `;
  if (existing && existing.body !== text) {
    console.error(`Version ${version} already exists with different wording; use a new version.`);
    process.exitCode = 1;
  } else {
    await insertConsentTexts(sql, [{ activation, purpose, version, body: text }]);
    console.log(
      existing ? `${version} is already on file.` : `Added ${activation} ${purpose} ${version}.`,
    );
  }
} finally {
  await sql.end({ timeout: 1 });
}
