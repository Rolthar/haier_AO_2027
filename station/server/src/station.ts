/**
 * `createStation` puts the pieces together on one port: SQLite store, state machine, the
 * ambassador WebSocket, the game API, the ambassador UI, `/health`, the nightly backup, the
 * optional cloud heartbeat and the systemd watchdog.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { type StationId, type StationSettings, todayKey } from "@haier/shared";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import type { Logger } from "pino";
import { createLogger, loadConfig, type StationConfig } from "./config.ts";
import { StationCore } from "./core.ts";
import { DEFAULT_SETTINGS } from "./defaults.ts";
import { registerGameRoutes } from "./game-routes.ts";
import { CloudHeartbeat } from "./heartbeat.ts";
import { Hub } from "./hub.ts";
import { serverMessage } from "./messages.ts";
import { Store } from "./store.ts";
import { systemdNotifier } from "./systemd.ts";

export interface StaticRoot {
  /** URL prefix, for example `/`. */
  prefix: string;
  /** Folder with the built files (a Vite `dist`). Skipped with a warning if missing. */
  root: string;
}

export interface StationOptions {
  station: StationId;
  /** Stored as settings version 1 on first run. Defaults to `DEFAULT_SETTINGS[station]`. */
  defaultSettings?: StationSettings;
  /** Overrides on top of `loadConfig()` (the environment). */
  config?: Partial<StationConfig>;
  /** Defaults to the built ambassador UI (`@haier/station-ui`) at `/`. */
  staticRoots?: StaticRoot[];
  logger?: Logger;
  sessionTimeoutMs?: number;
}

export interface Station {
  readonly config: StationConfig;
  readonly app: FastifyInstance;
  readonly core: StationCore;
  readonly store: Store;
  readonly hub: Hub;
  readonly log: Logger;
  readonly heartbeat: CloudHeartbeat | null;
  /** Starts listening. Resolves to the address, for example `http://0.0.0.0:8080`. */
  listen(): Promise<string>;
  /** Backs up the database now. Resolves to the backup file. */
  backupNow(): Promise<string>;
  close(): Promise<void>;
}

const WS_MAX_PAYLOAD = 64 * 1024;

/** The built ambassador UI. */
export function stationUiDist(): string {
  const pkg = fileURLToPath(import.meta.resolve("@haier/station-ui/package.json"));
  return join(dirname(pkg), "dist");
}

/**
 * Whether systemd-timesyncd has synchronised the clock since boot. Null where that cannot be
 * known (no systemd-timesyncd, Windows). A wrong clock puts results on the wrong day.
 */
export function clockSynced(): boolean | null {
  if (process.platform !== "linux" || !existsSync("/run/systemd/timesync")) return null;
  return existsSync("/run/systemd/timesync/synchronized");
}

export async function createStation(options: StationOptions): Promise<Station> {
  const config: StationConfig = { ...loadConfig(), ...options.config };
  const log = options.logger ?? createLogger(config.logLevel);
  const dbPath = config.dataDir === ":memory:" ? ":memory:" : join(config.dataDir, "station.db");
  const store = new Store(options.station, dbPath);
  const core = new StationCore({
    station: options.station,
    store,
    defaultSettings: options.defaultSettings ?? DEFAULT_SETTINGS[options.station],
    log: log.child({ component: "core" }),
    ...(options.sessionTimeoutMs === undefined
      ? {}
      : { sessionTimeoutMs: options.sessionTimeoutMs }),
  });
  const hub = new Hub(core, log.child({ component: "hub" }));
  const systemd = systemdNotifier(log);

  const heartbeat = config.cloudUrl
    ? new CloudHeartbeat({
        cloudUrl: config.cloudUrl,
        deviceToken: config.deviceToken,
        station: options.station,
        store,
        appVersion: config.appVersion,
        dataDir: config.dataDir,
        log: log.child({ component: "heartbeat" }),
        onReachableChange: () => hub.queueSnapshot(),
      })
    : null;

  core.hooks = {
    onChange: () => hub.queueSnapshot(),
    onSettings: ({ version, settings }) =>
      hub.broadcast(serverMessage("settings.update", { settingsVersion: version, settings }), [
        "ambassador",
        "display",
      ]),
    broadcast: (message, roles) => hub.broadcast(message, roles),
    cloudReachable: () => heartbeat?.reachable ?? false,
  };

  const app = Fastify({
    loggerInstance: log.child({ component: "http" }) as FastifyBaseLogger,
    disableRequestLogging: true,
  });
  await app.register(fastifyWebsocket, { options: { maxPayload: WS_MAX_PAYLOAD } });

  const startedAt = Date.now();
  app.get("/health", async () => {
    const snapshot = core.snapshot();
    return {
      ok: true,
      station: options.station,
      appVersion: config.appVersion,
      uptimeS: Math.round((Date.now() - startedAt) / 1000),
      state: snapshot.state,
      settingsVersion: snapshot.settingsVersion,
      clockSynced: clockSynced(),
      clients: { ambassador: hub.count("ambassador"), display: hub.count("display") },
      health: snapshot.health,
    };
  });

  app.get("/ws", { websocket: true }, (socket) => hub.accept(socket));
  registerGameRoutes(app, core);

  let decorated = false;
  for (const { prefix, root } of options.staticRoots ?? [{ prefix: "/", root: stationUiDist() }]) {
    if (!existsSync(root)) {
      log.warn({ prefix, root }, "static folder missing, not served (build the UI first)");
      continue;
    }
    await app.register(fastifyStatic, { root, prefix, decorateReply: !decorated });
    decorated = true;
  }

  let backupTimer: NodeJS.Timeout | null = null;
  const backupNow = async () => {
    const file = await store.backup(join(config.dataDir, "backups"), todayKey());
    log.info({ file }, "database backed up");
    return file;
  };
  const scheduleBackup = () => {
    const next = new Date();
    next.setHours(config.backupHour, 0, 0, 0);
    if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
    backupTimer = setTimeout(() => {
      backupNow()
        .catch((err) => log.error({ err }, "backup failed"))
        .finally(scheduleBackup);
    }, next.getTime() - Date.now());
    backupTimer.unref();
  };

  const station: Station = {
    config,
    app,
    core,
    store,
    hub,
    log,
    heartbeat,
    async listen() {
      const address = await app.listen({ port: config.port, host: config.host });
      if (config.dataDir !== ":memory:") scheduleBackup();
      heartbeat?.start();
      systemd.ready();
      log.info({ address, station: options.station }, "station listening");
      return address;
    },
    backupNow,
    async close() {
      if (backupTimer) clearTimeout(backupTimer);
      systemd.stop();
      heartbeat?.stop();
      hub.close();
      core.close();
      await app.close();
      store.close();
    },
  };

  core.start();
  return station;
}
