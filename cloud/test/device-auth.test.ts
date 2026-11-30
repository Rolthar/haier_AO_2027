import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authenticateDevice,
  createDevice,
  parseBearer,
  revokeDevice,
  rotateDeviceToken,
} from "../src/lib/devices.ts";
import { AppError } from "../src/lib/errors.ts";
import { recordHeartbeat } from "../src/lib/heartbeat.ts";
import {
  createTestContext,
  createTestDb,
  makeDevice,
  type TestContext,
  type TestDb,
} from "./helpers.ts";

let db: TestDb;
let ctx: TestContext;

beforeAll(async () => {
  db = await createTestDb();
  ctx = await createTestContext(db.sql);
});
afterAll(async () => {
  await ctx.cleanup();
  await db.close();
});

async function expectCode(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(code);
}

describe("parseBearer", () => {
  it("reads a bearer token", () => {
    expect(parseBearer("Bearer abc")).toBe("abc");
    expect(parseBearer("bearer abc ")).toBe("abc");
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer("Bearer")).toBeNull();
    expect(parseBearer(null)).toBeNull();
  });
});

describe("device auth", () => {
  it("accepts a valid token with the right scope", async () => {
    const device = await makeDevice(db.sql, "photo");
    const authed = await authenticateDevice(db.sql, `Bearer ${device.token}`, "photos");
    expect(authed.id).toBe(device.id);
    expect(authed.kind).toBe("photo");
  });

  it("stores only a hash of the token", async () => {
    const device = await makeDevice(db.sql, "bench");
    const rows = await db.sql`select token_hash from devices where id = ${device.id}`;
    expect(rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]?.token_hash).not.toContain(device.token);
  });

  it("rejects a missing, malformed or unknown token", async () => {
    await expectCode(authenticateDevice(db.sql, null, "heartbeat"), "unauthorized");
    await expectCode(authenticateDevice(db.sql, "Token x", "heartbeat"), "unauthorized");
    await expectCode(authenticateDevice(db.sql, "Bearer hpl_nope", "heartbeat"), "unauthorized");
  });

  it("enforces scopes", async () => {
    const station = await makeDevice(db.sql, "station");
    await expect(
      authenticateDevice(db.sql, `Bearer ${station.token}`, "heartbeat"),
    ).resolves.toBeTruthy();
    await expectCode(authenticateDevice(db.sql, `Bearer ${station.token}`, "photos"), "forbidden");
    await expectCode(authenticateDevice(db.sql, `Bearer ${station.token}`, "entries"), "forbidden");
    const bench = await makeDevice(db.sql, "bench");
    await expectCode(authenticateDevice(db.sql, `Bearer ${bench.token}`, "photos"), "forbidden");
  });

  it("rejects a revoked device, and a rotated token replaces the old one", async () => {
    const device = await makeDevice(db.sql, "photo");
    await revokeDevice(db.sql, device.id, "test");
    await expectCode(
      authenticateDevice(db.sql, `Bearer ${device.token}`, "photos"),
      "unauthorized",
    );
    const fresh = await rotateDeviceToken(db.sql, device.id, "test");
    await expectCode(
      authenticateDevice(db.sql, `Bearer ${device.token}`, "photos"),
      "unauthorized",
    );
    await expect(authenticateDevice(db.sql, `Bearer ${fresh}`, "photos")).resolves.toMatchObject({
      id: device.id,
    });
  });

  it("refuses a duplicate slug and a bad slug", async () => {
    await createDevice(db.sql, { slug: "dup-slug", kind: "bench", actor: "test" });
    await expectCode(
      createDevice(db.sql, { slug: "dup-slug", kind: "bench", actor: "test" }),
      "conflict",
    );
    await expectCode(
      createDevice(db.sql, { slug: "Bad Slug", kind: "bench", actor: "test" }),
      "bad_request",
    );
  });

  it("writes device changes to the audit log", async () => {
    const device = await makeDevice(db.sql, "station");
    const rows = await db.sql`
      select action from audit_log where target_id = ${device.id} order by id
    `;
    expect(rows.map((r) => r.action)).toEqual(["device.create"]);
  });
});

describe("heartbeat", () => {
  it("records last seen and play stats, and repeats safely", async () => {
    const device = await makeDevice(db.sql, "station");
    const body = {
      kind: "station" as const,
      station: "precision" as const,
      sentAt: "2027-01-20T01:00:00.000Z",
      appVersion: "1.0.0",
      uptimeS: 100,
      stats: { day: "2027-01-20", plays: 12, topScores: [3, 5, 9] },
    };
    const response = await recordHeartbeat(ctx, device, body);
    expect(response).toMatchObject({ ok: true, commands: [] });
    await recordHeartbeat(ctx, device, body);
    const stats =
      await db.sql`select plays, top_scores from play_stats where device_id = ${device.id}`;
    expect(stats).toHaveLength(1);
    expect(stats[0]).toMatchObject({ plays: 12, top_scores: [3, 5, 9] });
    const [row] = await db.sql`select last_seen_at from devices where id = ${device.id}`;
    expect(row?.last_seen_at).toEqual(ctx.now());
  });

  it("refuses a heartbeat of another device kind", async () => {
    const device = await makeDevice(db.sql, "bench");
    await expectCode(
      recordHeartbeat(ctx, device, {
        kind: "photo",
        sentAt: "2027-01-20T01:00:00.000Z",
        appVersion: "1",
        uptimeS: 1,
        cameraOk: true,
        lastCaptureAt: null,
        queueDepth: 0,
        oldestPendingAgeS: null,
      }),
      "forbidden",
    );
  });
});
