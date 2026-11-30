/**
 * Everything a request handler needs: config, database, storage, email and the clock. Tests build
 * their own with `createContext` and fakes; the app uses one shared context per process.
 */
import { type AppConfig, loadConfig, productionConfigProblems } from "./config.ts";
import { createSql, type Sql } from "./db.ts";
import { FakeEmailProvider } from "./email/fake.ts";
import { ResendProvider } from "./email/resend.ts";
import type { EmailProvider } from "./email/types.ts";
import { AppError } from "./errors.ts";
import { LocalPhotoStorage } from "./storage/local.ts";
import type { PhotoStorage } from "./storage/types.ts";
import { VercelBlobPhotoStorage } from "./storage/vercel-blob.ts";

export interface AppContext {
  config: AppConfig;
  sql: Sql;
  storage: PhotoStorage;
  email: EmailProvider;
  now: () => Date;
}

/**
 * Resend is used only when asked for and only in production. Development and tests always get
 * the fake, so they can never send a real email.
 */
export function createEmailProvider(
  config: AppConfig,
  env: Record<string, string | undefined> = process.env,
): EmailProvider {
  const realAllowed = config.nodeEnv === "production" && !env.VITEST;
  if (config.emailProvider === "resend" && realAllowed) {
    if (!config.resendApiKey || !config.emailFrom) {
      throw new Error("RESEND_API_KEY and EMAIL_FROM are required");
    }
    return new ResendProvider({
      apiKey: config.resendApiKey,
      from: config.emailFrom,
      replyTo: config.emailReplyTo,
    });
  }
  if (config.emailProvider === "resend") {
    console.warn("EMAIL_PROVIDER=resend is ignored outside production; using the fake provider");
  }
  return new FakeEmailProvider({ log: !env.VITEST && config.nodeEnv === "development" });
}

export function createStorage(config: AppConfig): PhotoStorage {
  if (config.storageDriver === "vercel-blob") {
    if (!config.blobReadWriteToken) {
      throw new Error("BLOB_READ_WRITE_TOKEN is required for Vercel Blob storage");
    }
    return new VercelBlobPhotoStorage({ token: config.blobReadWriteToken });
  }
  return new LocalPhotoStorage({ rootDir: config.localStorageDir });
}

/** Throws a clear error when production would run on the fake email provider or local storage. */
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
    storage: overrides.storage ?? createStorage(config),
    email: overrides.email ?? createEmailProvider(config),
  };
}

const globalForContext = globalThis as unknown as { __haierContext?: AppContext };

/** The process-wide context, kept across hot reloads in development. */
export function getAppContext(): AppContext {
  if (!globalForContext.__haierContext) globalForContext.__haierContext = createContext();
  return globalForContext.__haierContext;
}
