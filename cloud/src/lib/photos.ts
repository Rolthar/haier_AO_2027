/**
 * The photo pipeline (docs/PLAN.md, "Cloud app"): register → upload to Storage → complete, then
 * Fix number and Resend. Every step is safe to repeat.
 */
import {
  maskPhone,
  newUuid,
  type PhotoCommandRequest,
  type PhotoCommandResponse,
  type PhotoCompleteRequest,
  type PhotoRegisterRequest,
  type PhotoRegisterResponse,
  type PhotoState,
  type PhotoStatus,
  type SmsState,
} from "@haier/shared";
import { audit } from "./audit.ts";
import { photoExpiry } from "./config.ts";
import type { AppContext } from "./context.ts";
import { hashToken, newLinkToken, sha256Hex } from "./crypto.ts";
import type { Db } from "./db.ts";
import { isUniqueViolation } from "./db.ts";
import type { AuthedDevice } from "./devices.ts";
import { AppError } from "./errors.ts";
import { GIVE_UP_AFTER_S } from "./sms/outbox.ts";
import { buildPhotoSms, downloadUrl } from "./sms/text.ts";
import { signedUploadFor } from "./uploads.ts";

export function photoStoragePath(photoId: string, capturedAt: Date): string {
  const day = capturedAt.toISOString().slice(0, 10);
  return `photos/${day}/${photoId.toLowerCase()}.jpg`;
}

interface PhotoRow {
  id: string;
  device_id: string;
  phone_e164: string | null;
  adult_confirmed: boolean;
  storage_path: string;
  sha256: string;
  bytes: number;
  status: PhotoState;
  link_token_hash: string;
  link_token_pending: string | null;
  delete_after: Date;
  delete_requested_at: Date | null;
}

export async function consentTextId(
  db: Db,
  activation: "photo" | "tennis",
  purpose: "delivery" | "marketing",
  version: string,
): Promise<string | null> {
  const [row] = await db<{ id: string }[]>`
    select id from consent_texts
    where activation = ${activation} and purpose = ${purpose} and version = ${version}
  `;
  return row?.id ?? null;
}

function smsState(status: string | null): SmsState {
  switch (status) {
    case "queued":
      return "queued";
    case "sent":
      return "sent";
    case "delivered":
      return "delivered";
    case "failed":
      return "failed";
    default:
      return "none";
  }
}

/** Status of photos for the Pi's status list (and the command responses). */
export async function getPhotoStatuses(
  db: Db,
  ids: string[],
  now: Date,
  deviceId?: string,
): Promise<PhotoStatus[]> {
  if (ids.length === 0) return [];
  const rows = await db<
    {
      id: string;
      status: PhotoState;
      phone_e164: string | null;
      updated_at: Date;
      sms_status: string | null;
      sms_updated_at: Date | null;
      link_active: boolean;
    }[]
  >`
    select p.id, p.status, p.phone_e164, p.updated_at,
      m.status as sms_status, m.updated_at as sms_updated_at,
      case
        when p.status = 'deleted' or p.delete_requested_at is not null then false
        when p.status = 'registered' then true
        else exists (
          select 1 from download_links l
          where l.photo_id = p.id and l.revoked_at is null and l.expires_at > ${now}
        )
      end as link_active
    from photos p
    left join lateral (
      select status, updated_at from messages
      where photo_id = p.id and status <> 'cancelled'
      order by seq desc
      limit 1
    ) m on true
    where p.id = any(${ids}::uuid[])
      ${deviceId ? db`and p.device_id = ${deviceId}` : db``}
  `;
  return rows.map((r) => {
    const updated =
      r.sms_updated_at && r.sms_updated_at > r.updated_at ? r.sms_updated_at : r.updated_at;
    return {
      photoId: r.id,
      photo: r.status,
      sms: smsState(r.sms_status),
      phoneMasked: r.phone_e164 ? maskPhone(r.phone_e164) : null,
      linkActive: r.link_active,
      updatedAt: updated.toISOString(),
    };
  });
}

async function getPhotoStatus(db: Db, photoId: string, now: Date): Promise<PhotoStatus> {
  const [status] = await getPhotoStatuses(db, [photoId], now);
  if (!status) throw new AppError("not_found", "No such photo");
  return status;
}

/** Register: insert the photo if new and return a signed upload URL while it isn't uploaded. */
export async function registerPhoto(
  ctx: AppContext,
  device: AuthedDevice,
  req: PhotoRegisterRequest,
): Promise<PhotoRegisterResponse> {
  const deviceId = device.id;
  const now = ctx.now();
  const photoId = req.photoId.toLowerCase();
  const capturedAt = new Date(req.capturedAt);
  const storagePath = photoStoragePath(photoId, capturedAt);
  // Photos are delivered by SMS only (no QR code), so a number is required.
  if (!req.phoneE164 || !req.adultConfirmed) {
    throw new AppError("bad_request", "phoneE164: a phone number from an adult is required");
  }
  const phone = req.phoneE164;
  // The consent the guest ticked must be on record: an unknown version is a misconfigured Pi
  // (its CONSENT_VERSION and CONSENT_TEXT must match a consent_texts row). The Pi shows a 4xx as
  // needing attention, so this is refused rather than stored without its wording.
  const consentId = await consentTextId(ctx.sql, "photo", "delivery", req.consentVersion);
  if (!consentId) {
    throw new AppError(
      "bad_request",
      `consentVersion: unknown photo consent version "${req.consentVersion}"; add it to consent_texts`,
    );
  }

  let inserted: { id: string }[];
  try {
    inserted = await ctx.sql`
      insert into photos (
        id, device_id, captured_at, phone_e164, adult_confirmed, minor_in_photo, consent_version,
        consent_text_id, frame_version, storage_path, sha256, bytes, link_token_hash,
        link_token_pending, registered_at, delete_after, updated_at
      ) values (
        ${photoId}, ${deviceId}, ${capturedAt}, ${phone}, ${req.adultConfirmed}, ${req.minorInPhoto},
        ${req.consentVersion}, ${consentId}, ${req.frameVersion}, ${storagePath}, ${req.sha256},
        ${req.bytes}, ${hashToken(req.linkToken)}, ${req.linkToken}, ${now},
        ${photoExpiry(ctx.config, now)}, ${now}
      )
      on conflict (id) do nothing
      returning id
    `;
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("conflict", "Link token already in use");
    throw error;
  }

  const [photo] = await ctx.sql<PhotoRow[]>`select * from photos where id = ${photoId}`;
  if (!photo) throw new AppError("internal", "Photo vanished after insert");
  if (photo.device_id !== deviceId) throw new AppError("conflict", "Photo id already used");

  if (inserted.length === 0 && photo.status === "registered") {
    // A repeat before upload. The Pi may have re-framed the file, so take the new hash and size.
    // The phone and token are not changed by a repeat: Fix number is the only way to do that.
    if (photo.sha256 !== req.sha256 || photo.bytes !== req.bytes) {
      await ctx.sql`
        update photos set sha256 = ${req.sha256}, bytes = ${req.bytes}, updated_at = ${now}
        where id = ${photoId} and status = 'registered'
      `;
    }
  }
  if (inserted.length > 0) {
    await audit(ctx.sql, {
      actor: `device:${device.slug}`,
      action: "photo.register",
      targetType: "photo",
      targetId: photoId,
      detail: { minorInPhoto: req.minorInPhoto },
    });
  }

  const upload = photo.status === "registered" ? signedUploadFor(ctx, photoId, storagePath) : null;
  return { status: await getPhotoStatus(ctx.sql, photoId, now), upload };
}

export interface CompleteResult {
  status: PhotoStatus;
  /** Messages to send straight away (with `after()`). Empty on a repeat. */
  dispatch: string[];
}

/**
 * Complete: check the stored file's size and SHA-256, then in one transaction mark the photo
 * uploaded, create its download link and queue the SMS (only when a number was given).
 */
export async function completePhoto(
  ctx: AppContext,
  device: AuthedDevice,
  photoIdRaw: string,
  req: PhotoCompleteRequest,
): Promise<CompleteResult> {
  const deviceId = device.id;
  const photoId = photoIdRaw.toLowerCase();
  const [photo] = await ctx.sql<PhotoRow[]>`
    select * from photos where id = ${photoId} and device_id = ${deviceId}
  `;
  if (!photo) throw new AppError("not_found", "No such photo");
  if (photo.status !== "registered") {
    return { status: await getPhotoStatus(ctx.sql, photoId, ctx.now()), dispatch: [] };
  }
  if (photo.sha256 !== req.sha256 || photo.bytes !== req.bytes) {
    throw new AppError("conflict", "Size or hash differs from the registered photo");
  }
  const data = await ctx.storage.getObject(photo.storage_path);
  if (!data) throw new AppError("conflict", "The file has not been uploaded");
  if (data.byteLength !== photo.bytes || sha256Hex(data) !== photo.sha256) {
    // Uploads don't overwrite (upsert: false), so remove the bad file to let the Pi upload again.
    await ctx.storage.deleteObject(photo.storage_path);
    throw new AppError(
      "conflict",
      "The uploaded file does not match its size or hash; upload it again",
    );
  }

  const now = ctx.now();
  const dispatch = await ctx.sql.begin(async (tx) => {
    const [locked] = await tx<PhotoRow[]>`select * from photos where id = ${photoId} for update`;
    if (locked?.status !== "registered") return [];
    const expiresAt = locked.delete_after;
    const [link] = await tx<{ id: string }[]>`
      insert into download_links (photo_id, token_hash, created_at, expires_at)
      values (${photoId}, ${locked.link_token_hash}, ${now}, ${expiresAt})
      on conflict (token_hash) do nothing
      returning id
    `;
    const ids: string[] = [];
    if (link && locked.phone_e164 && locked.link_token_pending) {
      const body = buildPhotoSms(
        downloadUrl(ctx.config.downloadBaseUrl, locked.link_token_pending),
        expiresAt,
      );
      const [message] = await tx<{ id: string }[]>`
        insert into messages (idempotency_key, photo_id, link_id, to_address, body, next_attempt_at,
                              give_up_at, created_by, created_at, updated_at)
        values (${`photo:${photoId}:initial`}, ${photoId}, ${link.id}, ${locked.phone_e164}, ${body},
                ${now}, ${new Date(now.getTime() + GIVE_UP_AFTER_S * 1000)}, ${"system"}, ${now}, ${now})
        on conflict (idempotency_key) do nothing
        returning id
      `;
      if (message) ids.push(message.id);
    }
    await tx`
      update photos set status = 'uploaded', uploaded_at = ${now}, link_token_pending = null,
        updated_at = ${now}
      where id = ${photoId}
    `;
    await audit(tx, {
      actor: `device:${device.slug}`,
      action: "photo.complete",
      targetType: "photo",
      targetId: photoId,
      detail: { smsQueued: ids.length > 0 },
    });
    return ids;
  });
  return { status: await getPhotoStatus(ctx.sql, photoId, now), dispatch };
}

export interface CommandActor {
  /** `device:<id>` or `admin:<email>`. */
  actor: string;
  /** Set for device calls: the photo must belong to this device. */
  deviceId?: string;
}

export interface CommandResult {
  response: PhotoCommandResponse;
  dispatch: string[];
}

/**
 * Fix number and Resend. The cloud is the only writer of messages. Both revoke the live link,
 * make a new one and queue a new SMS; before upload, Fix number only swaps the number and token
 * (the Pi's token is recorded as revoked), and "complete" sends to the new number.
 */
export async function applyPhotoCommand(
  ctx: AppContext,
  who: CommandActor,
  photoIdRaw: string,
  cmd: PhotoCommandRequest,
): Promise<CommandResult> {
  const photoId = photoIdRaw.toLowerCase();
  const key = cmd.idempotencyKey.toLowerCase();
  const now = ctx.now();

  const outcome = await ctx.sql.begin(async (tx) => {
    const [photo] = await tx<PhotoRow[]>`
      select * from photos where id = ${photoId}
        ${who.deviceId ? tx`and device_id = ${who.deviceId}` : tx``}
      for update
    `;
    if (!photo) throw new AppError("not_found", "No such photo");
    const [seen] = await tx<{ photo_id: string }[]>`
      select photo_id from photo_commands where idempotency_key = ${key}
    `;
    if (seen) {
      if (seen.photo_id !== photoId) throw new AppError("conflict", "Idempotency key reused");
      return { result: "duplicate" as const, dispatch: [] as string[] };
    }
    if (photo.status === "deleted" || photo.delete_requested_at) {
      throw new AppError("conflict", "The photo has been deleted");
    }

    let messageId: string | null = null;
    if (cmd.type === "fix_number") {
      messageId = await fixNumber(tx, ctx, photo, cmd.phoneE164, key, who.actor, now);
    } else {
      messageId = await resend(tx, ctx, photo, key, who.actor, now);
    }
    await tx`
      insert into photo_commands (idempotency_key, photo_id, type, actor, issued_at, applied_at,
                                  message_id)
      values (${key}, ${photoId}, ${cmd.type}, ${who.actor}, ${new Date(cmd.issuedAt)}, ${now},
              ${messageId})
    `;
    await audit(tx, {
      actor: who.actor,
      action: `photo.${cmd.type}`,
      targetType: "photo",
      targetId: photoId,
      detail: { smsQueued: messageId !== null },
    });
    return { result: "applied" as const, dispatch: messageId ? [messageId] : [] };
  });

  return {
    response: {
      idempotencyKey: cmd.idempotencyKey,
      result: outcome.result,
      status: await getPhotoStatus(ctx.sql, photoId, now),
    },
    dispatch: outcome.dispatch,
  };
}

async function fixNumber(
  tx: Db,
  ctx: AppContext,
  photo: PhotoRow,
  phone: string,
  key: string,
  actor: string,
  now: Date,
): Promise<string | null> {
  // The command carries adultConfirmed: true (only adults give a number), so record that.
  if (photo.status === "registered") {
    const token = newLinkToken();
    const tokenHash = hashToken(token);
    // No link exists yet. Record the old token as a revoked link so it shows as replaced, and
    // let "complete" create the new link and send to the new number.
    await tx`
      insert into download_links (photo_id, token_hash, created_at, expires_at, revoked_at,
                                  revoke_reason)
      values (${photo.id}, ${photo.link_token_hash}, ${now}, ${photo.delete_after}, ${now},
              'fix_number')
      on conflict (token_hash) do nothing
    `;
    await tx`
      update photos set phone_e164 = ${phone}, adult_confirmed = true,
        link_token_hash = ${tokenHash}, link_token_pending = ${token}, updated_at = ${now}
      where id = ${photo.id}
    `;
    return null;
  }

  return rotateLink(tx, ctx, photo, phone, "fix_number", key, actor, now);
}

/**
 * Revokes the photo's live link, cancels any queued SMS, makes a new link and queues an SMS with
 * it. Used by Fix number and Resend: message bodies (which hold the token) are cleared once
 * sent, so a resend can't reuse the old text and gets a fresh link instead. The old link stops
 * working; the newest SMS always has the live one.
 */
async function rotateLink(
  tx: Db,
  ctx: AppContext,
  photo: PhotoRow,
  phone: string,
  reason: "fix_number" | "resend",
  key: string,
  actor: string,
  now: Date,
): Promise<string | null> {
  const token = newLinkToken();
  const tokenHash = hashToken(token);
  await tx`
    update download_links set revoked_at = ${now}, revoke_reason = ${reason}
    where photo_id = ${photo.id} and revoked_at is null
  `;
  await tx`
    update messages set status = 'cancelled', body = null, updated_at = ${now}
    where photo_id = ${photo.id} and status = 'queued'
  `;
  const [link] = await tx<{ id: string }[]>`
    insert into download_links (photo_id, token_hash, created_at, expires_at)
    values (${photo.id}, ${tokenHash}, ${now}, ${photo.delete_after})
    returning id
  `;
  await tx`
    update photos set phone_e164 = ${phone}, adult_confirmed = true,
      link_token_hash = ${tokenHash}, link_token_pending = null, updated_at = ${now}
    where id = ${photo.id}
  `;
  const body = buildPhotoSms(downloadUrl(ctx.config.downloadBaseUrl, token), photo.delete_after);
  return insertMessage(tx, photo.id, link?.id ?? null, phone, body, key, actor, now);
}

async function resend(
  tx: Db,
  ctx: AppContext,
  photo: PhotoRow,
  key: string,
  actor: string,
  now: Date,
): Promise<string | null> {
  if (!photo.phone_e164) throw new AppError("conflict", "No phone number was given for this photo");
  // Before upload there is nothing to resend yet; "complete" sends the SMS.
  if (photo.status === "registered") return null;
  if (photo.delete_after.getTime() <= now.getTime()) {
    throw new AppError("conflict", "The photo's link has expired");
  }
  return rotateLink(tx, ctx, photo, photo.phone_e164, "resend", key, actor, now);
}

async function insertMessage(
  tx: Db,
  photoId: string,
  linkId: string | null,
  to: string,
  body: string,
  key: string,
  actor: string,
  now: Date,
): Promise<string | null> {
  const [message] = await tx<{ id: string }[]>`
    insert into messages (idempotency_key, photo_id, link_id, to_address, body, next_attempt_at,
                          give_up_at, created_by, created_at, updated_at)
    values (${`cmd:${key}`}, ${photoId}, ${linkId}, ${to}, ${body}, ${now},
            ${new Date(now.getTime() + GIVE_UP_AFTER_S * 1000)}, ${actor}, ${now}, ${now})
    on conflict (idempotency_key) do nothing
    returning id
  `;
  return message?.id ?? null;
}

/** For admin actions, which have no device-made key. */
export function newIdempotencyKey(): string {
  return newUuid();
}

export type RemoveReason = "guest_delete" | "not_mine" | "admin";

/**
 * "Delete my photo", "Not your photo?" and admin deletion: revoke every link, cancel queued SMS
 * and mark the photo for deletion now. `purgePhoto` (straight after, and the cleanup cron)
 * deletes the file and clears the personal fields. "Not your photo?" also flags it for ops.
 */
export async function requestPhotoRemoval(
  ctx: AppContext,
  photoId: string,
  reason: RemoveReason,
  actor: string,
): Promise<void> {
  const now = ctx.now();
  await ctx.sql.begin(async (tx) => {
    const [photo] = await tx<{ id: string; deleted_at: Date | null }[]>`
      select id, deleted_at from photos where id = ${photoId} for update
    `;
    if (!photo) throw new AppError("not_found", "No such photo");
    await tx`
      update download_links set revoked_at = ${now}, revoke_reason = ${reason}
      where photo_id = ${photoId} and revoked_at is null
    `;
    await tx`
      update messages set status = 'cancelled', body = null, updated_at = ${now}
      where photo_id = ${photoId} and status = 'queued'
    `;
    await tx`
      update photos set
        delete_requested_at = coalesce(delete_requested_at, ${now}),
        delete_reason = coalesce(delete_reason, ${reason}),
        delete_after = least(delete_after, ${now}),
        flagged_at = case when ${reason} = 'not_mine' then coalesce(flagged_at, ${now})
                          else flagged_at end,
        link_token_pending = null,
        updated_at = ${now}
      where id = ${photoId}
    `;
    await audit(tx, {
      actor,
      action: `photo.${reason}`,
      targetType: "photo",
      targetId: photoId,
    });
  });
}

/** Deletes the file and clears personal fields. Keeps the row so a re-send can't revive it. */
export async function purgePhoto(ctx: AppContext, photoId: string): Promise<boolean> {
  const [photo] = await ctx.sql<{ storage_path: string; deleted_at: Date | null }[]>`
    select storage_path, deleted_at from photos where id = ${photoId}
  `;
  if (!photo || photo.deleted_at) return false;
  await ctx.storage.deleteObject(photo.storage_path);
  const now = ctx.now();
  await ctx.sql.begin(async (tx) => {
    await tx`
      update photos set status = 'deleted', deleted_at = ${now}, phone_e164 = null,
        link_token_pending = null, delete_reason = coalesce(delete_reason, 'retention'),
        updated_at = ${now}
      where id = ${photoId}
    `;
    await tx`
      update download_links set revoked_at = coalesce(revoked_at, ${now}),
        revoke_reason = coalesce(revoke_reason, 'retention')
      where photo_id = ${photoId}
    `;
    await tx`
      update messages set to_address = null, body = null, updated_at = ${now},
        status = case when status = 'queued' then 'cancelled' else status end
      where photo_id = ${photoId}
    `;
    await audit(tx, {
      actor: "system",
      action: "photo.purge",
      targetType: "photo",
      targetId: photoId,
    });
  });
  return true;
}
