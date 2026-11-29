/**
 * The default SMS provider: sends nothing. It keeps what it was asked to send in memory, so tests
 * (and the development-only `/api/dev/sms` route) can read it. Its log line carries the message
 * reference only, never the number, the body or the link token.
 */
import { randomBase62 } from "../crypto.ts";
import type { SmsLookupResult, SmsProvider, SmsSendRequest, SmsSendResult } from "./types.ts";

export interface FakeSmsOptions {
  /** Log each accepted reference to the console (development). */
  log?: boolean;
}

/** A scripted outcome for the next send. `timeout` simulates a lost response. */
export type FakeScript = SmsSendResult | { timeout: true; accepted: boolean };

export class FakeSmsProvider implements SmsProvider {
  readonly name = "fake" as const;
  readonly sent: (SmsSendRequest & { providerMessageId: string })[] = [];
  /** Outcomes for the next sends, in order, before falling back to success. */
  readonly scripted: FakeScript[] = [];
  /** Set to make `lookup` fail (the provider's history API is down). */
  lookupError: string | null = null;
  lookups = 0;
  /** Runs inside `send`, before it answers: simulates something happening mid-request. */
  beforeSend: (() => Promise<void>) | null = null;
  private readonly log: boolean;

  constructor(options: FakeSmsOptions = {}) {
    this.log = options.log ?? false;
  }

  private accept(request: SmsSendRequest, providerMessageId = `fake-${randomBase62(12)}`) {
    this.sent.push({ ...request, providerMessageId });
    if (this.log) console.info(`[fake-sms] accepted ${request.reference}`);
    return providerMessageId;
  }

  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    if (this.beforeSend) await this.beforeSend();
    const next = this.scripted.shift();
    if (next && "timeout" in next) {
      if (next.accepted) this.accept(request);
      return { ok: false, kind: "unknown", error: "timeout" };
    }
    if (next && !next.ok) return next;
    return { ok: true, providerMessageId: this.accept(request, next?.providerMessageId) };
  }

  async lookup(reference: string): Promise<SmsLookupResult> {
    this.lookups += 1;
    if (this.lookupError) return { error: this.lookupError };
    const found = this.sent.find((m) => m.reference === reference);
    return found ? { found: true, providerMessageId: found.providerMessageId } : { found: false };
  }
}
