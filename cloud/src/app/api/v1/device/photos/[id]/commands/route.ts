import { PhotoCommandRequestSchema, UuidSchema } from "@haier/shared";
import { after } from "next/server";
import { withDevice } from "@/lib/device-route.ts";
import { dispatchInBackground } from "@/lib/email/outbox.ts";
import { AppError } from "@/lib/errors.ts";
import { json, readJson } from "@/lib/http.ts";
import { applyPhotoCommand } from "@/lib/photos.ts";

export const dynamic = "force-dynamic";

/** Fix email and Resend, relayed from the photo iPad by the Pi. Safe to repeat. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withDevice(request, "photos", async (ctx, device) => {
    const photoId = UuidSchema.safeParse(id);
    if (!photoId.success) throw new AppError("bad_request", "Bad photo id");
    const body = await readJson(request, PhotoCommandRequestSchema);
    const result = await applyPhotoCommand(
      ctx,
      { actor: `device:${device.slug}`, deviceId: device.id },
      photoId.data,
      body,
    );
    if (result.dispatch.length > 0) after(() => dispatchInBackground(ctx, result.dispatch));
    return json(result.response);
  });
}
