/**
 * The link to the Plasma 2350 LED controller: newline-terminated text over USB serial at
 * `/dev/plasma` (a udev symlink, so the spare board works with no config change).
 *
 *   LAUNCH <speed mm/s> <zone mm>   start a run from the top of the strip
 *   ATTRACT <n>                     attract pattern n (0 is off)
 *   RESULT <ms>                     result flash; -1 when nothing scored
 *   IDLE                            the target zone only
 *   COUNT <ms left> <beat ms>       the zone, and the top LEDs flashing once per beat
 *   ZONE <first LED>                where the zone starts, counted up from the bottom LED
 *   HB                              heartbeat, 4 times a second; the firmware blanks after 2 s without
 */
import type { Logger } from "pino";

export type PlasmaCommand =
  | { type: "launch"; speedMps: number; zoneMm: number }
  | { type: "attract"; pattern: number }
  | { type: "result"; errorMs: number | null }
  | { type: "idle" }
  /** Moves the zone: it is drawn upward from this LED (0 is the bottom). */
  | { type: "zone"; startLed: number }
  /** The countdown flash on the top LEDs: time left, and the length of one beat. */
  | { type: "count"; leftMs: number; beatMs: number }
  | { type: "hb" };

export const HEARTBEAT_MS = 250;
const RECONNECT_MS = 1000;

function int(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** One command as the line sent on the wire, including the newline. */
export function encodeCommand(command: PlasmaCommand): string {
  switch (command.type) {
    case "launch":
      return `LAUNCH ${int(command.speedMps * 1000, 1, 100_000)} ${int(command.zoneMm, 1, 2000)}\n`;
    case "attract":
      return `ATTRACT ${int(command.pattern, 0, 9)}\n`;
    case "result":
      return `RESULT ${command.errorMs === null ? -1 : int(command.errorMs, 0, 99_999)}\n`;
    case "idle":
      return "IDLE\n";
    case "count":
      return `COUNT ${int(command.leftMs, 1, 60_000)} ${int(command.beatMs, 1, 60_000)}\n`;
    case "zone":
      return `ZONE ${int(command.startLed, 0, 287)}\n`;
    case "hb":
      return "HB\n";
  }
}

export interface PlasmaLink {
  readonly connected: boolean;
  /** Writes a command. Resolves true once it has drained to the device, false if not connected. */
  send(command: PlasmaCommand): Promise<boolean>;
  onStatus(listener: () => void): void;
  start(): void;
  stop(): Promise<void>;
}

/** The real link, over `serialport`. Reopens every second while the device is missing. */
export class SerialPlasmaLink implements PlasmaLink {
  private port: import("serialport").SerialPort | null = null;
  private open = false;
  private running = false;
  private hbTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly listeners: (() => void)[] = [];
  private readonly path: string;
  private readonly log: Logger;

  constructor(path: string, log: Logger) {
    this.path = path;
    this.log = log;
  }

  get connected(): boolean {
    return this.open;
  }

  onStatus(listener: () => void): void {
    this.listeners.push(listener);
  }

  start(): void {
    this.running = true;
    void this.connect();
    this.hbTimer = setInterval(() => {
      if (this.open) void this.send({ type: "hb" });
    }, HEARTBEAT_MS);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.hbTimer) clearInterval(this.hbTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const port = this.port;
    this.port = null;
    if (port?.isOpen) await new Promise<void>((resolve) => port.close(() => resolve()));
  }

  send(command: PlasmaCommand): Promise<boolean> {
    const port = this.port;
    if (!port || !this.open) return Promise.resolve(false);
    const line = encodeCommand(command);
    if (command.type !== "hb") this.log.debug({ line: line.trim() }, "plasma");
    return new Promise((resolve) => {
      port.write(line, (err) => {
        if (err) {
          resolve(false);
          return;
        }
        port.drain((drainErr) => resolve(!drainErr));
      });
    });
  }

  private setOpen(open: boolean): void {
    if (open === this.open) return;
    this.open = open;
    for (const l of this.listeners) l();
  }

  private async connect(): Promise<void> {
    if (!this.running) return;
    const { SerialPort } = await import("serialport");
    const port = new SerialPort({ path: this.path, baudRate: 115200, autoOpen: false });
    this.port = port;
    port.on("close", () => {
      this.log.warn("LED controller disconnected");
      this.setOpen(false);
      this.retry();
    });
    port.on("error", (err) => this.log.warn({ err: err.message }, "LED controller error"));
    port.on("data", () => {});
    port.open((err) => {
      if (err) {
        this.retry();
        return;
      }
      this.log.info({ path: this.path }, "LED controller connected");
      this.setOpen(true);
    });
  }

  private retry(): void {
    if (!this.running || this.retryTimer) return;
    this.port = null;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, RECONNECT_MS);
  }
}

/** Development link: logs every command except the heartbeat, and tells listeners. */
export class MockPlasmaLink implements PlasmaLink {
  /** Set false to simulate a missing controller: commands then fail like the real link's. */
  connected = true;
  readonly sent: string[] = [];
  private readonly lineListeners = new Set<(line: string) => void>();
  private hbTimer: NodeJS.Timeout | null = null;
  private readonly log: Logger | null;

  constructor(log: Logger | null = null) {
    this.log = log;
  }

  onStatus(): void {}

  /** Every line sent, heartbeats excluded. Returns an unsubscribe function. */
  onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }

  start(): void {
    this.hbTimer = setInterval(() => void this.send({ type: "hb" }), HEARTBEAT_MS);
    this.hbTimer.unref();
  }

  async stop(): Promise<void> {
    if (this.hbTimer) clearInterval(this.hbTimer);
  }

  async send(command: PlasmaCommand): Promise<boolean> {
    if (!this.connected) return false;
    if (command.type === "hb") return true;
    const line = encodeCommand(command).trim();
    this.sent.push(line);
    this.log?.info({ line }, "plasma (mock)");
    for (const l of this.lineListeners) l(line);
    return true;
  }
}
