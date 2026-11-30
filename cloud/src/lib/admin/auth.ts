/** The app's Better Auth instance (with Next.js cookie handling), made on first use. */
import "server-only";
import { nextCookies } from "better-auth/next-js";
import { getAppContext } from "../context.ts";
import { type Auth, createAuth } from "./auth-config.ts";

const globalForAuth = globalThis as unknown as { __haierAuth?: Auth };

/** Throws if BETTER_AUTH_SECRET is not set (the login is then closed, or the dev bypass is on). */
export function getAuth(): Auth {
  if (!globalForAuth.__haierAuth) {
    const ctx = getAppContext();
    if (!ctx.config.betterAuthSecret) throw new Error("BETTER_AUTH_SECRET is not set");
    globalForAuth.__haierAuth = createAuth({
      sql: ctx.sql,
      secret: ctx.config.betterAuthSecret,
      baseURL: ctx.config.appBaseUrl,
      plugins: [nextCookies()],
    });
  }
  return globalForAuth.__haierAuth;
}
