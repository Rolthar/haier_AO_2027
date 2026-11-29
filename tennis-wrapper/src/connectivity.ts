/**
 * Reset after each guest (docs/PLAN.md, "Resilience"): before reloading, check that the internet
 * is reachable. If it is, reload. If not, show "Game back in a moment" (with the game iframe
 * removed) and keep probing, then reload once it is reachable. This keeps Safari's error page off
 * the screen, because there is no service worker.
 */

export interface ProbeOptions {
  urls: readonly string[];
  timeoutMs: number;
  fetch?: typeof fetch;
}

/**
 * True when every URL answers with any HTTP response within the timeout. Cross-origin URLs are
 * fetched in `no-cors` mode, so the game host needs no CORS headers: an opaque response still
 * proves the network path works. `navigator.onLine` is never used.
 */
export async function probeReachable(options: ProbeOptions): Promise<boolean> {
  const doFetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
  const results = await Promise.all(
    options.urls.map(async (url) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
      try {
        await doFetch(url, {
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
