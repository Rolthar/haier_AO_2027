import { allDevicesStale, getOverview, listDevices } from "@/lib/admin/queries.ts";
import { EXPORT_MIN_ROLE, hasRole } from "@/lib/admin/roles.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { recentOpsAlerts } from "@/lib/ops-alerts.ts";
import { ExportForm, type ExportOption } from "./export-form.tsx";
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
  const exportOptions: ExportOption[] = [
    { value: "leads", label: "Marketing leads, with consent text" },
    ...(hasRole(session.role, EXPORT_MIN_ROLE.prize_draw)
      ? [{ value: "prize_draw", label: "Prize draw entries, with consent text" }]
      : []),
    { value: "counts", label: "Counts by day and activation" },
    ...(hasRole(session.role, EXPORT_MIN_ROLE.delivery)
      ? [{ value: "delivery", label: "Email delivery summary" }]
      : []),
  ];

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
          {a.sentAt ? " (emailed to ops)" : ""}
        </div>
      ))}
      {ops && overview.emailPaused && (
        <div className="banner alert">
          Email sending is paused: the daily cap of {overview.emailDailyCap} has been reached.
          Messages stay queued until tomorrow or the cap is raised.
        </div>
      )}
      <div className="tiles">
        <Tile value={overview.photosToday} label="Photos taken" />
        <Tile value={overview.photosUploadedToday} label="Photos uploaded" />
        <Tile value={overview.emailsSentToday} label="Emails sent" />
        <Tile value={overview.emailsDeliveredToday} label="Emails delivered" />
        {ops && <Tile value={overview.emailsBouncedToday} label="Emails bounced" />}
        {ops && <Tile value={overview.emailsFailedToday} label="Emails failed" />}
        {ops && <Tile value={overview.emailsQueued} label="Emails queued" />}
        {ops && (
          <Tile
            value={overview.oldestQueuedAgeS === null ? "–" : `${overview.oldestQueuedAgeS}s`}
            label="Oldest queued email"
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
      <ExportForm options={exportOptions} />
    </>
  );
}
