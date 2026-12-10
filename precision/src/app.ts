/**
 * The Precision game process: button, LED link, game loop and the TV page's own small HTTP
 * server (`GET /state` polled by the page, `/health`, and the built page at `/`). In mock mode it
 * also serves `/mock/` (a dev panel with a press button and a simulated strip) and its endpoints.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { createLogger, systemdNotifier } from "@haier/station-server";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import type { Logger } from "pino";
import { BaseButton, type Button, GpiomonButton, MockButton } from "./button.ts";
import { PrecisionGame } from "./game.ts";
import { MockPlasmaLink, type PlasmaLink, SerialPlasmaLink } from "./plasma.ts";

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

export interface PrecisionGameConfig {
  /** The station server. */
  stationUrl: string;
  port: number;
  host: string;
  logLevel: string;
}

/** Reads `STATION_URL`, `GAME_PORT`, `GAME_HOST` and `LOG_LEVEL`. */
export function loadGameConfig(env: NodeJS.ProcessEnv = process.env): PrecisionGameConfig {
  return {
    stationUrl: (env.STATION_URL?.trim() || "http://127.0.0.1:8080").replace(/\/+$/, ""),
    port: env.GAME_PORT?.trim() ? Number(env.GAME_PORT) : 8081,
    // The TV page is opened by the kiosk on this machine; mock mode opens it to the LAN.
    host: env.GAME_HOST?.trim() || "127.0.0.1",
    logLevel: env.LOG_LEVEL?.trim() || "info",
  };
}

export interface PrecisionGameAppOptions {
  /** Mock button and LED controller, plus the `/mock` endpoints and dev panel. */
  mock: boolean;
  config?: Partial<PrecisionGameConfig>;
  logger?: Logger;
  /** Overrides, for tests. */
  button?: Button;
  plasma?: PlasmaLink;
  random?: () => number;
  pollMs?: number;
  tries?: number;
  tryResultMs?: number;
  zoneMoveMs?: number;
  tutorialMs?: number;
  /** Serve the built TV page. Default true. */
  serveUi?: boolean;
  /** Read keys from the terminal in mock mode. Default: when stdin is a TTY. */
  keyboard?: boolean;
}

export interface PrecisionGameApp {
  config: PrecisionGameConfig;
  game: PrecisionGame;
  app: FastifyInstance;
  button: Button;
  plasma: PlasmaLink;
  log: Logger;
  listen(): Promise<string>;
  close(): Promise<void>;
}

export async function createPrecisionGame(
  options: PrecisionGameAppOptions,
): Promise<PrecisionGameApp> {
  const config = { ...loadGameConfig(), ...options.config };
  const log = options.logger ?? createLogger(config.logLevel);
  const env = process.env;
  const button =
    options.button ??
    (options.mock
      ? new MockButton()
      : new GpiomonButton({
          lineName: env.BUTTON_LINE_NAME ?? "GPIO21",
          chip: env.BUTTON_CHIP ?? "gpiochip0",
          offset: Number(env.BUTTON_LINE ?? 21),
          log: log.child({ component: "button" }),
        }));
  const plasma =
    options.plasma ??
    (options.mock
      ? new MockPlasmaLink(log.child({ component: "plasma" }))
      : new SerialPlasmaLink(env.PLASMA_PATH ?? "/dev/plasma", log.child({ component: "plasma" })));
  const game = new PrecisionGame({
    stationUrl: config.stationUrl,
    button,
    plasma,
    log: log.child({ component: "game" }),
    ...(options.random ? { random: options.random } : {}),
    ...(options.pollMs ? { pollMs: options.pollMs } : {}),
    ...(options.tries ? { tries: options.tries } : {}),
    ...(options.tryResultMs ? { tryResultMs: options.tryResultMs } : {}),
    ...(options.zoneMoveMs ? { zoneMoveMs: options.zoneMoveMs } : {}),
    ...(options.tutorialMs ? { tutorialMs: options.tutorialMs } : {}),
  });
  const systemd = systemdNotifier(log);

  // At warn level, so the TV page's polls are not logged as requests.
  const app = Fastify({
    loggerInstance: log.child({ component: "http" }, { level: "warn" }) as FastifyBaseLogger,
  });
  app.get("/state", async (_req, reply) =>
    reply.header("cache-control", "no-store").send(game.state()),
  );
  app.get("/health", async () => ({ ok: true, ...game.health }));
  // The space bar on the TV page presses the button too. The page is only served to this
  // machine outside mock mode, so only a keyboard plugged into the Pi can do this.
  if (button instanceof BaseButton) {
    app.post("/key/down", async () => ({ ok: true, tsNs: String(button.down()) }));
    app.post("/key/up", async () => {
      button.up();
      return { ok: true };
    });
  }

  if (options.mock && button instanceof MockButton) {
    mockRoutes(app, button, plasma instanceof MockPlasmaLink ? plasma : null);
    if (options.keyboard ?? process.stdin.isTTY) mockKeyboard(button, log);
  }
  const display = join(PACKAGE_DIR, "dist", "display");
  if (options.serveUi !== false) {
    if (existsSync(display)) await app.register(fastifyStatic, { root: display, prefix: "/" });
    else log.warn({ display }, "TV page not built (run `pnpm --filter @haier/precision build`)");
  }

  return {
    config,
    game,
    app,
    button,
    plasma,
    log,
    async listen() {
      const address = await app.listen({ port: config.port, host: config.host });
      game.start();
      systemd.ready();
      log.info({ address, station: config.stationUrl }, "Precision game listening");
      return address;
    },
    async close() {
      systemd.stop();
      await game.stop();
      await app.close();
    },
  };
}

/**
 * `POST /mock/button/{press,down,up}`, `GET /mock/plasma?after=n` (the LED commands sent since
 * line n, polled by the panel) and the panel at `/mock/`.
 */
function mockRoutes(app: FastifyInstance, button: MockButton, plasma: MockPlasmaLink | null): void {
  app.post("/mock/button/press", async () => ({ ok: true, tsNs: String(button.press()) }));
  app.post("/mock/button/down", async () => ({ ok: true, tsNs: String(button.down()) }));
  app.post("/mock/button/up", async () => {
    button.up();
    return { ok: true };
  });
  app.get<{ Querystring: { after?: string } }>("/mock/plasma", async (req) => {
    const sent = plasma?.sent ?? [];
    const after = Math.max(0, Math.min(Number(req.query.after ?? sent.length) || 0, sent.length));
    return { next: sent.length, lines: sent.slice(after) };
  });
  const panel = readFileSync(join(PACKAGE_DIR, "mock", "index.html"), "utf8");
  app.get("/mock", (_req, reply) => reply.redirect("/mock/"));
  app.get("/mock/", (_req, reply) => reply.type("text/html").send(panel));
}

/** Space: a tap. Ctrl-C: quit. */
function mockKeyboard(button: MockButton, log: Logger): void {
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.on("data", (data) => {
    const key = data.toString();
    if (key === "\u0003") process.kill(process.pid, "SIGINT");
    else if (key === " ") button.press();
  });
  log.info("mock button: space = press, ctrl-c = quit");
}
