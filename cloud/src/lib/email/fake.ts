/**
 * The default email provider: sends nothing. It keeps what it was asked to send in memory, so
 * tests (and the development-only `/api/dev/email` route) can read it. Like Resend, it answers a
 * repeated idempotency key with the first result instead of accepting a second copy. Its log
 * line carries the idempotency key only, never the address, the content or the link token.
 */
import { randomBase62 } from "../crypto.ts";
import type { EmailProvider, EmailSendRequest, EmailSendResult } from "./types.ts";

export interface FakeEmailOptions {
  /** Log each accepted key to the console (development). */
  log?: boolean;
}

/** A scripted outcome for the next send. `timeout` simulates a lost response. */
export type FakeScript = EmailSendResult | { timeout: true; accepted: boolean };

export type FakeSentEmail = EmailSendRequest & { providerMessageId: string };

export class FakeEmailProvider implements EmailProvider {
  readonly name = "fake" as const;
  readonly sent: FakeSentEmail[] = [];
  /** Outcomes for the next sends, in order, before falling back to success. */
  readonly scripted: FakeScript[] = [];
  /** Every call to `send`, including repeats Resend would have deduplicated. */
  calls = 0;
  /** Runs inside `send`, before it answers: simulates something happening mid-request. */
  beforeSend: (() => Promise<void>) | null = null;
  private readonly log: boolean;

  constructor(options: FakeEmailOptions = {}) {
    this.log = options.log ?? false;
  }

  private accept(request: EmailSendRequest, providerMessageId?: string): string {
    const previous = this.sent.find((m) => m.idempotencyKey === request.idempotencyKey);
    if (previous) return previous.providerMessageId;
    const id = providerMessageId ?? `fake-${randomBase62(12)}`;
    this.sent.push({ ...request, providerMessageId: id });
    if (this.log) console.info(`[fake-email] accepted ${request.idempotencyKey}`);
    return id;
  }

  async send(request: EmailSendRequest): Promise<EmailSendResult> {
    this.calls += 1;
    if (this.beforeSend) await this.beforeSend();
    const next = this.scripted.shift();
    if (next && "timeout" in next) {
      if (next.accepted) this.accept(request);
      return { ok: false, kind: "retry", error: "network: TimeoutError" };
    }
    if (next && !next.ok) return next;
    return { ok: true, providerMessageId: this.accept(request, next?.providerMessageId) };
  }
}
