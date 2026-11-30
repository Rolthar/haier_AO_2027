/**
 * Admin login with Better Auth, self-hosted in this app, its tables in our Postgres (Neon).
 *
 * - Email and password only, no public sign-up: accounts are made by an `admin` (Users screen)
 *   or `pnpm --filter @haier/cloud admin:create` for the first one. No email provider.
 * - TOTP two-factor (the two-factor plugin) is required before any /admin page (session.ts).
 * - Roles and the allowlist stay in `admin_users`; Better Auth only proves who someone is.
 *
 * No Next.js imports here, so scripts can build the same instance.
 */
import { type BetterAuthPlugin, betterAuth } from "better-auth";
import { twoFactor } from "better-auth/plugins/two-factor";
import { PostgresJSDialect } from "kysely-postgres-js";
import type { Sql } from "../db.ts";

export const AUTH_BASE_PATH = "/api/auth";
export const ADMIN_PASSWORD_MIN = 12;
export const TOTP_ISSUER = "Haier Performance Lab";

export interface AuthOptions {
  sql: Sql;
  secret: string;
  baseURL: string;
  /** Extra plugins, e.g. `nextCookies()` in the app. */
  plugins?: BetterAuthPlugin[];
}

export function authOptions(options: AuthOptions) {
  return {
    appName: "Haier Performance Lab admin",
    baseURL: options.baseURL,
    basePath: AUTH_BASE_PATH,
    secret: options.secret,
    database: {
      dialect: new PostgresJSDialect({ postgres: options.sql }),
      type: "postgres" as const,
    },
    user: { modelName: "auth_users" },
    session: {
      modelName: "auth_sessions",
      // A working day; an idle admin signs in again.
      expiresIn: 12 * 60 * 60,
      updateAge: 60 * 60,
    },
    account: { modelName: "auth_accounts" },
    verification: { modelName: "auth_verifications" },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: ADMIN_PASSWORD_MIN,
      autoSignIn: false,
    },
    plugins: [
      twoFactor({
        issuer: TOTP_ISSUER,
        schema: { twoFactor: { modelName: "auth_two_factors" } },
      }),
      ...(options.plugins ?? []),
    ],
    telemetry: { enabled: false },
  };
}

export function createAuth(options: AuthOptions) {
  return betterAuth(authOptions(options));
}

export type Auth = ReturnType<typeof createAuth>;
