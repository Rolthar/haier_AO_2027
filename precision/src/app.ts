/**
 * Builds the Precision station: the shared station server with the Precision engine, the
 * ambassador UI at `/`, the TV page at `/display/` and, in mock mode, the dev panel at `/mock/`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PrecisionSettings } from "@haier/shared";
import {
  createLogger,
  createStation,
  loadConfig,
  type Station,
  type StationConfig,
} from "@haier/station-server";
import type { FastifyInstance } from "fastify";
import type { Logger } from "pino";
import { type Button, GpiomonButton, MockButton } from "./button.ts";
import { PrecisionEngine } from "./engine.ts";
import { MockPlasmaLink, type PlasmaLink, SerialPlasmaLink } from "./plasma.ts";

export const DEFAULT_SETTINGS: PrecisionSettings = {
  station: "precision",
  countdownMs: 3000,
  resultMs: 6000,
  leaderboardMs: 10_000,
  speedMps: 3,
  zoneMm: 150,
  pauseMinMs: 600,
  pauseMaxMs: 1800,
  calibrationOffsetMs: 2,
};

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

export interface PrecisionOptions {
  /** Mock button and LED controller, plus the `/mock` endpoints and dev panel. */
  mock: boolean;
  config?: Partial<StationConfig>;
  logger?: Logger;
  /** Overrides, for tests. */
  button?: Button;
  plasma?: PlasmaLink;
  random?: () => number;
  defaultSettings?: PrecisionSettings;
  /** Serve the built ambassador and TV pages. Default true. */
  serveUi?: boolean;
  /** Read keys from the terminal in mock mode. Default: when stdin is a TTY. */
  keyboard?: boolean;
}

export interface PrecisionStation {
  station: Station;
  engine: PrecisionEngine;
  button: Button;
  plasma: PlasmaLink;
}

function uiDist(): string {
  const pkg = fileURLToPath(import.meta.resolve("@haier/station-ui/package.json"));
  return join(dirname(pkg), "dist");
}

export async function createPrecisionStation(options: PrecisionOptions): Promise<PrecisionStation> {
  const config = { ...loadConfig(), ...options.config };
  const log = options.logger ?? createLogger(config.logLevel);
  const env = process.env;
  const button =
    options.button ??
    (options.mock
      ? new MockButton()
      : new GpiomonButton({
          chip: env.BUTTON_CHIP ?? "gpiochip0",
          line: Number(env.BUTTON_LINE ?? 21),
          log: log.child({ component: "button" }),
        }));
  const plasma =
    options.plasma ??
    (options.mock
      ? new MockPlasmaLink(log.child({ component: "plasma" }))
      : new SerialPlasmaLink(env.PLASMA_PATH ?? "/dev/plasma", log.child({ component: "plasma" })));
  const engine = new PrecisionEngine({
    button,
    plasma,
    ...(options.random ? { random: options.random } : {}),
  });

  const station = await createStation({
    station: "precision",
    engine,
    defaultSettings: options.defaultSettings ?? DEFAULT_SETTINGS,
    config,
    logger: log,
    staticRoots:
      options.serveUi === false
        ? []
        : [
            { prefix: "/", root: uiDist() },
            { prefix: "/display/", root: join(PACKAGE_DIR, "dist", "display") },
          ],
    routes: (app) => {
      if (options.mock && button instanceof MockButton) {
        mockRoutes(app, button, plasma instanceof MockPlasmaLink ? plasma : null);
        if (options.keyboard ?? process.stdin.isTTY) mockKeyboard(button, log);
      }
    },
  });
  return { station, engine, button, plasma };
}

/** `POST /mock/button/{press,down,up}`, `GET /mock/plasma` (server-sent events) and `/mock/`. */
function mockRoutes(app: FastifyInstance, button: MockButton, plasma: MockPlasmaLink | null): void {
  app.post("/mock/button/press", async () => ({ ok: true, tsNs: String(button.press()) }));
  app.post("/mock/button/down", async () => ({ ok: true, tsNs: String(button.down()) }));
  app.post("/mock/button/up", async () => {
    button.up();
    return { ok: true };
  });
  app.get("/mock/plasma", (req, reply) => {
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    reply.raw.write(": connected\n\n");
    const off = plasma?.onLine((line) => reply.raw.write(`data: ${line}\n\n`));
    req.raw.on("close", () => off?.());
  });
  const panel = readFileSync(join(PACKAGE_DIR, "mock", "index.html"), "utf8");
  app.get("/mock", (_req, reply) => reply.redirect("/mock/"));
  app.get("/mock/", (_req, reply) => reply.type("text/html").send(panel));
}

/** Space: a tap. H: a 3.2 s hold (walk-up). Ctrl-C: quit. */
function mockKeyboard(button: MockButton, log: Logger): void {
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.on("data", (data) => {
    const key = data.toString();
    if (key === "\u0003") process.kill(process.pid, "SIGINT");
    else if (key === " ") button.press();
    else if (key === "h" || key === "H") button.press(3200);
  });
  log.info("mock button: space = press, h = hold 3 s, ctrl-c = quit");
}
