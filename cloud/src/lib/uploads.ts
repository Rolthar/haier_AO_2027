/**
 * Photo uploads go through this app (`PUT /api/v1/device/photos/{id}/upload`), not straight to
 * storage, so the Blob token never leaves the server and the Pi's contract is unchanged:
 * register still returns a `SignedUpload` whose URL the Pi PUTs the JPEG to.
 *
 * The Pi sends no device token on that PUT, so the URL carries an HMAC of the photo id and an
 * expiry (2 hours), keyed with UPLOAD_SIGNING_SECRET. That signature is the only way in.
 */
import type { SignedUpload } from "@haier/shared";
import { uploadSigningSecret } from "./config.ts";
import type { AppContext } from "./context.ts";
import { hmacHex, safeEqual, sha256Hex } from "./crypto.ts";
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

export interface UploadResult {
  stored: "created" | "exists" | "already_uploaded";
}

/**
 * A mismatch is a 400 on purpose: the Pi treats a 409 (or a 400 saying "duplicate" or
 * "already exists") as "already stored", but any other 4xx makes it register again and
 * upload afresh. So the wording here must never say either of those.
 */
function mismatch(message: string): AppError {
  return new AppError("bad_request", message);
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
      throw mismatch(`The file is larger than the registered ${limit} bytes`);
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
 * Stores the uploaded JPEG, only if it is exactly the registered file: same size and SHA-256.
 * So a stored file is always the right one, and "already exists" can safely count as success
 * (the Pi retrying a PUT). Anything else is refused with a 400 before it is stored. `complete`
 * still checks the stored file's size and hash.
 */
export async function receiveUpload(
  ctx: AppContext,
  photoIdRaw: string,
  body: ReadableStream<Uint8Array> | null,
  contentLength: string | null,
): Promise<UploadResult> {
  const photoId = photoIdRaw.toLowerCase();
  const [photo] = await ctx.sql<
    { status: string; bytes: number; sha256: string; storage_path: string }[]
  >`select status, bytes, sha256, storage_path from photos where id = ${photoId}`;
  if (!photo) throw new AppError("not_found", "No such photo");
  // A 409 here tells the Pi to stop uploading and go on to complete, which reports the deletion.
  if (photo.status === "deleted") throw new AppError("conflict", "The photo has been deleted");
  if (photo.status === "uploaded") return { stored: "already_uploaded" };
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) !== photo.bytes) {
    throw mismatch(`The file is ${contentLength} bytes, not the registered ${photo.bytes}`);
  }
  const data = await readLimited(body, photo.bytes);
  if (data.byteLength !== photo.bytes) {
    throw mismatch(`The file is ${data.byteLength} bytes, not the registered ${photo.bytes}`);
  }
  if (sha256Hex(data) !== photo.sha256) {
    throw mismatch("The file's SHA-256 does not match the registered photo");
  }
  const stored = await ctx.storage.putObject(photo.storage_path, data, "image/jpeg");
  return { stored };
}
