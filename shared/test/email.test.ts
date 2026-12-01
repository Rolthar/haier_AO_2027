import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type EmailParse,
  EmailSchema,
  editDistance,
  maskEmail,
  parseEmail,
  suggestDomain,
} from "../src/email.ts";

interface Vector {
  input: string;
  result: EmailParse;
  masked?: string;
}

/** Shared with the photo station's Python tests, so both sides agree on every address. */
const vectors: Vector[] = JSON.parse(
  readFileSync(new URL("../vectors/email.json", import.meta.url), "utf8"),
);

describe("parseEmail vectors", () => {
  it.each(vectors.map((v) => [JSON.stringify(v.input), v] as const))("%s", (_, vector) => {
    const result = parseEmail(vector.input);
    expect(result).toEqual(vector.result);
    if (result.ok) {
      expect(maskEmail(result.email)).toBe(vector.masked);
      expect(EmailSchema.safeParse(result.email).success).toBe(true);
      if (result.suggestion) expect(EmailSchema.safeParse(result.suggestion).success).toBe(true);
    }
  });

  it("covers valid, suggested and refused addresses", () => {
    expect(vectors.some((v) => v.result.ok && v.result.suggestion === null)).toBe(true);
    expect(vectors.some((v) => v.result.ok && v.result.suggestion !== null)).toBe(true);
    for (const reason of ["empty", "invalid", "too_long"]) {
      expect(
        vectors.some((v) => !v.result.ok && v.result.reason === reason),
        reason,
      ).toBe(true);
    }
  });
});

describe("EmailSchema", () => {
  it("accepts only normalised addresses", () => {
    expect(EmailSchema.safeParse("kim@gmail.com").success).toBe(true);
    expect(EmailSchema.safeParse("Kim@gmail.com").success).toBe(false);
    expect(EmailSchema.safeParse(" kim@gmail.com").success).toBe(false);
    expect(EmailSchema.safeParse("kim@gmail.com\n").success).toBe(false);
  });
});

describe("editDistance", () => {
  it("counts a swap of neighbours as one edit", () => {
    expect(editDistance("gmial", "gmail")).toBe(1);
    expect(editDistance("", "abc")).toBe(3);
    expect(editDistance("same", "same")).toBe(0);
  });
});

describe("suggestDomain", () => {
  it("leaves common and unrelated domains alone", () => {
    expect(suggestDomain("gmail.com")).toBeNull();
    expect(suggestDomain("haier.com.au")).toBeNull();
  });

  it("needs a long domain for a two-edit suggestion", () => {
    expect(suggestDomain("gmal.cm")).toBeNull();
    expect(suggestDomain("hotmal.cm")).toBe("hotmail.com");
  });
});

describe("maskEmail", () => {
  it("keeps the first character and the domain", () => {
    expect(maskEmail("kim@gmail.com")).toBe("k•••@gmail.com");
    expect(maskEmail("k@gmail.com")).toBe("k•••@gmail.com");
    expect(maskEmail("not-an-address")).toBe("•••");
  });
});
