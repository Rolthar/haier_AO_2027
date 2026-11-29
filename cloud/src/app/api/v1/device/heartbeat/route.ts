import { HeartbeatRequestSchema } from "@haier/shared";
import { withDevice } from "@/lib/device-route.ts";
import { recordHeartbeat } from "@/lib/heartbeat.ts";
import { json, readJson } from "@/lib/http.ts";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return withDevice(request, "heartbeat", async (ctx, device) => {
    const body = await readJson(request, HeartbeatRequestSchema);
    return json(await recordHeartbeat(ctx, device, body));
  });
}
