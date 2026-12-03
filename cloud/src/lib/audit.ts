import type { Db } from "./db.ts";

export interface AuditEvent {
  /** `admin:<email>`, `device:<slug>`, `guest`, `system` or `cron`. */
  actor: string;
  action: string;
  targetType?: string;
  targetId?: string;
  /** Never put guests' email addresses or tokens here. */
  detail?: Record<string, unknown>;
}

/** Appends to the insert-only audit log. */
export async function audit(db: Db, event: AuditEvent): Promise<void> {
  await db`
    insert into audit_log (actor, action, target_type, target_id, detail)
    values (
      ${event.actor},
      ${event.action},
      ${event.targetType ?? null},
      ${event.targetId ?? null},
      ${db.json((event.detail ?? {}) as Parameters<Db["json"]>[0])}
    )
  `;
}
