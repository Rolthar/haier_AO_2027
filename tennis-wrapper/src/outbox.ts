/**
 * The entry outbox: every kept entry is written to IndexedDB before anything is sent, then posted
 * to `POST {apiBaseUrl}/api/v1/device/entries`. A record is deleted only when a 2xx response
 * lists its id in `stored` or `rejected` (a rejected entry will never be accepted, so it must not
 * block the queue). Ids are made on the iPad, so resending is always safe.
 *
 * Flushes run straight after an entry is queued, on start (page load), when the page becomes
 * visible, and on a timer: every `flushIntervalMs` while healthy, backing off exponentially up to
 * `maxBackoffMs` after failures. `navigator.onLine` is never consulted; only fetch results count.
 *
 * Logs carry counts and status codes only, never entry contents.
 */
import {
  deviceApiPaths,
  ENTRIES_MAX_BATCH,
  EntriesBatchResponseSchema,
  type TennisEntry,
  TennisEntrySchema,
} from "@haier/shared";
import { createStore, delMany, entries as idbEntries, set, type UseStore } from "idb-keyval";

export const OUTBOX_DB_NAME = "haier-tennis-outbox";
export const OUTBOX_STORE_NAME = "entries";

export interface OutboxRecord {
  entry: TennisEntry;
  queuedAt: number;
}

export type FlushResult =
  | { ok: true; sent: number; remaining: number }
  | { ok: false; sent: number; remaining: number; reason: string };

export interface OutboxOptions {
  apiBaseUrl: string;
  deviceToken: string;
  flushIntervalMs: number;
  maxBackoffMs: number;
  /** First retry delay after a failure. Doubles each time, up to `maxBackoffMs`. */
  baseBackoffMs?: number;
  /** Per-request timeout. */
  requestTimeoutMs?: number;
  fetch?: typeof fetch;
  store?: UseStore;
  now?: () => number;
  /** Called with the queue depth after every change. */
  onDepth?: (depth: number) => void;
  /** Called when the last flush's failure reason changes (null once a flush succeeds). */
  onFailure?: (reason: string | null) => void;
}

/** A short failure label for the staff dot and the heartbeat, e.g. `401 bad token`, `offline`. */
export function describeFailure(reason: string): string {
  const http = /^HTTP (\d{3})$/.exec(reason);
  if (http) {
    const status = Number(http[1]);
    if (status === 401) return "401 bad token";
    if (status === 403) return "403 forbidden";
    if (status >= 500) return `server error ${status}`;
    return `HTTP ${status}`;
  }
  if (reason === "TypeError" || reason === "AbortError" || reason === "network error") {
    return "offline";
  }
  return reason;
}

export type DirectPostResult = "stored" | "rejected" | "failed";

export function openOutboxStore(): UseStore {
  return createStore(OUTBOX_DB_NAME, OUTBOX_STORE_NAME);
}

export class EntryOutbox {
  readonly #store: UseStore;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #url: string;
  readonly #options: OutboxOptions;
  #inFlight: Promise<FlushResult> | null = null;
  #again = false;
  #failures = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #started = false;
  #lastDepth = 0;
  #lastFailure: string | null = null;

  constructor(options: OutboxOptions) {
    this.#options = options;
    this.#store = options.store ?? openOutboxStore();
    this.#fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
    this.#now = options.now ?? Date.now;
    this.#url = `${options.apiBaseUrl.replace(/\/$/, "")}${deviceApiPaths.entries}`;
  }

  /** The number of consecutive failed flushes. */
  get failures(): number {
    return this.#failures;
  }

  /** Why the last flush failed (`describeFailure` label), or null after a success. */
  get lastFailure(): string | null {
    return this.#lastFailure;
  }

  /** The queue depth seen at the last read. */
  get lastDepth(): number {
    return this.#lastDepth;
  }

  /** Writes the entry to IndexedDB, then flushes. Resolves once the entry is safely stored. */
  async enqueue(entry: TennisEntry): Promise<void> {
    const valid = TennisEntrySchema.parse(entry);
    const record: OutboxRecord = { entry: valid, queuedAt: this.#now() };
    await set(valid.id, record, this.#store);
    await this.#reportDepth().catch(() => undefined);
    void this.flush();
  }

  /**
   * Sends one entry straight to the cloud, bypassing IndexedDB. The fallback when the outbox
   * cannot be written. `stored` and `rejected` both mean the cloud has dealt with it.
   */
  async postDirect(entry: TennisEntry): Promise<DirectPostResult> {
    const outcome = await this.#post([entry]);
    if (!outcome.ok) return "failed";
    const id = entry.id.toLowerCase();
    if (outcome.stored.includes(id)) return "stored";
    if (outcome.rejected.includes(id)) return "rejected";
    return "failed";
  }

  async depth(): Promise<number> {
    return (await this.#records()).length;
  }

  /**
   * Sends everything queued, in batches. If a flush is already running, one more runs after it,
   * so an entry queued mid-flush is never left waiting for the timer.
   */
  flush(): Promise<FlushResult> {
    if (this.#inFlight) {
      this.#again = true;
      return this.#inFlight;
    }
    const run = async (): Promise<FlushResult> => {
      let result: FlushResult;
      do {
        this.#again = false;
        result = await this.#flushOnce();
      } while (this.#again && result.ok);
      return result;
    };
    this.#inFlight = run().finally(() => {
      this.#inFlight = null;
    });
    void this.#inFlight.then((result) => this.#afterFlush(result));
    return this.#inFlight;
  }

  /**
   * Flushes now, then keeps flushing on the timer and whenever the page becomes visible.
   * Returns a stop function.
   */
  start(): () => void {
    if (this.#started) return () => this.stop();
    this.#started = true;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.#onVisibility);
    }
    void this.flush();
    return () => this.stop();
  }

  stop(): void {
    this.#started = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.#onVisibility);
    }
  }

  /** The delay before the next timed flush, given the current failure count. */
  nextDelayMs(): number {
    if (this.#failures === 0) return this.#options.flushIntervalMs;
    const base = this.#options.baseBackoffMs ?? 2_000;
    return Math.min(base * 2 ** (this.#failures - 1), this.#options.maxBackoffMs);
  }

  #onVisibility = (): void => {
    if (document.visibilityState === "visible") void this.flush();
  };

  #afterFlush(result: FlushResult): void {
    this.#failures = result.ok ? 0 : this.#failures + 1;
    const failure = result.ok ? null : describeFailure(result.reason);
    if (failure !== this.#lastFailure) {
      this.#lastFailure = failure;
      this.#options.onFailure?.(failure);
    }
    if (!result.ok) {
      console.warn(
        `[outbox] flush failed (${result.reason}); ${result.remaining} queued; retry in ${Math.round(this.nextDelayMs() / 1000)} s`,
      );
    }
    if (!this.#started) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush();
    }, this.nextDelayMs());
  }

  async #records(): Promise<OutboxRecord[]> {
    const rows = await idbEntries<string, OutboxRecord>(this.#store);
    const records = rows.map(([, record]) => record);
    records.sort((a, b) => a.queuedAt - b.queuedAt);
    this.#lastDepth = records.length;
    return records;
  }

  async #reportDepth(): Promise<number> {
    const depth = await this.depth();
    this.#options.onDepth?.(depth);
    return depth;
  }

  async #flushOnce(): Promise<FlushResult> {
    let sent = 0;
    try {
      for (;;) {
        const records = await this.#records();
        if (records.length === 0) {
          this.#options.onDepth?.(0);
          return { ok: true, sent, remaining: 0 };
        }
        const batch = records.slice(0, ENTRIES_MAX_BATCH).map((r) => r.entry);
        const outcome = await this.#post(batch);
        if (!outcome.ok) {
          const remaining = await this.#reportDepth();
          return { ok: false, sent, remaining, reason: outcome.reason };
        }
        const batchIds = new Map(batch.map((e) => [e.id.toLowerCase(), e.id]));
        const inBatch = (ids: string[]) =>
          [...new Set(ids)].flatMap((id) => {
            const key = batchIds.get(id);
            return key === undefined ? [] : [key];
          });
        const storedIds = inBatch(outcome.stored);
        const rejectedIds = inBatch(outcome.rejected).filter((id) => !storedIds.includes(id));
        await delMany([...storedIds, ...rejectedIds], this.#store);
        sent += storedIds.length;
        if (rejectedIds.length > 0) {
          console.warn(`[outbox] server rejected ${rejectedIds.length} entries; dropped them`);
        }
        if (storedIds.length + rejectedIds.length < batch.length) {
          const remaining = await this.#reportDepth();
          return { ok: false, sent, remaining, reason: "partial" };
        }
      }
    } catch (error) {
      const remaining = await this.#reportDepth().catch(() => this.#lastDepth);
      const reason = error instanceof Error ? error.name : "error";
      return { ok: false, sent, remaining, reason };
    }
  }

  async #post(
    batch: TennisEntry[],
  ): Promise<{ ok: true; stored: string[]; rejected: string[] } | { ok: false; reason: string }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.#options.requestTimeoutMs ?? 15_000);
    try {
      const response = await this.#fetch(this.#url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.#options.deviceToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ entries: batch }),
        signal: controller.signal,
        cache: "no-store",
      });
      if (response.status < 200 || response.status >= 300) {
        return { ok: false, reason: `HTTP ${response.status}` };
      }
      const parsed = EntriesBatchResponseSchema.safeParse(await response.json().catch(() => null));
      if (!parsed.success) return { ok: false, reason: "bad response body" };
      return {
        ok: true,
        stored: parsed.data.stored.map((id) => id.toLowerCase()),
        rejected: parsed.data.rejected.map((r) => r.id.toLowerCase()),
      };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.name : "network error" };
    } finally {
      clearTimeout(timeout);
    }
  }
}
