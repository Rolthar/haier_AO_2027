/**
 * The consent texts `db:seed` creates (and the tests use). Each must match what a device sends:
 * - photo: the Photo Pi's default `consent_version` and `consent_text`
 *   (photo/src/photo_station/config.py), copied exactly;
 * - tennis: TENNIS_CONSENT_VERSION, whose body is the opt-in label shown on the bench iPad.
 * Production texts are Haier-approved wording, inserted the same way with their own versions.
 */
import { sha256Hex } from "./crypto.ts";
import type { Db } from "./db.ts";

export interface ConsentTextSeed {
  activation: "photo" | "tennis";
  purpose: "delivery" | "marketing";
  version: string;
  body: string;
}

export const DEV_CONSENT_TEXTS: ConsentTextSeed[] = [
  {
    activation: "photo",
    purpose: "delivery",
    version: "photo-delivery-v2",
    body:
      "I am 18 or over (or the adult responsible for the child in this photo). I agree to " +
      "Haier storing this photo and emailing it, with a download link, to this address. " +
      "The photo and address are deleted by 28 February 2027.",
  },
  {
    activation: "tennis",
    purpose: "marketing",
    version: "tennis-marketing-2027-01",
    body: "Yes, Haier Australia can email me news and offers. Unsubscribe anytime.",
  },
];

/**
 * Inserts consent texts. An existing version is never changed: records already point at it, and
 * new wording needs a new version.
 */
export async function insertConsentTexts(db: Db, texts: ConsentTextSeed[]): Promise<void> {
  for (const c of texts) {
    await db`
      insert into consent_texts (activation, purpose, version, sha256, body)
      values (${c.activation}, ${c.purpose}, ${c.version}, ${sha256Hex(c.body)}, ${c.body})
      on conflict (activation, purpose, version) do nothing
    `;
  }
}
