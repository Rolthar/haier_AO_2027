import { EntriesBatchEnvelopeSchema } from "@haier/shared";
import { withDevice } from "@/lib/device-route.ts";
import { recordEntries } from "@/lib/entries.ts";
import { json, readJson } from "@/lib/http.ts";

export const dynamic = "force-dynamic";

/**
 * Tennis entries from a bench iPad's outbox. A valid envelope always gets 200, with each entry
 * either `stored` or `rejected`, so one bad entry never blocks the outbox.
 */
export function POST(request: Request) {
  return withDevice(request, "entries", async (ctx, device) => {
    const body = await readJson(request, EntriesBatchEnvelopeSchema);
    return json(await recordEntries(ctx, device, body));
  });
}
