/**
 * Kiosk configuration. Everything here is plain data, so a Next.js server component can build it
 * and pass it to the client component as a prop.
 */

/** Timer values in milliseconds. Every one can be overridden through `KioskConfig.timers`. */
export interface KioskTimers {
  /** No `game:ready` this long after the iframe is inserted: retry once, then the offline screen. */
  readyTimeoutMs: number;
  /**
   * No `game:activity` for this long during the game: show "Still playing?". Only applies once the
   * game has sent at least one `game:activity`.
   */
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
  heartbeatIntervalMs: 60_000,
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
   * Health endpoint probed (with `res.ok` required) before each reload, relative to `apiBaseUrl`.
   * Default `/api/v1/health`. The game host is also probed (`no-cors` `HEAD`, any answer counts).
   * The page's own URL is never probed: it carries the device token.
   */
  healthPath?: string;
  /** Where the hidden staff-reset zone (80 × 80 px) sits. Default `top-right`. */
  staffCorner?: StaffCorner;
  /** Sent in the heartbeat. */
  appVersion?: string;
}

export type StaffCorner = "top-right" | "top-left" | "bottom-right" | "bottom-left";
export const STAFF_CORNERS: readonly StaffCorner[] = [
  "top-right",
  "top-left",
  "bottom-right",
  "bottom-left",
];
export const DEFAULT_HEALTH_PATH = "/api/v1/health";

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

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function isOrigin(value: string): boolean {
  return isHttpUrl(value) && new URL(value).origin === value;
}

/**
 * Checks the whole config. Returns null when it is usable, or a short reason for the set-up
 * screen. Run on mount, so a bad deploy shows a clear message instead of a kiosk that breaks
 * half-way through a guest's turn.
 */
export function validateKioskConfig(config: KioskConfig): string | null {
  if (!DEVICE_ID_PATTERN.test(config.deviceId)) return "The device id is missing or malformed.";
  if (!TOKEN_PATTERN.test(config.deviceToken)) return "The device token is missing or malformed.";
  if (config.apiBaseUrl !== "" && !isHttpUrl(config.apiBaseUrl)) {
    return "apiBaseUrl must be empty (same origin) or an http(s) URL.";
  }
  if (!isHttpUrl(config.gameUrl)) return "gameUrl must be an http(s) URL.";
  if (config.allowedGameOrigins.length === 0) return "allowedGameOrigins is empty.";
  if (!config.allowedGameOrigins.every(isOrigin)) {
    return "allowedGameOrigins must be exact origins such as https://game.example.com.";
  }
  if (!config.allowedGameOrigins.includes(new URL(config.gameUrl).origin)) {
    return "allowedGameOrigins does not include the gameUrl's origin.";
  }
  const { consent } = config;
  if (!consent || consent.version.length < 1 || consent.version.length > 64) {
    return "consent.version must be 1 to 64 characters.";
  }
  if (!consent.notice.trim() || !consent.marketingLabel.trim() || !consent.fullText.trim()) {
    return "The consent notice, marketing label and full text are all required.";
  }
  if (consent.privacyPolicyUrl !== undefined && !isHttpUrl(consent.privacyPolicyUrl)) {
    return "consent.privacyPolicyUrl must be an http(s) URL.";
  }
  const healthPath = config.healthPath ?? DEFAULT_HEALTH_PATH;
  if (!healthPath.startsWith("/")) return "healthPath must start with /.";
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
