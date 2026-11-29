/**
 * The arcade button. `GpiomonButton` spawns libgpiod v2's `gpiomon` and restarts it if it exits;
 * `MockButton` turns a keypress or HTTP call into a press stamped with `process.hrtime`, which is
 * the same monotonic clock.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Logger } from "pino";
import { ButtonDebouncer, type ButtonEvent, LOCKOUT_MS, parseGpiomonLine } from "./gpiomon.ts";

export type { ButtonEvent };

export interface Button {
  /** True while the reader runs; null if unknown. */
  readonly connected: boolean | null;
  onEvent(listener: (event: ButtonEvent) => void): void;
  /** Reader started or stopped. */
  onStatus(listener: () => void): void;
  start(): void;
  stop(): void;
}

abstract class BaseButton implements Button {
  abstract readonly connected: boolean | null;
  private readonly eventListeners: ((event: ButtonEvent) => void)[] = [];
  private readonly statusListeners: (() => void)[] = [];

  onEvent(listener: (event: ButtonEvent) => void): void {
    this.eventListeners.push(listener);
  }
  onStatus(listener: () => void): void {
    this.statusListeners.push(listener);
  }
  protected emit(event: ButtonEvent): void {
    for (const l of this.eventListeners) l(event);
  }
  protected statusChanged(): void {
    for (const l of this.statusListeners) l();
  }
  abstract start(): void;
  abstract stop(): void;
}

export interface GpiomonOptions {
  /** gpiochip0 is the RP1 header on current Raspberry Pi 5 kernels. */
  chip: string;
  line: number;
  log: Logger;
  command?: string;
}

export class GpiomonButton extends BaseButton {
  private child: ChildProcess | null = null;
  private running = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private alive = false;
  private readonly options: GpiomonOptions;

  constructor(options: GpiomonOptions) {
    super();
    this.options = options;
  }

  get connected(): boolean {
    return this.alive;
  }

  start(): void {
    this.running = true;
    this.spawn();
  }

  stop(): void {
    this.running = false;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.child?.kill();
    this.child = null;
  }

  private spawn(): void {
    const { chip, line, log } = this.options;
    const args = [
      "--chip",
      chip,
      "--bias=pull-up",
      "--edges=both",
      "--event-clock=monotonic",
      "--format=%E %S",
      String(line),
    ];
    const debouncer = new ButtonDebouncer(LOCKOUT_MS);
    const child = spawn(this.options.command ?? "gpiomon", args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    child.once("spawn", () => {
      log.info({ chip, line }, "gpiomon started");
      this.alive = true;
      this.statusChanged();
    });
    createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (text) => {
      const edge = parseGpiomonLine(text);
      if (!edge) return;
      const event = debouncer.edge(edge);
      if (!event) return;
      this.emit(event);
      setTimeout(() => {
        const settled = debouncer.settle();
        if (settled) this.emit(settled);
      }, LOCKOUT_MS + 5).unref();
    });
    child.stderr?.on("data", (data) => log.warn({ stderr: String(data).trim() }, "gpiomon"));
    child.on("error", (err) => log.error({ err }, "gpiomon could not start"));
    child.on("close", (code) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.alive) {
        this.alive = false;
        this.statusChanged();
      }
      if (!this.running) return;
      log.warn({ code }, "gpiomon exited, restarting in 1 s");
      this.restartTimer = setTimeout(() => this.spawn(), 1000);
    });
  }
}

/** Development button. `press()` is a 100 ms tap; `down()` and `up()` allow a hold. */
export class MockButton extends BaseButton {
  readonly connected = true;
  private held = false;

  start(): void {}
  stop(): void {}

  down(): bigint {
    const tsNs = process.hrtime.bigint();
    if (!this.held) {
      this.held = true;
      this.emit({ type: "press", tsNs });
    }
    return tsNs;
  }

  up(): void {
    if (!this.held) return;
    this.held = false;
    this.emit({ type: "release", tsNs: process.hrtime.bigint() });
  }

  press(holdMs = 100): bigint {
    const tsNs = this.down();
    setTimeout(() => this.up(), holdMs);
    return tsNs;
  }
}
