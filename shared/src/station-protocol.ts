/**
 * WebSocket protocol between a station server (Precision Pi, Rally mini PC) and its clients:
 * the ambassador iPad, the TV page (Precision) and Unity (Rally, `ws://127.0.0.1:8080/game`).
 *
 * Every message is JSON: `{ "v": 1, "type": "…", "id": "<uuid>", …fields }`.
 *
 * - Every client sends `hello` on connect. The server answers `welcome`, then sends a full
 *   `station.snapshot` to every client on connect and on every change.
 * - The server owns who is playing and the leaderboard. Unity owns what happened in a rally.
 * - Unity keeps an unacknowledged `game.result` and resends it (also inside `hello`) until it gets
 *   `result.ack`. The server treats results as idempotent by `sessionId`.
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

export const StationStateSchema = z.enum([
  "idle",
  "ready",
  "countdown",
  "playing",
  "result",
  "leaderboard",
]);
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
  /** True when started from the button or pad without the iPad ("Guest"). */
  walkUp: z.boolean(),
  settingsVersion: z.number().int().nonnegative(),
  startedAt: IsoDateTimeSchema.nullable(),
});
export type Session = z.infer<typeof SessionSchema>;

export const ResultOutcomeSchema = z.enum(["scored", "too_early", "missed", "aborted"]);

export const LastResultSchema = z.object({
  sessionId: UuidSchema,
  displayName: DisplayNameSchema,
  outcome: ResultOutcomeSchema,
  /** Null unless `outcome` is `scored`. */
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

export const ClientRoleSchema = z.enum(["ambassador", "display", "game"]);
export type ClientRole = z.infer<typeof ClientRoleSchema>;

export const GamePhaseSchema = z.enum([
  "attract",
  "ready",
  "countdown",
  "playing",
  "result",
  "leaderboard",
]);

/** Rally result, as Unity reports it. The server uses `durationMs` as the score. */
export const GameResultFieldsSchema = z.object({
  sessionId: UuidSchema,
  durationMs: z.number().int().nonnegative(),
  steps: z.number().int().nonnegative(),
  peakRate: z.number().nonnegative(),
  endedBy: z.enum(["too_slow", "cap", "abort"]),
  flags: z.array(z.string().max(64)).max(20),
});
export type GameResultFields = z.infer<typeof GameResultFieldsSchema>;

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
  /** Unity: the session it was playing when it last disconnected, if any. */
  activeSessionId: UuidSchema.nullable().optional(),
  /** Unity: results not yet acknowledged with `result.ack`. */
  pendingResults: z.array(GameResultFieldsSchema).max(20).optional(),
});

/** Ambassador: set the next player. The server checks the name and replies `error` if refused. */
export const PlayerSetMessageSchema = message("player.set", { displayName: z.string().max(64) });
/** Ambassador: start the ready session. */
export const GamePlayMessageSchema = message("game.play", { sessionId: UuidSchema });
/** Ambassador: abort the current session. */
export const GameAbortMessageSchema = message("game.abort", { sessionId: UuidSchema });
/** Ambassador: queue the last player again (after an abort or a Unity restart). */
export const GameReplayMessageSchema = message("game.replay", {});
/** Ambassador settings page: replace the station settings. */
export const SettingsSetMessageSchema = message("settings.update", {
  settings: StationSettingsSchema,
});

/** Unity: live state, 2 to 4 times a second while playing. Relayed to the ambassador iPads. */
export const GameStateMessageSchema = message("game.state", {
  phase: GamePhaseSchema,
  sessionId: UuidSchema.nullable(),
  elapsedMs: z.number().int().nonnegative(),
  /** Current step rate, steps per second. */
  rate: z.number().nonnegative().nullable(),
  /** Required step rate, steps per second. */
  required: z.number().nonnegative().nullable(),
});
/** Unity: a finished rally. Resent until `result.ack`. */
export const GameResultMessageSchema = message("game.result", GameResultFieldsSchema.shape);
/**
 * Unity: walk-up mode. The player stood on the pad for 3 s with no game running. The server
 * starts a "Guest" game (or the queued player's game) and answers `session.ready` then
 * `session.start`, or ignores it if a game is in progress.
 */
export const GameWalkupMessageSchema = message("game.walkup", {});
/** Unity: health of the pad and the game. */
export const DeviceStatusMessageSchema = message("device.status", {
  padConnected: z.boolean(),
  fps: z.number().nonnegative(),
  display: z.string().max(64).optional(),
});

export const ClientMessageSchema = z.discriminatedUnion("type", [
  HelloMessageSchema,
  PlayerSetMessageSchema,
  GamePlayMessageSchema,
  GameAbortMessageSchema,
  GameReplayMessageSchema,
  SettingsSetMessageSchema,
  GameStateMessageSchema,
  GameResultMessageSchema,
  GameWalkupMessageSchema,
  DeviceStatusMessageSchema,
  PingMessageSchema,
  PongMessageSchema,
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ---------------------------------------------------------------------------------------------
// Server → client

export const WelcomeMessageSchema = message("welcome", {
  station: StationIdSchema,
  settingsVersion: z.number().int().nonnegative(),
  settings: StationSettingsSchema,
  leaderboard: z.array(LeaderboardEntrySchema).max(LEADERBOARD_SIZE),
  /** The current session, if one is ready or playing. */
  session: SessionSchema.nullable(),
});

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
  health: z.object({
    /** Unity (Rally) or the TV page (Precision) is connected. */
    gameConnected: z.boolean(),
    /** The pad (Rally) or the Plasma and button (Precision); null if unknown. */
    inputConnected: z.boolean().nullable(),
    cloudReachable: z.boolean(),
  }),
});

/** Unity shows "Next up". */
export const SessionReadyMessageSchema = message("session.ready", {
  sessionId: UuidSchema,
  player: PlayerSchema,
  settingsVersion: z.number().int().nonnegative(),
});
/** The ambassador pressed Play. Unity starts the countdown. */
export const SessionStartMessageSchema = message("session.start", { sessionId: UuidSchema });
export const SessionAbortMessageSchema = message("session.abort", {
  sessionId: UuidSchema,
  reason: z.enum(["ambassador", "interrupted", "timeout", "error"]),
});
export const ResultAckMessageSchema = message("result.ack", {
  sessionId: UuidSchema,
  rank: z.number().int().positive().nullable(),
  entryId: UuidSchema.nullable(),
});
export const LeaderboardUpdateMessageSchema = message("leaderboard.update", {
  entries: z.array(LeaderboardEntrySchema).max(LEADERBOARD_SIZE),
  highlightEntryId: UuidSchema.nullable(),
});
/** The full settings, sent after any change. */
export const SettingsBroadcastMessageSchema = message("settings.update", {
  settingsVersion: z.number().int().nonnegative(),
  settings: StationSettingsSchema,
});
/** A command was refused, for example a name that failed the filter. */
export const ErrorMessageSchema = message("error", {
  replyTo: UuidSchema.nullable(),
  code: z.enum(["invalid_message", "name_rejected", "invalid_state", "stale_session", "internal"]),
  message: z.string().max(200),
});

export const ServerMessageSchema = z.discriminatedUnion("type", [
  WelcomeMessageSchema,
  StationSnapshotMessageSchema,
  SessionReadyMessageSchema,
  SessionStartMessageSchema,
  SessionAbortMessageSchema,
  ResultAckMessageSchema,
  LeaderboardUpdateMessageSchema,
  SettingsBroadcastMessageSchema,
  GameStateMessageSchema,
  ErrorMessageSchema,
  PingMessageSchema,
  PongMessageSchema,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

export type ClientMessageType = ClientMessage["type"];
export type ServerMessageType = ServerMessage["type"];
export type ClientMessageOf<T extends ClientMessageType> = Extract<ClientMessage, { type: T }>;
export type ServerMessageOf<T extends ServerMessageType> = Extract<ServerMessage, { type: T }>;

/** Message types Unity sends and receives (the Rally contract in docs/PLAN.md). */
export const UNITY_SENDS = [
  "hello",
  "game.state",
  "game.result",
  "game.walkup",
  "device.status",
  "ping",
  "pong",
] as const;
export const UNITY_RECEIVES = [
  "welcome",
  "session.ready",
  "session.start",
  "session.abort",
  "leaderboard.update",
  "settings.update",
  "result.ack",
  "ping",
  "pong",
] as const;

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
    "settings.update": SettingsSetMessageSchema,
    "game.state": GameStateMessageSchema,
    "game.result": GameResultMessageSchema,
    "game.walkup": GameWalkupMessageSchema,
    "device.status": DeviceStatusMessageSchema,
    ping: PingMessageSchema,
    pong: PongMessageSchema,
  },
  server: {
    welcome: WelcomeMessageSchema,
    "station.snapshot": StationSnapshotMessageSchema,
    "session.ready": SessionReadyMessageSchema,
    "session.start": SessionStartMessageSchema,
    "session.abort": SessionAbortMessageSchema,
    "result.ack": ResultAckMessageSchema,
    "leaderboard.update": LeaderboardUpdateMessageSchema,
    "settings.update": SettingsBroadcastMessageSchema,
    "game.state": GameStateMessageSchema,
    error: ErrorMessageSchema,
    ping: PingMessageSchema,
    pong: PongMessageSchema,
  },
} as const satisfies Record<Direction, Record<string, z.ZodType>>;
