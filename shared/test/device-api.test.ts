import { describe, expect, it } from "vitest";
import { E164Schema, IsoDateTimeSchema, newUuid, UuidSchema } from "../src/common.ts";
import {
  EntriesBatchEnvelopeSchema,
  EntriesBatchRequestSchema,
  EntriesBatchResponseSchema,
  HeartbeatRequestSchema,
  LinkTokenSchema,
  PhotoCommandRequestSchema,
  PhotoRegisterRequestSchema,
  parsePhotoStatusIds,
} from "../src/device-api.ts";
import { loadFixtures } from "./helpers.ts";

const fixture = (name: string) => {
  const found = loadFixtures("device-api").find(([n]) => n === name);
  if (!found) throw new Error(`missing fixture ${name}`);
  return found[1] as Record<string, unknown>;
};

describe("common rules", () => {
  it("accepts UUID v4 and v7 in either case", () => {
    expect(UuidSchema.safeParse(newUuid()).success).toBe(true);
    expect(UuidSchema.safeParse("019ad3c2-7b1e-7c3a-9f2e-3b5d8a1c4e60").success).toBe(true);
    expect(UuidSchema.safeParse("019AD3C2-7B1E-7C3A-9F2E-3B5D8A1C4E60").success).toBe(true);
  });

  it("parses UUIDs to lowercase so case variants are one key", () => {
    expect(UuidSchema.parse("019AD3C2-7B1E-7C3A-9F2E-3B5D8A1C4E60")).toBe(
      "019ad3c2-7b1e-7c3a-9f2e-3b5d8a1c4e60",
    );
  });

  it("makes v4 UUIDs, also without crypto.randomUUID (plain HTTP pages)", () => {
    expect(UuidSchema.safeParse(newUuid()).success).toBe(true);
    const original = crypto.randomUUID;
    try {
      Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
      const id = newUuid();
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(newUuid()).not.toBe(id);
    } finally {
      Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true });
    }
  });

  it("rejects other UUID versions and junk", () => {
    expect(UuidSchema.safeParse("6ba7b810-9dad-11d1-80b4-00c04fd430c8").success).toBe(false); // v1
    expect(UuidSchema.safeParse("00000000-0000-0000-0000-000000000000").success).toBe(false);
    expect(UuidSchema.safeParse("not-a-uuid").success).toBe(false);
  });

  it("requires E.164 phone numbers", () => {
    expect(E164Schema.safeParse("+61412345678").success).toBe(true);
    expect(E164Schema.safeParse("0412345678").success).toBe(false);
    expect(E164Schema.safeParse("+61 412 345 678").success).toBe(false);
  });

  it("requires ISO timestamps with an offset", () => {
    expect(IsoDateTimeSchema.safeParse("2027-01-20T03:15:00Z").success).toBe(true);
    expect(IsoDateTimeSchema.safeParse("2027-01-20T14:15:00.1234567+11:00").success).toBe(true);
    expect(IsoDateTimeSchema.safeParse("2027-01-20T03:15:00").success).toBe(false);
    expect(IsoDateTimeSchema.safeParse("20 Jan 2027").success).toBe(false);
  });
});

describe("heartbeat", () => {
  it("rejects an unknown kind", () => {
    const body = { ...fixture("heartbeat-request--bench"), kind: "toaster" };
    expect(HeartbeatRequestSchema.safeParse(body).success).toBe(false);
  });

  it("caps top scores at 10", () => {
    const body = fixture("heartbeat-request--station");
    const stats = { day: "2027-01-20", plays: 1, topScores: Array(11).fill(1) };
    expect(HeartbeatRequestSchema.safeParse({ ...body, stats }).success).toBe(false);
  });
});

describe("photo register", () => {
  const valid = fixture("photo-register-request");

  it("requires a 16 character base62 link token", () => {
    expect(LinkTokenSchema.safeParse("Ab3dE9xQk2Lm7Np4").success).toBe(true);
    expect(LinkTokenSchema.safeParse("Ab3dE9xQk2Lm7Np").success).toBe(false);
    expect(LinkTokenSchema.safeParse("Ab3dE9xQk2Lm7Np_").success).toBe(false);
  });

  it("requires an email address (email is the only delivery)", () => {
    const { email: _, ...noEmail } = valid;
    expect(PhotoRegisterRequestSchema.safeParse(noEmail).success).toBe(false);
  });

  it("requires a normalised address", () => {
    for (const email of [
      "Kim@gmail.com",
      " kim@gmail.com",
      "kim@gmail",
      "kim",
      "kim@gmail.com\n",
    ]) {
      expect(PhotoRegisterRequestSchema.safeParse({ ...valid, email }).success, email).toBe(false);
    }
  });

  it("refuses an address without the adult confirmation", () => {
    const result = PhotoRegisterRequestSchema.safeParse({ ...valid, adultConfirmed: false });
    expect(result.success).toBe(false);
  });

  it("ignores unknown fields", () => {
    const result = PhotoRegisterRequestSchema.safeParse({ ...valid, futureField: 1 });
    expect(result.success).toBe(true);
  });

  it("requires a lowercase hex sha256 and a sane size", () => {
    expect(PhotoRegisterRequestSchema.safeParse({ ...valid, sha256: "ABC" }).success).toBe(false);
    expect(PhotoRegisterRequestSchema.safeParse({ ...valid, bytes: 0 }).success).toBe(false);
    expect(PhotoRegisterRequestSchema.safeParse({ ...valid, bytes: 20_000_000 }).success).toBe(
      false,
    );
  });
});

describe("photo commands", () => {
  it("requires an idempotency key", () => {
    const { idempotencyKey: _, ...body } = fixture("photo-command-request--resend");
    expect(PhotoCommandRequestSchema.safeParse(body).success).toBe(false);
  });

  it("requires the adult confirmation for fix_email", () => {
    const body = fixture("photo-command-request--fix-email");
    expect(PhotoCommandRequestSchema.safeParse({ ...body, adultConfirmed: false }).success).toBe(
      false,
    );
    const { adultConfirmed: _, ...missing } = body;
    expect(PhotoCommandRequestSchema.safeParse(missing).success).toBe(false);
  });

  it("requires an address for fix_email", () => {
    const { email: _, ...body } = fixture("photo-command-request--fix-email");
    expect(PhotoCommandRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe("photo status ids", () => {
  it("parses a comma separated list", () => {
    const ids = [newUuid(), newUuid()];
    const result = parsePhotoStatusIds(` ${ids[0]}, ${ids[1]},`);
    expect(result.data).toEqual(ids);
  });

  it("rejects empty, bad and oversized lists", () => {
    expect(parsePhotoStatusIds("").success).toBe(false);
    expect(parsePhotoStatusIds(null).success).toBe(false);
    expect(parsePhotoStatusIds("abc").success).toBe(false);
    const many = Array.from({ length: 101 }, () => newUuid()).join(",");
    expect(parsePhotoStatusIds(many).success).toBe(false);
  });
});

describe("tennis entries", () => {
  const body = fixture("entries-batch-request") as { entries: Record<string, unknown>[] };
  const entry = body.entries[0];

  it("only accepts adults", () => {
    const result = EntriesBatchRequestSchema.safeParse({
      entries: [{ ...entry, adultConfirmed: false }],
    });
    expect(result.success).toBe(false);
  });

  it("needs a marketing opt-in or a prize-draw entry", () => {
    const parse = (fields: Record<string, unknown>) =>
      EntriesBatchRequestSchema.safeParse({ entries: [{ ...entry, ...fields }] }).success;
    expect(parse({ consentMarketing: true })).toBe(true);
    expect(parse({ consentMarketing: false, prizeDrawEntry: true })).toBe(true);
    expect(parse({ consentMarketing: true, prizeDrawEntry: false })).toBe(true);
    expect(parse({ consentMarketing: false })).toBe(false);
    expect(parse({ consentMarketing: false, prizeDrawEntry: false })).toBe(false);
  });

  it("lets the cloud read ids from a batch with a bad entry", () => {
    const badId = newUuid();
    const bad = { ...entry, id: badId, email: "nope" };
    expect(EntriesBatchRequestSchema.safeParse({ entries: [entry, bad] }).success).toBe(false);
    const envelope = EntriesBatchEnvelopeSchema.parse({ entries: [entry, bad] });
    expect(envelope.entries.map((e) => e.id)).toEqual([entry?.id, badId]);
  });

  it("reports rejected entries with a code", () => {
    const id = newUuid();
    expect(
      EntriesBatchResponseSchema.safeParse({ stored: [], rejected: [{ id, code: "invalid" }] })
        .success,
    ).toBe(true);
    expect(
      EntriesBatchResponseSchema.safeParse({ stored: [], rejected: [{ id, code: "nope" }] })
        .success,
    ).toBe(false);
  });

  it("rejects an empty batch and a bad email", () => {
    expect(EntriesBatchRequestSchema.safeParse({ entries: [] }).success).toBe(false);
    expect(
      EntriesBatchRequestSchema.safeParse({ entries: [{ ...entry, email: "sam@" }] }).success,
    ).toBe(false);
  });
});
