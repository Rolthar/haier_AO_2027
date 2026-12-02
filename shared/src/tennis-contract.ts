/**
 * `postMessage` contract v1 between the tennis wrapper (`/play`) and Neon Badger's PlayCanvas game
 * in a sandboxed iframe, on another origin or self-hosted on the wrapper's own (docs/PLAN.md,
 * "iPad tennis wrapper"). The contract is optional: a build that posts nothing still works.
 *
 * - The wrapper makes a session id per guest and passes it in the iframe URL as `?session=<uuid>`.
 * - The game posts to `window.parent` with `targetOrigin` set to the wrapper's exact origin.
 * - The receiver checks `event.origin` against its allowlist and `event.source` against the
 *   iframe, then parses `event.data` with `parseTennisMessage`. Anything else is dropped silently.
 * - The game never receives personal data, only the opaque session id.
 * - `game:over` is sent once per session; the wrapper ignores repeats.
 * - `game:activity` is optional: the game sends it at most every 10 s while the guest is touching
 *   the screen. Once the wrapper has seen one, it uses them for its "Still playing?" check.
 */
import { z } from "zod";
import { UuidSchema } from "./common.ts";

export const TENNIS_PROTO = "haier-ao";
export const TENNIS_CONTRACT_VERSION = 1;
export const TENNIS_SESSION_PARAM = "session";

function tennisMessage<const T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.object({
    proto: z.literal(TENNIS_PROTO),
    v: z.literal(TENNIS_CONTRACT_VERSION),
    type: z.literal(type),
    sessionId: UuidSchema,
    /** Sender's `Date.now()`, for logs only. */
    ts: z.number().int().nonnegative().optional(),
    payload,
  });
}

/** The game has loaded and is interactive. */
export const TennisReadyMessageSchema = tennisMessage(
  "game:ready",
  z.object({
    buildVersion: z.string().max(64).optional(),
    loadMs: z.number().int().nonnegative().optional(),
  }),
);

/** The match finished or the guest quit. */
export const TennisOverMessageSchema = tennisMessage(
  "game:over",
  z.object({
    score: z.number().int().nonnegative(),
    /** The appliance the guest picked in the game, e.g. `fridge`. */
    appliance: z
      .string()
      .regex(/^[a-z0-9_-]{1,32}$/)
      .optional(),
    durationMs: z.number().int().nonnegative(),
    outcome: z.enum(["finished", "quit", "timeout"]).optional(),
  }),
);

/** A fatal error, for example a lost WebGL context. */
export const TennisErrorMessageSchema = tennisMessage(
  "game:error",
  z.object({
    code: z.enum(["LOAD_FAILED", "WEBGL_CONTEXT_LOST", "OOM", "OTHER"]),
    message: z.string().max(500).optional(),
  }),
);

/**
 * Optional. The guest is touching the screen. Sent at most once every 10 s while they are, so the
 * wrapper can tell an active player from an abandoned game (touches inside the iframe never reach
 * the wrapper).
 */
export const TennisActivityMessageSchema = tennisMessage("game:activity", z.object({}));

export const TennisMessageSchema = z.discriminatedUnion("type", [
  TennisReadyMessageSchema,
  TennisOverMessageSchema,
  TennisErrorMessageSchema,
  TennisActivityMessageSchema,
]);
export type TennisMessage = z.infer<typeof TennisMessageSchema>;
export type TennisMessageType = TennisMessage["type"];

/**
 * Parses `event.data` from the game. Returns null for anything that is not a valid v1 message for
 * the expected session. Check `event.origin` and `event.source` before calling this.
 */
export function parseTennisMessage(data: unknown, expectedSessionId: string): TennisMessage | null {
  const result = TennisMessageSchema.safeParse(data);
  if (!result.success) return null;
  if (result.data.sessionId.toLowerCase() !== expectedSessionId.toLowerCase()) return null;
  return result.data;
}

/** Adds the session id to the game URL. */
export function buildTennisGameUrl(gameUrl: string, sessionId: string): string {
  const url = new URL(gameUrl);
  url.searchParams.set(TENNIS_SESSION_PARAM, sessionId);
  return url.toString();
}

/** Exact-match origin check against an allowlist, e.g. `["https://game.example.com"]`. */
export function isAllowedOrigin(origin: string, allowlist: readonly string[]): boolean {
  return allowlist.includes(origin);
}
