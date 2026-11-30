import { listPhotoQueue } from "@/lib/admin/queries.ts";
import { hasRole } from "@/lib/admin/roles.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { PhotoTable } from "./photo-table.tsx";
import { PhotoSearchForm } from "./search-form.tsx";

export const dynamic = "force-dynamic";

/** The photo queue for ops: masked addresses only, never the photos themselves. */
export default async function PhotosPage() {
  const session = await requireAdmin("ops");
  const ctx = getAppContext();
  const rows = await listPhotoQueue(ctx);
  const admin = hasRole(session.role, "admin");
  const failed = rows.filter((r) => r.deliveryStatus === "failed");
  const bounced = rows.filter((r) => r.deliveryStatus === "bounced");

  return (
    <>
      <h1>Photos &amp; email</h1>
      {bounced.length > 0 && (
        <div className="banner alert">
          {bounced.length} email{bounced.length === 1 ? "" : "s"} bounced. Check the address with
          the guest, then Fix email.
        </div>
      )}
      {failed.length > 0 && (
        <div className="banner alert">
          {failed.length} email{failed.length === 1 ? "" : "s"} failed. Check the address with the
          guest, then Resend or Fix email.
        </div>
      )}
      <PhotoSearchForm admin={admin} />
      <h2>Latest photos</h2>
      <PhotoTable rows={rows} admin={admin} empty="No photos yet." />
    </>
  );
}
