/**
 * A tiny stand-in for the station's game API (`gameApiPaths` in `@haier/shared`), so
 * the mock Unity client's polling, retry and 409 handling can be tested on their own.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { GameResultRequestSchema, type LeaderboardEntry } from "@haier/shared";
import { testSettings } from "./helpers.ts";

interface FakeSession {
  id: string;
  displayName: string;
  status: "waiting" | "playing" | "aborted" | "finished";
}

export class FakeStation {
  readonly sessions = new Map<string, FakeSession>();
  readonly results: { sessionId: string; score: number; outcome: string }[] = [];
  readonly requests: string[] = [];
  /** Answer this many result posts with 500 before accepting one. */
  failResults = 0;
  /** Answer result posts with 400, as for a body the station cannot take. */
  rejectResults = false;
  /** Keep offering an aborted session from the poll, as a stale read would. */
  staleOffers = false;
  private current: string | null = null;
  private server: Server | null = null;
  port = 0;

  async listen(port = 0): Promise<string> {
    const server = createServer((req, res) => void this.handle(req, res));
    this.server = server;
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    this.port = (server.address() as AddressInfo).port;
    return `http://127.0.0.1:${this.port}`;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** The docent queues a player and presses Play. */
  queue(displayName: string): string {
    const id = randomUUID();
    this.sessions.set(id, { id, displayName, status: "waiting" });
    this.current = id;
    return id;
  }

  /** The docent aborts. */
  abort(id: string): void {
    const s = this.sessions.get(id);
    if (s) s.status = "aborted";
    if (this.current === id && !this.staleOffers) this.current = null;
  }

  leaderboard(): LeaderboardEntry[] {
    return [...this.results]
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map((r, i) => ({
        entryId: r.sessionId,
        rank: i + 1,
        displayName: this.sessions.get(r.sessionId)?.displayName ?? "Guest",
        score: r.score,
        playedAt: new Date().toISOString(),
      }));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    const url = req.url ?? "";
    this.requests.push(`${req.method} ${url}`);
    const send = (status: number, json: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    };

    if (req.method === "GET" && url === "/game/session") {
      const s = this.current ? this.sessions.get(this.current) : undefined;
      const session =
        s && (s.status === "waiting" || s.status === "playing" || this.staleOffers)
          ? { id: s.id, player: { displayName: s.displayName }, settings: testSettings }
          : null;
      send(200, { session, leaderboard: this.leaderboard() });
      return;
    }
    const match = /^\/game\/session\/([^/]+)\/(start|result)$/.exec(url);
    const s = match ? this.sessions.get(decodeURIComponent(match[1] as string)) : undefined;
    if (req.method !== "POST" || !match || !s) {
      send(404, { error: "not found" });
      return;
    }
    if (s.status === "aborted") {
      send(409, { reason: "aborted" });
      return;
    }
    if (match[2] === "start") {
      const alreadyStarted = s.status === "playing";
      s.status = "playing";
      send(200, { ok: true, alreadyStarted });
      return;
    }
    if (this.rejectResults) {
      send(400, { reason: "invalid_request", message: "no" });
      return;
    }
    if (this.failResults > 0) {
      this.failResults--;
      send(500, { error: "try again" });
      return;
    }
    const parsed = GameResultRequestSchema.safeParse(body);
    if (!parsed.success) {
      send(400, { error: parsed.error.message });
      return;
    }
    if (s.status !== "finished") {
      s.status = "finished";
      this.results.push({
        sessionId: s.id,
        outcome: parsed.data.outcome,
        score: parsed.data.score ?? 0,
      });
      if (this.current === s.id) this.current = null;
    }
    const board = this.leaderboard();
    const entry = board.find((e) => e.entryId === s.id);
    send(200, { rank: entry?.rank ?? null, entryId: s.id, leaderboard: board });
  }
}
