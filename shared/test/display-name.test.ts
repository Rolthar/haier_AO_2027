import { describe, expect, it } from "vitest";
import { checkDisplayName, normaliseDisplayName } from "../src/display-name.ts";

describe("normaliseDisplayName", () => {
  it("trims, collapses spaces and straightens apostrophes and dashes", () => {
    expect(normaliseDisplayName("  Mary   Jo  ")).toBe("Mary Jo");
    expect(normaliseDisplayName("O\u2019Brien")).toBe("O'Brien");
    expect(normaliseDisplayName("Jean\u2013Luc")).toBe("Jean-Luc");
  });

  it("uses composed Unicode", () => {
    expect(normaliseDisplayName("Zoe\u0301")).toBe("Zoé");
  });
});

describe("checkDisplayName", () => {
  it.each([
    "Sam",
    "Ava",
    "O'Brien",
    "Jean-Luc",
    "Mary Jo",
    "Zoë",
    "Nguyễn",
    "Ash99",
    "Dickson",
    "Annalise",
    "Bastian",
    "Hancock",
  ])("accepts %s", (name) => {
    expect(checkDisplayName(name)).toEqual({ ok: true, name: normaliseDisplayName(name) });
  });

  it("returns the normalised name", () => {
    expect(checkDisplayName("  Sam  ")).toEqual({ ok: true, name: "Sam" });
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["Bartholomew Jr", "too_long"],
    ["Sam!", "invalid_characters"],
    ["<script>", "invalid_characters"],
    ["Sam 😀", "invalid_characters"],
    ["--", "invalid_characters"],
    ["sam@x", "invalid_characters"],
  ])("rejects %j as %s", (name, reason) => {
    const result = checkDisplayName(name);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe(reason);
      expect(result.message.length).toBeGreaterThan(0);
    }
  });

  it.each([
    "fuck",
    "FvCk",
    "shithead",
    "Wanker",
    "f u c k",
    "dickhead",
    "Tosser",
    "bellend",
    "Root",
    "w0g",
    "boong",
    "Abo",
  ])("rejects %j as profanity", (name) => {
    const result = checkDisplayName(name);
    expect(result).toMatchObject({ ok: false, reason: "profanity" });
  });

  it("allows exactly 12 characters", () => {
    expect(checkDisplayName("Alexandrinaa").ok).toBe(true);
    expect(checkDisplayName("Alexandrinaaa").ok).toBe(false);
  });
});
