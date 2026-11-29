export interface SmsSendRequest {
  /** E.164 number. */
  to: string;
  body: string;
  /**
   * Our reference, sent as ClickSend's `custom_string` and echoed in delivery receipts. Unique per
   * attempt (`<message id>.<attempt>`), so a lost response can be looked up exactly.
   */
  reference: string;
}

/**
 * - `retry`: a temporary failure (5xx, 429, network error before anything was sent).
 * - `permanent`: will never succeed, such as an invalid number.
 * - `unknown`: timed out or aborted after the request may have reached the provider. The outbox
 *   looks the reference up before sending again, so a guest never gets two copies.
 * - `auth`: the provider refused our credentials (401). Sending stops and ops are alerted.
 * - `duplicate`: the provider says it already has this message; treated as sent.
 */
export type SmsFailureKind = "retry" | "permanent" | "unknown" | "auth" | "duplicate";

export type SmsSendResult =
  | { ok: true; providerMessageId: string }
  | { ok: false; kind: SmsFailureKind; error: string };

export type SmsLookupResult =
  | { found: true; providerMessageId: string }
  | { found: false }
  | { error: string };

export interface SmsProvider {
  readonly name: "fake" | "clicksend";
  send(request: SmsSendRequest): Promise<SmsSendResult>;
  /** Whether a message with this reference was accepted (sent since `since`). */
  lookup(reference: string, since: Date): Promise<SmsLookupResult>;
}
