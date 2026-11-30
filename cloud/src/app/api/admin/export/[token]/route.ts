import { consumeExportLink } from "@/lib/admin/exports.ts";
import { requireAdminOrThrow } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { errorResponse } from "@/lib/http.ts";

export const dynamic = "force-dynamic";

/** A one-time CSV download. The link works once, for 5 minutes, for the admin who made it. */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const session = await requireAdminOrThrow("client");
    const file = await consumeExportLink(getAppContext(), session, token);
    return new Response(file.csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
