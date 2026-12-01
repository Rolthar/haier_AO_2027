/**
 * Admin login with Better Auth, self-hosted in this app, its tables in our Postgres (Neon).
 *
 * - Email and password only, no public sign-up: accounts are made by an `admin` (Users screen)
 *   or `pnpm --filter @haier/cloud admin:create` for the first one. No email provider.
 * - TOTP two-factor (the two-factor plugin) is required before any /admin page (session.ts).
 *   Completing it signs the admin out of every other session; backup codes are off.
 * - "Trust this device" is refused: every sign-in asks for the code (a `hooks.before` check).
 * - Only active admins get a session at all (a `session.create.before` hook).
 * - Rate limits are stored in Postgres, so they hold across Vercel instances.
 * - Roles and the allowlist stay in `admin_users`; Better Auth only proves who someone is.
 *
 * No Next.js imports here, so scripts can build the same instance.
 */
import { type BetterAuthPlugin, betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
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
  /** Rate limiting is on in production by default; tests turn it on explicitly. */
  rateLimitEnabled?: boolean;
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
    // Counted in Postgres, so the limits hold across Vercel instances (on in production).
    rateLimit: {
      storage: "database" as const,
      modelName: "auth_rate_limits",
      ...(options.rateLimitEnabled === undefined ? {} : { enabled: options.rateLimitEnabled }),
    },
    // Recovery from a lost phone is an admin's "Reset two-step", not backup codes. The plugin
    // always makes them (encrypted with the secret); these routes make them unusable and unseen.
    disabledPaths: [...BACKUP_CODE_PATHS],
    databaseHooks: {
      session: {
        create: {
          // Only active admins (on the admin_users allowlist, not disabled) get a session.
          before: async (session: { userId: string }) =>
            (await isActiveAdmin(options.sql, session.userId)) ? undefined : false,
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // The two-factor plugin would set a 30-day cookie that skips the code on later sign-ins.
        // The sign-in page never asks for it, so a request that does is refused outright.
        if (ctx.path.startsWith("/two-factor/") && isTrustDeviceRequest(ctx.body)) {
          throw new APIError("BAD_REQUEST", {
            code: "TRUST_DEVICE_DISABLED",
            message: "Trusting a device is turned off. Every sign-in asks for the code.",
          });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        // A completed TOTP check (setting two-step up, or signing in) leaves this the admin's
        // only session: any password-only or older session elsewhere is signed out.
        if (ctx.path !== "/two-factor/verify-totp") return;
        const fresh = ctx.context.newSession;
        if (!fresh) return;
        await options.sql`
          delete from auth_sessions
          where "userId" = ${fresh.user.id} and token <> ${fresh.session.token}
        `;
      }),
    },
    plugins: [
      twoFactor({
        issuer: TOTP_ISSUER,
        backupCodeOptions: { storeBackupCodes: "encrypted" },
        schema: { twoFactor: { modelName: "auth_two_factors" } },
      }),
      ...(options.plugins ?? []),
    ],
    telemetry: { enabled: false },
  };
}

/** Better Auth's backup-code endpoints, turned off. */
export const BACKUP_CODE_PATHS = [
  "/two-factor/verify-backup-code",
  "/two-factor/generate-backup-codes",
] as const;

/** Any `trustDevice` value other than absent or `false` (the plugin treats truthy as yes). */
function isTrustDeviceRequest(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const value = (body as { trustDevice?: unknown }).trustDevice;
  return value !== undefined && value !== false;
}

async function isActiveAdmin(sql: Sql, userId: string): Promise<boolean> {
  const [row] = await sql`
    select 1 from auth_users u join admin_users a on a.email = lower(u.email)
    where u.id = ${userId} and a.disabled_at is null
  `;
  return Boolean(row);
}

export function createAuth(options: AuthOptions) {
  return betterAuth(authOptions(options));
}

export type Auth = ReturnType<typeof createAuth>;
