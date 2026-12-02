/**
 * CSV exports, served through a one-time link that lives 5 minutes. Creating and downloading an
 * export are both written to the audit log.
 */
import { audit } from "../audit.ts";
import type { AppContext } from "../context.ts";
import { hashToken, newExportToken } from "../crypto.ts";
import { type CsvValue, toCsv } from "../csv.ts";
import type { Db } from "../db.ts";
import { EVENT_TIME_ZONE } from "../email/outbox.ts";
import { AppError } from "../errors.ts";
import {
  type AdminSession,
  actorOf,
  EXPORT_MIN_ROLE,
  type ExportDataset,
  hasRole,
} from "./roles.ts";

export const EXPORT_LINK_TTL_S = 5 * 60;
export const EXPORT_DATASETS: ExportDataset[] = ["counts", "delivery"];

export function isExportDataset(value: unknown): value is ExportDataset {
  return typeof value === "string" && (EXPORT_DATASETS as string[]).includes(value);
}

export async function createExportLink(
  ctx: AppContext,
  session: AdminSession,
  dataset: ExportDataset,
): Promise<string> {
  if (!hasRole(session.role, EXPORT_MIN_ROLE[dataset])) {
    throw new AppError("forbidden", "Your role cannot export this dataset");
  }
  const token = newExportToken();
  const now = ctx.now();
  const [row] = await ctx.sql<{ id: string }[]>`
    insert into export_links (token_hash, dataset, created_by, created_at, expires_at)
    values (${hashToken(token)}, ${dataset}, ${actorOf(session)}, ${now},
            ${new Date(now.getTime() + EXPORT_LINK_TTL_S * 1000)})
    returning id
  `;
  await audit(ctx.sql, {
    actor: actorOf(session),
    action: "export.create",
    targetType: "export",
    targetId: row?.id,
    detail: { dataset },
  });
  return token;
}

export interface ExportFile {
  dataset: ExportDataset;
  filename: string;
  csv: string;
  rows: number;
}

/** Uses up a one-time link. Only the admin who made it can use it, once, within 5 minutes. */
export async function consumeExportLink(
  ctx: AppContext,
  session: AdminSession,
  token: string,
): Promise<ExportFile> {
  const now = ctx.now();
  const [link] = await ctx.sql<{ id: string; dataset: ExportDataset }[]>`
    update export_links set used_at = ${now}
    where token_hash = ${hashToken(token)}
      and used_at is null
      and expires_at > ${now}
      and created_by = ${actorOf(session)}
    returning id, dataset
  `;
  if (!link) throw new AppError("not_found", "This export link has expired or was already used");
  if (!hasRole(session.role, EXPORT_MIN_ROLE[link.dataset])) {
    throw new AppError("forbidden", "Your role cannot export this dataset");
  }
  const { header, rows } = await buildDataset(ctx.sql, link.dataset);
  await audit(ctx.sql, {
    actor: actorOf(session),
    action: "export.download",
    targetType: "export",
    targetId: link.id,
    detail: { dataset: link.dataset, rows: rows.length },
  });
  const stamp = now.toISOString().slice(0, 16).replace(/[:T]/g, "-");
  return {
    dataset: link.dataset,
    filename: `haier-performance-lab-${link.dataset}-${stamp}.csv`,
    csv: toCsv(header, rows),
    rows: rows.length,
  };
}

export async function buildDataset(
  db: Db,
  dataset: ExportDataset,
): Promise<{ header: string[]; rows: CsvValue[][] }> {
  switch (dataset) {
    case "counts":
      return countsDataset(db);
    case "delivery":
      return deliveryDataset(db);
  }
}

/** Counts by Melbourne day and activation. */
async function countsDataset(db: Db) {
  const tz = EVENT_TIME_ZONE;
  const rows = await db<{ day: string; activation: string; metric: string; n: number }[]>`
    select day, activation, metric, n from (
      select to_char(captured_at at time zone ${tz}, 'YYYY-MM-DD') as day, 'photo' as activation,
        'photos_taken' as metric, count(*)::int as n
      from photos group by 1
      union all
      select to_char(captured_at at time zone ${tz}, 'YYYY-MM-DD'), 'photo', 'photos_with_email',
        count(*)::int
      from photos where email is not null or exists (
        select 1 from messages m where m.photo_id = photos.id
      ) group by 1
      union all
      select to_char(sent_at at time zone ${tz}, 'YYYY-MM-DD'), 'photo', 'emails_sent', count(*)::int
      from messages where sent_at is not null group by 1
      union all
      select to_char(delivered_at at time zone ${tz}, 'YYYY-MM-DD'), 'photo', 'emails_delivered',
        count(*)::int
      from messages where delivered_at is not null group by 1
      union all
      select to_char(bounced_at at time zone ${tz}, 'YYYY-MM-DD'), 'photo', 'emails_bounced',
        count(*)::int
      from messages where bounced_at is not null group by 1
      union all
      select to_char(day, 'YYYY-MM-DD'), station, 'plays', sum(plays)::int
      from play_stats group by 1, 2
    ) counts
    order by day, activation, metric
  `;
  return {
    header: ["day", "activation", "metric", "count"],
    rows: rows.map((r) => [r.day, r.activation, r.metric, r.n]),
  };
}

/** Email delivery summary by day, status and error. No addresses. */
async function deliveryDataset(db: Db) {
  const tz = EVENT_TIME_ZONE;
  const rows = await db<
    { day: string; status: string; last_error: string | null; n: number; attempts: number }[]
  >`
    select to_char(created_at at time zone ${tz}, 'YYYY-MM-DD') as day, status, last_error,
      count(*)::int as n, coalesce(sum(attempts), 0)::int as attempts
    from messages
    group by 1, 2, 3
    order by 1, 2, 3
  `;
  return {
    header: ["day", "status", "last_error", "messages", "attempts"],
    rows: rows.map((r) => [r.day, r.status, r.last_error, r.n, r.attempts]),
  };
}
