/**
 * Email helpers for the photo flow: the guest types an address on the photo iPad, the Pi checks
 * it, and the cloud emails the photo to it.
 *
 * The Pi (Python, `photo_station/email_address.py`) implements the same rules. Both are tested
 * against `shared/vectors/email.json`, so keep the two in step.
 */
import { z } from "zod";

/** Longest address accepted (RFC 5321 path limit). */
export const EMAIL_MAX_LENGTH = 254;

/**
 * A normalised (lower-case, trimmed) email address: a local part of 1 to 64 characters from a
 * conservative set, no leading, trailing or double dots, and a domain of DNS labels with a
 * letters-only top-level domain. ASCII only, so `re` in Python and ECMA-262 agree on it; match it
 * whole (`re.fullmatch` in Python).
 */
export const EMAIL_PATTERN =
  /^(?=[^@]{1,64}@)(?!\.)(?!.*\.\.)[a-z0-9_'+.-]*[a-z0-9_+-]@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** An address as produced by `parseEmail`. Upper case is refused, so case variants are one key. */
export const EmailSchema = z
  .string()
  .max(EMAIL_MAX_LENGTH)
  .regex(EMAIL_PATTERN, "Expected an email address");
export type Email = z.infer<typeof EmailSchema>;

export type EmailRejection = "empty" | "invalid" | "too_long";

export type EmailParse =
  | {
      ok: true;
      email: string;
      /** A likely intended address when the domain looks like a typo of a common one, else null. */
      suggestion: string | null;
    }
  | { ok: false; reason: EmailRejection };

/**
 * Common mail domains in Australia, in order of preference for ties. A typed domain within a
 * small edit distance of one of these, but not equal to any, gets a suggestion.
 */
export const COMMON_EMAIL_DOMAINS: readonly string[] = [
  "gmail.com",
  "hotmail.com",
  "outlook.com",
  "icloud.com",
  "yahoo.com",
  "yahoo.com.au",
  "live.com",
  "live.com.au",
  "hotmail.com.au",
  "outlook.com.au",
  "bigpond.com",
  "bigpond.net.au",
  "optusnet.com.au",
  "iinet.net.au",
  "tpg.com.au",
  "proton.me",
  "protonmail.com",
];

/**
 * Optimal string alignment distance: insertions, deletions, substitutions and swaps of two
 * neighbouring characters each cost 1.
 */
export function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i += 1) (d[i] as number[])[0] = i;
  for (let j = 0; j < cols; j += 1) (d[0] as number[])[j] = j;
  for (let i = 1; i < rows; i += 1) {
    const row = d[i] as number[];
    const prev = d[i - 1] as number[];
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        (prev[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (prev[j - 1] as number) + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, ((d[i - 2] as number[])[j - 2] as number) + 1);
      }
      row[j] = best;
    }
  }
  return (d[rows - 1] as number[])[cols - 1] as number;
}

/**
 * The common domain a typed domain was probably meant to be, or null. One edit away always
 * counts; two edits only for domains of 8 or more characters, so short real domains are left
 * alone. The first closest domain in `COMMON_EMAIL_DOMAINS` wins a tie.
 */
export function suggestDomain(domain: string): string | null {
  if (COMMON_EMAIL_DOMAINS.includes(domain)) return null;
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of COMMON_EMAIL_DOMAINS) {
    const distance = editDistance(domain, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  if (bestDistance === 1 || (bestDistance === 2 && domain.length >= 8)) return best;
  return null;
}

/**
 * Checks and normalises a typed address: Unicode NFC, surrounding spaces trimmed, lower case.
 * Anything with spaces inside, a display name (`Kim <kim@x.com>`) or non-ASCII characters is
 * refused rather than guessed at.
 */
export function parseEmail(input: string): EmailParse {
  const email = input.normalize("NFC").trim().toLowerCase();
  if (email.length === 0) return { ok: false, reason: "empty" };
  if (email.length > EMAIL_MAX_LENGTH) return { ok: false, reason: "too_long" };
  if (!EMAIL_PATTERN.test(email)) return { ok: false, reason: "invalid" };
  const at = email.lastIndexOf("@");
  const fixed = suggestDomain(email.slice(at + 1));
  return { ok: true, email, suggestion: fixed ? `${email.slice(0, at + 1)}${fixed}` : null };
}

/** `k•••@gmail.com`: the first character of the local part, then the whole domain. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "•••";
  const first = Array.from(email.slice(0, at))[0] ?? "";
  return `${first}•••@${email.slice(at + 1)}`;
}
