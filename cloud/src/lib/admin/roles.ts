/**
 * Admin roles (docs/PLAN.md, "Admin and data export"):
 * - client (Haier): counts and opted-in adult leads, and their export;
 * - ops (Rootech on site): adds the photo queue with masked email addresses, delivery status,
 *   Resend and Fix email, and device health;
 * - admin (Rootech lead): adds users, device tokens, deletion and the audit log.
 */
export const ADMIN_ROLES = ["client", "ops", "admin"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

const RANK: Record<AdminRole, number> = { client: 1, ops: 2, admin: 3 };

export function hasRole(role: AdminRole, minimum: AdminRole): boolean {
  return RANK[role] >= RANK[minimum];
}

export function isAdminRole(value: unknown): value is AdminRole {
  return typeof value === "string" && (ADMIN_ROLES as readonly string[]).includes(value);
}

export interface AdminSession {
  email: string;
  role: AdminRole;
  /** True when logged in through the development bypass (no BETTER_AUTH_SECRET). */
  devBypass: boolean;
}

export function actorOf(session: AdminSession): string {
  return `admin:${session.email}`;
}

export type ExportDataset = "leads" | "prize_draw" | "counts" | "delivery";

/** Who may export each dataset. */
export const EXPORT_MIN_ROLE: Record<ExportDataset, AdminRole> = {
  leads: "client",
  prize_draw: "admin",
  counts: "client",
  delivery: "ops",
};
