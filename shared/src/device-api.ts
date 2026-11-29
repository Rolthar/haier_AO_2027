/**
 * Device → cloud API, `/api/v1/device/*` (docs/PLAN.md, "Device → cloud API").
 *
 * Every request carries `Authorization: Bearer <device token>`. The token identifies the device,
 * so no body carries a device ID. Every record ID is a UUID made on the device, so every request
 * can be repeated safely. Errors use `ApiErrorSchema` with a 4xx or 5xx status.
 */
import { z } from "zod";
import {
  ConsentVersionSchema,
  DayKeySchema,
  E164Schema,
  IsoDateTimeSchema,
  StationIdSchema,
  UuidSchema,
} from "./common.ts";

export const DEVICE_API_BASE = "/api/v1/device";

export const deviceApiPaths = {
  heartbeat: `${DEVICE_API_BASE}/heartbeat`,
  photos: `${DEVICE_API_BASE}/photos`,
  photoComplete: (photoId: string) => `${DEVICE_API_BASE}/photos/${photoId}/complete`,
  photoCommands: (photoId: string) => `${DEVICE_API_BASE}/photos/${photoId}/commands`,
  /** `GET`, with `?ids=<uuid>,<uuid>,…` (at most `PHOTO_STATUS_MAX_IDS`). */
  photoStatus: `${DEVICE_API_BASE}/photos/status`,
  entries: `${DEVICE_API_BASE}/entries`,
} as const;

// ---------------------------------------------------------------------------------------------
// Errors

export const ApiErrorCodeSchema = z.enum([
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "rate_limited",
  "internal",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: ApiErrorCodeSchema,
    message: z.string(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// ---------------------------------------------------------------------------------------------
// Heartbeat: POST /api/v1/device/heartbeat, every 60 s from every station and bench iPad

const HeartbeatBaseSchema = z.object({
  sentAt: IsoDateTimeSchema,
  appVersion: z.string().min(1).max(64),
  uptimeS: z.number().int().nonnegative(),
  diskFreeMb: z.number().nonnegative().optional(),
  cpuTempC: z.number().optional(),
  wifiRssiDbm: z.number().optional(),
  lastError: z.string().max(500).optional(),
});

/** Precision Pi and Rally mini PC. Counts and top scores only, never names. */
export const StationHeartbeatSchema = HeartbeatBaseSchema.extend({
  kind: z.literal("station"),
  station: StationIdSchema,
  stats: z.object({
    day: DayKeySchema,
    plays: z.number().int().nonnegative(),
    /** Best first. Error in ms for Precision, duration in ms for Rally. */
    topScores: z.array(z.number().nonnegative()).max(10),
  }),
});

export const PhotoHeartbeatSchema = HeartbeatBaseSchema.extend({
  kind: z.literal("photo"),
  cameraOk: z.boolean(),
  lastCaptureAt: IsoDateTimeSchema.nullable(),
  queueDepth: z.number().int().nonnegative(),
  oldestPendingAgeS: z.number().int().nonnegative().nullable(),
});

export const BenchStateSchema = z.enum([
  "attract",
  "form",
  "loading",
  "playing",
  "thanks",
  "offline",
]);

export const BenchHeartbeatSchema = HeartbeatBaseSchema.extend({
  kind: z.literal("bench"),
  state: BenchStateSchema,
  outboxDepth: z.number().int().nonnegative(),
  gameReachable: z.boolean(),
  lastGameAt: IsoDateTimeSchema.nullable(),
});

export const HeartbeatRequestSchema = z.discriminatedUnion("kind", [
  StationHeartbeatSchema,
  PhotoHeartbeatSchema,
  BenchHeartbeatSchema,
]);
export type HeartbeatRequest = z.infer<typeof HeartbeatRequestSchema>;

/**
 * A command for the device, carried in the heartbeat response. A device runs each command id
 * once and ignores repeats.
 */
export const DeviceCommandSchema = z.discriminatedUnion("type", [
  z.object({ id: UuidSchema, type: z.literal("reload") }),
  z.object({ id: UuidSchema, type: z.literal("pause"), message: z.string().max(200).optional() }),
  z.object({ id: UuidSchema, type: z.literal("resume") }),
]);
export type DeviceCommand = z.infer<typeof DeviceCommandSchema>;

export const HeartbeatResponseSchema = z.object({
  ok: z.literal(true),
  serverTime: IsoDateTimeSchema,
  commands: z.array(DeviceCommandSchema),
});
export type HeartbeatResponse = z.infer<typeof HeartbeatResponseSchema>;

// ---------------------------------------------------------------------------------------------
// Photos (Photo Pi only)

/** The download token the Pi makes at capture time: 16 characters, base62. */
export const LinkTokenSchema = z
  .string()
  .regex(/^[0-9A-Za-z]{16}$/, "Expected 16 base62 characters");

export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/, "Expected lowercase hex SHA-256");

/** The framed web-size JPEG is about 500 KB; anything over 15 MB is a bug. */
export const PHOTO_MAX_BYTES = 15_000_000;
export const PhotoBytesSchema = z.number().int().positive().max(PHOTO_MAX_BYTES);

/** POST /api/v1/device/photos. Safe to repeat: the cloud inserts the photo only if it is new. */
export const PhotoRegisterRequestSchema = z
  .object({
    photoId: UuidSchema,
    linkToken: LinkTokenSchema,
    capturedAt: IsoDateTimeSchema,
    /** Absent for QR-only guests. */
    phoneE164: E164Schema.optional(),
    /** The answer to "Are you 18 or over?". */
    adultConfirmed: z.boolean(),
    minorInPhoto: z.boolean(),
    consentVersion: ConsentVersionSchema,
    sha256: Sha256HexSchema,
    bytes: PhotoBytesSchema,
    frameVersion: z.string().min(1).max(64),
  })
  .refine((r) => r.phoneE164 === undefined || r.adultConfirmed, {
    message: "A phone number can only be given by an adult",
    path: ["phoneE164"],
  });
export type PhotoRegisterRequest = z.infer<typeof PhotoRegisterRequestSchema>;

/** Cloud state of the photo file. `deleted` covers "Delete my photo" and retention. */
export const PhotoStateSchema = z.enum(["registered", "uploaded", "deleted"]);
export type PhotoState = z.infer<typeof PhotoStateSchema>;

/** Cloud state of the photo's SMS. `none` means no number was given. */
export const SmsStateSchema = z.enum(["none", "queued", "sent", "delivered", "failed"]);
export type SmsState = z.infer<typeof SmsStateSchema>;

export const PhotoStatusSchema = z.object({
  photoId: UuidSchema,
  photo: PhotoStateSchema,
  sms: SmsStateSchema,
  /** The masked number the SMS goes to, for the iPad status list, e.g. `+61 4•• ••• 678`. */
  phoneMasked: z.string().nullable(),
  /** False once the link is revoked (fix number, "Not your photo?") or expired. */
  linkActive: z.boolean(),
  updatedAt: IsoDateTimeSchema,
});
export type PhotoStatus = z.infer<typeof PhotoStatusSchema>;

/** A Supabase Storage signed upload URL, valid for 2 hours. Upload with a single PUT. */
export const SignedUploadSchema = z.object({
  signedUrl: z.url(),
  token: z.string().min(1),
  path: z.string().min(1),
  expiresAt: IsoDateTimeSchema,
});
export type SignedUpload = z.infer<typeof SignedUploadSchema>;

export const PhotoRegisterResponseSchema = z.object({
  status: PhotoStatusSchema,
  /** Null when the file is already uploaded, so there is nothing to upload. */
  upload: SignedUploadSchema.nullable(),
});
export type PhotoRegisterResponse = z.infer<typeof PhotoRegisterResponseSchema>;

/**
 * POST /api/v1/device/photos/{photoId}/complete. The cloud checks the stored file against these,
 * then creates the download link and queues the SMS. Safe to repeat.
 */
export const PhotoCompleteRequestSchema = z.object({
  sha256: Sha256HexSchema,
  bytes: PhotoBytesSchema,
});
export type PhotoCompleteRequest = z.infer<typeof PhotoCompleteRequestSchema>;

export const PhotoCompleteResponseSchema = z.object({ status: PhotoStatusSchema });
export type PhotoCompleteResponse = z.infer<typeof PhotoCompleteResponseSchema>;

/**
 * POST /api/v1/device/photos/{photoId}/commands. The cloud is the only writer of messages; the Pi
 * relays the ambassador's Fix number and Resend. Fix number revokes the old link.
 */
export const PhotoCommandRequestSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("fix_number"),
    idempotencyKey: UuidSchema,
    issuedAt: IsoDateTimeSchema,
    phoneE164: E164Schema,
  }),
  z.object({
    type: z.literal("resend"),
    idempotencyKey: UuidSchema,
    issuedAt: IsoDateTimeSchema,
  }),
]);
export type PhotoCommandRequest = z.infer<typeof PhotoCommandRequestSchema>;

export const PhotoCommandResponseSchema = z.object({
  idempotencyKey: UuidSchema,
  /** `duplicate` when this idempotency key was already applied. */
  result: z.enum(["applied", "duplicate"]),
  status: PhotoStatusSchema,
});
export type PhotoCommandResponse = z.infer<typeof PhotoCommandResponseSchema>;

/** GET /api/v1/device/photos/status?ids=… */
export const PHOTO_STATUS_MAX_IDS = 100;

export const PhotoStatusIdsSchema = z.array(UuidSchema).min(1).max(PHOTO_STATUS_MAX_IDS);

/** Parses the `ids` query parameter (comma separated UUIDs). */
export function parsePhotoStatusIds(ids: string | null | undefined) {
  const list = (ids ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return PhotoStatusIdsSchema.safeParse(list);
}

export const PhotoStatusResponseSchema = z.object({
  photos: z.array(PhotoStatusSchema),
  /** IDs the cloud has never seen. The Pi registers them again. */
  unknownIds: z.array(UuidSchema),
});
export type PhotoStatusResponse = z.infer<typeof PhotoStatusResponseSchema>;

// ---------------------------------------------------------------------------------------------
// Tennis entries: POST /api/v1/device/entries, from the bench iPads' outbox

/** Only adults give details, so every entry has `adultConfirmed: true`. */
export const TennisEntrySchema = z.object({
  id: UuidSchema,
  createdAt: IsoDateTimeSchema,
  adultConfirmed: z.literal(true),
  firstName: z.string().trim().min(1).max(50),
  email: z.email().max(254),
  /** Australian postcode, optional. */
  postcode: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
  /** Appliance interest, optional, e.g. `fridge`. */
  appliance: z
    .string()
    .regex(/^[a-z0-9_-]{1,32}$/)
    .optional(),
  consentMarketing: z.boolean(),
  consentVersion: ConsentVersionSchema,
});
export type TennisEntry = z.infer<typeof TennisEntrySchema>;

export const ENTRIES_MAX_BATCH = 50;

export const EntriesBatchRequestSchema = z.object({
  entries: z.array(TennisEntrySchema).min(1).max(ENTRIES_MAX_BATCH),
});
export type EntriesBatchRequest = z.infer<typeof EntriesBatchRequestSchema>;

export const EntriesBatchResponseSchema = z.object({
  /** Every ID now stored, new or already seen. The iPad removes these from its outbox. */
  stored: z.array(UuidSchema),
});
export type EntriesBatchResponse = z.infer<typeof EntriesBatchResponseSchema>;

// ---------------------------------------------------------------------------------------------

/** Every device API body schema, by name. Used for the JSON Schema export and the fixtures. */
export const deviceApiSchemas = {
  "api-error": ApiErrorSchema,
  "heartbeat-request": HeartbeatRequestSchema,
  "heartbeat-response": HeartbeatResponseSchema,
  "photo-register-request": PhotoRegisterRequestSchema,
  "photo-register-response": PhotoRegisterResponseSchema,
  "photo-complete-request": PhotoCompleteRequestSchema,
  "photo-complete-response": PhotoCompleteResponseSchema,
  "photo-command-request": PhotoCommandRequestSchema,
  "photo-command-response": PhotoCommandResponseSchema,
  "photo-status-response": PhotoStatusResponseSchema,
  "entries-batch-request": EntriesBatchRequestSchema,
  "entries-batch-response": EntriesBatchResponseSchema,
} as const;
