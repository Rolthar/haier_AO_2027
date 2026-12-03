/**
 * Kiosk configuration. Everything here is plain data, so a Next.js server component can build it
 * and pass it to the client component as a prop.
 */

/** Timer values in milliseconds. Every one can be overridden through `KioskConfig.timers`. */
export interface KioskTimers {
  /**
   * Neither `game:ready` nor the iframe's `load` event this long after the iframe is inserted:
   * retry once, then the offline screen.
   */
  readyTimeoutMs: number;
  /**
   * No `game:activity` for this long during the game: show "Still playing?". Only applies once the
   * game has sent at least one `game:activity`.
   */
  gameIdleMs: number;
  /** How long the "Still playing?" countdown runs before a reset. */
  idleCountdownMs: number;
  /** Hard cap on one game, counted from ready (`game:ready` or the iframe's `load`). */
  maxGameMs: number;
  /** How long the thank-you screen stays up before the reset. */
  thankYouMs: number;
  /** Timeout for each connectivity probe. */
  probeTimeoutMs: number;
  /** How often the offline screen probes again. */
  probeIntervalMs: number;
}

export const DEFAULT_TIMERS: KioskTimers = {
  readyTimeoutMs: 25_000,
  gameIdleMs: 60_000,
  idleCountdownMs: 10_000,
  maxGameMs: 6 * 60_000,
  thankYouMs: 5_000,
  probeTimeoutMs: 4_000,
  probeIntervalMs: 5_000,
};

export interface KioskConfig {
  /**
   * The PlayCanvas build. Either an absolute http(s) URL on any origin, or a same-origin path
   * such as `/game/index.html`. The wrapper adds `?session=<uuid>` and nothing else. Its origin is
   * the only one allowed to post messages to the wrapper.
   */
  gameUrl: string;
  /** Muted looping video for the attract screen (absolute URL or same-origin path). */
  attractVideoUrl?: string;
  /**
   * Load the game, hidden, behind the attract screen, so "Tap to play" shows it at once. The game
   * then sits loaded for as long as the attract screen is up: check heat and memory on the real
   * iPads before relying on it. Off by default.
   */
  preload?: boolean;
  timers?: Partial<KioskTimers>;
  /**
   * Same-origin health endpoint probed (with `res.ok` required) before each reload. Default
   * `/api/v1/health`. The game is probed too: see `connectivity.ts`.
   */
  healthPath?: string;
  /** Where the hidden staff-reset zone (80 × 80 px) sits. Default `top-right`. */
  staffCorner?: StaffCorner;
}

export type StaffCorner = "top-right" | "top-left" | "bottom-right" | "bottom-left";
export const STAFF_CORNERS: readonly StaffCorner[] = [
  "top-right",
  "top-left",
  "bottom-right",
  "bottom-left",
];
export const DEFAULT_HEALTH_PATH = "/api/v1/health";

export function resolveTimers(config: Pick<KioskConfig, "timers">): KioskTimers {
  return { ...DEFAULT_TIMERS, ...config.timers };
}

/** An absolute http(s) URL with no `user:password@` (browsers refuse to frame those). */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

const PATH_BASE = "https://path.invalid";

/**
 * `/game/index.html`, not `//other.host/` (protocol-relative), `/\other.host` (browsers treat `\`
 * as `/`) or `/<tab>/other.host` (the URL parser drops tabs and newlines): the path must still
 * resolve to the page's own origin.
 */
export function isSameOriginPath(value: string): boolean {
  if (!/^\/(?![/\\])/.test(value)) return false;
  try {
    return new URL(value, PATH_BASE).origin === PATH_BASE;
  } catch {
    return false;
  }
}

export interface GameTarget {
  /** The absolute game URL, without the session parameter. */
  url: string;
  /** The only origin allowed to post messages to the wrapper. */
  origin: string;
  /** True when the game is served from the wrapper's own origin (e.g. `/game/index.html`). */
  sameOrigin: boolean;
}

/** Resolves `gameUrl` against the page's URL (browser: `window.location.href`). */
export function resolveGame(gameUrl: string, pageUrl: string): GameTarget {
  const url = new URL(gameUrl, pageUrl);
  const page = new URL(pageUrl);
  return { url: url.toString(), origin: url.origin, sameOrigin: url.origin === page.origin };
}

/**
 * Checks the whole config. Returns null when it is usable, or a short reason for the set-up
 * screen. Run on mount, so a bad deploy shows a clear message instead of a kiosk that breaks
 * half-way through a guest's turn. Needs no browser globals.
 */
export function validateKioskConfig(config: KioskConfig): string | null {
  if (!isHttpUrl(config.gameUrl) && !isSameOriginPath(config.gameUrl)) {
    return "gameUrl must be an http(s) URL or a path on this site such as /game/index.html.";
  }
  const video = config.attractVideoUrl;
  if (video !== undefined && !isHttpUrl(video) && !isSameOriginPath(video)) {
    return "attractVideoUrl must be an http(s) URL or a path on this site.";
  }
  if (!isSameOriginPath(config.healthPath ?? DEFAULT_HEALTH_PATH)) {
    return "healthPath must be a path on this site, starting with /.";
  }
  if (config.staffCorner !== undefined && !STAFF_CORNERS.includes(config.staffCorner)) {
    return "staffCorner must be top-right, top-left, bottom-right or bottom-left.";
  }
  for (const [name, value] of Object.entries(resolveTimers(config))) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      return `timers.${name} must be a positive number.`;
    }
  }
  return null;
}
