import { PhotoCompleteRequestSchema, UuidSchema } from "@haier/shared";
import { after } from "next/server";
import { withDevice } from "@/lib/device-route.ts";
import { dispatchInBackground } from "@/lib/email/outbox.ts";
import { AppError } from "@/lib/errors.ts";
import { json, readJson } from "@/lib/http.ts";
import { completePhoto } from "@/lib/photos.ts";

export const dynamic = "force-dynamic";

/** Check the upload, create the link, queue the email, then send it after the response. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withDevice(request, "photos", async (ctx, device) => {
    const photoId = UuidSchema.safeParse(id);
    if (!photoId.success) throw new AppError("bad_request", "Bad photo id");
    const body = await readJson(request, PhotoCompleteRequestSchema);
    const result = await completePhoto(ctx, device, photoId.data, body);
    if (result.dispatch.length > 0) after(() => dispatchInBackground(ctx, result.dispatch));
    return json({ status: result.status });
  });
}
