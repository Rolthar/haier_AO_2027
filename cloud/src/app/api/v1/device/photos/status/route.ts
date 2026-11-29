import { type PhotoStatusResponse, parsePhotoStatusIds } from "@haier/shared";
import { withDevice } from "@/lib/device-route.ts";
import { AppError } from "@/lib/errors.ts";
import { json } from "@/lib/http.ts";
import { getPhotoStatuses } from "@/lib/photos.ts";

export const dynamic = "force-dynamic";

/** `GET ?ids=a,b,c`: status of this device's photos; ids the cloud has never seen are listed. */
export function GET(request: Request) {
  return withDevice(request, "photos", async (ctx, device) => {
    const ids = parsePhotoStatusIds(new URL(request.url).searchParams.get("ids"));
    if (!ids.success) throw new AppError("bad_request", "ids must be 1 to 100 UUIDs");
    const photos = await getPhotoStatuses(ctx.sql, ids.data, ctx.now(), device.id);
    const known = new Set(photos.map((p) => p.photoId));
    const body: PhotoStatusResponse = {
      photos,
      unknownIds: [...new Set(ids.data)].filter((id) => !known.has(id)),
    };
    return json(body);
  });
}
