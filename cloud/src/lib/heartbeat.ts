import type { HeartbeatRequest, HeartbeatResponse } from "@haier/shared";
import type { AppContext } from "./context.ts";
import type { AuthedDevice } from "./devices.ts";
import { AppError } from "./errors.ts";

/**
 * Records a heartbeat: last seen, the reported status and, from game stations, the day's play
 * count and top scores (never names). Repeating a heartbeat only overwrites the same values.
 */
export async function recordHeartbeat(
  ctx: AppContext,
  device: AuthedDevice,
  body: HeartbeatRequest,
): Promise<HeartbeatResponse> {
  if (body.kind !== device.kind) {
    throw new AppError("forbidden", `A ${device.kind} device cannot send a ${body.kind} heartbeat`);
  }
  const now = ctx.now();
  await ctx.sql.begin(async (tx) => {
    await tx`
      update devices
      set last_seen_at = ${now}, last_status = ${tx.json({ ...body, receivedAt: now.toISOString() })}
      where id = ${device.id}
    `;
    if (body.kind === "station") {
      await tx`
        insert into play_stats (device_id, day, station, plays, top_scores, updated_at)
        values (${device.id}, ${body.stats.day}::date, ${body.station}, ${body.stats.plays},
                ${tx.json(body.stats.topScores)}, ${now})
        on conflict (device_id, day) do update
          set station = excluded.station,
              plays = greatest(play_stats.plays, excluded.plays),
              top_scores = excluded.top_scores,
              updated_at = excluded.updated_at
      `;
    }
  });
  return { ok: true, serverTime: now.toISOString(), commands: [] };
}
