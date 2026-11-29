import { listLeads } from "@/lib/admin/queries.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { when } from "../format.ts";

export const dynamic = "force-dynamic";

/** Adult tennis leads: marketing opt-ins and prize-draw entries. No photo data here. */
export default async function LeadsPage() {
  await requireAdmin("client");
  const leads = await listLeads(getAppContext());
  return (
    <>
      <h1>Leads</h1>
      <p className="muted">
        Latest {leads.length} adult tennis entries with a marketing opt-in or prize-draw entry. Use
        Export on the Overview for the full list with consent text.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>First name</th>
              <th>Email</th>
              <th>Postcode</th>
              <th>Interest</th>
              <th>Marketing</th>
              <th>Prize draw</th>
              <th>Consent</th>
              <th>Device</th>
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
                <td>{l.marketing ? "yes" : "no"}</td>
                <td>{l.prizeDraw ? "yes" : "no"}</td>
                <td>{l.consentVersion}</td>
                <td>{l.device}</td>
              </tr>
            ))}
            {leads.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">
                  No leads yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
