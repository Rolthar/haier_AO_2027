/**
 * Each data migration applies cleanly on top of a database used under the migrations before it,
 * and converts what it holds: email delivery on an SMS-era database, then no tennis data on a
 * database holding tennis entries and bench devices, then no station devices on a database holding
 * station devices and their play counts.
 */
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, type Sql } from "../src/lib/db.ts";
import { MIGRATIONS_DIR, migrate } from "../src/lib/migrate.ts";

const EMAIL_MIGRATION = "20261204000000_email_delivery.sql";
const NO_TENNIS_MIGRATION = "20261205000000_no_tennis_data.sql";
const NO_STATION_MIGRATION = "20261206000000_no_station_devices.sql";

let pg: PGlite;
let server: PGLiteSocketServer;
let sql: Sql;
let smsDir: string;
let emailDir: string;
let tennisDir: string;
let stationDir: string;

/**
 * A temporary copy of the migrations named before `first` (or up to and including it, with
 * `inclusive`), as the database was before it (or right after it).
 */
async function migrationsBefore(first: string, inclusive = false): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "haier-migrations-"));
  for (const file of await readdir(MIGRATIONS_DIR)) {
    if (file.endsWith(".sql") && (file < first || (inclusive && file === first))) {
      await copyFile(path.join(MIGRATIONS_DIR, file), path.join(dir, file));
    }
  }
  return dir;
}

beforeAll(async () => {
  pg = await PGlite.create();
  server = new PGLiteSocketServer({ db: pg, port: 0, host: "127.0.0.1" });
  await server.start();
  const address = (
    server as unknown as { server: { address(): { port: number } } }
  ).server.address();
  sql = createSql(`postgres://postgres@127.0.0.1:${address.port}/postgres`, { max: 2 });
  smsDir = await migrationsBefore(EMAIL_MIGRATION);
  emailDir = await migrationsBefore(NO_TENNIS_MIGRATION);
  tennisDir = await migrationsBefore(NO_STATION_MIGRATION);
  stationDir = await migrationsBefore(NO_STATION_MIGRATION, true);
});
afterAll(async () => {
  await sql.end({ timeout: 1 });
  await server.stop();
  await pg.close();
  await rm(smsDir, { recursive: true, force: true });
  await rm(emailDir, { recursive: true, force: true });
  await rm(tennisDir, { recursive: true, force: true });
  await rm(stationDir, { recursive: true, force: true });
});

describe("email delivery migration", () => {
  it("converts an SMS-era database", async () => {
    await migrate(sql, smsDir);
    const [device] = await sql<{ id: string }[]>`
      insert into devices (slug, kind, token_hash, scopes)
      values ('photo-1', 'photo', 'h', '{photos}') returning id
    `;
    const photoId = "11111111-1111-4111-8111-111111111111";
    await sql`
      insert into photos (id, device_id, captured_at, phone_e164, adult_confirmed, minor_in_photo,
        consent_version, frame_version, storage_path, sha256, bytes, status, link_token_hash,
        delete_after)
      values (${photoId}, ${device?.id ?? ""}, now(), '+61412345678', true, false, 'v1', 'f',
        'photos/x.jpg', ${"a".repeat(64)}, 10, 'uploaded', 'hash-1', now() + interval '30 days')
    `;
    const [link] = await sql<{ id: string }[]>`
      insert into download_links (photo_id, token_hash, expires_at, revoked_at, revoke_reason)
      values (${photoId}, 'old', now(), now(), 'fix_number') returning id
    `;
    await sql`
      insert into messages (idempotency_key, photo_id, link_id, to_address, body, status,
        give_up_at, created_by, unknown_reference)
      values
        ('q', ${photoId}, ${link?.id ?? null}, '+61412345678', 'Haier: link', 'queued', now(), 's', 'r.1'),
        ('s', ${photoId}, ${link?.id ?? null}, '+61412345678', null, 'sent', now(), 's', null)
    `;
    await sql`
      insert into photo_commands (idempotency_key, photo_id, type, actor)
      values ('22222222-2222-4222-8222-222222222222', ${photoId}, 'fix_number', 'test')
    `;
    await sql`
      insert into export_links (token_hash, dataset, created_by, expires_at)
      values ('e', 'sms', 'admin:x', now())
    `;
    await sql`insert into ops_alerts (kind, message, sms_attempted) values ('sms_paused', 'm', true)`;

    expect(await migrate(sql, emailDir)).toEqual([EMAIL_MIGRATION]);

    const [photo] = await sql`select * from photos where id = ${photoId}`;
    expect(photo).not.toHaveProperty("phone_e164");
    expect(photo?.email).toBeNull();
    const messages = await sql`
      select idempotency_key, status, to_address, body from messages order by idempotency_key
    `;
    expect(messages.map((m) => ({ ...m }))).toEqual([
      { idempotency_key: "q", status: "cancelled", to_address: null, body: null },
      { idempotency_key: "s", status: "sent", to_address: "+61412345678", body: null },
    ]);
    const [reason] = await sql`select revoke_reason from download_links`;
    expect(reason?.revoke_reason).toBe("fix_email");
    const [command] = await sql`select type from photo_commands`;
    expect(command?.type).toBe("fix_email");
    const [exportLink] = await sql`select dataset from export_links`;
    expect(exportLink?.dataset).toBe("delivery");
    const [alert] = await sql`select kind, email_attempted from ops_alerts`;
    expect(alert).toMatchObject({ kind: "email_paused", email_attempted: true });

    // The new rules hold.
    await expect(
      sql`update messages set status = 'bounced' where idempotency_key = 's'`,
    ).resolves.toBeDefined();
    await expect(
      sql`update photos set adult_confirmed = false, email = 'a@example.com' where id = ${photoId}`,
    ).rejects.toThrow(/photos_email_adult_check/);
    await expect(sql`update export_links set dataset = 'sms'`).rejects.toThrow();
    await expect(sql`update download_links set revoke_reason = 'fix_number'`).rejects.toThrow();

    // Running it again does nothing.
    expect(await migrate(sql, emailDir)).toEqual([]);
  });
});

describe("no tennis data migration", () => {
  it("deletes tennis entries, tennis consent, bench devices and lead exports, and keeps photos", async () => {
    // Runs on the database the email test left, with every earlier migration applied.
    const [bench] = await sql<{ id: string }[]>`
      insert into devices (slug, kind, token_hash, scopes)
      values ('bench-1', 'bench', 'hb', '{heartbeat,entries}') returning id
    `;
    const [station] = await sql<{ id: string }[]>`
      insert into devices (slug, kind, token_hash, scopes)
      values ('rally-1', 'station', 'hs', '{heartbeat,entries}') returning id
    `;
    await sql`
      insert into play_stats (device_id, day, station, plays)
      values (${bench?.id ?? ""}, '2027-01-20', 'rally', 1),
             (${station?.id ?? ""}, '2027-01-20', 'rally', 7)
    `;
    const [tennisConsent] = await sql<{ id: string }[]>`
      insert into consent_texts (activation, purpose, version, sha256, body)
      values ('tennis', 'marketing', 'tennis-marketing-2027-01', ${"b".repeat(64)}, 'Yes')
      returning id
    `;
    const [photoConsent] = await sql<{ id: string }[]>`
      insert into consent_texts (activation, purpose, version, sha256, body)
      values ('photo', 'delivery', 'photo-delivery-v2', ${"c".repeat(64)}, 'I agree')
      returning id
    `;
    // A photo taken under the photo consent, with its address and a queued email: the photo
    // moment keeps all of it.
    const [photoDevice] = await sql<
      { id: string }[]
    >`select id from devices where slug = 'photo-1'`;
    const photoId = "44444444-4444-4444-8444-444444444444";
    await sql`
      insert into photos (id, device_id, captured_at, email, adult_confirmed, minor_in_photo,
        consent_version, consent_text_id, frame_version, storage_path, sha256, bytes, status,
        link_token_hash, delete_after)
      values (${photoId}, ${photoDevice?.id ?? ""}, now(), 'guest@example.com', true, false,
        'photo-delivery-v2', ${photoConsent?.id ?? null}, 'f', 'photos/y.jpg', ${"e".repeat(64)},
        10, 'uploaded', 'hash-2', now() + interval '30 days')
    `;
    await sql`
      insert into messages (idempotency_key, photo_id, to_address, body, give_up_at, created_by)
      values ('guest', ${photoId}, 'guest@example.com', 'https://p.example/x', now(), 's')
    `;
    await sql`
      insert into entries (id, device_id, first_name, email, adult_confirmed, consent_marketing,
        prize_draw_entry, consent_version, consent_text_id, created_at_device)
      values ('33333333-3333-4333-8333-333333333333', ${bench?.id ?? ""}, 'Sam',
        'sam@example.com', true, true, true, 'tennis-marketing-2027-01',
        ${tennisConsent?.id ?? null}, now())
    `;
    await sql`
      insert into export_links (token_hash, dataset, created_by, expires_at)
      values ('l', 'leads', 'admin:x', now()), ('p', 'prize_draw', 'admin:x', now()),
             ('c', 'counts', 'admin:x', now())
    `;
    await sql`
      insert into audit_log (actor, action, target_type, target_id)
      values ('admin:x', 'device.create', 'device', ${bench?.id ?? ""})
    `;

    expect(await migrate(sql, tennisDir)).toEqual([NO_TENNIS_MIGRATION]);

    const [entries] = await sql`select to_regclass('entries') as name`;
    expect(entries?.name).toBeNull();
    const consents = await sql`select activation, version from consent_texts`;
    expect(consents.map((c) => ({ ...c }))).toEqual([
      { activation: "photo", version: "photo-delivery-v2" },
    ]);
    const devices = await sql`select slug, kind, scopes from devices order by slug`;
    expect(devices.map((d) => ({ ...d }))).toEqual([
      { slug: "photo-1", kind: "photo", scopes: ["photos"] },
      { slug: "rally-1", kind: "station", scopes: ["heartbeat"] },
    ]);
    const [photo] = await sql`
      select email, consent_text_id, status from photos where id = ${photoId}
    `;
    expect({ ...photo }).toEqual({
      email: "guest@example.com",
      consent_text_id: photoConsent?.id,
      status: "uploaded",
    });
    const [queued] =
      await sql`select status, to_address from messages where idempotency_key = 'guest'`;
    expect({ ...queued }).toEqual({ status: "queued", to_address: "guest@example.com" });
    const stats = await sql`select device_id, plays from play_stats`;
    expect(stats.map((r) => ({ ...r }))).toEqual([{ device_id: station?.id, plays: 7 }]);
    const datasets = await sql`select dataset from export_links order by dataset`;
    expect(datasets.map((d) => d.dataset)).toEqual(["counts", "delivery"]);
    const [audit] = await sql`select count(*)::int as n from audit_log`;
    expect(audit?.n).toBe(1);

    // The new rules hold.
    await expect(
      sql`insert into devices (slug, kind, token_hash, scopes) values ('b', 'bench', 'x', '{}')`,
    ).rejects.toThrow(/devices_kind_check/);
    await expect(
      sql`
        insert into consent_texts (activation, purpose, version, sha256, body)
        values ('tennis', 'marketing', 'v', ${"d".repeat(64)}, 'b')
      `,
    ).rejects.toThrow(/consent_texts_activation_check/);
    await expect(sql`update export_links set dataset = 'leads'`).rejects.toThrow(
      /export_links_dataset_check/,
    );

    // Running it again does nothing.
    expect(await migrate(sql, tennisDir)).toEqual([]);
  });
});

describe("no station devices migration", () => {
  it("deletes station devices and play counts, and keeps the Photo Pi and its photos", async () => {
    // Runs on the database the tennis test left: rally-1 (a station) with play counts, and
    // photo-1 with a photo and a queued email. photo-1 gets the scopes and last heartbeat a real
    // Photo Pi has, so the test shows the migration leaves them alone.
    const photoStatus = { kind: "photo", queueDepth: 3, cameraOk: true };
    await sql`
      update devices set scopes = '{heartbeat,photos}', last_seen_at = now(),
        last_status = ${sql.json(photoStatus)}
      where slug = 'photo-1'
    `;
    const [station] = await sql<{ id: string }[]>`
      insert into devices (slug, kind, token_hash, scopes, last_seen_at, last_status)
      values ('precision-1', 'station', 'hp', '{heartbeat}', now(), '{"kind":"station"}')
      returning id
    `;
    await sql`
      insert into play_stats (device_id, day, station, plays, top_scores)
      values (${station?.id ?? ""}, '2027-01-20', 'precision', 12, '[1.8, 2.4]')
    `;
    await sql`
      insert into audit_log (actor, action, target_type, target_id)
      values ('admin:x', 'device.create', 'device', ${station?.id ?? ""})
    `;

    // A station token never had the photos scope, so no photo can point at a station. If one
    // did, the foreign key stops the delete and the whole migration rolls back: nothing is half
    // done, and it can run again once the row is dealt with.
    const strayId = "55555555-5555-4555-8555-555555555555";
    await sql`
      insert into photos (id, device_id, captured_at, adult_confirmed, minor_in_photo,
        consent_version, frame_version, storage_path, sha256, bytes, status, link_token_hash,
        delete_after)
      values (${strayId}, ${station?.id ?? ""}, now(), true, false, 'photo-delivery-v2', 'f',
        'photos/s.jpg', ${"f".repeat(64)}, 10, 'uploaded', 'hash-stray',
        now() + interval '30 days')
    `;
    await expect(migrate(sql, stationDir)).rejects.toThrow(/photos_device_id_fkey/);
    const [kept] = await sql`select to_regclass('play_stats') as name`;
    expect(kept?.name).toBe("play_stats");
    const [stationKept] = await sql`select count(*)::int as n from devices where kind = 'station'`;
    expect(stationKept?.n).toBe(2);
    const [notRecorded] =
      await sql`select count(*)::int as n from _migrations where name = ${NO_STATION_MIGRATION}`;
    expect(notRecorded?.n).toBe(0);
    await sql`delete from photos where id = ${strayId}`;

    expect(await migrate(sql, stationDir)).toEqual([NO_STATION_MIGRATION]);

    const [playStats] = await sql`select to_regclass('play_stats') as name`;
    expect(playStats?.name).toBeNull();
    const devices = await sql`
      select slug, kind, scopes, last_seen_at is not null as seen, last_status from devices
      order by slug
    `;
    expect(devices.map((d) => ({ ...d }))).toEqual([
      {
        slug: "photo-1",
        kind: "photo",
        scopes: ["heartbeat", "photos"],
        seen: true,
        last_status: photoStatus,
      },
    ]);
    const photos = await sql`
      select p.email, p.status, d.slug from photos p join devices d on d.id = p.device_id
      order by p.id
    `;
    expect(photos.map((p) => ({ ...p }))).toEqual([
      { email: null, status: "uploaded", slug: "photo-1" },
      { email: "guest@example.com", status: "uploaded", slug: "photo-1" },
    ]);
    const [queued] =
      await sql`select status, to_address from messages where idempotency_key = 'guest'`;
    expect({ ...queued }).toEqual({ status: "queued", to_address: "guest@example.com" });
    // The bench device's audit row from the tennis test and the station's both stay.
    const audit = await sql`select target_id from audit_log order by id`;
    expect(audit.map((a) => a.target_id)).toHaveLength(2);
    expect(audit.map((a) => a.target_id)).toContain(station?.id);

    // The new rule holds.
    await expect(
      sql`insert into devices (slug, kind, token_hash, scopes) values ('s', 'station', 'x', '{}')`,
    ).rejects.toThrow(/devices_kind_check/);

    // Running it again does nothing.
    expect(await migrate(sql, stationDir)).toEqual([]);
  });
});
