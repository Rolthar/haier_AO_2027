/**
 * Photo uploads go through this app (`PUT /api/v1/device/photos/{id}/upload`), not straight to
 * storage, so the Blob token never leaves the server and the Pi's contract is unchanged:
 * register still returns a `SignedUpload` whose URL the Pi PUTs the JPEG to.
 *
 * The Pi sends no device token on that PUT, so the URL carries an HMAC of the photo id and an
 * expiry (2 hours). A request with the device's bearer token is accepted too.
 */
import type { SignedUpload } from "@haier/shared";
import { uploadSigningSecret } from "./config.ts";
import type { AppContext } from "./context.ts";
import { hmacHex, safeEqual } from "./crypto.ts";
import { AppError } from "./errors.ts";
import { UPLOAD_URL_TTL_S } from "./storage/types.ts";

function sign(ctx: AppContext, photoId: string, exp: number): string {
  return hmacHex(uploadSigningSecret(ctx.config), `upload\n${photoId.toLowerCase()}\n${exp}`);
}

export function uploadPath(photoId: string): string {
  return `/api/v1/device/photos/${photoId.toLowerCase()}/upload`;
}

export function signedUploadFor(
  ctx: AppContext,
  photoId: string,
  storagePath: string,
): SignedUpload {
  const exp = Math.floor(ctx.now().getTime() / 1000) + UPLOAD_URL_TTL_S;
  const sig = sign(ctx, photoId, exp);
  return {
    signedUrl: `${ctx.config.appBaseUrl}${uploadPath(photoId)}?exp=${exp}&sig=${sig}`,
    token: sig,
    path: storagePath,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

/** True for a URL this app signed for this photo, before its expiry. */
export function verifyUploadSignature(
  ctx: AppContext,
  photoId: string,
  exp: string | null,
  sig: string | null,
): boolean {
  if (!exp || !sig || !/^\d{1,12}$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  if (Number(exp) * 1000 < ctx.now().getTime()) return false;
  return safeEqual(sign(ctx, photoId, Number(exp)), sig);
}

export type UploadAuth = { kind: "device"; deviceId: string } | { kind: "signed" };

export interface UploadResult {
  stored: "created" | "exists" | "already_uploaded";
}

/** Reads at most `limit` bytes; more than that is refused without reading the rest. */
async function readLimited(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new AppError(
        "bad_request",
        `The file is larger than the registered ${limit} bytes`,
        413,
      );
    }
    chunks.push(value);
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data;
}

/**
 * Stores the uploaded JPEG. The body may not exceed the photo's registered size, and an existing
 * file is never overwritten (the Pi retrying a PUT is fine). `complete` then checks the stored
 * file's size and SHA-256, and deletes a bad one so the Pi can upload again.
 */
export async function receiveUpload(
  ctx: AppContext,
  photoIdRaw: string,
  auth: UploadAuth,
  body: ReadableStream<Uint8Array> | null,
  contentLength: string | null,
): Promise<UploadResult> {
  const photoId = photoIdRaw.toLowerCase();
  const [photo] = await ctx.sql<
    { device_id: string; status: string; bytes: number; storage_path: string }[]
  >`select device_id, status, bytes, storage_path from photos where id = ${photoId}`;
  if (!photo || (auth.kind === "device" && photo.device_id !== auth.deviceId)) {
    throw new AppError("not_found", "No such photo");
  }
  if (photo.status === "deleted") throw new AppError("conflict", "The photo has been deleted");
  if (photo.status === "uploaded") return { stored: "already_uploaded" };
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > photo.bytes) {
    throw new AppError(
      "bad_request",
      `The file is larger than the registered ${photo.bytes} bytes`,
      413,
    );
  }
  const data = await readLimited(body, photo.bytes);
  if (data.byteLength === 0) throw new AppError("bad_request", "Empty upload");
  const stored = await ctx.storage.putObject(photo.storage_path, data, "image/jpeg");
  return { stored };
}
