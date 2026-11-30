/**
 * Admin login: Better Auth email and password, TOTP two-factor required, then the
 * `admin_users` allowlist and role (access.ts).
 *
 * Without BETTER_AUTH_SECRET, a clearly labelled dev bypass is allowed only when
 * NODE_ENV=development and ADMIN_DEV_BYPASS=1. Otherwise admin is closed.
 */
import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { adminAuthConfigured, adminDevBypassActive } from "../config.ts";
import { getAppContext } from "../context.ts";
import { AppError } from "../errors.ts";
import { decideAccess, evaluateAdminAccess, type SessionCheck } from "./access.ts";
import { getAuth } from "./auth.ts";
import { findAdminRole } from "./queries.ts";
import type { AdminRole, AdminSession } from "./roles.ts";

export type { SessionCheck };

export async function checkAdminSession(): Promise<SessionCheck> {
  const ctx = getAppContext();
  if (adminDevBypassActive(ctx.config)) {
    const email = ctx.config.adminDevEmail;
    const role = (await findAdminRole(ctx, email)) ?? "admin";
    return { ok: true, session: { email, role, devBypass: true } };
  }
  if (!adminAuthConfigured(ctx.config)) return { ok: false, reason: "not_configured" };
  const result = await getAuth().api.getSession({ headers: await headers() });
  return evaluateAdminAccess(
    ctx,
    result
      ? {
          email: result.user.email,
          twoFactorEnabled: Boolean(
            (result.user as { twoFactorEnabled?: boolean }).twoFactorEnabled,
          ),
        }
      : null,
  );
}

/** For pages: the session with at least `minimum`, or a redirect to the right step. */
export async function requireAdmin(minimum: AdminRole = "client"): Promise<AdminSession> {
  const decision = decideAccess(await checkAdminSession(), minimum);
  if (!decision.ok) redirect(decision.redirect);
  return decision.session;
}

/** For server actions and routes: throws instead of redirecting. */
export async function requireAdminOrThrow(minimum: AdminRole = "client"): Promise<AdminSession> {
  const decision = decideAccess(await checkAdminSession(), minimum);
  if (!decision.ok) {
    throw decision.status === 403
      ? new AppError("forbidden", "Not allowed")
      : new AppError("unauthorized", "Not signed in");
  }
  return decision.session;
}
