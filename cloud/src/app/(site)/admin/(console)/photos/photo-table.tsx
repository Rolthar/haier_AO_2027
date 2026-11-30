import type { PhotoQueueRow } from "@/lib/admin/queries.ts";
import { deletePhoto, resendPhotoEmail } from "../../actions.ts";
import { when } from "../format.ts";
import { FixEmailForm } from "./fix-email-form.tsx";

/** Shown for each delivery status. */
const DELIVERY_LABEL: Record<string, string> = {
  queued: "queued",
  sent: "sent",
  delivered: "delivered",
  bounced: "Email bounced",
  failed: "failed",
};

/** The photo queue table, used by the page and by the search results. Addresses are masked. */
export function PhotoTable({
  rows,
  admin,
  empty,
}: {
  rows: PhotoQueueRow[];
  admin: boolean;
  empty: string;
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Captured</th>
            <th>Device</th>
            <th>Photo</th>
            <th>Email</th>
            <th>Delivery</th>
            <th>Link</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const live = r.photoStatus !== "deleted" && !r.deleteRequested;
            return (
              <tr key={r.id}>
                <td>
                  {when(r.capturedAt)}
                  <br />
                  <code className="muted">{r.id.slice(0, 8)}</code>
                </td>
                <td>{r.device}</td>
                <td>
                  <span className="pill">
                    {r.deleteRequested ? "deletion requested" : r.photoStatus}
                  </span>
                  {r.flagged && <span className="pill flagged">not their photo</span>}
                  {r.minorInPhoto && <span className="pill">minor in photo</span>}
                </td>
                <td>{r.emailMasked ?? <span className="muted">cleared</span>}</td>
                <td>
                  {r.deliveryStatus ? (
                    <span className={`pill ${r.deliveryStatus}`}>
                      {DELIVERY_LABEL[r.deliveryStatus] ?? r.deliveryStatus}
                    </span>
                  ) : (
                    <span className="muted">–</span>
                  )}
                  {r.deliveryAttempts > 0 && (
                    <div className="muted">{r.deliveryAttempts} attempts</div>
                  )}
                  {r.deliveryLastError && <div className="error">{r.deliveryLastError}</div>}
                  {r.deliveryNextAttemptAt && (
                    <div className="muted">next {when(r.deliveryNextAttemptAt)}</div>
                  )}
                </td>
                <td>{r.linkActive ? "active" : "off"}</td>
                <td>
                  {live && (
                    <div className="stack">
                      {r.emailMasked && r.photoStatus === "uploaded" && (
                        <form action={resendPhotoEmail}>
                          <input type="hidden" name="photoId" value={r.id} />
                          <button type="submit" className="small secondary">
                            Resend (new link)
                          </button>
                        </form>
                      )}
                      <FixEmailForm photoId={r.id} bounced={r.deliveryStatus === "bounced"} />
                      {admin && (
                        <form action={deletePhoto}>
                          <input type="hidden" name="photoId" value={r.id} />
                          <button type="submit" className="small danger">
                            Delete photo
                          </button>
                        </form>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr>
              <td colSpan={7} className="muted">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
