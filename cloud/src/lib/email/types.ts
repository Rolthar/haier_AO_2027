export interface EmailAttachment {
  filename: string;
  content: Uint8Array;
}

export interface EmailSendRequest {
  /** One normalised address (`parseEmail`). */
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
  /**
   * Unique per message, the same on every attempt. Resend keeps it for 24 hours and answers a
   * repeat with the first result, so retrying after a lost response never sends a second copy.
   */
  idempotencyKey: string;
  /** Resend tags (ASCII letters, digits, `_` and `-` only). Never personal data. */
  tags?: { name: string; value: string }[];
}

/**
 * - `retry`: temporary (429, 5xx, a network error, a timeout after the request may have been
 *   sent, a concurrent request with the same idempotency key). Safe to resend: the idempotency
 *   key stops a second copy.
 * - `permanent`: will never succeed (validation error, the same key with a different body).
 * - `auth`: the provider refused our API key (401/403). Sending stops and ops are alerted.
 */
export type EmailFailureKind = "retry" | "permanent" | "auth";

export type EmailSendResult =
  | { ok: true; providerMessageId: string }
  | { ok: false; kind: EmailFailureKind; error: string };

export interface EmailProvider {
  readonly name: "fake" | "resend";
  send(request: EmailSendRequest): Promise<EmailSendResult>;
}
