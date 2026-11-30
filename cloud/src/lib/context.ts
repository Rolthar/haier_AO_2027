/**
 * Everything a request handler needs: config, database, storage, SMS and the clock. Tests build
 * their own with `createContext` and fakes; the app uses one shared context per process.
 */
import { type AppConfig, loadConfig, productionConfigProblems } from "./config.ts";
import { createSql, type Sql } from "./db.ts";
import { AppError } from "./errors.ts";
import { ClickSendProvider } from "./sms/clicksend.ts";
import { FakeSmsProvider } from "./sms/fake.ts";
import type { SmsProvider } from "./sms/types.ts";
import { LocalPhotoStorage } from "./storage/local.ts";
import { SupabasePhotoStorage } from "./storage/supabase.ts";
import type { PhotoStorage } from "./storage/types.ts";

export interface AppContext {
  config: AppConfig;
  sql: Sql;
  storage: PhotoStorage;
  sms: SmsProvider;
  now: () => Date;
}

/**
 * ClickSend is used only when asked for and only in production. Development and tests always get
 * the fake, so they can never send a real SMS.
 */
export function createSmsProvider(
  config: AppConfig,
  env: Record<string, string | undefined> = process.env,
): SmsProvider {
  const realAllowed = config.nodeEnv === "production" && !env.VITEST;
  if (config.smsProvider === "clicksend" && realAllowed) {
    if (!config.clicksendUsername || !config.clicksendApiKey || !config.clicksendFrom) {
      throw new Error("CLICKSEND_USERNAME, CLICKSEND_API_KEY and CLICKSEND_FROM are required");
    }
    return new ClickSendProvider({
      username: config.clicksendUsername,
      apiKey: config.clicksendApiKey,
      from: config.clicksendFrom,
    });
  }
  if (config.smsProvider === "clicksend") {
    console.warn("SMS_PROVIDER=clicksend is ignored outside production; using the fake provider");
  }
  return new FakeSmsProvider({ log: !env.VITEST && config.nodeEnv === "development" });
}

export function createStorage(config: AppConfig, now: () => Date): PhotoStorage {
  if (config.storageDriver === "supabase") {
    if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
      throw new Error(
        "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for Supabase storage",
      );
    }
    return new SupabasePhotoStorage({
      url: config.supabaseUrl,
      serviceRoleKey: config.supabaseServiceRoleKey,
      bucket: config.storageBucket,
      now,
    });
  }
  return new LocalPhotoStorage({
    rootDir: config.localStorageDir,
    secret: config.localStorageSecret,
    baseUrl: config.appBaseUrl,
    now,
  });
}

/** Throws a clear error when production would run on the fake SMS provider or local storage. */
export function assertProductionReady(config: AppConfig): void {
  const problems = productionConfigProblems(config);
  if (problems.length > 0) {
    throw new AppError("internal", `Server misconfigured: ${problems.join("; ")}`);
  }
}

export function createContext(overrides: Partial<AppContext> = {}): AppContext {
  const config = overrides.config ?? loadConfig();
  assertProductionReady(config);
  const now = overrides.now ?? (() => new Date());
  let sql = overrides.sql;
  if (!sql) {
    if (!config.databaseUrl) throw new Error("DATABASE_URL is not set");
    sql = createSql(config.databaseUrl, { max: config.dbPoolMax });
  }
  return {
    config,
    sql,
    now,
    storage: overrides.storage ?? createStorage(config, now),
    sms: overrides.sms ?? createSmsProvider(config),
  };
}

const globalForContext = globalThis as unknown as { __haierContext?: AppContext };

/** The process-wide context, kept across hot reloads in development. */
export function getAppContext(): AppContext {
  if (!globalForContext.__haierContext) globalForContext.__haierContext = createContext();
  return globalForContext.__haierContext;
}
