import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consumeExportLink, createExportLink } from "../src/lib/admin/exports.ts";
import type { AdminSession } from "../src/lib/admin/roles.ts";
import { escapeCsvCell, toCsv } from "../src/lib/csv.ts";
import { recordEntries } from "../src/lib/entries.ts";
import {
  createTestContext,
  createTestDb,
  makeDevice,
  type TestContext,
  type TestDb,
  uuid,
} from "./helpers.ts";

describe("CSV escaping", () => {
  it("neutralises formula injection", () => {
    expect(escapeCsvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(escapeCsvCell("+61412")).toBe("'+61412");
    expect(escapeCsvCell("-2+3")).toBe("'-2+3");
    expect(escapeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(escapeCsvCell("\tcmd")).toBe("'\tcmd");
    expect(escapeCsvCell("\rcmd")).toBe('"\'\rcmd"');
  });

  it("quotes commas, quotes and newlines", () => {
    expect(escapeCsvCell("a,b")).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("two\nlines")).toBe('"two\nlines"');
  });

  it("leaves plain values, numbers and blanks alone", () => {
    expect(escapeCsvCell("Sam")).toBe("Sam");
    expect(escapeCsvCell("sam@example.com")).toBe("sam@example.com");
    expect(escapeCsvCell(-3)).toBe("-3");
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");
    expect(escapeCsvCell(new Date("2027-01-20T00:00:00Z"))).toBe("2027-01-20T00:00:00.000Z");
  });

  it("writes a BOM and CRLF lines", () => {
    expect(toCsv(["a", "b"], [["=1", 2]])).toBe("﻿a,b\r\n'=1,2\r\n");
  });
});

describe("export links", () => {
  let db: TestDb;
  let ctx: TestContext;
  const client: AdminSession = { email: "haier@example.com", role: "client", devBypass: false };
  const ops: AdminSession = { email: "ops@example.com", role: "ops", devBypass: false };

  beforeAll(async () => {
    db = await createTestDb();
    ctx = await createTestContext(db.sql);
    const bench = await makeDevice(db.sql, "bench");
    await recordEntries(ctx, bench, {
      entries: [
        {
          id: uuid(),
          createdAt: "2027-01-20T01:00:00.000Z",
          adultConfirmed: true,
          firstName: "=cmd|' /C calc'!A0",
          email: "lead@example.com",
          consentMarketing: true,
          consentVersion: "tennis-marketing-2027-01",
        },
      ],
    });
  });
  afterAll(async () => {
    await ctx.cleanup();
    await db.close();
  });

  it("exports escaped leads once, and audits create and download", async () => {
    const token = await createExportLink(ctx, client, "leads");
    const file = await consumeExportLink(ctx, client, token);
    expect(file.rows).toBe(1);
    expect(file.csv).toContain("'=cmd|' /C calc'!A0");
    expect(file.csv).toContain("lead@example.com");
    await expect(consumeExportLink(ctx, client, token)).rejects.toThrow(
      /expired or was already used/,
    );
    const actions = await db.sql`
      select action from audit_log where action like 'export.%' order by id
    `;
    expect(actions.map((a) => a.action)).toEqual(["export.create", "export.download"]);
  });

  it("expires after 5 minutes and only works for its creator", async () => {
    const token = await createExportLink(ctx, ops, "counts");
    await expect(consumeExportLink(ctx, client, token)).rejects.toThrow();
    ctx.clock.advance(5 * 60 + 1);
    await expect(consumeExportLink(ctx, ops, token)).rejects.toThrow();
  });

  it("keeps the email delivery summary from the client role", async () => {
    await expect(createExportLink(ctx, client, "delivery")).rejects.toThrow(/role/);
    const token = await createExportLink(ctx, ops, "delivery");
    expect((await consumeExportLink(ctx, ops, token)).csv).toContain("day,status,last_error");
  });
});
