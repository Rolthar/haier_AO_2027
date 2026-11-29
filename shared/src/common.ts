import { z } from "zod";

/**
 * A UUID made on the device. Version 4 (random) and version 7 (time-ordered) are accepted,
 * in either letter case, and parsed to lowercase so case variants are one key. Every record ID
 * in the system is one of these, so any request can be repeated safely.
 */
export const UuidSchema = z
  .string()
  .regex(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[47][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/,
    "Expected a version 4 or version 7 UUID",
  )
  .toLowerCase();
export type Uuid = z.infer<typeof UuidSchema>;

/**
 * A new random (v4) UUID. Uses `crypto.randomUUID` where it exists and falls back to
 * `crypto.getRandomValues`, because `randomUUID` is undefined on pages served over plain HTTP
 * (the station and photo iPad pages).
 */
export function newUuid(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = c.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** An ISO 8601 timestamp with a UTC offset or `Z`, for example `2027-01-20T03:15:00.000Z`. */
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

/** A phone number in E.164 form, for example `+61412345678`. Use `parsePhone` to produce one. */
export const E164Schema = z.e164();
export type E164 = z.infer<typeof E164Schema>;

/** A leaderboard day key, `YYYY-MM-DD`, as produced by `todayKey`. */
export const DayKeySchema = z.iso.date();
export type DayKey = z.infer<typeof DayKeySchema>;

/** The two game stations. */
export const StationIdSchema = z.enum(["precision", "rally"]);
export type StationId = z.infer<typeof StationIdSchema>;

/** A version label for consent wording, for example `photo-delivery-2027-01`. */
export const ConsentVersionSchema = z.string().min(1).max(64);

/** Most characters in a leaderboard display name, counted in Unicode code points. */
export const DISPLAY_NAME_MAX_LENGTH = 12;

/**
 * The characters a display name may use: letters, combining marks, digits, space, hyphen and
 * apostrophe, 1 to 12 code points. ECMA-262 `u` syntax; in Python use the `regex` module
 * (pydantic's Rust engine also supports `\p{L}`).
 */
export const DISPLAY_NAME_PATTERN = /^[\p{L}\p{M}0-9 '-]{1,12}$/u;
/** A display name must contain at least one letter or digit. */
export const DISPLAY_NAME_HAS_LETTER_OR_DIGIT = /[\p{L}0-9]/u;

/** A normalised display name as it travels on the wire. `checkDisplayName` produces one. */
export const DisplayNameSchema = z
  .string()
  .regex(DISPLAY_NAME_PATTERN, "Use 1 to 12 letters, numbers, spaces, hyphens or apostrophes")
  .regex(DISPLAY_NAME_HAS_LETTER_OR_DIGIT, "Include at least one letter or number");
