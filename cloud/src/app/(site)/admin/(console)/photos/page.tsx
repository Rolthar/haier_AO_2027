import { listPhotoQueue } from "@/lib/admin/queries.ts";
import { hasRole } from "@/lib/admin/roles.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { PhotoTable } from "./photo-table.tsx";
import { PhotoSearchForm } from "./search-form.tsx";

export const dynamic = "force-dynamic";

/** The photo queue for ops: masked numbers only, never the photos themselves. */
export default async function PhotosPage() {
  const session = await requireAdmin("ops");
  const ctx = getAppContext();
  const rows = await listPhotoQueue(ctx);
  const admin = hasRole(session.role, "admin");
  const failed = rows.filter((r) => r.smsStatus === "failed");

  return (
    <>
      <h1>Photos &amp; SMS</h1>
      {failed.length > 0 && (
        <div className="banner alert">
          {failed.length} SMS failed. Check the number with the guest, then Resend or Edit number.
        </div>
      )}
      <PhotoSearchForm admin={admin} />
      <h2>Latest photos</h2>
      <PhotoTable rows={rows} admin={admin} empty="No photos yet." />
    </>
  );
}
