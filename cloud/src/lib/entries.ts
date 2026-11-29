/**
 * Tennis entries from the bench iPads' outbox. Keyed by the iPad's UUID, so a repeat is ignored
 * and a deleted entry is never brought back. Without a marketing opt-in no personal field is
 * kept: the row only counts the entry.
 */
import type { EntriesBatchRequest, EntriesBatchResponse } from "@haier/shared";
import type { AppContext } from "./context.ts";
import type { AuthedDevice } from "./devices.ts";
import { consentTextId } from "./photos.ts";

export async function recordEntries(
  ctx: AppContext,
  device: AuthedDevice,
  batch: EntriesBatchRequest,
): Promise<EntriesBatchResponse> {
  const now = ctx.now();
  const consentIds = new Map<string, string | null>();
  for (const version of new Set(batch.entries.map((e) => e.consentVersion))) {
    consentIds.set(version, await consentTextId(ctx.sql, "tennis", "marketing", version));
  }

  // Unique by id within the batch, so one insert never conflicts with itself.
  const byId = new Map(batch.entries.map((e) => [e.id.toLowerCase(), e]));
  const rows = [...byId.entries()].map(([id, e]) => {
    const keep = e.consentMarketing;
    return {
      id,
      device_id: device.id,
      first_name: keep ? e.firstName : null,
      email: keep ? e.email.toLowerCase() : null,
      postcode: keep ? (e.postcode ?? null) : null,
      appliance: keep ? (e.appliance ?? null) : null,
      adult_confirmed: e.adultConfirmed,
      consent_marketing: e.consentMarketing,
      consent_version: e.consentVersion,
      consent_text_id: consentIds.get(e.consentVersion) ?? null,
      created_at_device: new Date(e.createdAt),
      received_at: now,
    };
  });

  await ctx.sql`
    insert into entries ${ctx.sql(
      rows,
      "id",
      "device_id",
      "first_name",
      "email",
      "postcode",
      "appliance",
      "adult_confirmed",
      "consent_marketing",
      "consent_version",
      "consent_text_id",
      "created_at_device",
      "received_at",
    )}
    on conflict (id) do nothing
  `;
  return { stored: batch.entries.map((e) => e.id) };
}
