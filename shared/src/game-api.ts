/**
 * Game API: how a game (Precision's game process, Rally's Unity) talks to its station server.
 * Plain HTTP and JSON on the same machine (`http://127.0.0.1:8080`); the server refuses any
 * request that does not come from loopback.
 *
 * 1. `GET /game/session`, about every 500 ms: the session waiting to be played (the docent has
 *    set the name and pressed Play) or playing, plus today's top 10 for attract mode.
 * 2. `POST /game/session/{id}/start`: the game has taken the session. Repeats return 200.
 * 3. `POST /game/session/{id}/result`: the result. Stored once per session; repeats return the
 *    same answer, so a game can retry until it gets a 200.
 *
 * If the docent aborts or replaces the session, `start` and `result` answer 409 and nothing is
 * stored; `GET /game/session` stops returning it, which is how a game notices an abort.
 */
import { z } from "zod";
import { UuidSchema } from "./common.ts";
import {
  LEADERBOARD_SIZE,
  LeaderboardEntrySchema,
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

/** `GET /game/session` */
export const GameSessionResponseSchema = z.object({
  session: GameSessionSchema.nullable(),
  /** Today's top 10, best first. */
  leaderboard: LeaderboardSchema,
});
export type GameSessionResponse = z.infer<typeof GameSessionResponseSchema>;

/** `POST /game/session/{id}/start`, 200. No request body. */
export const GameStartResponseSchema = z.object({ ok: z.literal(true) });
export type GameStartResponse = z.infer<typeof GameStartResponseSchema>;

/**
 * How the game ended. `scored` (Precision), `too_slow` and `cap` (Rally: how the rally ended)
 * carry a score and go on the leaderboard. `too_early` and `missed` (Precision) do not.
 */
export const GameOutcomeSchema = z.enum(["scored", "too_slow", "cap", "too_early", "missed"]);
export type GameOutcome = z.infer<typeof GameOutcomeSchema>;

const SCORED: readonly GameOutcome[] = ["scored", "too_slow", "cap"];

/** True when this outcome carries a score. */
export function outcomeHasScore(outcome: GameOutcome): boolean {
  return SCORED.includes(outcome);
}

/**
 * `POST /game/session/{id}/result`. `score` is in ms: Precision's error (lower is better), Rally's
 * rally length (higher is better). Required for scoring outcomes; null or ignored otherwise.
 */
export const GameResultRequestSchema = z
  .object({
    outcome: GameOutcomeSchema,
    score: z.number().nonnegative().nullable(),
  })
  .refine((r) => !outcomeHasScore(r.outcome) || r.score !== null, {
    message: "A scoring outcome needs a score",
    path: ["score"],
  });
export type GameResultRequest = z.infer<typeof GameResultRequestSchema>;

/** `POST /game/session/{id}/result`, 200. */
export const GameResultResponseSchema = z.object({
  /** Rank on today's board, or null when the outcome has no score. */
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
  "session-response": GameSessionResponseSchema,
  "start-response": GameStartResponseSchema,
  "result-request": GameResultRequestSchema,
  "result-response": GameResultResponseSchema,
  error: GameErrorSchema,
} as const;
