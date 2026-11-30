/**
 * Runtime configuration, read from environment variables. Every variable is documented in
 * `cloud/.env.example`.
 */

export type StorageDriver = "local" | "supabase";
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
  localStorageSecret: string;
  supabaseUrl: string | undefined;
  supabaseServiceRoleKey: string | undefined;
  supabaseAnonKey: string | undefined;
  storageBucket: string;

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
  if (storageDriver !== "local" && storageDriver !== "supabase") {
    throw new Error("STORAGE_DRIVER must be local or supabase");
  }
  const smsProvider = (env.SMS_PROVIDER ?? "fake") as SmsProviderName;
  if (smsProvider !== "fake" && smsProvider !== "clicksend") {
    throw new Error("SMS_PROVIDER must be fake or clicksend");
  }
  const localStorageSecret = blankToUndefined(env.LOCAL_STORAGE_SECRET);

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
    localStorageSecret: localStorageSecret ?? "dev-only-local-storage-secret",
    supabaseUrl: blankToUndefined(env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL),
    supabaseServiceRoleKey: blankToUndefined(env.SUPABASE_SERVICE_ROLE_KEY),
    supabaseAnonKey: blankToUndefined(env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    storageBucket: env.SUPABASE_STORAGE_BUCKET ?? "photos",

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

/** True when Supabase Auth can be used for the admin login. */
export function supabaseAuthConfigured(config: AppConfig): boolean {
  return Boolean(config.supabaseUrl && config.supabaseAnonKey);
}

/** The dev bypass for admin: only in development, only when asked for, only without Supabase. */
export function adminDevBypassActive(config: AppConfig): boolean {
  return (
    config.nodeEnv === "development" && config.adminDevBypass && !supabaseAuthConfigured(config)
  );
}

/**
 * What is wrong with a production config, or an empty list. Production must send real SMS
 * through ClickSend and keep photos in Supabase Storage: the fakes would silently drop guests'
 * photos and messages.
 */
export function productionConfigProblems(config: AppConfig): string[] {
  if (config.nodeEnv !== "production") return [];
  const problems: string[] = [];
  if (!config.databaseUrl) problems.push("DATABASE_URL is not set");
  if (config.smsProvider !== "clicksend") problems.push("SMS_PROVIDER must be clicksend");
  if (!config.clicksendUsername || !config.clicksendApiKey || !config.clicksendFrom) {
    problems.push("CLICKSEND_USERNAME, CLICKSEND_API_KEY and CLICKSEND_FROM are required");
  }
  if (config.storageDriver !== "supabase") problems.push("STORAGE_DRIVER must be supabase");
  if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
    problems.push("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  }
  if (!config.cronSecret) problems.push("CRON_SECRET is required");
  return problems;
}
