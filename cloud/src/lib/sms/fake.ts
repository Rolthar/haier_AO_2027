/**
 * The default SMS provider: sends nothing. It keeps what it was asked to send, so tests can check
 * it and a developer can read the link in the server log.
 */
import { maskPhone } from "@haier/shared";
import { randomBase62 } from "../crypto.ts";
import type { SmsProvider, SmsSendRequest, SmsSendResult } from "./types.ts";

export interface FakeSmsOptions {
  /** Log each message to the console (development). */
  log?: boolean;
}

export class FakeSmsProvider implements SmsProvider {
  readonly name = "fake" as const;
  readonly sent: (SmsSendRequest & { providerMessageId: string })[] = [];
  /** Results to return for the next sends, in order, before falling back to success. */
  readonly scripted: SmsSendResult[] = [];
  private readonly log: boolean;

  constructor(options: FakeSmsOptions = {}) {
    this.log = options.log ?? false;
  }

  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    const next = this.scripted.shift();
    if (next && !next.ok) return next;
    const providerMessageId = next?.ok ? next.providerMessageId : `fake-${randomBase62(12)}`;
    this.sent.push({ ...request, providerMessageId });
    if (this.log) {
      console.info(`[fake-sms] to ${maskPhone(request.to)}: ${request.body}`);
    }
    return { ok: true, providerMessageId };
  }
}
