import type { RallySettings } from "@haier/shared";
import {
  type ClientMessage,
  makeMessage,
  parseMessage,
  type ServerMessage,
  type ServerMessageOf,
  type ServerMessageType,
} from "@haier/shared";
import type { StationConfig } from "@haier/station-server";
import pino from "pino";
import { createRallyStation, type RallyStation } from "../src/app.ts";
import { DEFAULT_SETTINGS } from "../src/settings.ts";

export const silentLog = pino({ level: "silent" });

/** Short result and leaderboard screens so tests run quickly. */
export const testSettings: RallySettings = { ...DEFAULT_SETTINGS, resultMs: 50, leaderboardMs: 50 };

export async function startRally(config: Partial<StationConfig> = {}): Promise<{
  rally: RallyStation;
  http: string;
  ws: string;
  port: number;
}> {
  const rally = await createRallyStation({
    config: { port: 0, host: "127.0.0.1", dataDir: ":memory:", cloudUrl: null, ...config },
    logger: silentLog,
    defaultSettings: testSettings,
    uiDir: null,
  });
  const http = await rally.station.listen();
  return { rally, http, ws: http.replace(/^http/, "ws"), port: Number(new URL(http).port) };
}

/** An ambassador iPad: every message received is checked against the shared schema. */
export class Ambassador {
  readonly received: ServerMessage[] = [];
  private readonly consumed = new Set<number>();
  private waiters: (() => void)[] = [];
  private readonly socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const parsed = parseMessage(String(event.data), "server");
      if (!parsed.ok) throw new Error(`invalid server message: ${parsed.error}`);
      this.received.push(parsed.message);
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  static async connect(wsBase: string): Promise<Ambassador> {
    const socket = new WebSocket(`${wsBase}/ws`);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("could not connect")), {
        once: true,
      });
    });
    const amb = new Ambassador(socket);
    amb.send({ type: "hello", role: "ambassador", station: "rally", build: "test", protocol: 1 });
    await amb.next("welcome");
    return amb;
  }

  send(body: Record<string, unknown>): void {
    const message = makeMessage(body as Omit<ClientMessage, "v" | "id">);
    this.socket.send(JSON.stringify(message));
  }

  /** The earliest unread message of this type that matches, waiting for one if needed. */
  async next<T extends ServerMessageType>(
    type: T,
    predicate: (m: ServerMessageOf<T>) => boolean = () => true,
    timeoutMs = 5000,
  ): Promise<ServerMessageOf<T>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (let i = 0; i < this.received.length; i++) {
        const m = this.received[i] as ServerMessage;
        if (!this.consumed.has(i) && m.type === type && predicate(m as ServerMessageOf<T>)) {
          this.consumed.add(i);
          return m as ServerMessageOf<T>;
        }
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out waiting for ${type}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left);
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }

  close(): void {
    this.socket.close();
  }
}
