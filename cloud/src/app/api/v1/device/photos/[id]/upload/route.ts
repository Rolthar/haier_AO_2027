import { UuidSchema } from "@haier/shared";
import { getAppContext } from "@/lib/context.ts";
import { AppError } from "@/lib/errors.ts";
import { errorResponse, json } from "@/lib/http.ts";
import { receiveUpload, verifyUploadSignature } from "@/lib/uploads.ts";

export const dynamic = "force-dynamic";

/**
 * `PUT /api/v1/device/photos/{id}/upload?exp=…&sig=…`: the signed upload URL register returns
 * (HMAC, 2 hours); the signature is the only way in. The body must be exactly the registered
 * file (size and SHA-256), about 500 KB; Vercel's request limit is 4.5 MB. Repeats are fine:
 * an already stored file answers 200.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const parsed = UuidSchema.safeParse(id);
    if (!parsed.success) throw new AppError("bad_request", "Bad photo id");
    const ctx = getAppContext();
    const url = new URL(request.url);
    const ok = verifyUploadSignature(
      ctx,
      parsed.data,
      url.searchParams.get("exp"),
      url.searchParams.get("sig"),
    );
    // A 4xx makes the Pi register again, which gives it a fresh URL.
    if (!ok) throw new AppError("unauthorized", "Upload URL is invalid or expired");
    const result = await receiveUpload(
      ctx,
      parsed.data,
      request.body,
      request.headers.get("content-length"),
    );
    return json({ ok: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
