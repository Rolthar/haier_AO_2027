/**
 * The station WebSocket client, without React. It learns the station id from `/health`, sends
 * `hello`, keeps the latest welcome, snapshot and settings, answers pings, and reconnects:
 *
 * - with backoff (0.5 s doubling to 5 s) after the socket closes, or if it has not opened
 *   within 5 s (the `/health` check before it times out after 3 s);
 * - when nothing has arrived for `LINK_DEAD_AFTER_MS`;
 * - straight away when the page becomes visible again after being hidden (iPad Safari freezes
 *   background pages and their sockets), so the page always resyncs from a fresh snapshot.
 *
 * It also re-reads `/health` every 30 s for `clockSynced`.
 */

import type { StationId } from "@haier/shared/common";
import {
  type ClientMessage,
  type ClientRole,
  LINK_DEAD_AFTER_MS,
  makeMessage,
  PING_INTERVAL_MS,
  parseMessage,
  type ServerMessageOf,
  STATION_PROTOCOL_VERSION,
  type StationSettings,
} from "@haier/shared/station-protocol";

export type Snapshot = Omit<ServerMessageOf<"station.snapshot">, "v" | "id" | "type">;

export interface StationError {
  code: ServerMessageOf<"error">["code"];
  message: string;
  replyTo: string | null;
  at: number;
}

export interface StationView {
  status: "connecting" | "open" | "closed";
  station: StationId | null;
  snapshot: Snapshot | null;
  settings: { version: number; settings: StationSettings } | null;
  /** From `/health`: false until the station's clock has synced since boot; null if unknown. */
  clockSynced: boolean | null;
  lastError: StationError | null;
  /** When the link last went down, or null while connected. */
  downSince: number | null;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A client message without `v` and `id`, which `send` adds. */
export type ClientCommand = DistributiveOmit<ClientMessage, "v" | "id">;

export interface ConnectionOptions {
  role: ClientRole;
  build?: string;
  /** Defaults to the page's own origin. */
  baseUrl?: string;
}

const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 5_000;
const RESYNC_AFTER_HIDDEN_MS = 2_000;
const HEALTH_TIMEOUT_MS = 3_000;
const OPEN_TIMEOUT_MS = 5_000;
const HEALTH_EVERY_MS = 30_000;

interface Health {
  station: StationId;
  clockSynced?: boolean | null;
}

export class StationConnection {
  private view: StationView = {
    status: "connecting",
    station: null,
    snapshot: null,
    settings: null,
    clockSynced: null,
    lastError: null,
    downSince: Date.now(),
  };
  private readonly listeners = new Set<() => void>();
  private socket: WebSocket | null = null;
  private backoff = MIN_BACKOFF_MS;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private lastSeen = 0;
  private hiddenAt: number | null = null;
  private running = false;
  private readonly options: ConnectionOptions;
  private readonly baseUrl: string;

  constructor(options: ConnectionOptions) {
    this.options = options;
    this.baseUrl = options.baseUrl ?? window.location.origin;
  }

  getView = (): StationView => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  start(): void {
    if (this.running) return;
    this.running = true;
    document.addEventListener("visibilitychange", this.onVisibility);
    this.pingTimer = setInterval(() => this.checkLink(), PING_INTERVAL_MS);
    this.healthTimer = setInterval(() => void this.fetchHealth().catch(() => {}), HEALTH_EVERY_MS);
    void this.connect();
  }

  stop(): void {
    this.running = false;
    document.removeEventListener("visibilitychange", this.onVisibility);
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.healthTimer) clearInterval(this.healthTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.socket?.close();
    this.socket = null;
  }

  /** Sends a command. Returns its message id, or null when not connected. */
  send(command: ClientCommand): string | null {
    if (!this.socket || this.view.status !== "open") return null;
    const message = makeMessage<ClientMessage>(command as Omit<ClientMessage, "v" | "id">);
    this.socket.send(JSON.stringify(message));
    return message.id;
  }

  /** Drops the current socket and connects again now. */
  reconnect(): void {
    this.backoff = MIN_BACKOFF_MS;
    const old = this.socket;
    this.socket = null;
    old?.close();
    this.setStatus("connecting");
    void this.connect();
  }

  private update(patch: Partial<StationView>): void {
    this.view = { ...this.view, ...patch };
    for (const listener of this.listeners) listener();
  }

  private setStatus(status: StationView["status"]): void {
    if (status === this.view.status) return;
    this.update({
      status,
      downSince: status === "open" ? null : (this.view.downSince ?? Date.now()),
    });
  }

  private async fetchHealth(): Promise<Health> {
    const res = await fetch(`${this.baseUrl}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    const health = (await res.json()) as Health;
    const clockSynced = health.clockSynced ?? null;
    if (clockSynced !== this.view.clockSynced) this.update({ clockSynced });
    return health;
  }

  private async connect(): Promise<void> {
    if (!this.running) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    let station: StationId;
    try {
      station = (await this.fetchHealth()).station;
    } catch {
      this.scheduleRetry();
      return;
    }
    if (!this.running || this.socket) return;

    const socket = new WebSocket(`${this.baseUrl.replace(/^http/, "ws")}/ws`);
    this.socket = socket;
    // A socket that hangs while connecting (Wi-Fi roaming, a sleeping station) is dropped.
    const openTimer = setTimeout(() => {
      if (socket === this.socket && socket.readyState === WebSocket.CONNECTING) {
        this.socket = null;
        socket.close();
        this.setStatus("closed");
        this.scheduleRetry();
      }
    }, OPEN_TIMEOUT_MS);
    socket.onopen = () => {
      clearTimeout(openTimer);
      this.lastSeen = Date.now();
      socket.send(
        JSON.stringify(
          makeMessage({
            type: "hello",
            role: this.options.role,
            station,
            build: this.options.build ?? "web",
            protocol: STATION_PROTOCOL_VERSION,
          }),
        ),
      );
    };
    socket.onmessage = (event) => {
      if (socket !== this.socket) return;
      this.lastSeen = Date.now();
      this.onMessage(socket, String(event.data), station);
    };
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.socket = null;
      this.setStatus("closed");
      this.scheduleRetry();
    };
  }

  private onMessage(socket: WebSocket, text: string, station: StationId): void {
    const parsed = parseMessage(text, "server");
    if (!parsed.ok) return;
    const m = parsed.message;
    switch (m.type) {
      case "welcome":
        this.backoff = MIN_BACKOFF_MS;
        this.update({
          station,
          settings: { version: m.settingsVersion, settings: m.settings },
        });
        this.setStatus("open");
        break;
      case "station.snapshot": {
        const { v: _v, id: _id, type: _type, ...snapshot } = m;
        this.update({ snapshot });
        break;
      }
      case "settings.update":
        this.update({ settings: { version: m.settingsVersion, settings: m.settings } });
        break;
      case "error":
        this.update({
          lastError: { code: m.code, message: m.message, replyTo: m.replyTo, at: Date.now() },
        });
        break;
      case "ping":
        socket.send(JSON.stringify(makeMessage({ type: "pong", replyTo: m.id })));
        break;
      default:
        break;
    }
  }

  private scheduleRetry(): void {
    if (!this.running || this.retryTimer) return;
    this.setStatus("closed");
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
  }

  private checkLink(): void {
    if (!this.socket || this.view.status !== "open") return;
    if (Date.now() - this.lastSeen > LINK_DEAD_AFTER_MS) {
      this.reconnect();
      return;
    }
    this.socket.send(JSON.stringify(makeMessage({ type: "ping" })));
  }

  private onVisibility = (): void => {
    if (document.visibilityState === "hidden") {
      this.hiddenAt = Date.now();
      return;
    }
    const hiddenFor = this.hiddenAt === null ? 0 : Date.now() - this.hiddenAt;
    this.hiddenAt = null;
    if (this.view.status !== "open" || hiddenFor > RESYNC_AFTER_HIDDEN_MS) this.reconnect();
  };
}
