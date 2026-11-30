/**
 * Admin login: Supabase Auth magic link, the `admin_users` allowlist, and TOTP MFA (aal2).
 *
 * Without Supabase configured, a clearly labelled dev bypass is allowed only when
 * NODE_ENV=development and ADMIN_DEV_BYPASS=1. Otherwise admin is closed.
 */
import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { adminDevBypassActive, supabaseAuthConfigured } from "../config.ts";
import { getAppContext } from "../context.ts";
import { AppError } from "../errors.ts";
import { findAdminRole } from "./queries.ts";
import { type AdminRole, type AdminSession, hasRole } from "./roles.ts";

export async function createSupabaseServerClient() {
  const { config } = getAppContext();
  if (!config.supabaseUrl || !config.supabaseAnonKey) throw new Error("Supabase is not configured");
  const cookieStore = await cookies();
  return createServerClient(config.supabaseUrl, config.supabaseAnonKey, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a server component, where cookies are read-only; the proxy refreshes them.
        }
      },
    },
  });
}

export type SessionCheck =
  | { ok: true; session: AdminSession }
  | { ok: false; reason: "not_configured" | "login" | "mfa" | "not_allowed" };

export async function checkAdminSession(): Promise<SessionCheck> {
  const ctx = getAppContext();
  if (adminDevBypassActive(ctx.config)) {
    const email = ctx.config.adminDevEmail;
    const role = (await findAdminRole(ctx, email)) ?? "admin";
    return { ok: true, session: { email, role, devBypass: true } };
  }
  if (!supabaseAuthConfigured(ctx.config)) return { ok: false, reason: "not_configured" };

  const supabase = await createSupabaseServerClient();
  const { data: userData } = await supabase.auth.getUser();
  const email = userData.user?.email?.toLowerCase();
  if (!email) return { ok: false, reason: "login" };
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel !== "aal2") return { ok: false, reason: "mfa" };
  const role = await findAdminRole(ctx, email);
  if (!role) return { ok: false, reason: "not_allowed" };
  return { ok: true, session: { email, role, devBypass: false } };
}

/** For pages: the session with at least `minimum`, or a redirect to the right step. */
export async function requireAdmin(minimum: AdminRole = "client"): Promise<AdminSession> {
  const check = await checkAdminSession();
  if (!check.ok) {
    if (check.reason === "mfa") redirect("/admin/mfa");
    redirect(`/admin/login?reason=${check.reason}`);
  }
  if (!hasRole(check.session.role, minimum)) redirect("/admin?denied=1");
  return check.session;
}

/** For server actions and routes: throws instead of redirecting. */
export async function requireAdminOrThrow(minimum: AdminRole = "client"): Promise<AdminSession> {
  const check = await checkAdminSession();
  if (!check.ok) throw new AppError("unauthorized", "Not signed in");
  if (!hasRole(check.session.role, minimum)) throw new AppError("forbidden", "Not allowed");
  return check.session;
}
