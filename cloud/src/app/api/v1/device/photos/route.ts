import { PhotoRegisterRequestSchema } from "@haier/shared";
import { withDevice } from "@/lib/device-route.ts";
import { json, readJson } from "@/lib/http.ts";
import { registerPhoto } from "@/lib/photos.ts";

export const dynamic = "force-dynamic";

/** Register a photo and get a signed upload URL. Safe to repeat. */
export function POST(request: Request) {
  return withDevice(request, "photos", async (ctx, device) => {
    const body = await readJson(request, PhotoRegisterRequestSchema);
    return json(await registerPhoto(ctx, device, body));
  });
}
