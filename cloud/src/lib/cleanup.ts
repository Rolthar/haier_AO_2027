/**
 * The cleanup cron: deletes photos past their delete date (the retention date, or now for a
 * guest's "Delete my photo"), with their links' messages, and old export links.
 */
import type { AppContext } from "./context.ts";
import { logError } from "./log.ts";
import { purgePhoto } from "./photos.ts";

export const CLEANUP_BATCH = 200;

export interface CleanupResult {
  photosPurged: number;
  photosFailed: number;
  linksExpired: number;
  exportLinksDeleted: number;
}

export async function runCleanup(ctx: AppContext, limit = CLEANUP_BATCH): Promise<CleanupResult> {
  const now = ctx.now();
  const due = await ctx.sql<{ id: string }[]>`
    select id from photos
    where deleted_at is null and delete_after <= ${now}
    order by delete_after
    limit ${limit}
  `;
  let photosPurged = 0;
  let photosFailed = 0;
  for (const { id } of due) {
    try {
      if (await purgePhoto(ctx, id)) photosPurged += 1;
    } catch (error) {
      photosFailed += 1;
      logError(`Cleanup: could not purge photo ${id}`, error);
    }
  }
  // Links past their expiry are revoked, so nothing can serve them even if a photo's delete date
  // was moved later by hand.
  const expired = await ctx.sql`
    update download_links set revoked_at = ${now}, revoke_reason = 'retention'
    where revoked_at is null and expires_at <= ${now}
    returning id
  `;
  const exports = await ctx.sql`
    delete from export_links where expires_at <= ${new Date(now.getTime() - 24 * 60 * 60 * 1000)}
    returning id
  `;
  return {
    photosPurged,
    photosFailed,
    linksExpired: expired.length,
    exportLinksDeleted: exports.length,
  };
}
