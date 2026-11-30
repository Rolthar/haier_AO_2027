/**
 * Runtime configuration, read from environment variables. Every variable is documented in
 * `cloud/.env.example`.
 */

export type StorageDriver = "local" | "vercel-blob";
export type SmsProviderName = "fake" | "clicksend";

export interface AppConfig {
  nodeEnv: string;
  databaseUrl: string | undefined;
  dbPoolMax: number;
  /** Public origin of this app, e.g. `https://admin.example.com.au` or `http://localhost:3000`. */
  appBaseUrl: string;
  /** Prefix of download links in the SMS, without a trailing slash, e.g. `https://p.example.com.au`. */
  downloadBaseUrl: string;
  privacyPolicyUrl: string;
  /** When download links and cloud photos are deleted. */
  photoExpiresAt: Date | null;
  /** Used instead of `photoExpiresAt` when that is unset or already past. */
  photoTtlDays: number;

  storageDriver: StorageDriver;
  localStorageDir: string;
  /** Vercel Blob read-write token for the private store (set by the Vercel integration). */
  blobReadWriteToken: string | undefined;

  /** Better Auth's secret: admin sessions and the encrypted two-factor secrets. */
  betterAuthSecret: string | undefined;
  /** The key the Pi's photo upload URLs are signed with (HMAC). */
  uploadSigningSecret: string | undefined;

  smsProvider: SmsProviderName;
  clicksendUsername: string | undefined;
  clicksendApiKey: string | undefined;
  clicksendFrom: string | undefined;
  clicksendWebhookSecret: string | undefined;
  smsDailyCap: number;
  smsPerNumberDaily: number;
  smsAllowedCountries: string[];
  /** Backlog sends (retries, paused) only go out between these hours, recipient's local time. */
  smsWindowStartHour: number;
  smsWindowEndHour: number;
  /** Ops phone for alerts (daily cap reached, ClickSend auth failure). At most one an hour. */
  opsAlertPhone: string | undefined;

  cronSecret: string | undefined;

  tennisGameUrl: string | undefined;
  tennisConsentVersion: string;
  tennisConsentNotice: string | undefined;
  tennisConsentFullText: string | undefined;
  tennisPrizeDraw: boolean;
  tennisPrizeDrawLabel: string | undefined;

  adminDevBypass: boolean;
  adminDevEmail: string;
}

type Env = Record<string, string | undefined>;

function intVar(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number`);
  return value;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function blankToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}

export function loadConfig(env: Env = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  const appBaseUrl = trimSlash(env.APP_BASE_URL ?? "http://localhost:3000");
  const expiresRaw = blankToUndefined(env.PHOTO_EXPIRES_AT);
  const photoExpiresAt = expiresRaw ? new Date(expiresRaw) : null;
  if (photoExpiresAt && Number.isNaN(photoExpiresAt.getTime())) {
    throw new Error("PHOTO_EXPIRES_AT must be an ISO 8601 date and time");
  }
  const storageDriver = (env.STORAGE_DRIVER ?? "local") as StorageDriver;
  if (storageDriver !== "local" && storageDriver !== "vercel-blob") {
    throw new Error("STORAGE_DRIVER must be local or vercel-blob");
  }
  const smsProvider = (env.SMS_PROVIDER ?? "fake") as SmsProviderName;
  if (smsProvider !== "fake" && smsProvider !== "clicksend") {
    throw new Error("SMS_PROVIDER must be fake or clicksend");
  }

  return {
    nodeEnv,
    databaseUrl: blankToUndefined(env.DATABASE_URL),
    dbPoolMax: intVar(env, "DB_POOL_MAX", 5),
    appBaseUrl,
    downloadBaseUrl: trimSlash(env.DOWNLOAD_BASE_URL ?? `${appBaseUrl}/p`),
    privacyPolicyUrl: env.PRIVACY_POLICY_URL ?? "https://www.haier.com.au/privacy/",
    photoExpiresAt,
    photoTtlDays: intVar(env, "PHOTO_TTL_DAYS", 30),

    storageDriver,
    localStorageDir: env.LOCAL_STORAGE_DIR ?? ".data/storage",
    blobReadWriteToken: blankToUndefined(env.BLOB_READ_WRITE_TOKEN),

    betterAuthSecret: blankToUndefined(env.BETTER_AUTH_SECRET),
    uploadSigningSecret: blankToUndefined(env.UPLOAD_SIGNING_SECRET),

    smsProvider,
    clicksendUsername: blankToUndefined(env.CLICKSEND_USERNAME),
    clicksendApiKey: blankToUndefined(env.CLICKSEND_API_KEY),
    clicksendFrom: blankToUndefined(env.CLICKSEND_FROM),
    clicksendWebhookSecret: blankToUndefined(env.CLICKSEND_WEBHOOK_SECRET),
    smsDailyCap: intVar(env, "SMS_DAILY_CAP", 1500),
    smsPerNumberDaily: intVar(env, "SMS_PER_NUMBER_DAILY", 3),
    smsAllowedCountries: (env.SMS_ALLOWED_COUNTRIES ?? "AU,NZ")
      .split(",")
      .map((c) => c.trim().toUpperCase())
      .filter((c) => c.length > 0),

    smsWindowStartHour: intVar(env, "SMS_SEND_WINDOW_START_HOUR", 8),
    smsWindowEndHour: intVar(env, "SMS_SEND_WINDOW_END_HOUR", 21),
    opsAlertPhone: blankToUndefined(env.OPS_ALERT_PHONE),

    cronSecret: blankToUndefined(env.CRON_SECRET),

    tennisGameUrl: blankToUndefined(env.TENNIS_GAME_URL),
    tennisConsentVersion: env.TENNIS_CONSENT_VERSION ?? "tennis-marketing-2027-01",
    tennisConsentNotice: blankToUndefined(env.TENNIS_CONSENT_NOTICE),
    // A literal "\n" in the env value is a line break (env files can't hold real ones unquoted).
    tennisConsentFullText: blankToUndefined(env.TENNIS_CONSENT_FULL_TEXT)?.replace(/\\n/g, "\n"),
    tennisPrizeDraw: env.TENNIS_PRIZE_DRAW === "1",
    tennisPrizeDrawLabel: blankToUndefined(env.TENNIS_PRIZE_DRAW_LABEL),

    adminDevBypass: env.ADMIN_DEV_BYPASS === "1",
    adminDevEmail: (env.ADMIN_DEV_EMAIL ?? "dev-admin@localhost").toLowerCase(),
  };
}

/** The date download links and cloud photos made now are deleted. */
export function photoExpiry(config: AppConfig, now: Date): Date {
  if (config.photoExpiresAt && config.photoExpiresAt.getTime() > now.getTime()) {
    return config.photoExpiresAt;
  }
  return new Date(now.getTime() + config.photoTtlDays * 24 * 60 * 60 * 1000);
}

/** True when the admin login (Better Auth) can run: it needs its secret. */
export function adminAuthConfigured(config: AppConfig): boolean {
  return Boolean(config.betterAuthSecret);
}

/** The dev bypass for admin: only in development, only when asked for, only without auth set up. */
export function adminDevBypassActive(config: AppConfig): boolean {
  return config.nodeEnv === "development" && config.adminDevBypass && !adminAuthConfigured(config);
}

/** The key photo upload URLs are signed with. Development falls back to a fixed key. */
export function uploadSigningSecret(config: AppConfig): string {
  if (config.uploadSigningSecret) return config.uploadSigningSecret;
  if (config.nodeEnv === "production") throw new Error("UPLOAD_SIGNING_SECRET is not set");
  return "dev-only-upload-signing-secret";
}

/** Secrets must be long enough to resist guessing: `openssl rand -base64 32` gives 44. */
export const SECRET_MIN_LENGTH = 32;

/** The Neon project must be in AWS Sydney; its host names the region. */
export const REQUIRED_DB_REGION = "ap-southeast-2";

/** A Neon endpoint in AWS Sydney, pooled or direct, e.g. `ep-x-123-pooler.ap-southeast-2.aws.neon.tech`. */
const NEON_SYDNEY_HOST = /^[a-z0-9-]+(-pooler)?\.ap-southeast-2\.aws\.neon\.tech$/;

/**
 * The database must be Neon in Sydney. The host is read from the raw URL (the `postgres` driver
 * accepts several comma-separated hosts, which are refused), then matched exactly, so a name
 * that merely contains the region (`ap-southeast-2.evil.example.com`) doesn't pass.
 */
export function databaseRegionProblem(databaseUrl: string | undefined): string | null {
  if (!databaseUrl) return "DATABASE_URL is not set";
  const authority = /^postgres(?:ql)?:\/\/([^/?#]*)/i.exec(databaseUrl)?.[1];
  if (authority === undefined) return "DATABASE_URL is not a postgres:// URL";
  const hostPort = authority.slice(authority.lastIndexOf("@") + 1);
  if (hostPort.includes(",")) return "DATABASE_URL must name a single host";
  const host = hostPort.replace(/:\d+$/, "").toLowerCase();
  return NEON_SYDNEY_HOST.test(host)
    ? null
    : `DATABASE_URL must point at a Neon database in Sydney (${REQUIRED_DB_REGION}), not ${host}`;
}

/**
 * What is wrong with a production config, or an empty list. Production must keep its data in
 * Sydney, send real SMS through ClickSend and keep photos in Vercel Blob: the fakes would
 * silently drop guests' photos and messages. Not applied in development or tests.
 */
export function productionConfigProblems(config: AppConfig): string[] {
  if (config.nodeEnv !== "production") return [];
  const problems: string[] = [];
  const region = databaseRegionProblem(config.databaseUrl);
  if (region) problems.push(region);
  if (config.smsProvider !== "clicksend") problems.push("SMS_PROVIDER must be clicksend");
  if (!config.clicksendUsername || !config.clicksendApiKey || !config.clicksendFrom) {
    problems.push("CLICKSEND_USERNAME, CLICKSEND_API_KEY and CLICKSEND_FROM are required");
  }
  if (config.storageDriver !== "vercel-blob") problems.push("STORAGE_DRIVER must be vercel-blob");
  if (!config.blobReadWriteToken) problems.push("BLOB_READ_WRITE_TOKEN is required");
  if ((config.betterAuthSecret ?? "").length < SECRET_MIN_LENGTH) {
    problems.push(`BETTER_AUTH_SECRET must be at least ${SECRET_MIN_LENGTH} characters`);
  }
  if ((config.uploadSigningSecret ?? "").length < SECRET_MIN_LENGTH) {
    problems.push(`UPLOAD_SIGNING_SECRET must be at least ${SECRET_MIN_LENGTH} characters`);
  }
  if (!config.appBaseUrl.startsWith("https://")) {
    problems.push("APP_BASE_URL must be set to the https:// admin origin");
  }
  if (!config.cronSecret) problems.push("CRON_SECRET is required");
  return problems;
}
