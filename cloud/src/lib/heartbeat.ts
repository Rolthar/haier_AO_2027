import type { HeartbeatRequest, HeartbeatResponse } from "@haier/shared";
import type { AppContext } from "./context.ts";
import type { AuthedDevice } from "./devices.ts";

/** Records a heartbeat: last seen and the reported status. Repeating one only overwrites them. */
export async function recordHeartbeat(
  ctx: AppContext,
  device: AuthedDevice,
  body: HeartbeatRequest,
): Promise<HeartbeatResponse> {
  const now = ctx.now();
  await ctx.sql`
    update devices
    set last_seen_at = ${now}, last_status = ${ctx.sql.json({ ...body, receivedAt: now.toISOString() })}
    where id = ${device.id}
  `;
  return { ok: true, serverTime: now.toISOString(), commands: [] };
}
