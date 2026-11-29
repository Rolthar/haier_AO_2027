import { type LeadRow, listLeads } from "@/lib/admin/queries.ts";
import { hasRole } from "@/lib/admin/roles.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { deleteEntryAction } from "../../actions.ts";
import { when } from "../format.ts";

export const dynamic = "force-dynamic";

function LeadTable({ leads, admin }: { leads: LeadRow[]; admin: boolean }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>First name</th>
            <th>Email</th>
            <th>Postcode</th>
            <th>Interest</th>
            <th>Consent</th>
            <th>Device</th>
            {admin && <th />}
          </tr>
        </thead>
        <tbody>
          {leads.map((l) => (
            <tr key={l.id}>
              <td>{when(l.createdAt)}</td>
              <td>{l.firstName}</td>
              <td>{l.email}</td>
              <td>{l.postcode ?? "–"}</td>
              <td>{l.appliance ?? "–"}</td>
              <td>{l.consentVersion}</td>
              <td>{l.device}</td>
              {admin && (
                <td>
                  <form action={deleteEntryAction}>
                    <input type="hidden" name="entryId" value={l.id} />
                    <button type="submit" className="small danger">
                      Delete
                    </button>
                  </form>
                </td>
              )}
            </tr>
          ))}
          {leads.length === 0 && (
            <tr>
              <td colSpan={admin ? 8 : 7} className="muted">
                None yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Marketing opt-ins for everyone with access; prize-draw entries (including those without a
 * marketing opt-in) for admin only. No photo data here.
 */
export default async function LeadsPage() {
  const session = await requireAdmin("client");
  const ctx = getAppContext();
  const admin = hasRole(session.role, "admin");
  const [marketing, prizeDraw] = await Promise.all([
    listLeads(ctx, "marketing"),
    admin ? listLeads(ctx, "prize_draw") : Promise.resolve([]),
  ]);
  return (
    <>
      <h1>Leads</h1>
      <p className="muted">
        Latest {marketing.length} adults who opted in to marketing. Use Export on the Overview for
        the full list with consent text.
        {admin && " Delete removes the personal details on the guest's request and is audited."}
      </p>
      <LeadTable leads={marketing} admin={admin} />
      {admin && (
        <>
          <h2>Prize draw entries (admin only)</h2>
          <LeadTable leads={prizeDraw} admin={admin} />
        </>
      )}
    </>
  );
}
