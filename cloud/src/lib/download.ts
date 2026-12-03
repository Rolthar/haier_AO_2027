/**
 * The download page's view of a token. The email goes out only after the upload, so a guest
 * normally lands on a ready photo. A token the cloud has never seen is "not found"; one that is
 * registered but not uploaded yet is "pending" (the page refreshes itself for 10 minutes).
 */
import { LinkTokenSchema } from "@haier/shared";
import type { AppContext } from "./context.ts";
import { hashToken } from "./crypto.ts";
import { AppError } from "./errors.ts";
import { logError } from "./log.ts";
import { purgePhoto, type RemoveReason, requestPhotoRemoval } from "./photos.ts";
import type { StoredObject } from "./storage/types.ts";

export type DownloadView =
  | { state: "not_found" }
  | { state: "pending" }
  | { state: "expired" }
  | { state: "revoked" }
  | { state: "deleted" }
  | {
      state: "ready";
      photoId: string;
      linkId: string;
      storagePath: string;
      capturedAt: Date;
      expiresAt: Date;
    };

export async function resolveDownloadToken(ctx: AppContext, token: string): Promise<DownloadView> {
  if (!LinkTokenSchema.safeParse(token).success) return { state: "not_found" };
  const tokenHash = hashToken(token);
  const now = ctx.now();

  const [link] = await ctx.sql<
    {
      link_id: string;
      photo_id: string;
      expires_at: Date;
      revoked_at: Date | null;
      status: string;
      storage_path: string;
      captured_at: Date;
      deleted_at: Date | null;
      delete_requested_at: Date | null;
    }[]
  >`
    select l.id as link_id, l.photo_id, l.expires_at, l.revoked_at, p.status, p.storage_path,
      p.captured_at, p.deleted_at, p.delete_requested_at
    from download_links l join photos p on p.id = l.photo_id
    where l.token_hash = ${tokenHash}
  `;
  if (link) {
    // Expiry first: the retention purge also deletes the photo and revokes the link.
    if (link.expires_at.getTime() <= now.getTime()) return { state: "expired" };
    if (link.deleted_at || link.delete_requested_at || link.status === "deleted") {
      return { state: "deleted" };
    }
    if (link.revoked_at) return { state: "revoked" };
    if (link.status !== "uploaded") return { state: "pending" };
    return {
      state: "ready",
      photoId: link.photo_id,
      linkId: link.link_id,
      storagePath: link.storage_path,
      capturedAt: link.captured_at,
      expiresAt: link.expires_at,
    };
  }

  const [photo] = await ctx.sql<{ status: string; delete_requested_at: Date | null }[]>`
    select status, delete_requested_at from photos where link_token_hash = ${tokenHash}
  `;
  if (photo) {
    return photo.status === "deleted" || photo.delete_requested_at
      ? { state: "deleted" }
      : { state: "pending" };
  }
  return { state: "not_found" };
}

export async function recordOpen(ctx: AppContext, linkId: string): Promise<void> {
  await ctx.sql`
    update download_links set open_count = open_count + 1, last_opened_at = ${ctx.now()}
    where id = ${linkId}
  `;
}

/**
 * "Delete my photo" and "Not your photo?" from the download page. Works for a ready or pending
 * photo. Returns the photo id so the caller can purge it straight away.
 */
export async function removeByToken(
  ctx: AppContext,
  token: string,
  reason: Extract<RemoveReason, "guest_delete" | "not_mine">,
): Promise<string> {
  if (!LinkTokenSchema.safeParse(token).success) throw new AppError("not_found", "No such link");
  const tokenHash = hashToken(token);
  const [row] = await ctx.sql<{ photo_id: string }[]>`
    select l.photo_id from download_links l
    where l.token_hash = ${tokenHash} and l.revoked_at is null
    union all
    select p.id from photos p
    where p.link_token_hash = ${tokenHash} and p.status = 'registered'
    limit 1
  `;
  if (!row) throw new AppError("not_found", "No such link");
  await requestPhotoRemoval(ctx, row.photo_id, reason, "guest");
  return row.photo_id;
}

/** Purges straight after a removal request; the cleanup cron catches any that fail here. */
export async function purgeInBackground(ctx: AppContext, photoId: string): Promise<void> {
  try {
    await purgePhoto(ctx, photoId);
  } catch (error) {
    logError("Photo purge failed; the cleanup cron will retry", error);
  }
}

/** The photo's file for the image route, only while its link is live; otherwise null. */
export async function openPhotoImage(ctx: AppContext, token: string): Promise<StoredObject | null> {
  const view = await resolveDownloadToken(ctx, token);
  if (view.state !== "ready") return null;
  return ctx.storage.openObject(view.storagePath);
}
