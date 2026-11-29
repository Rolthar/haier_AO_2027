import { ENTRIES_MAX_BATCH, EntriesBatchRequestSchema } from "@haier/shared";
import { describe, expect, it, vi } from "vitest";
import { EntryOutbox, type OutboxOptions } from "../src/outbox.ts";
import {
  freshStore,
  installFakeTimers,
  jsonResponse,
  makeEntry,
  okEntriesFetch,
} from "./helpers.ts";

function outbox(overrides: Partial<OutboxOptions> = {}) {
  return new EntryOutbox({
    apiBaseUrl: "https://api.example.com/",
    deviceToken: "token-abcdefgh",
    flushIntervalMs: 30_000,
    maxBackoffMs: 120_000,
    store: freshStore(),
    fetch: okEntriesFetch(),
    ...overrides,
  });
}

const failing = (status: number) => vi.fn(async () => jsonResponse(status, { error: {} }));

describe("EntryOutbox", () => {
  it("persists entries in IndexedDB across instances (a page reload)", async () => {
    const store = freshStore();
    const first = outbox({ store, fetch: failing(503) });
    const entry = makeEntry();
    await first.enqueue(entry);
    await first.flush();
    expect(await first.depth()).toBe(1);

    const fetch = okEntriesFetch();
    const second = outbox({ store, fetch });
    expect(await second.depth()).toBe(1);
    const result = await second.flush();
    expect(result).toEqual({ ok: true, sent: 1, remaining: 0 });
    expect(await second.depth()).toBe(0);
  });

  it("flushes straight after enqueue, with the bearer token and a valid batch", async () => {
    const fetch = okEntriesFetch();
    const box = outbox({ fetch });
    const entry = makeEntry();
    await box.enqueue(entry);
    await box.flush();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.example.com/api/v1/device/entries");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer token-abcdefgh");
    const body = EntriesBatchRequestSchema.parse(JSON.parse(String(init?.body)));
    expect(body.entries).toEqual([entry]);
    expect(await box.depth()).toBe(0);
  });

  it.each([
    ["HTTP 500", failing(500)],
    ["HTTP 400", failing(400)],
    ["HTTP 401", failing(401)],
    ["HTTP 409", failing(409)],
    ["a network error", vi.fn(async () => Promise.reject(new TypeError("Load failed")))],
    ["2xx with a bad body", vi.fn(async () => jsonResponse(200, { nope: true }))],
  ])("keeps the record on %s", async (_label, fetch) => {
    const box = outbox({ fetch });
    await box.enqueue(makeEntry());
    const result = await box.flush();
    expect(result.ok).toBe(false);
    expect(await box.depth()).toBe(1);
  });

  it("deletes only the ids the server reports as stored", async () => {
    const a = makeEntry();
    const b = makeEntry();
    const fetch = vi.fn(async () => jsonResponse(200, { stored: [a.id], rejected: [] }));
    const store = freshStore();
    const one = outbox({ store, fetch: failing(503) });
    await one.enqueue(a);
    await one.enqueue(b);
    const two = outbox({ store, fetch });
    const result = await two.flush();
    expect(result).toMatchObject({ ok: false, sent: 1, remaining: 1, reason: "partial" });
    expect(await two.depth()).toBe(1);
  });

  it("drops rejected entries so one bad entry never blocks the queue", async () => {
    const good = makeEntry();
    const bad = makeEntry();
    const later = makeEntry();
    const store = freshStore();
    const offline = outbox({ store, fetch: failing(503) });
    for (const e of [good, bad, later]) await offline.enqueue(e);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = vi.fn(async () =>
      jsonResponse(200, {
        stored: [good.id, later.id],
        rejected: [{ id: bad.id, code: "invalid" }],
      }),
    );
    const box = outbox({ store, fetch });
    expect(await box.flush()).toMatchObject({ ok: true, sent: 2, remaining: 0 });
    expect(await box.depth()).toBe(0);
    expect(warn.mock.calls.flat().join(" ")).toContain("rejected 1");
  });

  it("retries after a failure and succeeds once the server is back", async () => {
    let up = false;
    const fetch = vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
      if (!up) return jsonResponse(503, {});
      const body = JSON.parse(String(init?.body)) as { entries: { id: string }[] };
      return jsonResponse(201, { stored: body.entries.map((e) => e.id), rejected: [] });
    });
    const box = outbox({ fetch });
    await box.enqueue(makeEntry());
    expect((await box.flush()).ok).toBe(false);
    expect(box.failures).toBeGreaterThan(0);
    up = true;
    expect(await box.flush()).toMatchObject({ ok: true, remaining: 0 });
    expect(box.failures).toBe(0);
  });

  it("backs off exponentially, capped at maxBackoffMs, and resets after success", async () => {
    const box = outbox({ fetch: failing(503), baseBackoffMs: 2_000 });
    await box.enqueue(makeEntry());
    await box.flush();
    const delays: number[] = [];
    for (let i = 0; i < 9; i += 1) {
      delays.push(box.nextDelayMs());
      await box.flush();
    }
    expect(delays.slice(0, 7)).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 120_000]);
    expect(Math.max(...delays)).toBe(120_000);
  });

  it("runs on its own timer once started: backoff after failure, then the 30 s interval", async () => {
    installFakeTimers();
    let up = false;
    const fetch = vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
      if (!up) return jsonResponse(503, {});
      const body = JSON.parse(String(init?.body)) as { entries: { id: string }[] };
      return jsonResponse(200, { stored: body.entries.map((e) => e.id), rejected: [] });
    });
    const store = freshStore();
    await outbox({ store, fetch: failing(503) }).enqueue(makeEntry());
    const box = outbox({ store, fetch, baseBackoffMs: 2_000 });
    const settle = async () => {
      for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
    };
    const stop = box.start();
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1); // on start (page load)
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2); // first retry after 2 s
    up = true;
    await vi.advanceTimersByTimeAsync(4_000);
    await settle();
    expect(fetch).toHaveBeenCalledTimes(3); // second retry after 4 s, succeeds
    expect(await box.depth()).toBe(0);
    await vi.advanceTimersByTimeAsync(29_000);
    await settle();
    expect(fetch).toHaveBeenCalledTimes(3); // empty outbox sends nothing on the timer
    stop();
  });

  it("flushes when the page becomes visible", async () => {
    const store = freshStore();
    await outbox({ store, fetch: failing(503) }).enqueue(makeEntry());
    const fetch = okEntriesFetch();
    const box = outbox({ store, fetch });
    const stop = box.start();
    await box.flush();
    expect(await box.depth()).toBe(0);
    await outbox({ store, fetch: failing(503) }).enqueue(makeEntry());
    fetch.mockClear();
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await box.flush();
    expect(await box.depth()).toBe(0);
    stop();
  });

  it("is safe with duplicates: same id queued twice is one record, resends carry the same id", async () => {
    const entry = makeEntry();
    const seen: string[] = [];
    let calls = 0;
    const fetch = vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as { entries: { id: string }[] };
      seen.push(...body.entries.map((e) => e.id));
      // First response is lost (server stored it, the iPad saw a 502).
      if (calls === 1) return jsonResponse(502, {});
      return jsonResponse(200, { stored: body.entries.map((e) => e.id), rejected: [] });
    });
    const box = outbox({ fetch });
    await box.enqueue(entry);
    await box.enqueue(entry);
    expect(await box.depth()).toBe(1);
    await box.flush();
    await box.flush();
    expect(seen.every((id) => id === entry.id)).toBe(true);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(await box.depth()).toBe(0);
  });

  it("never runs two posts at once; an entry queued mid-flush is sent in a follow-up", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const fetch = vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      const body = JSON.parse(String(init?.body)) as { entries: { id: string }[] };
      return jsonResponse(200, { stored: body.entries.map((e) => e.id), rejected: [] });
    });
    const box = outbox({ fetch });
    await Promise.all([
      box.enqueue(makeEntry()),
      box.enqueue(makeEntry()),
      box.enqueue(makeEntry()),
    ]);
    await Promise.all([box.flush(), box.flush()]);
    await box.flush();
    expect(maxInFlight).toBe(1);
    expect(await box.depth()).toBe(0);
  });

  it("sends in batches of at most ENTRIES_MAX_BATCH", async () => {
    const store = freshStore();
    const offline = outbox({ store, fetch: failing(503) });
    for (let i = 0; i < ENTRIES_MAX_BATCH + 5; i += 1) await offline.enqueue(makeEntry());
    const fetch = okEntriesFetch();
    const box = outbox({ store, fetch });
    expect(await box.flush()).toMatchObject({ ok: true, sent: ENTRIES_MAX_BATCH + 5 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("never consults navigator.onLine", async () => {
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      get() {
        throw new Error("navigator.onLine must not be read");
      },
    });
    try {
      const box = outbox();
      await box.enqueue(makeEntry());
      expect((await box.flush()).ok).toBe(true);
    } finally {
      Reflect.deleteProperty(window.navigator, "onLine");
    }
  });

  it("rejects an invalid entry instead of queueing it", async () => {
    const box = outbox();
    await expect(box.enqueue(makeEntry({ email: "not-an-email" }))).rejects.toThrow();
    expect(await box.depth()).toBe(0);
  });

  it("logs counts, never entry contents", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const box = outbox({ fetch: failing(503) });
    await box.enqueue(makeEntry({ firstName: "Zelda", email: "zelda@example.com" }));
    await box.flush();
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("503");
    expect(logged).not.toContain("zelda");
    expect(logged).not.toContain("Zelda");
  });
});
