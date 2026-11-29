import { describe, expect, it, vi } from "vitest";
import { createResetter, probeReachable, withCacheBuster } from "../src/connectivity.ts";
import { installFakeTimers } from "./helpers.ts";

describe("probeReachable", () => {
  it("is true when every URL answers with any response, including an error status", async () => {
    const fetch = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 503 }),
    );
    const ok = await probeReachable({
      urls: ["https://a.test/", "https://b.test/"],
      timeoutMs: 100,
      fetch,
    });
    expect(ok).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    const init = fetch.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(init).toMatchObject({ mode: "no-cors", cache: "no-store", credentials: "omit" });
  });

  it("is false when any URL fails", async () => {
    const fetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("b.test")) throw new TypeError("Load failed");
      return new Response(null);
    });
    expect(
      await probeReachable({ urls: ["https://a.test/", "https://b.test/"], timeoutMs: 100, fetch }),
    ).toBe(false);
  });

  it("times out a hanging request", async () => {
    const fetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    expect(await probeReachable({ urls: ["https://a.test/"], timeoutMs: 20, fetch })).toBe(false);
  });

  it("adds a cache buster", () => {
    expect(withCacheBuster("https://a.test/x?session=1", 42)).toBe(
      "https://a.test/x?session=1&_probe=42",
    );
  });
});

describe("createResetter", () => {
  it("online: reloads straight away and never shows the offline screen", async () => {
    const reload = vi.fn();
    const onOffline = vi.fn();
    const resetter = createResetter({
      probe: async () => true,
      reload,
      onOffline,
      intervalMs: 5_000,
    });
    await resetter.reset();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(onOffline).not.toHaveBeenCalled();
  });

  it("offline: shows the offline screen, keeps probing, and reloads once reachable", async () => {
    installFakeTimers();
    let online = false;
    const probe = vi.fn(async () => online);
    const reload = vi.fn();
    const onOffline = vi.fn();
    const resetter = createResetter({ probe, reload, onOffline, intervalMs: 5_000 });
    const done = resetter.reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(onOffline).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(probe).toHaveBeenCalledTimes(3);
    expect(onOffline).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    online = true;
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("treats a throwing probe as offline, and ignores a second reset while running", async () => {
    installFakeTimers();
    const probe = vi.fn(async () => {
      throw new Error("boom");
    });
    const onOffline = vi.fn();
    const resetter = createResetter({ probe, reload: vi.fn(), onOffline, intervalMs: 1_000 });
    void resetter.reset();
    void resetter.reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(onOffline).toHaveBeenCalledTimes(1);
    resetter.stop();
  });
});
