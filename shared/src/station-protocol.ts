/**
 * WebSocket protocol between a station server (Precision Pi, Rally mini PC) and its ambassador
 * iPads (`ws://<station>:8080/ws`). The game itself (Precision's game process, Rally's Unity)
 * does not use it: it polls the HTTP game API in `game-api.ts`.
 *
 * Every message is JSON: `{ "v": 1, "type": "…", "id": "<uuid>", …fields }`.
 *
 * - Every client sends `hello` on connect. The server sends a full `station.snapshot`, settings
 *   included, on connect and on every change.
 * - The server owns who is playing and the leaderboard.
 * - Either side sends `ping` every 2 s and answers `pong`; a link is dead after 6 s of silence.
 * - Receivers ignore message types they do not know (`parseMessage` reports `unknown_type`) and
 *   fields they do not know, so new types and optional fields can be added within v1. The JSON
 *   Schema export allows extra properties for the same reason.
 */
import { z } from "zod";
import {
  DisplayNameSchema,
  IsoDateTimeSchema,
  newUuid,
  StationIdSchema,
  UuidSchema,
} from "./common.ts";

export { DisplayNameSchema };

export const STATION_PROTOCOL_VERSION = 1;
export const PING_INTERVAL_MS = 2_000;
export const LINK_DEAD_AFTER_MS = 6_000;
export const LEADERBOARD_SIZE = 10;

// ---------------------------------------------------------------------------------------------
// Shared payload types

/**
 * idle → ready (a player is queued) → waiting (Play pressed; the game has not started it yet)
 * → playing → idle (with the result in `lastResult`). The game owns the result and leaderboard
 * screens.
 */
export const StationStateSchema = z.enum(["idle", "ready", "waiting", "playing"]);
export type StationState = z.infer<typeof StationStateSchema>;

export const PlayerSchema = z.object({ displayName: DisplayNameSchema });
export type Player = z.infer<typeof PlayerSchema>;

export const LeaderboardEntrySchema = z.object({
  entryId: UuidSchema,
  rank: z.number().int().positive(),
  displayName: DisplayNameSchema,
  /** Precision: error in ms (lower is better). Rally: duration in ms (higher is better). */
  score: z.number().nonnegative(),
  playedAt: IsoDateTimeSchema,
});
export type LeaderboardEntry = z.infer<typeof LeaderboardEntrySchema>;

export const SessionSchema = z.object({
  sessionId: UuidSchema,
  player: PlayerSchema,
  settingsVersion: z.number().int().nonnegative(),
  startedAt: IsoDateTimeSchema.nullable(),
});
export type Session = z.infer<typeof SessionSchema>;

/**
 * How a game ended, as the game reports it. `scored` (Precision), `too_slow` and `cap` (Rally:
 * how the rally ended) carry a score and go on the leaderboard. `too_early` and `missed`
 * (Precision) and `fault` (the game could not run, such as the LED controller missing at launch)
 * do not.
 */
export const OutcomeSchema = z.enum(["scored", "too_slow", "cap", "too_early", "missed", "fault"]);
export type Outcome = z.infer<typeof OutcomeSchema>;

const SCORING: readonly string[] = ["scored", "too_slow", "cap"];

/** True when this outcome carries a score. */
export function outcomeHasScore(outcome: Outcome | "aborted"): boolean {
  return SCORING.includes(outcome);
}

export const LastResultSchema = z.object({
  sessionId: UuidSchema,
  displayName: DisplayNameSchema,
  /** A game outcome, or `aborted`: the docent's Abort (never sent by a game). */
  outcome: z.union([OutcomeSchema, z.literal("aborted")]),
  /** Null unless the outcome carries a score (`outcomeHasScore`). */
  score: z.number().nonnegative().nullable(),
  /** Rank on today's board, or null if it did not score. */
  rank: z.number().int().positive().nullable(),
  entryId: UuidSchema.nullable(),
  endedAt: IsoDateTimeSchema,
});
export type LastResult = z.infer<typeof LastResultSchema>;

const timingSettings = {
  countdownMs: z.number().int().min(0).max(10_000),
  resultMs: z.number().int().min(0).max(60_000),
  leaderboardMs: z.number().int().min(0).max(120_000),
  /**
   * First leaderboard day (`YYYY-MM-DD`, as `todayKey`) of the event board. Results from earlier
   * days, such as rehearsals, are left off it. Absent or null: every result counts.
   */
  eventStartDate: z.iso.date().nullable().optional(),
};

/**
 * Precision settings. `pauseMinMs <= pauseMaxMs` is checked by zod only (on the station server
 * and the settings page); JSON Schema cannot compare two fields, so it is not in the export.
 */
export const PrecisionSettingsSchema = z
  .object({
    station: z.literal("precision"),
    ...timingSettings,
    /** Speed of the light along the strip. */
    speedMps: z.number().positive().max(100),
    /** Length of the target zone at the bottom of the strip. */
    zoneMm: z.number().int().positive().max(2_000),
    /** The random pause between the countdown and launch. */
    pauseMinMs: z.number().int().nonnegative(),
    pauseMaxMs: z.number().int().nonnegative(),
    /** Measured on the bench with a 240 fps video. */
    calibrationOffsetMs: z.number().min(-50).max(50),
    /**
     * Turns the TV page, clockwise, on top of whatever rotation the Pi's desktop has. For a TV
     * mounted the other way up on site. Absent: 0.
     */
    displayRotationDeg: z
      .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
      .optional(),
  })
  .refine((s) => s.pauseMinMs <= s.pauseMaxMs, {
    message: "pauseMinMs must not exceed pauseMaxMs",
    path: ["pauseMaxMs"],
  });
export type PrecisionSettings = z.infer<typeof PrecisionSettingsSchema>;

export const RallySettingsSchema = z.object({
  station: z.literal("rally"),
  ...timingSettings,
  /** Ignore a second press of the same panel within this time (bounce). */
  panelLockoutMs: z.number().int().nonnegative().max(500),
  /**
   * Steps closer together than this do not count (hand drumming on the panels). Optional within
   * v1; a game uses 75 when it is missing.
   */
  minStepGapMs: z.number().int().nonnegative().max(500).optional(),
  /** Step rate is measured over this sliding window. */
  rateWindowMs: z.number().int().positive().max(10_000),
  /** Required step rate at the start, in steps per second. */
  startRequiredHz: z.number().positive().max(20),
  /** How fast the required rate rises, in steps per second per second. */
  rampHzPerS: z.number().nonnegative().max(5),
  /** How long the player may stay under the required rate before the rally ends. */
  staminaMs: z.number().int().nonnegative().max(10_000),
  /** Hard cap on a rally. */
  maxDurationMs: z.number().int().positive().max(600_000),
});
export type RallySettings = z.infer<typeof RallySettingsSchema>;

export const StationSettingsSchema = z.discriminatedUnion("station", [
  PrecisionSettingsSchema,
  RallySettingsSchema,
]);
export type StationSettings = z.infer<typeof StationSettingsSchema>;

export const ClientRoleSchema = z.enum(["ambassador"]);
export type ClientRole = z.infer<typeof ClientRoleSchema>;

// ---------------------------------------------------------------------------------------------
// Envelope

function message<const T extends string, S extends z.ZodRawShape>(type: T, shape: S) {
  return z.object({
    v: z.literal(STATION_PROTOCOL_VERSION),
    type: z.literal(type),
    id: UuidSchema,
    ...shape,
  });
}

// ---------------------------------------------------------------------------------------------
// Both directions

export const PingMessageSchema = message("ping", {});
export const PongMessageSchema = message("pong", {
  /** The `id` of the ping being answered. */
  replyTo: UuidSchema,
});

// ---------------------------------------------------------------------------------------------
// Client → server

export const HelloMessageSchema = message("hello", {
  role: ClientRoleSchema,
  station: StationIdSchema,
  build: z.string().min(1).max(64),
  protocol: z.literal(STATION_PROTOCOL_VERSION),
});

/** Ambassador: set the next player. The server checks the name and replies `error` if refused. */
export const PlayerSetMessageSchema = message("player.set", { displayName: z.string().max(64) });
/** Ambassador: start the ready session. */
export const GamePlayMessageSchema = message("game.play", { sessionId: UuidSchema });
/** Ambassador: abort the current session. */
export const GameAbortMessageSchema = message("game.abort", { sessionId: UuidSchema });
/** Ambassador: queue the last player again (after an abort or a game restart). */
export const GameReplayMessageSchema = message("game.replay", {});
/** Ambassador settings page: replace the station settings (stored as a new version). */
export const SettingsSetMessageSchema = message("settings.set", {
  settings: StationSettingsSchema,
});

export const ClientMessageSchema = z.discriminatedUnion("type", [
  HelloMessageSchema,
  PlayerSetMessageSchema,
  GamePlayMessageSchema,
  GameAbortMessageSchema,
  GameReplayMessageSchema,
  SettingsSetMessageSchema,
  PingMessageSchema,
  PongMessageSchema,
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ---------------------------------------------------------------------------------------------
// Server → client

export const StationSnapshotMessageSchema = message("station.snapshot", {
  station: StationIdSchema,
  state: StationStateSchema,
  /** The current player's session; null when idle. */
  session: SessionSchema.nullable(),
  lastResult: LastResultSchema.nullable(),
  /** The player Replay would queue, or null if there is nothing to replay. */
  replay: PlayerSchema.nullable(),
  leaderboard: z.object({
    day: z.iso.date(),
    today: z.array(LeaderboardEntrySchema).max(LEADERBOARD_SIZE),
    event: z.array(LeaderboardEntrySchema).max(LEADERBOARD_SIZE),
  }),
  settingsVersion: z.number().int().nonnegative(),
  settings: StationSettingsSchema,
  health: z.object({
    /** The game (Unity, or Precision's game process) polled the game API in the last 3 s. */
    gameConnected: z.boolean(),
    /** As the game last reported it (Precision only); null when unknown. */
    button: z.boolean().nullable(),
    /** The LED controller, as the game last reported it (Precision only); null when unknown. */
    plasma: z.boolean().nullable(),
  }),
});

/** A command was refused, for example a name that failed the filter. */
export const ErrorMessageSchema = message("error", {
  replyTo: UuidSchema.nullable(),
  code: z.enum(["invalid_message", "name_rejected", "invalid_state", "stale_session", "internal"]),
  message: z.string().max(200),
});

export const ServerMessageSchema = z.discriminatedUnion("type", [
  StationSnapshotMessageSchema,
  ErrorMessageSchema,
  PingMessageSchema,
  PongMessageSchema,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

export type ClientMessageType = ClientMessage["type"];
export type ServerMessageType = ServerMessage["type"];
export type ClientMessageOf<T extends ClientMessageType> = Extract<ClientMessage, { type: T }>;
export type ServerMessageOf<T extends ServerMessageType> = Extract<ServerMessage, { type: T }>;

// ---------------------------------------------------------------------------------------------
// Parsing

export type Direction = "client" | "server";

/**
 * Why a frame was refused. `unknown_type` means a well-formed object whose `type` this version
 * does not know: receivers should ignore it silently (it may come from a newer peer).
 */
export type ParseFailure = "invalid_json" | "unknown_type" | "invalid";

export type ParseResult<M> =
  | { ok: true; message: M }
  | {
      ok: false;
      reason: ParseFailure;
      error: string;
      /** The `type` field, when the frame had one. */
      type?: string;
      issues?: z.core.$ZodIssue[];
    };

/**
 * Parses one WebSocket frame. `from` is the side that sent it: the server parses with
 * `from: "client"`, a client with `from: "server"`. Accepts the raw text or already-parsed JSON.
 */
export function parseMessage(data: unknown, from: "client"): ParseResult<ClientMessage>;
export function parseMessage(data: unknown, from: "server"): ParseResult<ServerMessage>;
export function parseMessage(
  data: unknown,
  from: Direction,
): ParseResult<ClientMessage | ServerMessage>;
export function parseMessage(
  data: unknown,
  from: Direction,
): ParseResult<ClientMessage | ServerMessage> {
  let value: unknown = data;
  if (typeof data === "string") {
    try {
      value = JSON.parse(data);
    } catch {
      return { ok: false, reason: "invalid_json", error: "Not valid JSON" };
    }
  }
  const type =
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
      ? value.type
      : undefined;
  if (type !== undefined && !Object.hasOwn(stationMessageSchemas[from], type)) {
    return { ok: false, reason: "unknown_type", error: `Unknown message type "${type}"`, type };
  }
  const schema = from === "client" ? ClientMessageSchema : ServerMessageSchema;
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, message: result.data };
  return {
    ok: false,
    reason: "invalid",
    error: z.prettifyError(result.error),
    ...(type === undefined ? {} : { type }),
    issues: result.error.issues,
  };
}

/** Builds a message with `v` and a fresh `id`. Pass an `id` to override it (tests). */
export function makeMessage<M extends ClientMessage | ServerMessage>(
  body: Omit<M, "v" | "id"> & { id?: string },
): M {
  return { v: STATION_PROTOCOL_VERSION, id: newUuid(), ...body } as M;
}

/** Message schemas by direction and type. Used for the JSON Schema export and the fixtures. */
export const stationMessageSchemas = {
  client: {
    hello: HelloMessageSchema,
    "player.set": PlayerSetMessageSchema,
    "game.play": GamePlayMessageSchema,
    "game.abort": GameAbortMessageSchema,
    "game.replay": GameReplayMessageSchema,
    "settings.set": SettingsSetMessageSchema,
    ping: PingMessageSchema,
    pong: PongMessageSchema,
  },
  server: {
    "station.snapshot": StationSnapshotMessageSchema,
    error: ErrorMessageSchema,
    ping: PingMessageSchema,
    pong: PongMessageSchema,
  },
} as const satisfies Record<Direction, Record<string, z.ZodType>>;
