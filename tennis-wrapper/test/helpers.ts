import type { TennisEntry } from "@haier/shared";
import { createStore, type UseStore } from "idb-keyval";
import { vi } from "vitest";
import type { KioskConfig } from "../src/config.ts";

export const GAME_ORIGIN = "https://game.example.com";

export const baseConfig: KioskConfig = {
  deviceId: "bench-1",
  deviceToken: "token-abcdefgh",
  apiBaseUrl: "https://api.example.com",
  gameUrl: `${GAME_ORIGIN}/haier-ao/`,
  allowedGameOrigins: [GAME_ORIGIN],
  consent: {
    version: "tennis-test-1",
    notice: "Test notice.",
    marketingLabel: "Yes, email me news and offers.",
    fullText: "Para one.\n\nPara two.",
  },
};

/** Fake timers that leave `setImmediate` alone, which fake-indexeddb needs. */
export function installFakeTimers() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
}

let storeCount = 0;
/** A fresh IndexedDB store per test (fake-indexeddb). */
export function freshStore(): UseStore {
  storeCount += 1;
  return createStore(`test-outbox-${storeCount}-${Date.now()}`, "entries");
}

export function makeEntry(overrides: Partial<TennisEntry> = {}): TennisEntry {
  return {
    id: crypto.randomUUID(),
    createdAt: new Date("2027-01-20T03:15:00.000Z").toISOString(),
    adultConfirmed: true,
    firstName: "Sam",
    email: "sam@example.com",
    consentMarketing: true,
    consentVersion: "tennis-test-1",
    ...overrides,
  };
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A fetch mock for the entries endpoint that stores everything it is sent. */
export function okEntriesFetch() {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { entries: TennisEntry[] };
    return jsonResponse(200, { stored: body.entries.map((e) => e.id) });
  });
}
