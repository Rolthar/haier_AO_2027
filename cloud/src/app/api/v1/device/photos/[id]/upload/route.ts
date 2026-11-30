import { UuidSchema } from "@haier/shared";
import { getAppContext } from "@/lib/context.ts";
import { authenticateDevice } from "@/lib/devices.ts";
import { AppError } from "@/lib/errors.ts";
import { errorResponse, json } from "@/lib/http.ts";
import { receiveUpload, type UploadAuth, verifyUploadSignature } from "@/lib/uploads.ts";

export const dynamic = "force-dynamic";

/**
 * `PUT /api/v1/device/photos/{id}/upload?exp=…&sig=…`: the signed upload URL register returns.
 * Accepts the URL's HMAC (what the Pi uses) or the device's bearer token. The body is the framed
 * JPEG, no larger than its registered size (about 500 KB; Vercel's request limit is 4.5 MB).
 * Repeats are fine: an already stored file answers 200.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const parsed = UuidSchema.safeParse(id);
    if (!parsed.success) throw new AppError("bad_request", "Bad photo id");
    const ctx = getAppContext();
    let auth: UploadAuth;
    if (request.headers.get("authorization")) {
      const device = await authenticateDevice(
        ctx.sql,
        request.headers.get("authorization"),
        "photos",
      );
      auth = { kind: "device", deviceId: device.id };
    } else {
      const url = new URL(request.url);
      const ok = verifyUploadSignature(
        ctx,
        parsed.data,
        url.searchParams.get("exp"),
        url.searchParams.get("sig"),
      );
      // A 4xx makes the Pi register again, which gives it a fresh URL.
      if (!ok) throw new AppError("unauthorized", "Upload URL is invalid or expired");
      auth = { kind: "signed" };
    }
    const result = await receiveUpload(
      ctx,
      parsed.data,
      auth,
      request.body,
      request.headers.get("content-length"),
    );
    return json({ ok: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
