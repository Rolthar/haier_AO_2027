/**
 * Reset after each guest (docs/PLAN.md, "Resilience"): before reloading, check that the internet
 * is reachable. If it is, reload. If not, show "Game back in a moment" (with the game iframe
 * removed) and keep probing, then reload once it is reachable. This keeps Safari's error page off
 * the screen, because there is no service worker.
 */

export interface ProbeCheck {
  url: string;
  /**
   * `ok`: a normal (same-origin or CORS) `GET` that must answer 2xx, for our own health endpoint
   * and a game served from our own origin.
   * `reachable`: a `no-cors` `HEAD` where any answer counts, for a game on another origin, which
   * sends no CORS headers (the response is opaque).
   */
  kind: "ok" | "reachable";
}

export interface ProbeOptions {
  checks: readonly ProbeCheck[];
  timeoutMs: number;
  fetch?: typeof fetch;
}

/** True when every check passes within the timeout. `navigator.onLine` is never used. */
export async function probeReachable(options: ProbeOptions): Promise<boolean> {
  const doFetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
  const results = await Promise.all(
    options.checks.map(async (check) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
      try {
        if (check.kind === "ok") {
          const response = await doFetch(check.url, {
            method: "GET",
            cache: "no-store",
            credentials: "omit",
            signal: controller.signal,
          });
          return response.ok;
        }
        await doFetch(check.url, {
          method: "HEAD",
          mode: "no-cors",
          cache: "no-store",
          credentials: "omit",
          signal: controller.signal,
        });
        return true;
      } catch {
        return false;
      } finally {
        clearTimeout(timeout);
      }
    }),
  );
  return results.every(Boolean);
}

/** Adds a cache-busting parameter so a probe never comes from the HTTP cache. */
export function withCacheBuster(url: string, now: number): string {
  const u = new URL(url);
  u.searchParams.set("_probe", String(now));
  return u.toString();
}

export interface ResetterOptions {
  probe: () => Promise<boolean>;
  reload: () => void;
  /** Called once when the first probe fails, to show the offline screen. */
  onOffline: () => void;
  intervalMs: number;
}

export interface Resetter {
  /** Probes, then reloads or goes offline and keeps probing. Repeat calls while running are ignored. */
  reset(): Promise<void>;
  stop(): void;
}

export function createResetter(options: ResetterOptions): Resetter {
  let running = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wake: (() => void) | null = null;

  const wait = () =>
    new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, options.intervalMs);
    });

  return {
    async reset() {
      if (running) return;
      running = true;
      let offlineShown = false;
      while (!stopped) {
        if (await options.probe().catch(() => false)) {
          if (!stopped) options.reload();
          return;
        }
        if (!offlineShown) {
          offlineShown = true;
          options.onOffline();
        }
        await wait();
      }
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      wake?.();
    },
  };
}
