/**
 * The admin guard's decisions, separate from Next.js and Better Auth so they can be tested:
 * - no signed-in user: log in;
 * - not on the `admin_users` allowlist, or disabled: refused;
 * - signed in with a password but no verified TOTP yet: set up two-factor first (Better Auth
 *   only creates a session after the TOTP step once two-factor is on, so a session whose user
 *   has two-factor off is a first sign-in that must enrol);
 * - the role must be at least the one the page needs.
 */
import type { AppContext } from "../context.ts";
import { findAdminRole } from "./queries.ts";
import { type AdminRole, type AdminSession, hasRole } from "./roles.ts";

export interface SignedInIdentity {
  email: string;
  twoFactorEnabled: boolean;
}

export type SessionCheck =
  | { ok: true; session: AdminSession }
  | { ok: false; reason: "not_configured" | "login" | "mfa" | "not_allowed" };

export async function evaluateAdminAccess(
  ctx: AppContext,
  identity: SignedInIdentity | null,
): Promise<SessionCheck> {
  if (!identity) return { ok: false, reason: "login" };
  const email = identity.email.trim().toLowerCase();
  const role = await findAdminRole(ctx, email);
  if (!role) return { ok: false, reason: "not_allowed" };
  if (!identity.twoFactorEnabled) return { ok: false, reason: "mfa" };
  return { ok: true, session: { email, role, devBypass: false } };
}

export type AccessDecision =
  | { ok: true; session: AdminSession }
  | { ok: false; redirect: string; status: 401 | 403 };

/** Where a page sends someone who can't see it, or the session when they can. */
export function decideAccess(check: SessionCheck, minimum: AdminRole): AccessDecision {
  if (!check.ok) {
    if (check.reason === "mfa") return { ok: false, redirect: "/admin/mfa", status: 401 };
    return { ok: false, redirect: `/admin/login?reason=${check.reason}`, status: 401 };
  }
  if (!hasRole(check.session.role, minimum)) {
    return { ok: false, redirect: "/admin?denied=1", status: 403 };
  }
  return { ok: true, session: check.session };
}
