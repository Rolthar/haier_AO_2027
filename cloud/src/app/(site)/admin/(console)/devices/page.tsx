import { allDevicesStale, listDevices } from "@/lib/admin/queries.ts";
import { hasRole } from "@/lib/admin/roles.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { revokeDeviceAction } from "../../actions.ts";
import { ago } from "../format.ts";
import { CreateDeviceForm, RotateTokenForm } from "./device-forms.tsx";

export const dynamic = "force-dynamic";

export default async function DevicesPage() {
  const session = await requireAdmin("ops");
  const ctx = getAppContext();
  const devices = await listDevices(ctx);
  const admin = hasRole(session.role, "admin");
  const now = ctx.now();

  return (
    <>
      <h1>Devices</h1>
      {allDevicesStale(devices) && (
        <div className="banner alert">
          No heartbeat from the Photo Pi for over 10 minutes: the booth's 5G link is down, or the Pi
          is off.
        </div>
      )}
      <p className="muted">
        The Photo Pi is the only device: the game stations never call the cloud. Green: heartbeat in
        the last 3 minutes. Amber: 3 to 10. Red: older, or never.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Device</th>
              <th>Scopes</th>
              <th>Last seen</th>
              <th>Status</th>
              {admin && <th>Token</th>}
            </tr>
          </thead>
          <tbody>
            {devices.map((d) => (
              <tr key={d.id}>
                <td>
                  <span className={`dot ${d.health}`} title={d.health} />
                  <strong>{d.slug}</strong>
                  {d.label && <div className="muted">{d.label}</div>}
                </td>
                <td>{d.scopes.join(", ")}</td>
                <td>
                  {d.revoked ? (
                    <span className="pill failed">revoked</span>
                  ) : (
                    ago(d.lastSeenAt, now)
                  )}
                </td>
                <td>{d.summary}</td>
                {admin && (
                  <td>
                    <div className="stack">
                      <RotateTokenForm deviceId={d.id} slug={d.slug} />
                      {!d.revoked && (
                        <form action={revokeDeviceAction}>
                          <input type="hidden" name="deviceId" value={d.id} />
                          <button type="submit" className="small danger">
                            Revoke
                          </button>
                        </form>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {admin && (
        <>
          <h2>Add a device</h2>
          <CreateDeviceForm />
        </>
      )}
    </>
  );
}
