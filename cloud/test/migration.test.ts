/**
 * The email migration applies cleanly on top of a database that was used under SMS delivery,
 * and converts what it holds.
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

let pg: PGlite;
let server: PGLiteSocketServer;
let sql: Sql;
let oldDir: string;

beforeAll(async () => {
  pg = await PGlite.create();
  server = new PGLiteSocketServer({ db: pg, port: 0, host: "127.0.0.1" });
  await server.start();
  const address = (
    server as unknown as { server: { address(): { port: number } } }
  ).server.address();
  sql = createSql(`postgres://postgres@127.0.0.1:${address.port}/postgres`, { max: 2 });
  // The migrations as they were before email delivery.
  oldDir = await mkdtemp(path.join(tmpdir(), "haier-migrations-"));
  for (const file of await readdir(MIGRATIONS_DIR)) {
    if (file.endsWith(".sql") && file < EMAIL_MIGRATION) {
      await copyFile(path.join(MIGRATIONS_DIR, file), path.join(oldDir, file));
    }
  }
});
afterAll(async () => {
  await sql.end({ timeout: 1 });
  await server.stop();
  await pg.close();
  await rm(oldDir, { recursive: true, force: true });
});

describe("email delivery migration", () => {
  it("converts an SMS-era database", async () => {
    await migrate(sql, oldDir);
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

    expect(await migrate(sql)).toEqual([EMAIL_MIGRATION]);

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
    expect(await migrate(sql)).toEqual([]);
  });
});
