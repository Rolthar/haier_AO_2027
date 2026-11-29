/**
 * The WebSocket hub. Ambassador iPads and the TV page connect on `/ws`; the game client (Unity)
 * connects on `/game`, from the same machine only.
 *
 * Every client sends `hello` first. The hub answers `welcome`, then sends a `station.snapshot` to
 * ambassador and display clients on connect and on every change. Game clients get the Unity
 * message set from the engine instead (`UNITY_RECEIVES` in `@haier/shared`).
 */
import {
  type ClientMessage,
  type ClientRole,
  LINK_DEAD_AFTER_MS,
  newUuid,
  PING_INTERVAL_MS,
  parseMessage,
  type ServerMessage,
  UuidSchema,
} from "@haier/shared";
import type { Logger } from "pino";
import type { WebSocket } from "ws";
import type { CommandResult, StationCore } from "./core.ts";
import type { GameConnection } from "./engine.ts";
import { serverMessage } from "./messages.ts";

export type Endpoint = "ws" | "game";

interface Client {
  id: string;
  socket: WebSocket;
  endpoint: Endpoint;
  role: ClientRole | null;
  lastSeen: number;
  conn: GameConnection;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function isLoopback(address: string | undefined): boolean {
  return address !== undefined && LOOPBACK.has(address);
}

export class Hub {
  private readonly clients = new Set<Client>();
  private readonly pinger: NodeJS.Timeout;
  private snapshotQueued = false;

  private readonly core: StationCore;
  private readonly log: Logger;

  constructor(core: StationCore, log: Logger) {
    this.core = core;
    this.log = log;
    this.pinger = setInterval(() => this.pingAll(), PING_INTERVAL_MS);
    this.pinger.unref();
  }

  close(): void {
    clearInterval(this.pinger);
    for (const client of this.clients) client.socket.terminate();
    this.clients.clear();
  }

  count(role: ClientRole): number {
    let n = 0;
    for (const c of this.clients) if (c.role === role) n++;
    return n;
  }

  /** Sends a fresh snapshot to every ambassador and display, once per tick at most. */
  queueSnapshot(): void {
    if (this.snapshotQueued) return;
    this.snapshotQueued = true;
    queueMicrotask(() => {
      this.snapshotQueued = false;
      const message = this.snapshotMessage();
      this.broadcast(message, ["ambassador", "display"]);
    });
  }

  broadcast(message: ServerMessage, roles: readonly ClientRole[]): void {
    const text = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.role && roles.includes(client.role)) this.sendText(client, text);
    }
  }

  accept(socket: WebSocket, endpoint: Endpoint): void {
    const id = newUuid();
    const client: Client = {
      id,
      socket,
      endpoint,
      role: null,
      lastSeen: Date.now(),
      conn: {
        id,
        send: (message) => this.send(client, message),
        close: () => socket.close(1000),
      },
    };
    this.clients.add(client);
    socket.on("message", (data) => this.onMessage(client, data.toString()));
    socket.on("close", () => this.onClose(client));
    socket.on("error", (err) => this.log.warn({ err, client: id }, "websocket error"));
  }

  private onClose(client: Client): void {
    if (!this.clients.delete(client)) return;
    this.log.info({ client: client.id, role: client.role }, "client disconnected");
    if (client.role === "game") this.core.engine.gameDisconnected?.(client.conn);
    if (client.role === "display") this.queueSnapshot();
  }

  private onMessage(client: Client, text: string): void {
    client.lastSeen = Date.now();
    const parsed = parseMessage(text, "client");
    if (!parsed.ok) {
      // Receivers ignore message types they do not know, so v1 can grow.
      if (parsed.reason === "unknown_type") return;
      this.sendError(client, replyToOf(text), "invalid_message", parsed.error);
      return;
    }
    const message = parsed.message;
    if (message.type === "ping") {
      this.send(client, serverMessage("pong", { replyTo: message.id }));
      return;
    }
    if (message.type === "pong") return;

    if (client.role === null) {
      if (message.type !== "hello") {
        this.sendError(client, message.id, "invalid_state", "Send hello first.");
        return;
      }
      this.onHello(client, message);
      return;
    }

    switch (client.role) {
      case "ambassador":
        this.onAmbassador(client, message);
        break;
      case "game":
        this.core.engine.gameMessage?.(client.conn, message);
        break;
      case "display":
        break;
    }
  }

  private onHello(client: Client, hello: ClientMessage & { type: "hello" }): void {
    const wantsGame = hello.role === "game";
    if (hello.station !== this.core.station || wantsGame !== (client.endpoint === "game")) {
      const why =
        hello.station !== this.core.station
          ? `This is the ${this.core.station} station.`
          : wantsGame
            ? "The game connects on /game."
            : "Only the game connects on /game.";
      this.sendError(client, hello.id, "invalid_message", why);
      client.socket.close(1008, why);
      return;
    }
    client.role = hello.role;
    this.log.info({ client: client.id, role: hello.role, build: hello.build }, "client connected");
    const { version, settings } = this.core.settings;
    this.send(
      client,
      serverMessage("welcome", {
        station: this.core.station,
        settingsVersion: version,
        settings,
        leaderboard: this.core.leaderboardToday(),
        session: this.core.currentSession,
      }),
    );
    if (wantsGame) {
      this.core.engine.gameConnected?.(client.conn, hello);
      this.queueSnapshot();
    } else {
      this.send(client, this.snapshotMessage());
      if (hello.role === "display") this.queueSnapshot();
    }
  }

  private onAmbassador(client: Client, message: ClientMessage): void {
    let result: CommandResult;
    switch (message.type) {
      case "player.set":
        result = this.core.setPlayer(message.displayName);
        break;
      case "game.play":
        result = this.core.play(message.sessionId);
        break;
      case "game.abort":
        result = this.core.abort(message.sessionId, "ambassador");
        break;
      case "game.replay":
        result = this.core.replay();
        break;
      case "settings.update":
        result = this.core.updateSettings(message.settings);
        break;
      default:
        result = { ok: false, code: "invalid_message", message: `Unexpected ${message.type}.` };
    }
    if (!result.ok) this.sendError(client, message.id, result.code, result.message);
  }

  private snapshotMessage(): ServerMessage {
    return serverMessage("station.snapshot", { ...this.core.snapshot() });
  }

  private pingAll(): void {
    const now = Date.now();
    for (const client of this.clients) {
      if (now - client.lastSeen > LINK_DEAD_AFTER_MS) {
        this.log.warn({ client: client.id, role: client.role }, "link dead, closing");
        client.socket.terminate();
        this.onClose(client);
      } else {
        this.send(client, serverMessage("ping", {}));
      }
    }
  }

  private sendError(
    client: Client,
    replyTo: string | null,
    code: "invalid_message" | "name_rejected" | "invalid_state" | "stale_session" | "internal",
    message: string,
  ): void {
    this.send(client, serverMessage("error", { replyTo, code, message: message.slice(0, 200) }));
  }

  private send(client: Client, message: ServerMessage): void {
    this.sendText(client, JSON.stringify(message));
  }

  private sendText(client: Client, text: string): void {
    if (client.socket.readyState === client.socket.OPEN) client.socket.send(text);
  }
}

/** The `id` of a rejected message, if it had a usable one, for the error's `replyTo`. */
function replyToOf(text: string): string | null {
  try {
    const value = JSON.parse(text) as { id?: unknown };
    const id = UuidSchema.safeParse(value?.id);
    return id.success ? id.data : null;
  } catch {
    return null;
  }
}
