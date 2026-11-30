import { listAudit } from "@/lib/admin/queries.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { when } from "../format.ts";

export const dynamic = "force-dynamic";

export default async function AuditPage() {
  await requireAdmin("admin");
  const rows = await listAudit(getAppContext());
  return (
    <>
      <h1>Audit log</h1>
      <p className="muted">Latest {rows.length} events. The log is insert-only.</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Target</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{when(r.at)}</td>
                <td>{r.actor}</td>
                <td>{r.action}</td>
                <td>{r.targetType ? `${r.targetType} ${r.targetId?.slice(0, 36) ?? ""}` : "–"}</td>
                <td>
                  <code>{Object.keys(r.detail).length ? JSON.stringify(r.detail) : ""}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
