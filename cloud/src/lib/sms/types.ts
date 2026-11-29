export interface SmsSendRequest {
  /** E.164 number. */
  to: string;
  body: string;
  /** Our message id, echoed back in delivery receipts. */
  reference: string;
}

export type SmsSendResult =
  | { ok: true; providerMessageId: string }
  /** `retryable: false` for errors that will never succeed, such as an invalid number. */
  | { ok: false; retryable: boolean; error: string };

export interface SmsProvider {
  readonly name: "fake" | "clicksend";
  send(request: SmsSendRequest): Promise<SmsSendResult>;
}
