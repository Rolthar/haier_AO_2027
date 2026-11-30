/**
 * The game API (`@haier/shared` game-api.ts): three routes under `/game`, for the game process on
 * the same machine only. Requests from any other address get 403, checked on the socket's real
 * remote address (no proxy headers are trusted).
 */
import {
  type GameError,
  GameResultRequestSchema,
  GameSessionQuerySchema,
  gameApiPaths,
  UuidSchema,
} from "@haier/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { GameReply, StationCore } from "./core.ts";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function isLoopback(address: string | undefined): boolean {
  return address !== undefined && LOOPBACK.has(address);
}

function send<T>(reply: FastifyReply, answer: GameReply<T>) {
  return reply.code(answer.status).send(answer.body);
}

function error(reply: FastifyReply, status: number, reason: GameError["reason"], message: string) {
  return reply.code(status).send({ reason, message } satisfies GameError);
}

export function registerGameRoutes(app: FastifyInstance, core: StationCore): void {
  app.register(async (game) => {
    game.addHook("onRequest", async (req, reply) => {
      if (!isLoopback(req.socket.remoteAddress)) {
        return error(reply, 403, "not_loopback", "The game API is for this machine only.");
      }
      core.touchGame();
    });

    game.get(gameApiPaths.session, async (req, reply) => {
      const query = GameSessionQuerySchema.safeParse(req.query);
      if (!query.success)
        return error(reply, 400, "invalid_request", "Bad button or plasma value.");
      return core.gameSession(query.data);
    });

    game.post<{ Params: { id: string } }>("/game/session/:id/start", async (req, reply) => {
      const id = UuidSchema.safeParse(req.params.id);
      if (!id.success) return error(reply, 404, "unknown_session", "No such session.");
      return send(reply, core.gameStart(id.data));
    });

    game.post<{ Params: { id: string } }>("/game/session/:id/result", async (req, reply) => {
      const id = UuidSchema.safeParse(req.params.id);
      if (!id.success) return error(reply, 404, "unknown_session", "No such session.");
      const body = GameResultRequestSchema.safeParse(req.body);
      if (!body.success) {
        core.log.error({ sessionId: id.data, body: req.body }, "invalid game result refused");
        return error(reply, 400, "invalid_request", body.error.issues[0]?.message ?? "Invalid");
      }
      const answer = core.gameResult(id.data, body.data);
      if (answer.status !== 200) {
        core.log.warn({ sessionId: id.data, answer: answer.body }, "game result refused");
      }
      return send(reply, answer);
    });
  });
}
