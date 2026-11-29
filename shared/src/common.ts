import { z } from "zod";

/**
 * A UUID made on the device. Version 4 (random) and version 7 (time-ordered) are accepted,
 * in either letter case. Every record ID in the system is one of these, so any request can be
 * repeated safely.
 */
export const UuidSchema = z
  .string()
  .regex(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[47][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/,
    "Expected a version 4 or version 7 UUID",
  );
export type Uuid = z.infer<typeof UuidSchema>;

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
