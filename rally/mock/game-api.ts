/**
 * The game ↔ station HTTP contract (Rally's Unity, and Precision), on `http://127.0.0.1:8080`,
 * local requests only:
 *
 * 1. `GET /game/session`, polled every 500 ms while idle:
 *    `{ session: null | { id, player: { displayName }, settings }, leaderboard: [today's top 10] }`.
 * 2. `POST /game/session/{id}/start`: the server marks the session in play. 200, also on a
 *    repeat call; 409 if the session was aborted (the game goes back to attract mode).
 * 3. `POST /game/session/{id}/result` with `{ score, outcome }` (Rally: the duration in ms, and
 *    `"too_slow"` or `"cap"`): `{ rank, entryId, leaderboard }`. The game saves the result first
 *    and retries until 200; 409 means the docent aborted the session, and the result is dropped.
 *
 * The station server branch is adding these schemas to `@haier/shared` (`game-api.ts`). Until it
 * is merged, the mock validates against this local copy; switch the imports to `@haier/shared`
 * then and delete this file.
 */
import { LeaderboardEntrySchema, RallySettingsSchema } from "@haier/shared";
import { z } from "zod";

export const RallyOutcomeSchema = z.enum(["too_slow", "cap"]);
export type RallyOutcome = z.infer<typeof RallyOutcomeSchema>;

export const GameSessionSchema = z.object({
  id: z.string().min(1),
  player: z.object({ displayName: z.string() }),
  settings: RallySettingsSchema,
});
export type GameSession = z.infer<typeof GameSessionSchema>;

const LeaderboardSchema = z.array(LeaderboardEntrySchema).max(10);

export const GameSessionResponseSchema = z.object({
  session: GameSessionSchema.nullable(),
  leaderboard: LeaderboardSchema,
});

export const GameResultRequestSchema = z.object({
  score: z.number().nonnegative(),
  outcome: RallyOutcomeSchema,
});
export type GameResultRequest = z.infer<typeof GameResultRequestSchema>;

export const GameResultResponseSchema = z.object({
  rank: z.number().int().positive().nullable(),
  entryId: z.string().nullable(),
  leaderboard: LeaderboardSchema,
});
export type GameResultResponse = z.infer<typeof GameResultResponseSchema>;

/** A result the game has saved and not yet had a 200 or 409 for. */
export const PendingResultSchema = GameResultRequestSchema.extend({ sessionId: z.string().min(1) });
export type PendingResult = z.infer<typeof PendingResultSchema>;
