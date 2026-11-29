/**
 * Tennis entries from the bench iPads' outbox (`POST /api/v1/device/entries`).
 *
 * The body is checked in two passes: the envelope (`EntriesBatchEnvelopeSchema`), then each entry
 * on its own (`TennisEntrySchema`), so one bad entry never blocks the batch. Entries are keyed by
 * the iPad's UUID: a repeat is `stored` again, a different record under a stored id is a
 * `conflict`, and a deleted entry is never brought back.
 */
import {
  type EntriesBatchEnvelope,
  type EntriesBatchResponse,
  type TennisEntry,
  TennisEntrySchema,
} from "@haier/shared";
import type { AppContext } from "./context.ts";
import type { AuthedDevice } from "./devices.ts";
import { consentTextId } from "./photos.ts";

interface EntryRow {
  id: string;
  device_id: string;
  first_name: string;
  email: string;
  postcode: string | null;
  appliance: string | null;
  adult_confirmed: boolean;
  consent_marketing: boolean;
  prize_draw_entry: boolean;
  consent_version: string;
  consent_text_id: string | null;
  created_at_device: Date;
  received_at: Date;
}

interface StoredRow extends Omit<EntryRow, "consent_text_id" | "received_at" | "adult_confirmed"> {
  deleted_at: Date | null;
}

function toRow(
  entry: TennisEntry,
  deviceId: string,
  consentId: string | null,
  now: Date,
): EntryRow {
  return {
    id: entry.id,
    device_id: deviceId,
    first_name: entry.firstName,
    email: entry.email.toLowerCase(),
    postcode: entry.postcode ?? null,
    appliance: entry.appliance ?? null,
    adult_confirmed: entry.adultConfirmed,
    consent_marketing: entry.consentMarketing,
    prize_draw_entry: entry.prizeDrawEntry ?? false,
    consent_version: entry.consentVersion,
    consent_text_id: consentId,
    created_at_device: new Date(entry.createdAt),
    received_at: now,
  };
}

/** Same record as one already stored (a repeat from the outbox)? */
function sameRecord(a: EntryRow, b: StoredRow): boolean {
  return (
    a.device_id === b.device_id &&
    a.first_name === b.first_name &&
    a.email === b.email &&
    a.postcode === b.postcode &&
    a.appliance === b.appliance &&
    a.consent_marketing === b.consent_marketing &&
    a.prize_draw_entry === b.prize_draw_entry &&
    a.consent_version === b.consent_version &&
    a.created_at_device.getTime() === b.created_at_device.getTime()
  );
}

export async function recordEntries(
  ctx: AppContext,
  device: AuthedDevice,
  envelope: EntriesBatchEnvelope,
): Promise<EntriesBatchResponse> {
  const now = ctx.now();
  const stored: string[] = [];
  const rejected: EntriesBatchResponse["rejected"] = [];

  const valid: TennisEntry[] = [];
  for (const raw of envelope.entries) {
    const parsed = TennisEntrySchema.safeParse(raw);
    if (parsed.success) valid.push(parsed.data);
    else rejected.push({ id: raw.id, code: "invalid" });
  }

  const consentIds = new Map<string, string | null>();
  for (const version of new Set(valid.map((e) => e.consentVersion))) {
    consentIds.set(version, await consentTextId(ctx.sql, "tennis", "marketing", version));
  }

  // The first entry for each id is the candidate; later ones in the batch are compared with it.
  const candidates = new Map<string, EntryRow>();
  const repeats: EntryRow[] = [];
  for (const entry of valid) {
    const row = toRow(entry, device.id, consentIds.get(entry.consentVersion) ?? null, now);
    if (candidates.has(row.id)) repeats.push(row);
    else candidates.set(row.id, row);
  }

  if (candidates.size > 0) {
    await ctx.sql`
      insert into entries ${ctx.sql(
        [...candidates.values()],
        "id",
        "device_id",
        "first_name",
        "email",
        "postcode",
        "appliance",
        "adult_confirmed",
        "consent_marketing",
        "prize_draw_entry",
        "consent_version",
        "consent_text_id",
        "created_at_device",
        "received_at",
      )}
      on conflict (id) do nothing
    `;
  }

  const ids = [...candidates.keys()];
  const existing =
    ids.length === 0
      ? []
      : await ctx.sql<StoredRow[]>`
          select id, device_id, first_name, email, postcode, appliance, consent_marketing,
            prize_draw_entry, consent_version, created_at_device, deleted_at
          from entries where id = any(${ids}::uuid[])
        `;
  const byId = new Map(existing.map((r) => [r.id, r]));
  for (const row of [...candidates.values(), ...repeats]) {
    const current = byId.get(row.id);
    // A deleted entry stays deleted: report it stored so the iPad drops it.
    if (current && (current.deleted_at || sameRecord(row, current))) stored.push(row.id);
    else rejected.push({ id: row.id, code: "conflict" });
  }
  return { stored: [...new Set(stored)], rejected };
}
