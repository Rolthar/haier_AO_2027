/**
 * Game API: how a game (Precision's game process, Rally's Unity) talks to its station server.
 * Plain HTTP and JSON on the same machine (`http://127.0.0.1:8080`); the server refuses any
 * request that does not come from loopback.
 *
 * 1. `GET /game/session`, about every 500 ms: the session waiting to be played (the docent has
 *    set the name and pressed Play) or playing, plus today's top 10 for attract mode. A game
 *    with its own hardware may report it in the query: `?button=ok|down&plasma=ok|down`.
 * 2. `POST /game/session/{id}/start`: the game has taken the session. Repeats return 200, with
 *    `alreadyStarted: true`.
 * 3. `POST /game/session/{id}/result`: the result. Stored once per session; a repeat stores
 *    nothing and returns the session's current rank, so a game can retry until it gets a 200.
 *
 * If the docent aborts or replaces the session, `start` and `result` answer 409 and nothing is
 * stored; `GET /game/session` stops returning it, which is how a game notices an abort.
 */
import { z } from "zod";
import { UuidSchema } from "./common.ts";
import {
  LEADERBOARD_SIZE,
  LeaderboardEntrySchema,
  OutcomeSchema,
  outcomeHasScore,
  PlayerSchema,
  StationSettingsSchema,
} from "./station-protocol.ts";

export const gameApiPaths = {
  session: "/game/session",
  start: (sessionId: string) => `/game/session/${sessionId}/start`,
  result: (sessionId: string) => `/game/session/${sessionId}/result`,
} as const;

const LeaderboardSchema = z.array(LeaderboardEntrySchema).max(LEADERBOARD_SIZE);

export const GameSessionSchema = z.object({
  id: UuidSchema,
  player: PlayerSchema,
  /** The settings this session is played under. */
  settings: StationSettingsSchema,
});
export type GameSession = z.infer<typeof GameSessionSchema>;

const DeviceStatusSchema = z.enum(["ok", "down"]);

/** `GET /game/session` query, optional. Unity sends none. */
export const GameSessionQuerySchema = z.object({
  button: DeviceStatusSchema.optional(),
  plasma: DeviceStatusSchema.optional(),
});
export type GameSessionQuery = z.infer<typeof GameSessionQuerySchema>;

/** `GET /game/session` */
export const GameSessionResponseSchema = z.object({
  session: GameSessionSchema.nullable(),
  /** The station's current settings, for what applies between games (the TV rotation). */
  settings: StationSettingsSchema.optional(),
  /** Today's top 10, best first. */
  leaderboard: LeaderboardSchema,
});
export type GameSessionResponse = z.infer<typeof GameSessionResponseSchema>;

/**
 * `POST /game/session/{id}/start`, 200. No request body. `alreadyStarted` is true when the
 * session was already playing (a repeat, or the game restarted mid-game).
 */
export const GameStartResponseSchema = z.object({
  ok: z.literal(true),
  alreadyStarted: z.boolean(),
});
export type GameStartResponse = z.infer<typeof GameStartResponseSchema>;

/**
 * `POST /game/session/{id}/result`. `score` is in ms: Precision's error (lower is better), Rally's
 * rally length (higher is better). Required for scoring outcomes; null or ignored otherwise.
 */
export const GameResultRequestSchema = z
  .object({
    outcome: OutcomeSchema,
    score: z.number().nonnegative().nullable(),
  })
  .refine((r) => !outcomeHasScore(r.outcome) || r.score !== null, {
    message: "A scoring outcome needs a score",
    path: ["score"],
  });
export type GameResultRequest = z.infer<typeof GameResultRequestSchema>;

/** `POST /game/session/{id}/result`, 200. */
export const GameResultResponseSchema = z.object({
  /** Rank on today's board now (a repeat gets the current rank), or null without a score. */
  rank: z.number().int().positive().nullable(),
  entryId: UuidSchema.nullable(),
  /** Today's top 10 after this result. */
  leaderboard: LeaderboardSchema,
});
export type GameResultResponse = z.infer<typeof GameResultResponseSchema>;

/**
 * Any refusal. 409 `aborted` or `replaced`: the docent aborted the session or queued someone else
 * (stop, store nothing, go back to polling). 404 `unknown_session`. 400 `invalid_request`.
 * 403 `not_loopback`.
 */
export const GameErrorSchema = z.object({
  reason: z.enum(["aborted", "replaced", "unknown_session", "invalid_request", "not_loopback"]),
  message: z.string(),
});
export type GameError = z.infer<typeof GameErrorSchema>;

/** Every game API body schema, by name. Used for the JSON Schema export and the fixtures. */
export const gameApiSchemas = {
  "session-query": GameSessionQuerySchema,
  "session-response": GameSessionResponseSchema,
  "start-response": GameStartResponseSchema,
  "result-request": GameResultRequestSchema,
  "result-response": GameResultResponseSchema,
  error: GameErrorSchema,
} as const;
