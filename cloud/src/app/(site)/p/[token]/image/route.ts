import { getAppContext } from "@/lib/context.ts";
import { openPhotoImage } from "@/lib/download.ts";
import { logError } from "@/lib/log.ts";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
};

/**
 * `GET /p/<token>/image` (and `?download=1`): the guest's photo, streamed from the private store
 * only while the link is live. Revoked, expired, deleted or unknown tokens get 404. Never cached.
 */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const image = await openPhotoImage(getAppContext(), token);
    if (!image) return new Response("Not found", { status: 404, headers: PRIVATE_HEADERS });
    const download = new URL(request.url).searchParams.has("download");
    return new Response(image.stream, {
      headers: {
        ...PRIVATE_HEADERS,
        "Content-Type": "image/jpeg",
        "Content-Length": String(image.size),
        "Content-Disposition": download
          ? 'attachment; filename="haier-performance-lab.jpg"'
          : 'inline; filename="haier-performance-lab.jpg"',
      },
    });
  } catch (error) {
    logError("Photo image failed", error);
    return new Response("Error", { status: 500, headers: PRIVATE_HEADERS });
  }
}
