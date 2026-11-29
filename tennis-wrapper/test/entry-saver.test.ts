import { describe, expect, it, vi } from "vitest";
import { createEntrySaver } from "../src/entry-saver.ts";
import { describeFailure, EntryOutbox } from "../src/outbox.ts";
import {
  freshStore,
  installFakeTimers,
  jsonResponse,
  makeEntry,
  okEntriesFetch,
} from "./helpers.ts";

const writeFails = () =>
  vi.fn(async () => Promise.reject(new DOMException("quota", "QuotaExceededError")));

describe("createEntrySaver", () => {
  it("queues in the outbox when the write works", async () => {
    const write = vi.fn(async () => {});
    const postDirect = vi.fn(async () => "stored" as const);
    const saver = createEntrySaver({ write, postDirect, retryMs: 1_000 });
    expect(await saver.save(makeEntry())).toBe("queued");
    expect(postDirect).not.toHaveBeenCalled();
  });

  it("retries the write once before falling back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let calls = 0;
    const write = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("transient");
    });
    const postDirect = vi.fn(async () => "stored" as const);
    const saver = createEntrySaver({ write, postDirect, retryMs: 1_000 });
    expect(await saver.save(makeEntry())).toBe("queued");
    expect(write).toHaveBeenCalledTimes(2);
    expect(postDirect).not.toHaveBeenCalled();
  });

  it("posts directly when IndexedDB fails twice", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const write = writeFails();
    const postDirect = vi.fn(async () => "stored" as const);
    const saver = createEntrySaver({ write, postDirect, retryMs: 1_000 });
    expect(await saver.save(makeEntry())).toBe("sent");
    expect(write).toHaveBeenCalledTimes(2);
    expect(saver.lastError).toBeNull();
  });

  it("holds the entry in memory and keeps retrying until it is accepted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    installFakeTimers();
    let up = false;
    const postDirect = vi.fn(async () => (up ? ("stored" as const) : ("failed" as const)));
    const onHeld = vi.fn();
    const saver = createEntrySaver({ write: writeFails(), postDirect, retryMs: 30_000, onHeld });
    expect(await saver.save(makeEntry())).toBe("held");
    expect(saver.heldCount).toBe(1);
    expect(saver.lastError).toMatch(/entry storage failed; 1 held/);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(saver.heldCount).toBe(1);
    up = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(saver.heldCount).toBe(0);
    expect(saver.lastError).toBeNull();
    expect(onHeld).toHaveBeenLastCalledWith(0);
    saver.stop();
  });

  it("reports a rejected entry as not saved, and does not hold it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const saver = createEntrySaver({
      write: writeFails(),
      postDirect: async () => "rejected",
      retryMs: 1_000,
    });
    expect(await saver.save(makeEntry())).toBe("rejected");
    expect(saver.heldCount).toBe(0);
  });
});

describe("EntryOutbox.postDirect and failure labels", () => {
  const box = (fetch: typeof globalThis.fetch) =>
    new EntryOutbox({
      apiBaseUrl: "https://api.example.com",
      deviceToken: "token-abcdefgh",
      flushIntervalMs: 30_000,
      maxBackoffMs: 120_000,
      store: freshStore(),
      fetch,
    });

  it("returns stored, rejected or failed", async () => {
    const entry = makeEntry();
    expect(await box(okEntriesFetch()).postDirect(entry)).toBe("stored");
    expect(
      await box(
        vi.fn(async () =>
          jsonResponse(200, { stored: [], rejected: [{ id: entry.id, code: "invalid" }] }),
        ),
      ).postDirect(entry),
    ).toBe("rejected");
    expect(await box(vi.fn(async () => jsonResponse(503, {}))).postDirect(entry)).toBe("failed");
  });

  it("labels failures for staff", async () => {
    expect(describeFailure("HTTP 401")).toBe("401 bad token");
    expect(describeFailure("HTTP 503")).toBe("server error 503");
    expect(describeFailure("TypeError")).toBe("offline");
    expect(describeFailure("AbortError")).toBe("offline");
    const onFailure = vi.fn();
    const watched = new EntryOutbox({
      apiBaseUrl: "https://api.example.com",
      deviceToken: "token-abcdefgh",
      flushIntervalMs: 30_000,
      maxBackoffMs: 120_000,
      store: freshStore(),
      fetch: vi.fn(async () => jsonResponse(401, {})),
      onFailure,
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await watched.enqueue(makeEntry());
    await watched.flush();
    await vi.waitFor(() => expect(watched.lastFailure).toBe("401 bad token"));
    expect(onFailure).toHaveBeenCalledWith("401 bad token");
  });
});
