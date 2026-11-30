/**
 * Admin accounts. Sign-up is off, so accounts are only made here: by an `admin` in the Users
 * screen, or by `admin:create` for the first one. Each admin is a row in `admin_users` (allowlist
 * and role) plus a Better Auth user with a password. Two-factor is set up by the person on their
 * first sign-in.
 */
import { audit } from "../audit.ts";
import type { Db } from "../db.ts";
import { AppError } from "../errors.ts";
import { ADMIN_PASSWORD_MIN, type Auth } from "./auth-config.ts";
import { type AdminRole, isAdminRole } from "./roles.ts";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function checkPassword(password: string): void {
  if (password.length < ADMIN_PASSWORD_MIN) {
    throw new AppError(
      "bad_request",
      `Use a password of at least ${ADMIN_PASSWORD_MIN} characters`,
    );
  }
  if (password.length > 128) throw new AppError("bad_request", "That password is too long");
}

async function authUserId(db: Db, email: string): Promise<string | null> {
  const [row] = await db<{ id: string }[]>`select id from auth_users where email = ${email}`;
  return row?.id ?? null;
}

/**
 * Adds (or re-enables) an admin with a role and a starting password. If the login already
 * exists, only the role changes; use `setAdminPassword` to change the password.
 */
export async function createAdminAccount(
  db: Db,
  /** Null in the dev bypass: then only the allowlist row is written. */
  auth: Auth | null,
  actor: string,
  input: { email: string; role: AdminRole; password?: string; name?: string },
): Promise<{ created: boolean }> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new AppError("bad_request", "Enter a valid email");
  if (!isAdminRole(input.role)) throw new AppError("bad_request", "Unknown role");
  await db`
    insert into admin_users (email, role, created_by) values (${email}, ${input.role}, ${actor})
    on conflict (email) do update set role = excluded.role, disabled_at = null
  `;
  let created = false;
  if (auth && !(await authUserId(db, email))) {
    if (!input.password) throw new AppError("bad_request", "A starting password is required");
    checkPassword(input.password);
    const context = await auth.$context;
    const hash = await context.password.hash(input.password);
    const user = await context.internalAdapter.createUser(
      { email, name: input.name ?? email, emailVerified: true },
      { method: "admin" },
    );
    await context.internalAdapter.linkAccount({
      userId: user.id,
      providerId: "credential",
      accountId: user.id,
      password: hash,
    });
    created = true;
  }
  await audit(db, {
    actor,
    action: created ? "admin_user.create" : "admin_user.upsert",
    targetType: "admin_user",
    targetId: email,
    detail: { role: input.role },
  });
  return { created };
}

/** Signs someone out everywhere. */
export async function revokeAdminSessions(db: Db, email: string): Promise<void> {
  await db`
    delete from auth_sessions where "userId" in (select id from auth_users where email = ${email})
  `;
}

/** Sets a new password (a forgotten one, or a handover) and signs them out everywhere. */
export async function setAdminPassword(
  db: Db,
  auth: Auth,
  actor: string,
  emailRaw: string,
  password: string,
): Promise<void> {
  const email = emailRaw.trim().toLowerCase();
  checkPassword(password);
  const userId = await authUserId(db, email);
  if (!userId) throw new AppError("not_found", "No login for that email");
  const context = await auth.$context;
  await context.internalAdapter.updatePassword(userId, await context.password.hash(password));
  await revokeAdminSessions(db, email);
  await audit(db, {
    actor,
    action: "admin_user.set_password",
    targetType: "admin_user",
    targetId: email,
  });
}

/** Clears two-factor (a lost phone): they enrol again on their next sign-in. */
export async function resetAdminTwoFactor(db: Db, actor: string, emailRaw: string): Promise<void> {
  const email = emailRaw.trim().toLowerCase();
  const userId = await authUserId(db, email);
  if (!userId) throw new AppError("not_found", "No login for that email");
  await db`delete from auth_two_factors where "userId" = ${userId}`;
  await db`update auth_users set "twoFactorEnabled" = false where id = ${userId}`;
  await revokeAdminSessions(db, email);
  await audit(db, {
    actor,
    action: "admin_user.reset_2fa",
    targetType: "admin_user",
    targetId: email,
  });
}
