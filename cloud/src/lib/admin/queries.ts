/** Read models for the admin screens. Phone numbers only ever leave here masked. */
import { maskPhone, parsePhone } from "@haier/shared";
import { audit } from "../audit.ts";
import type { AppContext } from "../context.ts";
import { isUniqueViolation } from "../db.ts";
import { AppError } from "../errors.ts";
import { SMS_TIME_ZONE, sentToday } from "../sms/outbox.ts";
import { type AdminRole, type AdminSession, actorOf, isAdminRole } from "./roles.ts";

const tz = SMS_TIME_ZONE;

export interface Overview {
  photosToday: number;
  photosUploadedToday: number;
  smsSentToday: number;
  smsDeliveredToday: number;
  smsFailedToday: number;
  smsQueued: number;
  oldestQueuedAgeS: number | null;
  smsPaused: boolean;
  smsDailyCap: number;
  entriesToday: number;
  leadsToday: number;
  leadsTotal: number;
  playsToday: { station: string; plays: number }[];
  flaggedPhotos: number;
}

function todayStart(ctx: AppContext) {
  const now = ctx.now();
  return ctx.sql`(date_trunc('day', ${now}::timestamptz at time zone ${tz}) at time zone ${tz})`;
}

export async function getOverview(ctx: AppContext): Promise<Overview> {
  const start = todayStart(ctx);
  const now = ctx.now();
  const [photos] = await ctx.sql<{ total: number; uploaded: number; flagged: number }[]>`
    select
      count(*) filter (where registered_at >= ${start})::int as total,
      count(*) filter (where uploaded_at >= ${start})::int as uploaded,
      count(*) filter (where flagged_at is not null and deleted_at is null)::int as flagged
    from photos
  `;
  const [sms] = await ctx.sql<
    { sent: number; delivered: number; failed: number; queued: number; oldest: Date | null }[]
  >`
    select
      count(*) filter (where sent_at >= ${start})::int as sent,
      count(*) filter (where delivered_at >= ${start})::int as delivered,
      count(*) filter (where failed_at >= ${start})::int as failed,
      count(*) filter (where status = 'queued')::int as queued,
      min(created_at) filter (where status = 'queued') as oldest
    from messages
  `;
  const [entries] = await ctx.sql<{ today: number; leads_today: number; leads_total: number }[]>`
    select
      count(*) filter (where received_at >= ${start})::int as today,
      count(*) filter (where received_at >= ${start} and consent_marketing
                       and deleted_at is null)::int as leads_today,
      count(*) filter (where consent_marketing and deleted_at is null)::int as leads_total
    from entries
  `;
  const plays = await ctx.sql<{ station: string; plays: number }[]>`
    select station, sum(plays)::int as plays from play_stats
    where day = (${now}::timestamptz at time zone ${tz})::date
    group by station order by station
  `;
  const sent = await sentToday(ctx);
  return {
    photosToday: photos?.total ?? 0,
    photosUploadedToday: photos?.uploaded ?? 0,
    flaggedPhotos: photos?.flagged ?? 0,
    smsSentToday: sms?.sent ?? 0,
    smsDeliveredToday: sms?.delivered ?? 0,
    smsFailedToday: sms?.failed ?? 0,
    smsQueued: sms?.queued ?? 0,
    oldestQueuedAgeS: sms?.oldest
      ? Math.max(0, Math.round((now.getTime() - sms.oldest.getTime()) / 1000))
      : null,
    smsPaused: sent >= ctx.config.smsDailyCap,
    smsDailyCap: ctx.config.smsDailyCap,
    entriesToday: entries?.today ?? 0,
    leadsToday: entries?.leads_today ?? 0,
    leadsTotal: entries?.leads_total ?? 0,
    playsToday: [...plays],
  };
}

export interface PhotoQueueRow {
  id: string;
  device: string;
  capturedAt: Date;
  photoStatus: string;
  phoneMasked: string | null;
  smsStatus: string | null;
  smsAttempts: number;
  smsLastError: string | null;
  smsNextAttemptAt: Date | null;
  linkActive: boolean;
  flagged: boolean;
  deleteRequested: boolean;
  minorInPhoto: boolean;
}

/** The photo queue for ops: newest first, with the latest message's state. */
/** A photo search: the full number (exact E.164 match) or its last 3 digits. */
export type PhotoSearch = { phoneE164: string } | { last3: string };

/**
 * Parses what ops typed: three digits search the last 3; anything else must parse as a mobile
 * number. Returns null when it is neither.
 */
export function parsePhotoSearch(input: string): PhotoSearch | null {
  const trimmed = input.trim();
  if (/^\d{3}$/.test(trimmed)) return { last3: trimmed };
  const parsed = parsePhone(trimmed);
  return parsed.ok ? { phoneE164: parsed.e164 } : null;
}

/** Searches photos by number. Results are masked; the search is audited (without the number). */
export async function searchPhotoQueue(
  ctx: AppContext,
  session: AdminSession,
  search: PhotoSearch,
): Promise<PhotoQueueRow[]> {
  const rows = await listPhotoQueue(ctx, 200, search);
  await audit(ctx.sql, {
    actor: actorOf(session),
    action: "photo.search",
    detail: { by: "phoneE164" in search ? "full_number" : "last_3_digits", results: rows.length },
  });
  return rows;
}

export async function listPhotoQueue(
  ctx: AppContext,
  limit = 200,
  search?: PhotoSearch,
): Promise<PhotoQueueRow[]> {
  const now = ctx.now();
  const where = !search
    ? ctx.sql``
    : "phoneE164" in search
      ? ctx.sql`where p.phone_e164 = ${search.phoneE164}`
      : ctx.sql`where right(p.phone_e164, 3) = ${search.last3}`;
  const rows = await ctx.sql<
    {
      id: string;
      slug: string;
      captured_at: Date;
      status: string;
      phone_e164: string | null;
      sms_status: string | null;
      attempts: number | null;
      last_error: string | null;
      next_attempt_at: Date | null;
      link_active: boolean;
      flagged_at: Date | null;
      delete_requested_at: Date | null;
      minor_in_photo: boolean;
    }[]
  >`
    select p.id, d.slug, p.captured_at, p.status, p.phone_e164, p.flagged_at,
      p.delete_requested_at, p.minor_in_photo,
      m.status as sms_status, m.attempts, m.last_error, m.next_attempt_at,
      exists (select 1 from download_links l where l.photo_id = p.id and l.revoked_at is null
              and l.expires_at > ${now}) as link_active
    from photos p
    join devices d on d.id = p.device_id
    left join lateral (
      select status, attempts, last_error, next_attempt_at from messages
      where photo_id = p.id and status <> 'cancelled'
      order by seq desc limit 1
    ) m on true
    ${where}
    order by p.registered_at desc
    limit ${limit}
  `;
  return rows.map((r) => ({
    id: r.id,
    device: r.slug,
    capturedAt: r.captured_at,
    photoStatus: r.status,
    phoneMasked: r.phone_e164 ? maskPhone(r.phone_e164) : null,
    smsStatus: r.sms_status,
    smsAttempts: r.attempts ?? 0,
    smsLastError: r.last_error,
    smsNextAttemptAt: r.sms_status === "queued" ? r.next_attempt_at : null,
    linkActive: r.link_active,
    flagged: r.flagged_at !== null,
    deleteRequested: r.delete_requested_at !== null,
    minorInPhoto: r.minor_in_photo,
  }));
}

export interface LeadRow {
  id: string;
  createdAt: Date;
  firstName: string;
  email: string;
  postcode: string | null;
  appliance: string | null;
  consentVersion: string;
  marketing: boolean;
  prizeDraw: boolean;
  device: string;
}

/** Adult leads: marketing opt-ins and prize-draw entries. */
export type LeadList = "marketing" | "prize_draw";

/**
 * `marketing`: adults who opted in to marketing (client and up). `prize_draw`: prize-draw
 * entries, whether or not they opted in (admin only).
 */
export async function listLeads(
  ctx: AppContext,
  list: LeadList = "marketing",
  limit = 500,
): Promise<LeadRow[]> {
  const filter = list === "marketing" ? ctx.sql`e.consent_marketing` : ctx.sql`e.prize_draw_entry`;
  const rows = await ctx.sql<
    {
      id: string;
      created_at_device: Date;
      first_name: string;
      email: string;
      postcode: string | null;
      appliance: string | null;
      consent_version: string;
      consent_marketing: boolean;
      prize_draw_entry: boolean;
      slug: string;
    }[]
  >`
    select e.id, e.created_at_device, e.first_name, e.email, e.postcode, e.appliance,
      e.consent_version, e.consent_marketing, e.prize_draw_entry, d.slug
    from entries e join devices d on d.id = e.device_id
    where ${filter} and e.adult_confirmed and e.deleted_at is null
    order by e.created_at_device desc
    limit ${limit}
  `;
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at_device,
    firstName: r.first_name,
    email: r.email,
    postcode: r.postcode,
    appliance: r.appliance,
    consentVersion: r.consent_version,
    marketing: r.consent_marketing,
    prizeDraw: r.prize_draw_entry,
    device: r.slug,
  }));
}

/**
 * Deletes a tennis entry on request: clears the personal fields and keeps a tombstone, so the
 * iPad's outbox can never bring it back. Audited.
 */
export async function deleteEntry(
  ctx: AppContext,
  session: AdminSession,
  entryId: string,
): Promise<void> {
  const rows = await ctx.sql`
    update entries set first_name = null, email = null, postcode = null, appliance = null,
      deleted_at = coalesce(deleted_at, ${ctx.now()})
    where id = ${entryId}
    returning id
  `;
  if (rows.length === 0) throw new AppError("not_found", "No such entry");
  await audit(ctx.sql, {
    actor: actorOf(session),
    action: "entry.delete",
    targetType: "entry",
    targetId: entryId,
  });
}

export type Health = "green" | "amber" | "red";

/** Heartbeats come every 60 s: green within 3 minutes, amber within 10, red after that. */
export function deviceHealth(lastSeenAt: Date | null, now: Date): Health {
  if (!lastSeenAt) return "red";
  const ageS = (now.getTime() - lastSeenAt.getTime()) / 1000;
  if (ageS <= 180) return "green";
  if (ageS <= 600) return "amber";
  return "red";
}

export interface DeviceRow {
  id: string;
  slug: string;
  kind: string;
  label: string | null;
  scopes: string[];
  revoked: boolean;
  lastSeenAt: Date | null;
  health: Health;
  summary: string;
}

function statusSummary(status: Record<string, unknown> | null): string {
  if (!status) return "No heartbeat yet";
  const parts: string[] = [];
  const add = (label: string, value: unknown) => {
    if (value !== undefined && value !== null) parts.push(`${label} ${String(value)}`);
  };
  add("v", status.appVersion);
  if (status.kind === "photo") {
    add("queue", status.queueDepth);
    add("oldest s", status.oldestPendingAgeS);
    add("camera", status.cameraOk === false ? "FAULT" : "ok");
  }
  if (status.kind === "bench") {
    add("state", status.state);
    add("outbox", status.outboxDepth);
    add("game", status.gameReachable === false ? "UNREACHABLE" : "ok");
  }
  if (status.kind === "station") {
    const stats = status.stats as { plays?: number } | undefined;
    add("plays", stats?.plays);
  }
  add("disk MB", status.diskFreeMb);
  add("temp C", status.cpuTempC);
  if (typeof status.lastError === "string") parts.push(`error: ${status.lastError}`);
  return parts.join(" · ");
}

export async function listDevices(ctx: AppContext): Promise<DeviceRow[]> {
  const now = ctx.now();
  const rows = await ctx.sql<
    {
      id: string;
      slug: string;
      kind: string;
      label: string | null;
      scopes: string[];
      revoked_at: Date | null;
      last_seen_at: Date | null;
      last_status: Record<string, unknown> | null;
    }[]
  >`
    select id, slug, kind, label, scopes, revoked_at, last_seen_at, last_status
    from devices order by kind, slug
  `;
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    kind: r.kind,
    label: r.label,
    scopes: r.scopes,
    revoked: r.revoked_at !== null,
    lastSeenAt: r.last_seen_at,
    health: r.revoked_at ? "red" : deviceHealth(r.last_seen_at, now),
    summary: statusSummary(r.last_status),
  }));
}

/** True when every live device that has ever reported is stale: probably the booth's 5G. */
export function allDevicesStale(devices: DeviceRow[]): boolean {
  const live = devices.filter((d) => !d.revoked && d.lastSeenAt !== null);
  return live.length > 0 && live.every((d) => d.health === "red");
}

export interface AuditRow {
  id: string;
  at: Date;
  actor: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  detail: Record<string, unknown>;
}

export async function listAudit(ctx: AppContext, limit = 300): Promise<AuditRow[]> {
  const rows = await ctx.sql<
    {
      id: string;
      at: Date;
      actor: string;
      action: string;
      target_type: string | null;
      target_id: string | null;
      detail: Record<string, unknown>;
    }[]
  >`
    select id::text, at, actor, action, target_type, target_id, detail
    from audit_log order by id desc limit ${limit}
  `;
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    actor: r.actor,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    detail: r.detail,
  }));
}

export interface AdminUserRow {
  id: string;
  email: string;
  role: AdminRole;
  createdAt: Date;
  disabled: boolean;
}

export async function listAdminUsers(ctx: AppContext): Promise<AdminUserRow[]> {
  const rows = await ctx.sql<
    { id: string; email: string; role: AdminRole; created_at: Date; disabled_at: Date | null }[]
  >`select id, email, role, created_at, disabled_at from admin_users order by email`;
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    role: r.role,
    createdAt: r.created_at,
    disabled: r.disabled_at !== null,
  }));
}

/** The role of an allowlisted, enabled admin, or null. */
export async function findAdminRole(ctx: AppContext, email: string): Promise<AdminRole | null> {
  const [row] = await ctx.sql<{ role: string }[]>`
    select role from admin_users where email = ${email.trim().toLowerCase()} and disabled_at is null
  `;
  return row && isAdminRole(row.role) ? row.role : null;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function upsertAdminUser(
  ctx: AppContext,
  session: AdminSession,
  emailRaw: string,
  role: AdminRole,
): Promise<void> {
  const email = emailRaw.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new AppError("bad_request", "Enter a valid email");
  if (!isAdminRole(role)) throw new AppError("bad_request", "Unknown role");
  try {
    await ctx.sql`
      insert into admin_users (email, role, created_by) values (${email}, ${role}, ${actorOf(session)})
      on conflict (email) do update set role = excluded.role, disabled_at = null
    `;
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("conflict", "User exists");
    throw error;
  }
  await audit(ctx.sql, {
    actor: actorOf(session),
    action: "admin_user.upsert",
    targetType: "admin_user",
    targetId: email,
    detail: { role },
  });
}

export async function disableAdminUser(
  ctx: AppContext,
  session: AdminSession,
  userId: string,
): Promise<void> {
  const [row] = await ctx.sql<{ email: string }[]>`
    update admin_users set disabled_at = coalesce(disabled_at, ${ctx.now()})
    where id = ${userId} and email <> ${session.email}
    returning email
  `;
  if (!row) throw new AppError("not_found", "No such user (or it is you)");
  await audit(ctx.sql, {
    actor: actorOf(session),
    action: "admin_user.disable",
    targetType: "admin_user",
    targetId: row.email,
  });
}
