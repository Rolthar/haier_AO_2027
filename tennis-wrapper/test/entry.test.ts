import { TennisEntrySchema } from "@haier/shared";
import { describe, expect, it } from "vitest";
import {
  applyEmailDomain,
  buildEntry,
  EMPTY_FORM,
  type EntryFormValues,
  shouldKeepEntry,
  suggestEmailDomain,
  validateEntryForm,
} from "../src/entry.ts";

const filled: EntryFormValues = {
  ...EMPTY_FORM,
  firstName: "  Sam   Lee ",
  email: " Sam@Example.COM ",
  postcode: "3000",
  appliance: "fridge",
};

const options = {
  id: "6f1c2a4e-1b2c-4d3e-8f90-123456789abc",
  now: new Date("2027-01-20T03:15:00.000Z"),
  consentVersion: "tennis-2027-01",
  prizeDraw: false,
};

describe("opt-in rule", () => {
  it("keeps nothing without a marketing opt-in when there is no prize draw", () => {
    expect(shouldKeepEntry(filled, false)).toBe(false);
    expect(buildEntry(filled, options)).toBeNull();
    // Ticking the draw box means nothing when Haier runs no draw.
    expect(buildEntry({ ...filled, prizeDrawEntry: true }, options)).toBeNull();
  });

  it("keeps the entry with a marketing opt-in", () => {
    const entry = buildEntry({ ...filled, marketingOptIn: true }, options);
    expect(entry).toEqual({
      id: options.id,
      createdAt: "2027-01-20T03:15:00.000Z",
      adultConfirmed: true,
      firstName: "Sam Lee",
      email: "sam@example.com",
      postcode: "3000",
      appliance: "fridge",
      consentMarketing: true,
      consentVersion: "tennis-2027-01",
    });
    expect(TennisEntrySchema.safeParse(entry).success).toBe(true);
    expect(entry).not.toHaveProperty("prizeDrawEntry");
  });

  it("keeps a prize draw entry without marketing consent when there is a draw", () => {
    const entry = buildEntry({ ...filled, prizeDrawEntry: true }, { ...options, prizeDraw: true });
    expect(entry?.consentMarketing).toBe(false);
    expect(entry?.prizeDrawEntry).toBe(true);
    expect(buildEntry(filled, { ...options, prizeDraw: true })).toBeNull();
  });

  it("drops the postcode for overseas visitors and leaves optional fields out", () => {
    const entry = buildEntry(
      { ...filled, overseas: true, appliance: null, marketingOptIn: true },
      options,
    );
    expect(entry).not.toHaveProperty("postcode");
    expect(entry).not.toHaveProperty("appliance");
  });
});

describe("validation", () => {
  it("requires first name and email", () => {
    expect(validateEntryForm(EMPTY_FORM)).toEqual({
      firstName: expect.any(String),
      email: expect.any(String),
    });
  });

  it("checks the email and a 4-digit postcode", () => {
    const errors = validateEntryForm({ ...filled, email: "sam@", postcode: "30" });
    expect(Object.keys(errors).sort()).toEqual(["email", "postcode"]);
    expect(validateEntryForm({ ...filled, postcode: "30", overseas: true })).toEqual({});
    expect(validateEntryForm({ ...filled, postcode: "" })).toEqual({});
  });
});

describe("email helpers", () => {
  it("suggests a fix for a common domain typo", () => {
    expect(suggestEmailDomain("sam@gmial.com")).toBe("gmail.com");
    expect(suggestEmailDomain("sam@gmail.com")).toBeNull();
    expect(suggestEmailDomain("sam")).toBeNull();
  });

  it("applies a domain chip", () => {
    expect(applyEmailDomain("sam", "gmail.com")).toBe("sam@gmail.com");
    expect(applyEmailDomain("sam@gmial.com", "gmail.com")).toBe("sam@gmail.com");
  });
});
