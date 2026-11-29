/**
 * The local storage fake's signed URLs (development and tests only). `PUT .../upload/<path>`
 * stores the file; `GET .../read/<path>` serves it. 404 unless STORAGE_DRIVER=local.
 */
import { PHOTO_MAX_BYTES } from "@haier/shared";
import { getAppContext } from "@/lib/context.ts";
import type { LocalPhotoStorage } from "@/lib/storage/local.ts";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ op: string; path: string[] }> };

async function resolve(request: Request, params: Params["params"], op: "upload" | "read") {
  const { op: routeOp, path } = await params;
  // Check by name, not instanceof: the shared context may come from another route's bundle.
  const shared = getAppContext().storage;
  if (routeOp !== op || shared.name !== "local") return null;
  const storage = shared as LocalPhotoStorage;
  const objectPath = path.join("/");
  const url = new URL(request.url);
  const ok = storage.verify(
    op,
    objectPath,
    url.searchParams.get("exp"),
    url.searchParams.get("sig"),
  );
  return ok ? { storage, objectPath, url } : null;
}

export async function PUT(request: Request, { params }: Params) {
  const target = await resolve(request, params, "upload");
  if (!target) return new Response("Not found", { status: 404 });
  const data = new Uint8Array(await request.arrayBuffer());
  if (data.byteLength === 0 || data.byteLength > PHOTO_MAX_BYTES) {
    return new Response("Bad size", { status: 400 });
  }
  // Like Supabase with upsert: false, an existing file is never overwritten.
  if (await target.storage.getObject(target.objectPath)) {
    return Response.json(
      { error: "Duplicate", message: "The resource already exists" },
      { status: 409 },
    );
  }
  await target.storage.putObject(target.objectPath, data);
  return Response.json({ Key: target.objectPath });
}

export async function GET(request: Request, { params }: Params) {
  const target = await resolve(request, params, "read");
  if (!target) return new Response("Not found", { status: 404 });
  const data = await target.storage.getObject(target.objectPath);
  if (!data) return new Response("Not found", { status: 404 });
  const download = target.url.searchParams.get("download");
  const headers: Record<string, string> = {
    "Content-Type": "image/jpeg",
    "Cache-Control": "private, max-age=60",
  };
  if (download) {
    headers["Content-Disposition"] = `attachment; filename="${download.replace(/[^\w.-]/g, "_")}"`;
  }
  return new Response(Buffer.from(data), { headers });
}
