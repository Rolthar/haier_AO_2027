import { describe, expect, it } from "vitest";
import { formatPhone, maskPhone, parsePhone } from "../src/phone.ts";

describe("parsePhone", () => {
  it.each([
    ["0412 345 678", "+61412345678"],
    ["0412345678", "+61412345678"],
    ["+61 412 345 678", "+61412345678"],
    ["412 345 678", "+61412345678"],
    ["+64 21 123 4567", "+64211234567"],
    ["+44 7911 123456", "+447911123456"],
  ])("parses %s as %s", (input, e164) => {
    expect(parsePhone(input)).toMatchObject({ ok: true, e164 });
  });

  it("accepts FIXED_LINE_OR_MOBILE numbers, as in the US", () => {
    expect(parsePhone("+1 212 555 0123")).toMatchObject({ ok: true, e164: "+12125550123" });
  });

  it("uses another default country when asked", () => {
    expect(parsePhone("021 123 4567", "NZ")).toMatchObject({ ok: true, e164: "+64211234567" });
  });

  it("reports UK numbers in Crown Dependency ranges as GB", () => {
    expect(parsePhone("+44 7911 123456")).toMatchObject({ ok: true, country: "GB" });
    expect(parsePhone("+44 7700 123456")).toMatchObject({ ok: true, country: "GB" });
  });

  it("refuses input containing letters", () => {
    expect(parsePhone("0412 345 678 ext 9")).toEqual({ ok: false, reason: "invalid" });
    expect(parsePhone("O412 345 678")).toEqual({ ok: false, reason: "invalid" });
    expect(parsePhone("+61 4l2 345 678")).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects landlines", () => {
    expect(parsePhone("03 9123 4567")).toEqual({ ok: false, reason: "not_mobile" });
  });

  it("rejects empty and invalid input", () => {
    expect(parsePhone("  ")).toEqual({ ok: false, reason: "empty" });
    expect(parsePhone("0412")).toEqual({ ok: false, reason: "invalid" });
    expect(parsePhone("hello")).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("formatPhone", () => {
  it("formats for reading back", () => {
    expect(formatPhone("+61412345678")).toBe("+61 412 345 678");
  });
});

describe("maskPhone", () => {
  it("masks an Australian mobile", () => {
    expect(maskPhone("+61412345678")).toBe("+61 4•• ••• 678");
  });

  it("masks other countries the same way", () => {
    expect(maskPhone("+64211234567")).toBe("+64 2• ••• •567");
  });

  it("still masks text it cannot parse", () => {
    expect(maskPhone("12345678")).toBe("•••••678");
  });
});
