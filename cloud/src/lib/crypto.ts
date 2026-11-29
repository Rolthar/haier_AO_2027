import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** A random base62 string, from a cryptographic source with no modulo bias. */
export function randomBase62(length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += BASE62[randomInt(BASE62.length)];
  return out;
}

/** A new download link token, the same shape the Photo Pi makes: 16 base62 characters. */
export function newLinkToken(): string {
  return randomBase62(16);
}

/** A new device bearer token. The prefix makes a leaked token easy to recognise. */
export function newDeviceToken(): string {
  return `hpl_${randomBase62(40)}`;
}

/** A one-time export link token. */
export function newExportToken(): string {
  return randomBase62(32);
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Tokens are long and random, so a plain SHA-256 is enough to store them. */
export function hashToken(token: string): string {
  return sha256Hex(token);
}

export function hmacHex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

/** Compares two strings in constant time (for secrets in headers and URLs). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) {
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}
