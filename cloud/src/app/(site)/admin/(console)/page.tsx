import { allDevicesStale, getOverview, listDevices } from "@/lib/admin/queries.ts";
import { EXPORT_MIN_ROLE, hasRole } from "@/lib/admin/roles.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { recentOpsAlerts } from "@/lib/ops-alerts.ts";
import { createExportAction } from "../actions.ts";
import { when } from "./format.ts";

export const dynamic = "force-dynamic";

function Tile({ value, label }: { value: number | string; label: string }) {
  return (
    <div className="tile">
      <div className="value">{value}</div>
      <div className="label">{label}</div>
    </div>
  );
}

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ denied?: string }>;
}) {
  const session = await requireAdmin("client");
  const ctx = getAppContext();
  const ops = hasRole(session.role, "ops");
  const [overview, devices, alerts] = await Promise.all([
    getOverview(ctx),
    ops ? listDevices(ctx) : Promise.resolve([]),
    ops ? recentOpsAlerts(ctx) : Promise.resolve([]),
  ]);
  const { denied } = await searchParams;

  return (
    <>
      <h1>Overview (today, Melbourne time)</h1>
      {denied && <div className="banner alert">Your role cannot open that screen.</div>}
      {ops && allDevicesStale(devices) && (
        <div className="banner alert">
          5G link down? No device has reported for over 10 minutes.
        </div>
      )}
      {alerts.map((a) => (
        <div key={a.kind} className="banner alert">
          Ops alert, {when(a.createdAt)}: {a.message.replace(/^Haier Lab ops: /, "")}
          {a.sentAt ? " (texted to the ops phone)" : ""}
        </div>
      ))}
      {ops && overview.smsPaused && (
        <div className="banner alert">
          SMS sending is paused: the daily cap of {overview.smsDailyCap} has been reached. Messages
          stay queued until tomorrow or the cap is raised.
        </div>
      )}
      <div className="tiles">
        <Tile value={overview.photosToday} label="Photos taken" />
        <Tile value={overview.photosUploadedToday} label="Photos uploaded" />
        <Tile value={overview.smsSentToday} label="SMS sent" />
        <Tile value={overview.smsDeliveredToday} label="SMS delivered" />
        {ops && <Tile value={overview.smsFailedToday} label="SMS failed" />}
        {ops && <Tile value={overview.smsQueued} label="SMS queued" />}
        {ops && (
          <Tile
            value={overview.oldestQueuedAgeS === null ? "–" : `${overview.oldestQueuedAgeS}s`}
            label="Oldest queued SMS"
          />
        )}
        {ops && <Tile value={overview.flaggedPhotos} label='"Not your photo?" flags' />}
        <Tile value={overview.entriesToday} label="Tennis entries" />
        <Tile value={overview.leadsToday} label="Marketing opt-ins today" />
        <Tile value={overview.leadsTotal} label="Marketing opt-ins, event" />
        {overview.playsToday.map((p) => (
          <Tile key={p.station} value={p.plays} label={`${p.station} plays`} />
        ))}
      </div>

      <h2>Export (CSV)</h2>
      <p className="muted">
        Each export is a one-time link that works for 5 minutes, and is written to the audit log.
      </p>
      <form action={createExportAction} className="inline-form">
        <select name="dataset" defaultValue="leads" aria-label="Dataset">
          <option value="leads">Marketing leads, with consent text</option>
          {hasRole(session.role, EXPORT_MIN_ROLE.prize_draw) && (
            <option value="prize_draw">Prize draw entries, with consent text</option>
          )}
          <option value="counts">Counts by day and activation</option>
          {hasRole(session.role, EXPORT_MIN_ROLE.sms) && (
            <option value="sms">SMS delivery summary</option>
          )}
        </select>
        <button type="submit">Download CSV</button>
      </form>
    </>
  );
}
