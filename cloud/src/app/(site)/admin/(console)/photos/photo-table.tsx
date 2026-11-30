import type { PhotoQueueRow } from "@/lib/admin/queries.ts";
import { deletePhoto, resendPhotoSms } from "../../actions.ts";
import { when } from "../format.ts";
import { FixNumberForm } from "./fix-number-form.tsx";

/** The photo queue table, used by the page and by the search results. Numbers are masked. */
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
            <th>Number</th>
            <th>SMS</th>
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
                <td>{r.phoneMasked ?? <span className="muted">cleared</span>}</td>
                <td>
                  {r.smsStatus ? (
                    <span className={`pill ${r.smsStatus}`}>{r.smsStatus}</span>
                  ) : (
                    <span className="muted">–</span>
                  )}
                  {r.smsAttempts > 0 && <div className="muted">{r.smsAttempts} attempts</div>}
                  {r.smsLastError && <div className="error">{r.smsLastError}</div>}
                  {r.smsNextAttemptAt && (
                    <div className="muted">next {when(r.smsNextAttemptAt)}</div>
                  )}
                </td>
                <td>{r.linkActive ? "active" : "off"}</td>
                <td>
                  {live && (
                    <div className="stack">
                      {r.phoneMasked && r.photoStatus === "uploaded" && (
                        <form action={resendPhotoSms}>
                          <input type="hidden" name="photoId" value={r.id} />
                          <button type="submit" className="small secondary">
                            Resend (new link)
                          </button>
                        </form>
                      )}
                      <FixNumberForm photoId={r.id} />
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
