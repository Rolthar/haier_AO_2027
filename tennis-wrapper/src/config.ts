/**
 * Kiosk configuration. Everything here is plain data, so a Next.js server component can build it
 * and pass it to the client component as a prop.
 */

/** Timer values in milliseconds. Every one can be overridden through `KioskConfig.timers`. */
export interface KioskTimers {
  /** No `game:ready` this long after the iframe is inserted: retry once, then the offline screen. */
  readyTimeoutMs: number;
  /** No touch for this long during the game: show "Still playing?". */
  gameIdleMs: number;
  /** No touch for this long on the age gate or form: show "Need more time?". */
  formIdleMs: number;
  /** How long the "Still playing?" and "Need more time?" countdowns run before a reset. */
  idleCountdownMs: number;
  /** Hard cap on one game, counted from `game:ready`. */
  maxGameMs: number;
  /** How long the thank-you screen stays up before the reset. */
  thankYouMs: number;
  /** How often the outbox is flushed while it is healthy. */
  flushIntervalMs: number;
  /** The longest wait between outbox retries after failures. */
  maxBackoffMs: number;
  /** How often the heartbeat is sent. */
  heartbeatIntervalMs: number;
  /** Timeout for each connectivity probe. */
  probeTimeoutMs: number;
  /** How often the offline screen probes again. */
  probeIntervalMs: number;
}

export const DEFAULT_TIMERS: KioskTimers = {
  readyTimeoutMs: 25_000,
  gameIdleMs: 60_000,
  formIdleMs: 45_000,
  idleCountdownMs: 10_000,
  maxGameMs: 6 * 60_000,
  thankYouMs: 8_000,
  flushIntervalMs: 30_000,
  maxBackoffMs: 2 * 60_000,
  heartbeatIntervalMs: 30_000,
  probeTimeoutMs: 4_000,
  probeIntervalMs: 5_000,
};

/** Wording supplied by Haier. The version is stored with every entry as evidence of consent. */
export interface ConsentConfig {
  /** Version label, e.g. `tennis-2027-01`. Stored with each entry. */
  version: string;
  /** The short collection notice shown above the buttons (APP 5). */
  notice: string;
  /** The marketing opt-in label, e.g. "Yes, Haier Australia can email me news and offers." */
  marketingLabel: string;
  /** Full privacy and terms text for the modal. Paragraphs are separated by blank lines. */
  fullText: string;
  /** The prize draw tick-box label. Only shown when `prizeDraw` is set. */
  prizeDrawLabel?: string;
  /** Public privacy policy URL, shown as a QR code in the modal. */
  privacyPolicyUrl?: string;
}

export interface KioskConfig {
  /** The bench slug from the Home Screen URL, e.g. `bench-1`. Shown on the staff status dot. */
  deviceId: string;
  /** The device bearer token from the Home Screen URL (`k`). */
  deviceToken: string;
  /** Cloud origin, e.g. `https://play.example.com`, or `""` for the page's own origin. */
  apiBaseUrl: string;
  /** Neon Badger's game URL. The wrapper adds `?session=<uuid>` and nothing else. */
  gameUrl: string;
  /** Exact origins the game may post from, e.g. `["https://game.example.com"]`. */
  allowedGameOrigins: string[];
  consent: ConsentConfig;
  /** True when Haier runs a prize draw: an entry is then also kept for a draw entrant. */
  prizeDraw?: boolean;
  timers?: Partial<KioskTimers>;
  /** Muted looping video for the attract screen. */
  attractVideoUrl?: string;
  /**
   * URLs probed before each reload. Any HTTP response counts as reachable. Defaults to the page's
   * own URL and `gameUrl`.
   */
  probeUrls?: string[];
  /** Sent in the heartbeat. */
  appVersion?: string;
}

export const DEVICE_PARAM = "device";
export const TOKEN_PARAM = "k";

const DEVICE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{8,256}$/;

export type KioskBaseConfig = Omit<KioskConfig, "deviceId" | "deviceToken">;

type ParamSource =
  | URLSearchParams
  | Readonly<Record<string, string | readonly string[] | undefined>>
  | string;

function getParam(params: ParamSource, name: string): string | undefined {
  if (typeof params === "string") return new URLSearchParams(params).get(name) ?? undefined;
  if (params instanceof URLSearchParams) return params.get(name) ?? undefined;
  const value = params[name];
  return typeof value === "string" ? value : value?.[0];
}

/**
 * Builds the config from the Home Screen URL's `?device=bench-1&k=<token>` plus the fixed
 * settings. Returns null if either parameter is missing or malformed. Safe on the server: pass
 * Next.js `searchParams` straight in.
 */
export function kioskConfigFromParams(
  params: ParamSource,
  base: KioskBaseConfig,
): KioskConfig | null {
  const deviceId = getParam(params, DEVICE_PARAM)?.trim().toLowerCase();
  const deviceToken = getParam(params, TOKEN_PARAM)?.trim();
  if (!deviceId || !DEVICE_ID_PATTERN.test(deviceId)) return null;
  if (!deviceToken || !TOKEN_PATTERN.test(deviceToken)) return null;
  return { ...base, deviceId, deviceToken };
}

/** Reads `?device=…&k=…` from `window.location` (browser only). */
export function readKioskConfigFromLocation(
  base: KioskBaseConfig,
  location: Pick<Location, "search"> = window.location,
): KioskConfig | null {
  return kioskConfigFromParams(location.search, base);
}

export function resolveTimers(config: Pick<KioskConfig, "timers">): KioskTimers {
  return { ...DEFAULT_TIMERS, ...config.timers };
}
