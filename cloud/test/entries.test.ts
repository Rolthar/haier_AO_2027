import { EntriesBatchResponseSchema } from "@haier/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordEntries } from "../src/lib/entries.ts";
import {
  createTestContext,
  createTestDb,
  makeDevice,
  type TestContext,
  type TestDb,
  uuid,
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

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    createdAt: "2027-01-20T01:00:00.000Z",
    adultConfirmed: true,
    firstName: "Sam",
    email: "Sam@Example.com",
    postcode: "3000",
    appliance: "fridge",
    consentMarketing: true,
    consentVersion: "tennis-marketing-2027-01",
    ...overrides,
  };
}

async function count(id: string) {
  const [row] = await db.sql<
    { n: number }[]
  >`select count(*)::int as n from entries where id = ${id}`;
  return row?.n ?? 0;
}

describe("entries", () => {
  it("stores a batch once, however often it is sent", async () => {
    const device = await makeDevice(db.sql, "bench");
    const batch = { entries: [entry(), entry({ consentMarketing: false, prizeDrawEntry: true })] };
    const first = await recordEntries(ctx, device, batch);
    const second = await recordEntries(ctx, device, batch);
    expect(EntriesBatchResponseSchema.parse(first)).toEqual(first);
    expect(first.stored).toEqual(batch.entries.map((e) => e.id));
    expect(first.rejected).toEqual([]);
    expect(second).toEqual(first);
    for (const e of batch.entries) expect(await count(e.id)).toBe(1);
    const [row] =
      await db.sql`select email, prize_draw_entry from entries where id = ${batch.entries[1]?.id ?? ""}`;
    expect(row).toMatchObject({ email: "sam@example.com", prize_draw_entry: true });
  });

  it("matches ids in any letter case", async () => {
    const device = await makeDevice(db.sql, "bench");
    const e = entry();
    await recordEntries(ctx, device, { entries: [e] });
    const upper = await recordEntries(ctx, device, { entries: [{ ...e, id: e.id.toUpperCase() }] });
    expect(upper.stored).toEqual([e.id]);
    expect(await count(e.id)).toBe(1);
  });

  it("rejects invalid entries without blocking the rest of the batch", async () => {
    const device = await makeDevice(db.sql, "bench");
    const good = entry();
    const neither = entry({ consentMarketing: false });
    const badEmail = entry({ email: "not-an-email" });
    const result = await recordEntries(ctx, device, { entries: [good, neither, badEmail] });
    expect(result.stored).toEqual([good.id]);
    expect(result.rejected).toEqual([
      { id: neither.id, code: "invalid" },
      { id: badEmail.id, code: "invalid" },
    ]);
    expect(await count(neither.id)).toBe(0);
  });

  it("reports a conflict for different content under a stored id", async () => {
    const device = await makeDevice(db.sql, "bench");
    const e = entry();
    await recordEntries(ctx, device, { entries: [e] });
    const result = await recordEntries(ctx, device, { entries: [{ ...e, firstName: "Alex" }] });
    expect(result).toEqual({ stored: [], rejected: [{ id: e.id, code: "conflict" }] });
    const other = await makeDevice(db.sql, "bench");
    expect((await recordEntries(ctx, other, { entries: [e] })).rejected[0]?.code).toBe("conflict");
  });

  it("never brings a deleted entry back", async () => {
    const device = await makeDevice(db.sql, "bench");
    const e = entry();
    await recordEntries(ctx, device, { entries: [e] });
    await db.sql`
      update entries set first_name = null, email = null, postcode = null, appliance = null,
        deleted_at = now()
      where id = ${e.id}
    `;
    const result = await recordEntries(ctx, device, { entries: [e] });
    expect(result.stored).toEqual([e.id]);
    const [row] = await db.sql`select email, deleted_at from entries where id = ${e.id}`;
    expect(row?.email).toBeNull();
    expect(row?.deleted_at).not.toBeNull();
  });
});
