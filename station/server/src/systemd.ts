/**
 * systemd readiness and watchdog, for a unit with `Type=notify`, `NotifyAccess=all` and
 * `WatchdogSec=`. Node cannot write to the notify socket (a Unix datagram socket) itself, so this
 * runs `systemd-notify --pid=<our pid>`. It does nothing when `NOTIFY_SOCKET` is not set
 * (development, Windows).
 */
import { execFile } from "node:child_process";
import type { Logger } from "pino";

export interface SystemdNotifier {
  ready(): void;
  stop(): void;
}

export function systemdNotifier(
  log: Logger,
  env: NodeJS.ProcessEnv = process.env,
): SystemdNotifier {
  if (!env.NOTIFY_SOCKET) return { ready: () => {}, stop: () => {} };
  const notify = (state: string) =>
    execFile("systemd-notify", [`--pid=${process.pid}`, state], (err) => {
      if (err) log.warn({ err: err.message, state }, "systemd-notify failed");
    });
  let timer: NodeJS.Timeout | null = null;
  return {
    ready() {
      notify("READY=1");
      const usec = Number(env.WATCHDOG_USEC);
      // Ping at a third of the watchdog interval; a stuck event loop stops the pings.
      if (usec > 0) {
        timer = setInterval(() => notify("WATCHDOG=1"), Math.max(1000, usec / 3000));
        timer.unref();
      }
    },
    stop() {
      if (timer) clearInterval(timer);
      notify("STOPPING=1");
    },
  };
}
