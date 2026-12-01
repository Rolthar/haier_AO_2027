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
  IsoDateTimeSchema,
  StationIdSchema,
  UuidSchema,
} from "./common.ts";
import { EmailSchema } from "./email.ts";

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

/**
 * POST /api/v1/device/photos. Safe to repeat: the cloud inserts the photo only if it is new.
 *
 * Photos are delivered by email only (the photo attached, plus a download link), so every photo
 * has an address, and only an adult gives one: the guest, or the responsible adult when a child
 * is in the photo (`minorInPhoto`). The address is normalised by `parseEmail` (lower case).
 */
export const PhotoRegisterRequestSchema = z.object({
  photoId: UuidSchema,
  /** Made by the Pi at capture time; the cloud stores it hashed as the first download link. */
  linkToken: LinkTokenSchema,
  capturedAt: IsoDateTimeSchema,
  email: EmailSchema,
  /** The answer to "Are you 18 or over?", which must be yes. */
  adultConfirmed: z.literal(true),
  minorInPhoto: z.boolean(),
  consentVersion: ConsentVersionSchema,
  sha256: Sha256HexSchema,
  bytes: PhotoBytesSchema,
  frameVersion: z.string().min(1).max(64),
});
export type PhotoRegisterRequest = z.infer<typeof PhotoRegisterRequestSchema>;

/** Cloud state of the photo file. `deleted` covers "Delete my photo" and retention. */
export const PhotoStateSchema = z.enum(["registered", "uploaded", "deleted"]);
export type PhotoState = z.infer<typeof PhotoStateSchema>;

/**
 * Cloud state of the photo's email. `none` means not queued yet (the photo is not uploaded).
 * `bounced` means the recipient's mail server refused it (or the guest marked it as spam): the
 * address needs fixing. `failed` means the cloud gave up sending.
 */
export const DeliveryStateSchema = z.enum([
  "none",
  "queued",
  "sent",
  "delivered",
  "bounced",
  "failed",
]);
export type DeliveryState = z.infer<typeof DeliveryStateSchema>;

export const PhotoStatusSchema = z.object({
  photoId: UuidSchema,
  photo: PhotoStateSchema,
  delivery: DeliveryStateSchema,
  /** The masked address the email goes to, for the iPad status list, e.g. `k•••@gmail.com`. */
  emailMasked: z.string().nullable(),
  /** False once the link is revoked (fix email, "Not your photo?") or expired. */
  linkActive: z.boolean(),
  updatedAt: IsoDateTimeSchema,
});
export type PhotoStatus = z.infer<typeof PhotoStatusSchema>;

/** A signed upload URL on the cloud app, valid for 2 hours. Upload with a single PUT (no device token needed). */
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
 * then creates the download link and queues the email. Safe to repeat.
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
 * relays the ambassador's Fix email and Resend.
 *
 * `fix_email` revokes the old download link (including the token the Pi made) and the cloud
 * mints the replacement link token itself; the Pi never learns it. A copy already emailed to the
 * wrong address cannot be recalled; only its link stops working.
 * Only an adult can give an address, so the command must carry `adultConfirmed: true`.
 */
export const PhotoCommandRequestSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("fix_email"),
    idempotencyKey: UuidSchema,
    issuedAt: IsoDateTimeSchema,
    email: EmailSchema,
    adultConfirmed: z.literal(true),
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

const TennisEntryBaseSchema = z.object({
  id: UuidSchema,
  createdAt: IsoDateTimeSchema,
  /** Only adults give details, so every entry has `adultConfirmed: true`. */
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
  consentVersion: ConsentVersionSchema,
});

/**
 * One tennis lead. An entry is stored only with a marketing opt-in or as a prize-draw entry, so
 * at least one of `consentMarketing: true` and `prizeDrawEntry: true` is required. An entry with
 * neither is never sent. `prizeDrawEntry` may be left out, meaning false.
 */
export const TennisEntrySchema = z.union([
  TennisEntryBaseSchema.extend({
    consentMarketing: z.literal(true),
    prizeDrawEntry: z.boolean().optional(),
  }),
  TennisEntryBaseSchema.extend({
    consentMarketing: z.boolean(),
    prizeDrawEntry: z.literal(true),
  }),
]);
export type TennisEntry = z.infer<typeof TennisEntrySchema>;

export const ENTRIES_MAX_BATCH = 50;

/**
 * POST /api/v1/device/entries. The iPad validates each entry with this before queueing it.
 *
 * The cloud answers 200 with a result per entry (`stored` and `rejected`) whenever the batch
 * envelope is valid, so one bad entry never blocks the outbox. It parses the body with
 * `EntriesBatchEnvelopeSchema`, then each entry with `TennisEntrySchema`. A 4xx means the whole
 * request was unusable (bad token, bad envelope); the iPad keeps the batch and logs it.
 */
export const EntriesBatchRequestSchema = z.object({
  entries: z.array(TennisEntrySchema).min(1).max(ENTRIES_MAX_BATCH),
});
export type EntriesBatchRequest = z.infer<typeof EntriesBatchRequestSchema>;

/** The cloud's first pass: just enough to report on each entry by id. */
export const EntriesBatchEnvelopeSchema = z.object({
  entries: z
    .array(z.looseObject({ id: UuidSchema }))
    .min(1)
    .max(ENTRIES_MAX_BATCH),
});
export type EntriesBatchEnvelope = z.infer<typeof EntriesBatchEnvelopeSchema>;

/**
 * Why an entry was refused. `invalid`: it fails `TennisEntrySchema`. `conflict`: the id is already
 * stored with different content. The iPad drops rejected entries from its outbox.
 */
export const EntryRejectionCodeSchema = z.enum(["invalid", "conflict"]);
export type EntryRejectionCode = z.infer<typeof EntryRejectionCodeSchema>;

export const EntriesBatchResponseSchema = z.object({
  /** Every ID now stored, new or already seen. The iPad removes these from its outbox. */
  stored: z.array(UuidSchema),
  /** Entries the cloud will never accept. The iPad removes these too. */
  rejected: z.array(z.object({ id: UuidSchema, code: EntryRejectionCodeSchema })),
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
