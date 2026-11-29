import { after } from "next/server";
import { getAppContext } from "@/lib/context.ts";
import { purgeInBackground, removeByToken } from "@/lib/download.ts";
import { AppError } from "@/lib/errors.ts";

export const dynamic = "force-dynamic";

/**
 * `POST /p/<token>/remove` with `reason=guest_delete|not_mine`: revokes the link, marks the photo
 * for deletion (and flags it for ops on "Not your photo?"), deletes it straight after the
 * response, then sends the guest back to the page, which now says it was deleted.
 */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const form = await request.formData().catch(() => null);
  const reason = form?.get("reason") === "not_mine" ? "not_mine" : "guest_delete";
  const ctx = getAppContext();
  try {
    const photoId = await removeByToken(ctx, token, reason);
    after(() => purgeInBackground(ctx, photoId));
  } catch (error) {
    // Already removed or unknown: the page shows the current state either way.
    if (!(error instanceof AppError)) throw error;
  }
  // Relative, so it works on both `/p/<token>/remove` and `p.<domain>/<token>/remove`.
  return new Response(null, {
    status: 303,
    headers: { Location: `../${token}`, "Cache-Control": "no-store" },
  });
}
