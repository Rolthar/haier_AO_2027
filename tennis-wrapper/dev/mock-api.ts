/**
 * A Vite dev-server plugin that stands in for the cloud device API, so the harness runs with no
 * cloud. It validates bodies with the shared schemas, stores entries in memory (deduplicated by
 * id, as the real server does) and logs counts only.
 *
 * `GET /api/v1/health` answers 200, for the reload probe.
 *
 * Test hooks: `GET /__mock/state` returns what it has received; `POST /__mock/entries-fail?on=1`
 * makes the entries endpoint answer 503 until `?on=0`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  deviceApiPaths,
  EntriesBatchEnvelopeSchema,
  type HeartbeatRequest,
  HeartbeatRequestSchema,
  type TennisEntry,
  TennisEntrySchema,
} from "@haier/shared";
import type { Plugin } from "vite";

export const DEV_DEVICE_TOKEN = "dev-token-123456";

interface MockState {
  entries: Map<string, TennisEntry>;
  entryPosts: number;
  heartbeats: number;
  lastHeartbeat: HeartbeatRequest | null;
  failEntries: boolean;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function apiError(res: ServerResponse, status: number, code: string, message: string) {
  send(res, status, { error: { code, message } });
}

export function mockDeviceApi(token = DEV_DEVICE_TOKEN): Plugin {
  const state: MockState = {
    entries: new Map(),
    entryPosts: 0,
    heartbeats: 0,
    lastHeartbeat: null,
    failEntries: false,
  };

  return {
    name: "haier-mock-device-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        try {
          if (url.pathname === "/__mock/state" && req.method === "GET") {
            send(res, 200, {
              entries: [...state.entries.values()],
              entryPosts: state.entryPosts,
              heartbeats: state.heartbeats,
              lastHeartbeat: state.lastHeartbeat,
            });
            return;
          }
          if (url.pathname === "/api/v1/health") {
            send(res, 200, { ok: true });
            return;
          }
          if (url.pathname === "/__mock/entries-fail" && req.method === "POST") {
            state.failEntries = url.searchParams.get("on") === "1";
            send(res, 200, { failEntries: state.failEntries });
            return;
          }
          if (
            url.pathname !== deviceApiPaths.entries &&
            url.pathname !== deviceApiPaths.heartbeat
          ) {
            next();
            return;
          }
          if (req.method !== "POST") return apiError(res, 404, "not_found", "Not found");
          if (req.headers.authorization !== `Bearer ${token}`) {
            return apiError(res, 401, "unauthorized", "Bad device token");
          }
          const json: unknown = JSON.parse(await readBody(req));

          if (url.pathname === deviceApiPaths.entries) {
            state.entryPosts += 1;
            if (state.failEntries) return apiError(res, 503, "internal", "Simulated outage");
            // As the cloud does: check the envelope, then each entry on its own.
            const envelope = EntriesBatchEnvelopeSchema.safeParse(json);
            if (!envelope.success) {
              return apiError(res, 400, "bad_request", "Invalid entries batch");
            }
            const stored: string[] = [];
            const rejected: { id: string; code: "invalid" | "conflict" }[] = [];
            for (const raw of envelope.data.entries) {
              const entry = TennisEntrySchema.safeParse(raw);
              if (!entry.success) {
                rejected.push({ id: raw.id, code: "invalid" });
                continue;
              }
              const existing = state.entries.get(entry.data.id);
              if (existing && JSON.stringify(existing) !== JSON.stringify(entry.data)) {
                rejected.push({ id: entry.data.id, code: "conflict" });
                continue;
              }
              state.entries.set(entry.data.id, entry.data);
              stored.push(entry.data.id);
            }
            server.config.logger.info(
              `[mock-api] entries: stored ${stored.length}, rejected ${rejected.length}, total ${state.entries.size}`,
            );
            send(res, 200, { stored, rejected });
            return;
          }

          const parsed = HeartbeatRequestSchema.safeParse(json);
          if (!parsed.success) return apiError(res, 400, "bad_request", "Invalid heartbeat");
          state.heartbeats += 1;
          state.lastHeartbeat = parsed.data;
          send(res, 200, { ok: true, serverTime: new Date().toISOString(), commands: [] });
        } catch {
          apiError(res, 400, "bad_request", "Bad request");
        }
      });
    },
  };
}
