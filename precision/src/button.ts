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
  start(): void;
  stop(): void;
}

export abstract class BaseButton implements Button {
  abstract readonly connected: boolean | null;
  private readonly listeners: ((event: ButtonEvent) => void)[] = [];
  private held = false;

  /**
   * A press that did not come from the GPIO pin: the space bar on the TV page, the mock panel or
   * the terminal. Stamped with `process.hrtime`, the same monotonic clock gpiomon uses, but on
   * arrival here, so it is later than the real press by the browser and HTTP delay.
   */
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

  /** A 100 ms tap. */
  press(holdMs = 100): bigint {
    const tsNs = this.down();
    setTimeout(() => this.up(), holdMs);
    return tsNs;
  }

  onEvent(listener: (event: ButtonEvent) => void): void {
    this.listeners.push(listener);
  }
  protected emit(event: ButtonEvent): void {
    for (const l of this.listeners) l(event);
  }
  abstract start(): void;
  abstract stop(): void;
}

export interface GpiomonOptions {
  /** The line name, found on any chip (`GPIO21` on the Raspberry Pi 5 header). */
  lineName: string;
  /** Used when the name is not found: chip and offset (gpiochip0, 21 on current Pi 5 kernels). */
  chip: string;
  offset: number;
  log: Logger;
  command?: string;
}

/** gpiomon arguments: by line name, or by chip and offset. */
export function gpiomonArgs(line: { name: string } | { chip: string; offset: number }): string[] {
  const common = ["--bias=pull-up", "--edges=both", "--event-clock=monotonic", "--format=%E %S"];
  return "name" in line
    ? [...common, line.name]
    : ["--chip", line.chip, ...common, String(line.offset)];
}

/** How soon an exit counts as "could not start" rather than a crash. */
const FAILED_START_MS = 2000;

export class GpiomonButton extends BaseButton {
  private child: ChildProcess | null = null;
  private running = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private alive = false;
  private byName = true;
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
    const { lineName, chip, offset, log } = this.options;
    const args = gpiomonArgs(this.byName ? { name: lineName } : { chip, offset });
    const debouncer = new ButtonDebouncer(LOCKOUT_MS);
    let settleTimer: NodeJS.Timeout | null = null;
    const startedAt = Date.now();
    const child = spawn(this.options.command ?? "gpiomon", args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    child.once("spawn", () => {
      log.info({ args }, "gpiomon started");
      this.alive = true;
    });
    createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (text) => {
      const edge = parseGpiomonLine(text);
      if (!edge) return;
      const settled = debouncer.edge(edge);
      if (settled) this.emit(settled);
      if (debouncer.hasPending && !settleTimer) {
        settleTimer = setTimeout(() => {
          settleTimer = null;
          const event = debouncer.settle();
          if (event) this.emit(event);
        }, LOCKOUT_MS + 2);
      }
    });
    child.stderr?.on("data", (data) => log.warn({ stderr: String(data).trim() }, "gpiomon"));
    child.on("error", (err) => log.error({ err }, "gpiomon could not start"));
    child.on("close", (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.alive = false;
      if (settleTimer) clearTimeout(settleTimer);
      if (!this.running) return;
      if (this.byName && Date.now() - startedAt < FAILED_START_MS) {
        log.warn({ lineName, chip, offset }, "line name not usable, using chip and offset");
        this.byName = false;
      }
      log.warn({ code }, "gpiomon exited, restarting in 1 s");
      this.restartTimer = setTimeout(() => this.spawn(), 1000);
    });
  }
}

/** Development button: no pin, only `press()`, `down()` and `up()`. */
export class MockButton extends BaseButton {
  readonly connected = true;

  start(): void {}
  stop(): void {}
}
