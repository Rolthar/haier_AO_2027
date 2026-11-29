/**
 * Saving one guest's entry without losing it:
 *
 * 1. Write it to the IndexedDB outbox (which then sends it).
 * 2. If that write fails, try the write once more.
 * 3. If it fails again, POST it straight to the cloud.
 * 4. If that fails too, hold it in memory and keep POSTing it every `retryMs` until it is accepted
 *    or the page reloads. `lastError` says so, for the heartbeat and the staff dot.
 *
 * The guest is told "you're in" only for `queued` or `sent`, never for `held` or `rejected`.
 */
import type { TennisEntry } from "@haier/shared";
import type { DirectPostResult } from "./outbox.ts";

export type SaveResult = "queued" | "sent" | "held" | "rejected";

export interface EntrySaverOptions {
  write: (entry: TennisEntry) => Promise<void>;
  postDirect: (entry: TennisEntry) => Promise<DirectPostResult>;
  retryMs: number;
  /** Called when the number of held entries changes. */
  onHeld?: (count: number) => void;
}

export interface EntrySaver {
  save(entry: TennisEntry): Promise<SaveResult>;
  readonly heldCount: number;
  /** Set while entries are held in memory only. */
  readonly lastError: string | null;
  stop(): void;
}

export function createEntrySaver(options: EntrySaverOptions): EntrySaver {
  const held = new Map<string, TennisEntry>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const report = () => options.onHeld?.(held.size);

  const schedule = () => {
    if (stopped || timer || held.size === 0) return;
    timer = setTimeout(async () => {
      timer = null;
      for (const entry of [...held.values()]) {
        if ((await options.postDirect(entry).catch(() => "failed" as const)) !== "failed") {
          held.delete(entry.id);
          report();
        }
      }
      schedule();
    }, options.retryMs);
  };

  const tryWrite = async (entry: TennisEntry) => {
    try {
      await options.write(entry);
      return true;
    } catch (error) {
      console.error(
        `[kiosk] outbox write failed (${error instanceof Error ? error.name : "error"})`,
      );
      return false;
    }
  };

  return {
    async save(entry) {
      if (await tryWrite(entry)) return "queued";
      if (await tryWrite(entry)) return "queued";
      const direct = await options.postDirect(entry).catch(() => "failed" as const);
      if (direct === "stored") return "sent";
      if (direct === "rejected") {
        console.error("[kiosk] entry rejected by the cloud");
        return "rejected";
      }
      held.set(entry.id, entry);
      report();
      schedule();
      return "held";
    },
    get heldCount() {
      return held.size;
    },
    get lastError() {
      return held.size > 0 ? `entry storage failed; ${held.size} held in memory` : null;
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
